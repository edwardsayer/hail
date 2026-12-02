import crypto from "node:crypto";
import { getLocalMachineName, getMachine, parseRemoteTarget } from "./remote/machines.mjs";
import { callRemoteConnect } from "./remote/connect.mjs";
import {
  countUnread,
  getMessage,
  getSession,
  getUnreadMessages,
  insertMessage,
  listSessions,
  markMessageReplied,
  setSessionUnreadCount,
  tailMessages,
  unregisterSession,
  updateDeliveryStatus,
  updateSessionStatus,
  upsertSession,
} from "./store.mjs";

export function formatEnvelope(msg) {
  const askAttr = msg.ask_id ? ` ask="${msg.ask_id}"` : "";
  const replyHint = msg.expects_reply
    ? ` reply="hail reply --ask ${msg.ask_id || msg.message_id} <answer>"`
    : "";
  const header = `<hail from="${msg.from_name}" id="${msg.message_id}"${askAttr} expects_reply="${Boolean(
    msg.expects_reply
  )}" hop="${msg.hop_count}/${msg.max_hops}"${replyHint}>`;
  const attachments =
    Array.isArray(msg.attachments) && msg.attachments.length > 0
      ? `\n[attachments: ${JSON.stringify(msg.attachments)}]`
      : "";
  return `${header}\n${msg.text}${attachments}\n</hail>`;
}

export function registerAgent(store, identity, { room = "global", status = "idle", detail = "", workspaceRegistry } = {}) {
  const session = upsertSession(store.db, {
    ...identity,
    room,
    status,
    detail,
  });
  if (workspaceRegistry && session?.workspace_type) {
    // Fire-and-forget title sync
    workspaceRegistry.syncTitle(session, { status: session.status, unread: session.unread_count }).catch(() => {});
  }
  return session;
}

export function whoAgents(store, { room, includeAll = false } = {}) {
  return listSessions(store.db, { room, includeAll });
}

export function unregisterAgent(store, sessionId) {
  return unregisterSession(store.db, sessionId);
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
    hopCount: explicitHopCount = null,
    room = "global",
    maxHops = 5,
    attachments = [],
    ifIdle = false,
  }
) {
  if (!to || !text) {
    throw new Error("Both target (--to) and message text are required.");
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
        op: expectsReply ? "ask" : replyToId || askId ? "reply" : "send",
        from: senderIdentity.name,
        fromSession: senderIdentity.session_id,
        fromHarness: senderIdentity.harness,
        fromMachine: localMachine,
        to: remoteTarget.target,
        text,
        expectsReply,
        askId,
        replyToId,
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
  upsertSession(store.db, { ...senderIdentity, room, status: senderIdentity.status || "idle" });

  const targetSession = getSession(store.db, to);
  let hopCount = explicitHopCount ?? 1;
  let effectiveMaxHops = maxHops;
  let effectiveExpectsReply = Boolean(expectsReply);
  let loopGuardCapped = false;

  if (replyToId || askId) {
    const parent = getMessage(store.db, replyToId || askId);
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

  const msg = insertMessage(store.db, {
    message_id,
    ask_id: finalAskId,
    reply_to_id: replyToId || null,
    from_session: senderIdentity.session_id,
    from_name: senderIdentity.name,
    to_session: targetSession ? targetSession.session_id : to,
    to_name: targetSession ? targetSession.name : to,
    room,
    text,
    attachments,
    expects_reply: effectiveExpectsReply,
    hop_count: hopCount,
    max_hops: effectiveMaxHops,
    delivery_status: "sent",
  });

  // Smart Queuing & Adapter Delivery (Harness + Workspace fallback)
  let delivery = "queued";
  let deliveryDetail = "target offline or pull-only";

  if (targetSession) {
    const unread = countUnread(store.db, { sessionId: targetSession.session_id, name: targetSession.name });
    setSessionUnreadCount(store.db, targetSession.session_id, unread);
    const workspaceRegistry = registry?._workspaceRegistry;
    if (workspaceRegistry && targetSession.workspace_type) {
      await workspaceRegistry.setBadge(targetSession, unread, { status: targetSession.status });
    }

    if (targetSession.status !== "idle") {
      delivery = "queued";
      deliveryDetail = ifIdle
        ? `deferred: target is ${targetSession.status}`
        : `queued while target is ${targetSession.status}`;
      updateDeliveryStatus(store.db, msg.message_id, "queued");
    } else if (registry) {
      const envelope = formatEnvelope(msg);
      let res = await registry.deliver(targetSession, envelope, msg);
      if (res.status !== "woken" && workspaceRegistry && targetSession.workspace_type) {
        const wsRes = await workspaceRegistry.hostWake(targetSession, envelope, { ifIdle });
        if (wsRes.status === "woken") res = wsRes;
      }
      delivery = res.status || "queued";
      deliveryDetail = res.detail || "";
      updateDeliveryStatus(store.db, msg.message_id, delivery === "woken" ? "woken" : "queued");
    }
  } else {
    updateDeliveryStatus(store.db, msg.message_id, "queued");
  }

  return {
    ok: true,
    message_id: msg.message_id,
    ask_id: finalAskId,
    to: msg.to_name,
    delivery,
    delivery_detail: deliveryDetail,
    hop_count: hopCount,
    max_hops: effectiveMaxHops,
    expects_reply: effectiveExpectsReply,
    loop_guard_capped: loopGuardCapped,
  };
}

export function drainInbox(store, identity, { markRead = false } = {}) {
  return getUnreadMessages(store.db, {
    sessionId: identity.session_id,
    name: identity.name,
    markRead,
  });
}

export async function watchInbox(
  store,
  identity,
  { once = true, intervalMs = 250, timeoutMs = 0, signal } = {}
) {
  const start = Date.now();
  // Ensure session is marked idle while watching
  upsertSession(store.db, { ...identity, status: "idle" });

  while (!signal?.aborted) {
    const msgs = drainInbox(store, identity, { markRead: true });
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

export function setAgentStatus(store, sessionId, status, detail = "") {
  return updateSessionStatus(store.db, sessionId, status, detail);
}
