import crypto from "node:crypto";
import path from "node:path";
import { HailError } from "./errors.mjs";
import { getLocalMachineName, getMachine, parseRemoteTarget } from "./remote/machines.mjs";
import { callRemoteConnect } from "./remote/connect.mjs";
import {
  addBroadcastSuppression,
  consumeBroadcastSuppression,
  countUnread,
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
  { room = "global", status = "idle", detail = "", workspaceRegistry, resetName = false } = {}
) {
  const adoptedFrom = adoptLegacySession(store, identity);
  let session = upsertSession(store.db, {
    ...identity,
    room,
    status,
    detail,
  });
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
    room = "global",
    maxHops = 5,
    attachments = [],
    ifIdle = false,
    deliveryMode = "auto",
    fromFile = false,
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

  // Remote machine/target routing (borrowed from herdr-core `machine/t7`)
  // Only dial out when the machine is configured locally; otherwise queue in local DB
  // so NAT-subscribed `connect --subscribe <machine>` peers can pull/relay it.
  const remoteTarget = parseRemoteTarget(to);
  if (remoteTarget && getMachine(remoteTarget.machine, store.homeDir)) {
    const localMachine = getLocalMachineName();
    const rpcRes = await callRemoteConnect(
      remoteTarget.machine,
      {
        op: expectsReply ? "ask" : replyToId || askId || allowBroadcastReplyId ? "reply" : "send",
        from: senderIdentity.name,
        fromSession: senderIdentity.session_id,
        fromHarness: senderIdentity.harness,
        fromMachine: localMachine,
        to: remoteTarget.target,
        text,
        expectsReply,
        askId,
        replyToId,
        allowBroadcastReplyId,
        room,
        maxHops,
      },
      { explicitHome: store.homeDir }
    );
    if (!rpcRes.ok) {
      return {
        ok: false,
        to,
        delivery: rpcRes.status || "unreachable",
        delivery_detail: rpcRes.error || "remote transport failed",
      };
    }
    return {
      ...rpcRes.result,
      to,
      remote: remoteTarget.machine,
    };
  }

  // Ensure sender presence is registered
  const sender = upsertSession(store.db, { ...senderIdentity, room, status: senderIdentity.status || "idle" });

  const broadcast = parseBroadcastTarget(to);
  if (broadcast) {
    if (expectsReply || askId || replyToId || allowBroadcastReplyId) {
      throw new HailError("Broadcast is one-way; ask/reply and broadcast overrides cannot be combined with @all.", {
        code: "invalid_args",
        retryable: false,
      });
    }
    if (getPendingBroadcastSuppressionsForRecipient(store.db, sender.session_id).length) return filteredBroadcast();
    const broadcastMode = resolveEnvelopeMode({
      deliveryMode: normalizedMode,
      text,
      room,
      fromFile,
      isBroadcast: true,
      attachments,
    });
    const recipients = listSessions(store.db, { room })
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
          to_session: recipient.session_id, to_name: recipient.name, room, text, attachments,
          expects_reply: false, hop_count: 1, max_hops: maxHops,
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
  let hopCount = explicitHopCount ?? 1;
  let effectiveMaxHops = maxHops;
  let effectiveExpectsReply = Boolean(expectsReply);
  let loopGuardCapped = false;

  if (effectiveReplyToId || askId) {
    const parent = getMessage(store.db, effectiveReplyToId || askId);
    if (parent) {
      hopCount = explicitHopCount ?? (parent.hop_count || 1) + 1;
      effectiveMaxHops = parent.max_hops || maxHops;
      markMessageReplied(store.db, parent.ask_id || parent.message_id);
    }
  }
  if (hopCount >= effectiveMaxHops && effectiveExpectsReply) {
    effectiveExpectsReply = false;
    loopGuardCapped = true;
  }

  const message_id = crypto.randomUUID();
  const finalAskId = askId || (effectiveExpectsReply ? `ask-${message_id.slice(0, 8)}` : null);

  let msg;
  store.db.exec("BEGIN IMMEDIATE");
  try {
    if (consumeOverride && !consumeBroadcastSuppression(
      store.db, consumeOverride.broadcast_id, sender.session_id, consumeOverride.sender_session
    )) {
      store.db.exec("ROLLBACK");
      return filteredBroadcast();
    }
    const envelopeMode = resolveEnvelopeMode({
      deliveryMode: normalizedMode,
      text,
      room,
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
    room,
    text,
    attachments,
    expects_reply: effectiveExpectsReply,
    hop_count: hopCount,
    max_hops: effectiveMaxHops,
    delivery_status: targetSession?.harness === "codex" && registry ? "dispatching" : "sent",
    envelope_mode: envelopeMode,
    });
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }

  const deliveryResult = await deliverStoredMessage(store, registry, msg, targetSession, { ifIdle });

  return {
    ok: true,
    message_id: msg.message_id,
    ask_id: finalAskId,
    to: msg.to_name,
    envelope_mode: msg.envelope_mode,
    delivery: deliveryResult.delivery,
    delivery_detail: deliveryResult.delivery_detail,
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

async function deliverStoredMessage(store, registry, msg, targetSession, { ifIdle = false } = {}) {
  let delivery = "queued";
  let deliveryDetail = "target offline or pull-only";
  let acceptedAt = null;
  if (!targetSession) {
    updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
    return { message_id: msg.message_id, to: msg.to_name, delivery, delivery_detail: deliveryDetail, accepted_at: null };
  }
  const unread = countUnread(store.db, { sessionId: targetSession.session_id, name: targetSession.name });
  setSessionUnreadCount(store.db, targetSession.session_id, unread);
  const workspaceRegistry = registry?._workspaceRegistry;
  if (workspaceRegistry && targetSession.workspace_type) {
    await workspaceRegistry.setBadge(targetSession, unread, { status: targetSession.status });
  }
  const targetCapabilities = registry?.get?.(targetSession.harness)?.capabilities || targetSession.capabilities || [];
  const canQueueWhileBusy = targetCapabilities.includes("queue-while-busy");
  if (targetSession.status !== "idle" && (ifIdle || !canQueueWhileBusy)) {
    deliveryDetail = ifIdle
      ? "deferred: target is " + targetSession.status
      : "queued while target is " + targetSession.status;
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
      if (!res.consumeInbox && res.status !== "woken" && res.status !== "accepted_by_transport" && workspaceRegistry && targetSession.workspace_type) {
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
      } else {
        updateDeliveryStatus(store.db, msg.message_id, "queued", { receiptDetail: deliveryDetail });
      }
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
  return { message_id: msg.message_id, to: msg.to_name, delivery, delivery_detail: deliveryDetail, accepted_at: acceptedAt };
}

export async function readMessageById(
  store,
  identity,
  idOrPrefix,
  { peek = false, workspaceRegistry } = {}
) {
  const msg = resolveMessageByPrefix(store.db, idOrPrefix);
  const callerSessionId = identity?.session_id || "";
  const callerName = identity?.name || "";
  const isRecipient =
    (msg.to_session && callerSessionId && msg.to_session === callerSessionId) ||
    (msg.to_name && callerName && msg.to_name.normalize("NFKC").toLowerCase() === callerName.normalize("NFKC").toLowerCase());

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

export function drainInbox(store, identity, { markRead = false } = {}) {
  const session = identity.name_is_default ? getSession(store.db, identity.session_id) : null;
  return getUnreadMessages(store.db, {
    sessionId: identity.session_id,
    name: session?.session_id === identity.session_id ? session.name : identity.name,
    markRead,
  });
}

export async function watchInbox(
  store,
  identity,
  { once = true, intervalMs = 250, timeoutMs = 0, signal } = {}
) {
  const start = Date.now();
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

export function getTail(store, { limit = 20, room } = {}) {
  return tailMessages(store.db, { limit, room });
}

export function recordSessionActivity(store, sessionId, opts = {}) {
  return updateSessionActivity(store.db, sessionId, opts);
}

export function setAgentStatus(store, sessionId, status, detail = "", opts = {}) {
  return updateSessionStatus(store.db, sessionId, status, detail, opts);
}
