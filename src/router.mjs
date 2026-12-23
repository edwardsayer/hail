import crypto from "node:crypto";
import path from "node:path";
import { HailError } from "./errors.mjs";
import { getLocalMachineName, getMachine, isRelayMachine, parseRemoteTarget } from "./remote/machines.mjs";
import { createTransportRegistry } from "./adapters/transport/registry.mjs";
import { applyLoopGuard } from "./adapters/transport/loop-guard.mjs";
import {
  assertCanRead,
  evaluateDelegationPolicy,
  evaluateIfcFlow,
  evaluateRoomPolicy,
  getEffectiveRoomLabels,
  validateRole,
} from "./policy.mjs";
import {
  addBroadcastSuppression,
  addSessionTaintLabels,
  consumeBroadcastSuppression,
  countUnread,
  consumeWebhookCallbackSlotInTransaction,
  deleteSession,
  getMessage,
  getBroadcastSuppression,
  getPendingBroadcastSuppressionsForRecipient,
  getReceiptById,
  getSession,
  getUnreadMessages,
  insertMessage,
  listSessions,
  markMessageRead,
  markMessageReplied,
  migrateSessionId,
  normalizeLabels,
  resolveMessageByPrefix,
  setSessionName,
  setSessionUnreadCount,
  tailMessages,
  unregisterSession,
  updateDeliveryStatus,
  updateSessionActivity,
  updateSessionStatus,
  upsertSession,
} from "./store.mjs";

export const INLINE_ENVELOPE_MAX_BYTES = 240;

// Transport Adapter Registry（第三軸）：ssh / via / reserved mcp。
const transports = createTransportRegistry();

/**
 * 計算 hop 狀態並套用 Loop Guard（達 max_hops 時強制 expects_reply=false）。
 * 本機路由與跨機路由（remote machine/target）共用同一份規則。
 */
function resolveHopGuard(store, { replyToId, askId, explicitHopCount, maxHops, expectsReply, markParent = true }) {
  let hopCount = explicitHopCount ?? 1;
  let effectiveMaxHops = maxHops;
  if (replyToId || askId) {
    const parent = getMessage(store.db, replyToId || askId);
    if (parent) {
      hopCount = explicitHopCount ?? (parent.hop_count || 1) + 1;
      effectiveMaxHops = parent.max_hops || maxHops;
      if (markParent) markMessageReplied(store.db, parent.ask_id || parent.message_id);
    }
  }
  const guard = applyLoopGuard({ hopCount, maxHops: effectiveMaxHops, expectsReply });
  return {
    hopCount: guard.hopCount,
    maxHops: guard.maxHops,
    expectsReply: guard.expectsReply,
    loopGuardCapped: guard.loop_guard_capped,
  };
}

export function sanitizeEnvelopeToken(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\[\]<>"]/g, "")
    .trim();
}

export function resolveEnvelopeMode({
  deliveryMode = "auto",
  text = "",
  room = "global",
  fromFile = false,
  isBroadcast = false,
  attachments = [],
} = {}) {
  const normalized = String(deliveryMode || "auto").toLowerCase();
  if (normalized !== "auto" && normalized !== "inline" && normalized !== "pointer") {
    throw new HailError(`Invalid delivery mode: ${deliveryMode}. Expected auto, inline, or pointer.`, {
      code: "invalid_args",
      retryable: false,
    });
  }
  if (normalized === "inline" || normalized === "pointer") return normalized;
  if (fromFile || isBroadcast || room !== "global") return "pointer";
  if (Array.isArray(attachments) && attachments.length > 0) return "pointer";
  const body = String(text ?? "");
  if (/[\r\n]/.test(body)) return "pointer";
  if (Buffer.byteLength(body, "utf8") > INLINE_ENVELOPE_MAX_BYTES) return "pointer";
  return "inline";
}

export function formatPointerEnvelope(msg) {
  if (!msg?.message_id) {
    throw new HailError("formatPointerEnvelope requires a persisted message_id.", {
      code: "missing_provenance",
      retryable: false,
    });
  }
  const from = sanitizeEnvelopeToken(msg.from_name || msg.from_session || "unknown") || "unknown";
  const id = sanitizeEnvelopeToken(msg.message_id);
  const askPart = msg.ask_id ? ` ask=${sanitizeEnvelopeToken(msg.ask_id)}` : "";
  const broadcastPart = msg.is_broadcast ? ` broadcast=${sanitizeEnvelopeToken(msg.broadcast_id || "true")}` : "";
  const replyPart = msg.expects_reply
    ? ` Reply: hail reply --ask ${sanitizeEnvelopeToken(msg.ask_id || msg.message_id)} "<answer>"`
    : "";
  return `[hail] from=${from} id=${id}${askPart}${broadcastPart} unread=1 — run: hail read ${id}${replyPart}`;
}

export function formatEnvelope(msg, { mode } = {}) {
  if (!msg?.message_id) {
    throw new HailError("formatEnvelope requires a persisted message_id.", {
      code: "missing_provenance",
      retryable: false,
    });
  }
  const effectiveMode = mode || msg.envelope_mode || "inline";
  if (effectiveMode === "pointer") {
    return formatPointerEnvelope(msg);
  }
  const askAttr = msg.ask_id ? ` ask="${msg.ask_id}"` : "";
  const broadcastAttr = msg.is_broadcast ? ` broadcast="true" broadcast_id="${msg.broadcast_id}"` : "";
  const replyHint = msg.expects_reply
    ? ` reply="hail reply --ask ${msg.ask_id || msg.message_id} <answer>"`
    : "";
  const header = `<hail from="${msg.from_name}" id="${msg.message_id}"${askAttr} expects_reply="${Boolean(
    msg.expects_reply
  )}" hop="${msg.hop_count}/${msg.max_hops}"${broadcastAttr}${replyHint}>`;
  const attachments =
    Array.isArray(msg.attachments) && msg.attachments.length > 0
      ? `\n[attachments: ${JSON.stringify(msg.attachments)}]`
      : "";
  return `${header}\n${msg.text}${attachments}\n</hail>`;
}

/**
 * 舊身分收編：舊版 pi bridge 以 `pi-<hostPid>` 註冊，新版改用穩定 harness id。
 * 同一 host pid 的舊 row 直接改寫 PK（保留別名、未讀與訊息關聯），
 * 避免升級後每個 session 多一筆 repeat presence。
 */
function adoptLegacySession(store, identity) {
  if (!identity?.session_id || !identity?.harness) return "";
  const stableSource = String(identity.id_source || "").startsWith("env:") || String(identity.id_source || "").startsWith("flag:");
  if (!stableSource || !identity.pid || identity.pid <= 0) return "";
  const legacyId = `${identity.harness}-${identity.pid}`;
  if (legacyId === identity.session_id) return "";
  return migrateSessionId(store.db, legacyId, identity.session_id) ? legacyId : "";
}

export function registerAgent(
  store,
  identity,
  {
    room,
    role,
    sensitivityLabels,
    delegation,
    status = "idle",
    detail = "",
    workspaceRegistry,
    resetName = false,
  } = {}
) {
  const validatedRole = role !== undefined ? validateRole(role) : undefined;
  const adoptedFrom = adoptLegacySession(store, identity);
  const upsertPayload = {
    ...identity,
    status,
    detail,
  };
  if (room !== undefined) upsertPayload.room = room;
  if (validatedRole !== undefined) upsertPayload.role = validatedRole;
  if (sensitivityLabels !== undefined) upsertPayload.sensitivity_labels = normalizeLabels(sensitivityLabels);
  if (delegation !== undefined) upsertPayload.delegation = delegation;

  let session = upsertSession(store.db, upsertPayload);
  if (resetName) {
    // --reset-name：把別名交還給預設來源（tab 名 / <folder>-<pid>），不必刪除重建。
    session = setSessionName(store.db, identity.session_id, identity.name, true) || session;
  }
  if (workspaceRegistry && session?.workspace_type) {
    // Fire-and-forget title sync
    workspaceRegistry.syncTitle(session, { status: session.status, unread: session.unread_count }).catch(() => {});
  }
  return { ...session, adopted_from: adoptedFrom };
}

export function whoAgents(store, { room, includeAll = false } = {}) {
  return listSessions(store.db, { room, includeAll });
}

export function unregisterAgent(store, sessionId) {
  return unregisterSession(store.db, sessionId);
}

/**
 * Drop the current registration (if any) and register fresh, so the alias is
 * rebuilt from the current identity instead of being preserved by upsert.
 */
export function resetAgent(store, identity, opts = {}) {
  const reset = deleteSession(store.db, identity.session_id);
  return { ...registerAgent(store, identity, opts), reset };
}

export async function dispatchMessage(
  store,
  registry,
  senderIdentity,
  {
    to,
    text,
    expectsReply = false,
    askId = null,
    replyToId = null,
    allowBroadcastReplyId = null,
    hopCount: explicitHopCount = null,
    room,
    crossRoom = false,
    allowIfcOverride = false,
    maxHops = 5,
    attachments = [],
    ifIdle = false,
    deliveryMode = "auto",
    fromFile = false,
    queuedAtRelay = null,
    relayedAt = null,
    atomicReplyToId = null,
    callbackRateLimit = null,
    messageId = null,
    createdAt = null,
  }
) {
  if (!to || !text) {
    throw new HailError("Both target (--to) and message text are required.", {
      code: "invalid_args",
      retryable: false,
    });
  }
  const normalizedMode = String(deliveryMode || "auto").toLowerCase();
  if (normalizedMode !== "auto" && normalizedMode !== "inline" && normalizedMode !== "pointer") {
    throw new HailError(`Invalid delivery mode: ${deliveryMode}. Expected auto, inline, or pointer.`, {
      code: "invalid_args",
      retryable: false,
    });
  }

  // 冪等去重（遠端中繼補收）：同一 message_id 已落盤就不重複寫入／喚醒。
  if (messageId) {
    const existing = getMessage(store.db, messageId);
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        message_id: existing.message_id,
        ask_id: existing.ask_id ?? null,
        to: existing.to_name,
        delivery: "duplicate",
        delivery_detail: "idempotent skip: message already stored",
        hop_count: existing.hop_count,
        max_hops: existing.max_hops,
        expects_reply: Boolean(existing.expects_reply),
        loop_guard_capped: false,
      };
    }
  }

  const existingSender = getSession(store.db, senderIdentity.session_id);
  const senderRoom = existingSender ? existingSender.room : (room || senderIdentity.room || "global");
  const sender = upsertSession(store.db, {
    ...senderIdentity,
    room: senderRoom,
    status: senderIdentity.status || "idle",
  });

  // Remote machine/target routing (borrowed from herdr-core `machine/t7`)
  // - 已知 relay 型態 machine：不撥號，訊息寫入本地佇列（queued_at_relay），等對方
  //   `hail connect --subscribe <machine>` 取走（Transport Adapter 抽象）。
  // - 其他已設定 machine：透過 Transport Adapter Registry 撥號（ssh / via）。
  // - 未設定的 machine：落回本地 DB 佇列，供 NAT 訂閱 peer 拉取（現行行為）。
  const remoteTarget = parseRemoteTarget(to);
  const remoteMachine = remoteTarget ? getMachine(remoteTarget.machine, store.homeDir) : null;
  if (remoteTarget && remoteMachine) {
    const requestedRemoteRoom = room || sender.room || "global";
    const remoteRoomRes = evaluateRoomPolicy({
      sender,
      requestedRoom: room,
      crossRoom,
      isBroadcast: false,
    });
    if (!remoteRoomRes.allowed) {
      return filteredPolicy(remoteRoomRes.reason, remoteRoomRes.detail);
    }
    const remoteDelRes = evaluateDelegationPolicy({
      sender,
      effectiveRoom: requestedRemoteRoom,
      requestedMaxHops: maxHops,
    });
    if (!remoteDelRes.allowed) {
      return filteredPolicy(remoteDelRes.reason, remoteDelRes.detail);
    }
    const remoteIfcRes = evaluateIfcFlow({
      db: store.db,
      sender,
      effectiveRoom: requestedRemoteRoom,
      isBroadcast: false,
      allowIfcOverride,
    });
    if (!remoteIfcRes.allowed) {
      return filteredPolicy(remoteIfcRes.reason, remoteIfcRes.detail, { missing_labels: remoteIfcRes.missing_labels });
    }

    const hopInfo = resolveHopGuard(store, {
      replyToId,
      askId,
      explicitHopCount,
      maxHops: remoteDelRes.maxHops,
      expectsReply,
    });

    if (isRelayMachine(remoteMachine)) {
      const message_id = crypto.randomUUID();
      const finalAskId = askId || (hopInfo.expectsReply ? `ask-${message_id.slice(0, 8)}` : null);
      const envelopeMode = resolveEnvelopeMode({
        deliveryMode: normalizedMode,
        text,
        room: requestedRemoteRoom,
        fromFile,
        isBroadcast: false,
        attachments,
      });
      const now = Date.now();
      let msg;
      store.db.exec("BEGIN IMMEDIATE");
      try {
        msg = insertMessage(store.db, {
          message_id,
          ask_id: finalAskId,
          reply_to_id: replyToId || null,
          from_session: sender.session_id,
          from_name: sender.name,
          to_session: to,
          to_name: to,
          room: requestedRemoteRoom,
          sensitivity_labels: remoteIfcRes.outboundLabels,
          text,
          attachments,
          expects_reply: hopInfo.expectsReply,
          hop_count: hopInfo.hopCount,
          max_hops: hopInfo.maxHops,
          delivery_status: "queued_at_relay",
          envelope_mode: envelopeMode,
          queued_at_relay: now,
        });
        store.db.exec("COMMIT");
      } catch (error) {
        store.db.exec("ROLLBACK");
        throw error;
      }
      return {
        ok: true,
        message_id: msg.message_id,
        ask_id: finalAskId,
        to: msg.to_name,
        envelope_mode: msg.envelope_mode,
        delivery: "queued_at_relay",
        delivery_detail: `queued for relay peer ${remoteMachine.name} (delivered when the peer connects with --subscribe)`,
        queued_at_relay: now,
        remote: remoteMachine.name,
        hop_count: hopInfo.hopCount,
        max_hops: hopInfo.maxHops,
        expects_reply: hopInfo.expectsReply,
        loop_guard_capped: hopInfo.loopGuardCapped,
      };
    }

    const localMachine = getLocalMachineName();
    const rpcRes = await transports.send(
      remoteMachine.name,
      {
        op: hopInfo.expectsReply ? "ask" : replyToId || askId || allowBroadcastReplyId ? "reply" : "send",
        from: senderIdentity.name,
        fromSession: senderIdentity.session_id,
        fromHarness: senderIdentity.harness,
        fromMachine: localMachine,
        to: remoteTarget.target,
        text,
        expectsReply: hopInfo.expectsReply,
        askId,
        replyToId,
        allowBroadcastReplyId,
        room: requestedRemoteRoom,
        hopCount: hopInfo.hopCount,
        maxHops: hopInfo.maxHops,
      },
      { explicitHome: store.homeDir, machine: remoteMachine }
    );
    if (!rpcRes.ok) {
      return {
        ok: false,
        to,
        delivery: rpcRes.status || "unreachable",
        delivery_detail: rpcRes.error || "remote transport failed",
        remote: remoteTarget.machine,
        transport: rpcRes.transport || null,
        hop_count: hopInfo.hopCount,
        max_hops: hopInfo.maxHops,
        expects_reply: hopInfo.expectsReply,
        loop_guard_capped: hopInfo.loopGuardCapped || Boolean(rpcRes.loop_guard_capped),
      };
    }
    return {
      ...rpcRes.result,
      to,
      remote: remoteTarget.machine,
      transport: rpcRes.transport || null,
      loop_guard_capped:
        hopInfo.loopGuardCapped || Boolean(rpcRes.loop_guard_capped) || Boolean(rpcRes.result?.loop_guard_capped),
    };
  }

  const broadcast = parseBroadcastTarget(to);
  if (broadcast) {
    if (expectsReply || askId || replyToId || allowBroadcastReplyId) {
      throw new HailError("Broadcast is one-way; ask/reply and broadcast overrides cannot be combined with @all.", {
        code: "invalid_args",
        retryable: false,
      });
    }
    if (getPendingBroadcastSuppressionsForRecipient(store.db, sender.session_id).length) return filteredBroadcast();
    const roomRes = evaluateRoomPolicy({ sender, requestedRoom: room, crossRoom, isBroadcast: true });
    if (!roomRes.allowed) return filteredPolicy(roomRes.reason, roomRes.detail);
    const delRes = evaluateDelegationPolicy({
      sender,
      effectiveRoom: roomRes.effectiveRoom,
      requestedMaxHops: maxHops,
    });
    if (!delRes.allowed) return filteredPolicy(delRes.reason, delRes.detail);
    const ifcRes = evaluateIfcFlow({
      db: store.db,
      sender,
      effectiveRoom: roomRes.effectiveRoom,
      isBroadcast: true,
      allowIfcOverride,
    });
    if (!ifcRes.allowed) return filteredPolicy(ifcRes.reason, ifcRes.detail, { missing_labels: ifcRes.missing_labels });

    const effectiveRoom = roomRes.effectiveRoom;
    const broadcastMode = resolveEnvelopeMode({
      deliveryMode: normalizedMode,
      text,
      room: effectiveRoom,
      fromFile,
      isBroadcast: true,
      attachments,
    });
    const recipients = listSessions(store.db, { room: effectiveRoom })
      .filter((candidate) => candidate.session_id !== sender.session_id)
      .filter((candidate) => !broadcast.prefix || candidate.name.normalize("NFKC").toLowerCase()
        .startsWith(broadcast.prefix.normalize("NFKC").toLowerCase()));
    const broadcastId = crypto.randomUUID();
    const messages = [];
    store.db.exec("BEGIN IMMEDIATE");
    try {
      for (const recipient of recipients) {
        const message = insertMessage(store.db, {
          message_id: crypto.randomUUID(), from_session: sender.session_id, from_name: sender.name,
          to_session: recipient.session_id, to_name: recipient.name, room: effectiveRoom,
          sensitivity_labels: ifcRes.outboundLabels, text, attachments,
          expects_reply: false, hop_count: 1, max_hops: delRes.maxHops,
          delivery_status: recipient.harness === "codex" && registry ? "dispatching" : "queued",
          envelope_mode: broadcastMode,
          broadcast_id: broadcastId, is_broadcast: true,
        });
        addBroadcastSuppression(store.db, {
          broadcastId, recipientSession: recipient.session_id,
          senderSession: sender.session_id, messageId: message.message_id,
        });
        messages.push({ ...message, targetSession: recipient });
      }
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
    const results = [];
    for (const message of messages) {
      try {
        results.push(await deliverStoredMessage(store, registry, message, message.targetSession, { ifIdle }));
      } catch (error) {
        updateDeliveryStatus(store.db, message.message_id, "failed", { receiptDetail: error.message });
        results.push({ message_id: message.message_id, to: message.to_name, delivery: "failed", delivery_detail: error.message });
      }
    }
    return {
      ok: true, to, broadcast_id: broadcastId, envelope_mode: broadcastMode, total: results.length,
      sent: results.filter((r) => ["woken", "sent", "accepted_by_transport"].includes(r.delivery)).length,
      accepted: results.filter((r) => r.delivery === "accepted_by_transport").length,
      queued: results.filter((r) => r.delivery === "queued").length,
      failed: results.filter((r) => r.delivery === "failed").length,
      recipients: results,
    };
  }

  const targetSession = getSession(store.db, to);
  let effectiveReplyToId = replyToId;
  let consumeOverride = null;
  if (allowBroadcastReplyId) {
    const suppression = store.db.prepare("SELECT * FROM broadcast_suppressions WHERE broadcast_id = ? AND recipient_session = ? AND reply_used_at IS NULL")
      .get(allowBroadcastReplyId, sender.session_id);
    if (!suppression || !targetSession || targetSession.session_id !== suppression.sender_session ||
        (askId && askId !== allowBroadcastReplyId) ||
        (replyToId && replyToId !== suppression.message_id)) return filteredBroadcast();
    effectiveReplyToId = suppression.message_id;
    consumeOverride = suppression;
  } else {
    const parent = (replyToId || askId) ? getMessage(store.db, replyToId || askId) : null;
    if (parent?.is_broadcast) return filteredBroadcast();
    if (targetSession && getBroadcastSuppression(store.db, sender.session_id, targetSession.session_id) && !parent) {
      return filteredBroadcast();
    }
  }

  const roomRes = evaluateRoomPolicy({ sender, targetSession, requestedRoom: room, crossRoom, isBroadcast: false });
  if (!roomRes.allowed) return filteredPolicy(roomRes.reason, roomRes.detail);
  const delRes = evaluateDelegationPolicy({
    sender,
    effectiveRoom: roomRes.effectiveRoom,
    targetRoom: targetSession?.room,
    requestedMaxHops: maxHops,
  });
  if (!delRes.allowed) return filteredPolicy(delRes.reason, delRes.detail);
  const ifcRes = evaluateIfcFlow({
    db: store.db,
    sender,
    targetSession,
    effectiveRoom: roomRes.effectiveRoom,
    isBroadcast: false,
    allowIfcOverride,
  });
  if (!ifcRes.allowed) return filteredPolicy(ifcRes.reason, ifcRes.detail, { missing_labels: ifcRes.missing_labels });

  const hop = resolveHopGuard(store, {
    replyToId: effectiveReplyToId,
    askId,
    explicitHopCount,
    maxHops: delRes.maxHops,
    expectsReply,
    markParent: !atomicReplyToId,
  });
  const hopCount = hop.hopCount;
  let effectiveMaxHops = hop.maxHops;
  let effectiveExpectsReply = hop.expectsReply;
  let loopGuardCapped = hop.loopGuardCapped;
  if (sender?.delegation?.max_hops > 0 && effectiveMaxHops > delRes.maxHops) {
    const capped = applyLoopGuard({ hopCount, maxHops: delRes.maxHops, expectsReply: effectiveExpectsReply });
    effectiveMaxHops = capped.maxHops;
    effectiveExpectsReply = capped.expectsReply;
    loopGuardCapped = loopGuardCapped || capped.loop_guard_capped;
  }

  const effectiveRoom = roomRes.effectiveRoom;
  const message_id = messageId || crypto.randomUUID();
  const finalAskId = askId || (effectiveExpectsReply ? `ask-${message_id.slice(0, 8)}` : null);

  let msg;
  store.db.exec("BEGIN IMMEDIATE");
  try {
    if (atomicReplyToId) {
      // Callback duplicate claim and reply insert share one SQLite transaction. Multiple
      // Gateway/callback processes therefore cannot both accept the same parent ask.
      const claimed = store.db.prepare(`
        UPDATE messages
        SET replied_at = ?, delivery_status = 'replied'
        WHERE message_id = ? AND replied_at IS NULL AND expects_reply = 1
      `).run(callbackRateLimit?.now ?? Date.now(), atomicReplyToId);
      if (claimed.changes !== 1) {
        throw new HailError(`Ask ${atomicReplyToId} has already received a callback reply.`, {
          code: "ask_already_replied",
          retryable: false,
        });
      }
      if (callbackRateLimit) {
        const slot = consumeWebhookCallbackSlotInTransaction(
          store.db,
          callbackRateLimit.targetSession,
          callbackRateLimit
        );
        if (!slot.allowed) {
          throw new HailError(
            `webhook callback wake rate limit reached; retry after ${Math.max(1, Math.ceil(slot.retryAfterMs / 1000))}s.`,
            { code: "wake_rate_limited", retryable: false, details: { retry_after_ms: slot.retryAfterMs } }
          );
        }
      }
    }
    if (consumeOverride && !consumeBroadcastSuppression(
      store.db, consumeOverride.broadcast_id, sender.session_id, consumeOverride.sender_session
    )) {
      store.db.exec("ROLLBACK");
      return filteredBroadcast();
    }
    const envelopeMode = resolveEnvelopeMode({
      deliveryMode: normalizedMode,
      text,
      room: effectiveRoom,
      fromFile,
      isBroadcast: false,
      attachments,
    });
    msg = insertMessage(store.db, {
    message_id,
    ask_id: finalAskId,
    reply_to_id: effectiveReplyToId || null,
    from_session: sender.session_id,
    from_name: sender.name,
    to_session: targetSession ? targetSession.session_id : to,
    to_name: targetSession ? targetSession.name : to,
    room: effectiveRoom,
    sensitivity_labels: ifcRes.outboundLabels,
    text,
    attachments,
    expects_reply: effectiveExpectsReply,
    hop_count: hopCount,
    max_hops: effectiveMaxHops,
    delivery_status: targetSession?.harness === "codex" && registry ? "dispatching" : "sent",
    envelope_mode: envelopeMode,
    queued_at_relay: queuedAtRelay,
    relayed_at: relayedAt,
    ...(createdAt !== null && createdAt !== undefined ? { created_at: createdAt } : {}),
    });
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }

  const deliveryResult = await deliverStoredMessage(store, registry, msg, targetSession, { ifIdle });

  return {
    // 傳輸層明確失敗（例如 webhook HTTP 非 2xx／網路錯誤）不得回報成功。
    ok: deliveryResult.delivery !== "failed",
    message_id: msg.message_id,
    ask_id: finalAskId,
    to: msg.to_name,
    envelope_mode: msg.envelope_mode,
    delivery: deliveryResult.delivery,
    delivery_detail: deliveryResult.delivery_detail,
    delivery_strategy: deliveryResult.delivery_strategy,
    accepted_at: deliveryResult.accepted_at ?? null,
    hop_count: hopCount,
    max_hops: effectiveMaxHops,
    expects_reply: effectiveExpectsReply,
    loop_guard_capped: loopGuardCapped,
  };
}

function parseBroadcastTarget(target) {
  if (typeof target !== "string" || !target.startsWith("@all")) return null;
  if (target !== "@all" && !target.startsWith("@all ")) return null;
  return { prefix: target.slice(4).trim() };
}

function filteredBroadcast() {
  return { ok: false, filtered: true, reason: "broadcast_ping_pong_blocked", delivery: "filtered" };
}

export function resolveDeliveryStrategy(targetSession, capabilities = [], { ifIdle = false } = {}) {
  const status = String(targetSession?.status || "idle").toLowerCase();
  const caps = new Set(Array.isArray(capabilities) ? capabilities : []);

  if (status === "offline") {
    return {
      action: "queue",
      strategy: "offline-queue",
      allowWorkspaceFallback: false,
      reason: "queued: target is offline",
    };
  }

  if (status !== "idle") {
    if (ifIdle) {
      return {
        action: "queue",
        strategy: "defer-if-idle",
        allowWorkspaceFallback: false,
        reason: `deferred: target is ${status}`,
      };
    }
    if (caps.has("http-webhook")) {
      return {
        action: "deliver",
        strategy: "http-webhook",
        allowWorkspaceFallback: false,
        reason: "webhook push while busy",
      };
    }
    if (caps.has("steer") && status !== "awaiting_human") {
      return {
        action: "deliver",
        strategy: "steer",
        allowWorkspaceFallback: false,
        reason: "steer active turn",
      };
    }
    if (caps.has("queue-while-busy")) {
      return {
        action: "deliver",
        strategy: "queue-while-busy",
        allowWorkspaceFallback: false,
        reason: "transport queue while busy",
      };
    }
    if (caps.has("hook-drain")) {
      return {
        action: "queue",
        strategy: "hook-drain",
        allowWorkspaceFallback: false,
        reason: `queued while target is ${status} (awaiting hook-drain)`,
      };
    }
    return {
      action: "queue",
      strategy: "watch-only",
      allowWorkspaceFallback: false,
      reason: `queued while target is ${status}`,
    };
  }

  if (caps.has("http-webhook")) {
    return {
      action: "deliver",
      strategy: "http-webhook",
      allowWorkspaceFallback: false,
      reason: "webhook push",
    };
  }
  if (caps.has("agentapi-push")) {
    return {
      action: "deliver",
      strategy: "agentapi-push",
      allowWorkspaceFallback: true,
      reason: "agentapi push",
    };
  }
  if (caps.has("steer")) {
    return {
      action: "deliver",
      strategy: "steer",
      allowWorkspaceFallback: true,
      reason: "steer idle turn",
    };
  }
  if (caps.has("idle-wake")) {
    return {
      action: "deliver",
      strategy: "idle-wake",
      allowWorkspaceFallback: true,
      reason: "harness idle wake",
    };
  }
  if (caps.has("hook-drain")) {
    return {
      action: "deliver",
      strategy: "hook-drain",
      allowWorkspaceFallback: true,
      reason: "hook-drain with workspace fallback",
    };
  }
  return {
    action: "deliver",
    strategy: "watch-only",
    allowWorkspaceFallback: true,
    reason: "watch-only with workspace fallback",
  };
}

function filteredPolicy(reason, detail = "", extra = {}) {
  return { ok: false, filtered: true, reason, detail, delivery: "filtered", ...extra };
}

async function deliverStoredMessage(store, registry, msg, targetSession, { ifIdle = false } = {}) {
  let delivery = "queued";
  let deliveryDetail = "target offline or pull-only";
  let deliveryStrategy = "target-missing";
  let acceptedAt = null;
  if (!targetSession) {
    updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
    return {
      message_id: msg.message_id,
      to: msg.to_name,
      delivery,
      delivery_detail: deliveryDetail,
      delivery_strategy: deliveryStrategy,
      accepted_at: null,
    };
  }
  const unread = countUnread(store.db, { sessionId: targetSession.session_id, name: targetSession.name });
  setSessionUnreadCount(store.db, targetSession.session_id, unread);
  const workspaceRegistry = registry?._workspaceRegistry;
  if (workspaceRegistry && targetSession.workspace_type) {
    await workspaceRegistry.setBadge(targetSession, unread, { status: targetSession.status });
  }
  const targetCapabilities = registry?.get?.(targetSession.harness)?.capabilities || targetSession.capabilities || [];
  const strategyInfo = resolveDeliveryStrategy(targetSession, targetCapabilities, { ifIdle });
  deliveryStrategy = strategyInfo.strategy;
  if (strategyInfo.action === "queue") {
    deliveryDetail = strategyInfo.reason;
    updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
  } else if (registry) {
    const mode = msg.envelope_mode || "inline";
    const envelope = formatEnvelope(msg, { mode });
    const deliverOpts = store?.homeDir
      ? { homeDir: store.homeDir, hostHintDir: path.join(store.homeDir, "hosts"), envelopeMode: mode }
      : { envelopeMode: mode };
    let res;
    try {
      res = await registry.deliver(targetSession, envelope, msg, deliverOpts);
      if (
        strategyInfo.allowWorkspaceFallback &&
        !res.consumeInbox &&
        res.status !== "woken" &&
        res.status !== "accepted_by_transport" &&
        workspaceRegistry &&
        targetSession.workspace_type
      ) {
        const wsRes = await workspaceRegistry.hostWake(targetSession, envelope, { ifIdle });
        if (wsRes.status === "woken") res = wsRes;
      }
    } catch (error) {
      // Release the hook-drain claim if the primary delivery path throws.
      updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: error?.message || "delivery threw" });
      throw error;
    }
    delivery = res.status || "queued";
    deliveryDetail = res.detail || "";
    const transportAccepted = Boolean(res.consumeInbox) || delivery === "accepted_by_transport" || delivery === "woken";
    if (mode === "pointer") {
      if (transportAccepted) {
        acceptedAt = Date.now();
        delivery = "accepted_by_transport";
        updateDeliveryStatus(store.db, msg.message_id, "accepted_by_transport", {
          receiptDetail: deliveryDetail,
          acceptedAt,
        });
      } else if (delivery === "failed") {
        updateDeliveryStatus(store.db, msg.message_id, "failed", { receiptDetail: deliveryDetail });
      } else {
        updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
      }
    } else if (delivery === "failed") {
      // HTTP 失敗不偽標 accepted_by_transport；receipt_detail 保留錯誤與重試資訊。
      updateDeliveryStatus(store.db, msg.message_id, "failed", { receiptDetail: deliveryDetail });
    } else if (delivery === "accepted_by_transport") {
      // 外部 Webhook Bot 等只認傳輸層收件的目標：inline 模式也停在 accepted_by_transport。
      acceptedAt = Date.now();
      updateDeliveryStatus(store.db, msg.message_id, "accepted_by_transport", {
        receiptDetail: deliveryDetail,
        acceptedAt,
      });
    } else if (res.consumeInbox) {
      acceptedAt = Date.now();
      updateDeliveryStatus(store.db, msg.message_id, msg.delivery_status || "sent", {
        receiptDetail: deliveryDetail,
        acceptedAt,
      });
      markMessageRead(store.db, msg.message_id);
      const remainingUnread = countUnread(store.db, { sessionId: targetSession.session_id, name: targetSession.name });
      setSessionUnreadCount(store.db, targetSession.session_id, remainingUnread);
      if (workspaceRegistry && targetSession.workspace_type) {
        await workspaceRegistry.setBadge(targetSession, remainingUnread, { status: targetSession.status });
      }
    } else if (delivery === "woken") {
      acceptedAt = Date.now();
      updateDeliveryStatus(store.db, msg.message_id, "woken", {
        receiptDetail: deliveryDetail,
        acceptedAt,
      });
    } else {
      updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
    }
  }
  return {
    message_id: msg.message_id,
    to: msg.to_name,
    delivery,
    delivery_detail: deliveryDetail,
    delivery_strategy: deliveryStrategy,
    accepted_at: acceptedAt,
  };
}

export async function readMessageById(
  store,
  identity,
  idOrPrefix,
  { peek = false, workspaceRegistry } = {}
) {
  const callerSessionId = identity?.session_id || "";
  const callerSession = callerSessionId ? getSession(store.db, callerSessionId) : null;
  assertCanRead(callerSession, "read");

  const msg = resolveMessageByPrefix(store.db, idOrPrefix);
  const callerName = identity?.name || "";
  const isRecipient =
    (msg.to_session && callerSessionId && msg.to_session === callerSessionId) ||
    (msg.to_session === msg.to_name && msg.to_name && callerName && msg.to_name.normalize("NFKC").toLowerCase() === callerName.normalize("NFKC").toLowerCase());

  if (!isRecipient) {
    throw new HailError(
      `Caller ${callerName || callerSessionId || "unknown"} is not the recipient of message ${msg.message_id}.`,
      {
        code: "forbidden_read",
        retryable: false,
        details: { message_id: msg.message_id, to_session: msg.to_session, to_name: msg.to_name },
      }
    );
  }

  let markedRead = false;
  if (!peek) {
    markedRead = markMessageRead(store.db, msg.message_id, { asAgentFetch: true });
    if (callerSession) {
      const taint = normalizeLabels([
        ...(msg.sensitivity_labels || []),
        ...getEffectiveRoomLabels(store.db, msg.room),
      ]);
      if (taint.length > 0) {
        addSessionTaintLabels(store.db, callerSession.session_id, taint);
      }
    }
    const targetSession = getSession(store.db, msg.to_session || msg.to_name);
    if (workspaceRegistry && targetSession?.workspace_type) {
      await workspaceRegistry.setBadge(targetSession, targetSession.unread_count, { status: targetSession.status });
    }
  }

  const fresh = getMessage(store.db, msg.message_id) || msg;
  return { ...fresh, marked_read: markedRead, peek: Boolean(peek) };
}

export function inspectReceipt(store, idOrPrefix) {
  return getReceiptById(store.db, idOrPrefix);
}

export function drainInbox(store, identity, { markRead = false, room, crossRoom = false, skipQueuedPointers = false } = {}) {
  const session = getSession(store.db, identity.session_id);
  assertCanRead(session, "drain");
  const effectiveRoom = crossRoom ? undefined : room || session?.room || identity.room || "global";
  const messages = getUnreadMessages(store.db, {
    sessionId: identity.session_id,
    name: session?.session_id === identity.session_id ? session.name : identity.name,
    markRead, skipQueuedPointers,
    room: effectiveRoom,
    crossRoom,
  });
  if (session && messages.length > 0) {
    const taint = normalizeLabels(
      messages.flatMap((m) => [...(m.sensitivity_labels || []), ...getEffectiveRoomLabels(store.db, m.room)])
    );
    if (taint.length > 0) {
      addSessionTaintLabels(store.db, session.session_id, taint);
    }
  }
  return messages;
}

export async function watchInbox(
  store,
  identity,
  { once = true, intervalMs = 250, timeoutMs = 0, signal } = {}
) {
  const start = Date.now();
  const existing = getSession(store.db, identity.session_id);
  assertCanRead(existing, "watch");
  // Preserve active status/tool/last_activity_at across periodic watcher heartbeats
  const session = upsertSession(store.db, { ...identity, status: "idle", preserve_status: true });

  while (!signal?.aborted) {
    const msgs = drainInbox(store, session, { markRead: true });
    if (msgs.length > 0) {
      return msgs;
    }
    if (timeoutMs > 0 && Date.now() - start >= timeoutMs) {
      return [];
    }
    await new Promise((r) => setTimeout(r, intervalMs));
    if (!once && signal?.aborted) break;
  }
  return [];
}

export function getTail(store, { limit = 20, room, callerSession = null } = {}) {
  if (callerSession) assertCanRead(callerSession, "tail");
  const rows = tailMessages(store.db, { limit, room });
  if (callerSession && rows.length > 0) {
    const taint = normalizeLabels(
      rows.flatMap((message) => [
        ...(message.sensitivity_labels || []),
        ...getEffectiveRoomLabels(store.db, message.room),
      ])
    );
    if (taint.length > 0) addSessionTaintLabels(store.db, callerSession.session_id, taint);
  }
  return rows;
}

export function recordSessionActivity(store, sessionId, opts = {}) {
  return updateSessionActivity(store.db, sessionId, opts);
}

export function setAgentStatus(store, sessionId, status, detail = "", opts = {}) {
  return updateSessionStatus(store.db, sessionId, status, detail, opts);
}
