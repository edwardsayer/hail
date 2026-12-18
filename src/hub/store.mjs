import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyLoopGuard } from "../adapters/transport/loop-guard.mjs";

/**
 * Route 3A 雲端中繼郵局（Node VPS `hail-hub`）儲存層 — 純 Node.js 24 `node:sqlite`。
 *
 * 核心契約：
 *   - 單調遞增 `cursor`（`seq INTEGER PRIMARY KEY AUTOINCREMENT`，對外字串 `c<seq>`）
 *   - 全域唯一 `message_id`：重複 `message_id` 冪等回傳既有列（不新增 cursor）
 *   - TTL：每筆訊息 `expires_at = now + ttlMs`，`pruneHub()` 清除過期列／訂閱／任務
 *   - 回條狀態：`queued_at_relay` → `relayed`（被 poll／stream 拉出）→ `fetched`（room_fetch）
 *     → `room_acked`（room_ack）；時間戳欄位各自 COALESCE 保留第一次寫入
 *   - Loop Guard：`hop_count >= max_hops` 時強制 `expects_reply = false`
 *     （client 未帶 hop_count 時以 parent 訊息遞增）
 *   - MCP Tasks：`expects_reply` 的 ask 建 `task-<ask_id>`（pending）；回覆送達時自動 completed
 */

export const DEFAULT_HUB_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MEMBER_TTL_MS = 5 * 60 * 1000;

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function formatHubCursor(seq) {
  return `c${Math.max(0, Number(seq) || 0)}`;
}

/** 跳脫 SQL LIKE 萬用字元（!、%、_），供 target 前綴比對使用（配合 ESCAPE '!'）。 */
function likePrefixPattern(value) {
  return `${String(value).replace(/[!%_]/g, (m) => `!${m}`)}/%`;
}

export function parseHubCursor(cursor) {
  const m = /^c(\d+)$/i.exec(String(cursor ?? ""));
  if (m) return Number(m[1]);
  const n = Number(cursor);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function openHubStore(dbPath) {
  const resolved = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateHubSchema(db);
  return {
    db,
    dbPath: resolved,
    close() {
      try {
        db.close();
      } catch {
        // ignore close race
      }
    },
  };
}

function migrateHubSchema(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hub_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL UNIQUE,
        ask_id TEXT,
        reply_to_id TEXT,
        room TEXT NOT NULL DEFAULT 'global',
        from_name TEXT NOT NULL DEFAULT '',
        from_session TEXT NOT NULL DEFAULT '',
        from_machine TEXT NOT NULL DEFAULT '',
        to_name TEXT NOT NULL,
        text TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        expects_reply INTEGER NOT NULL DEFAULT 0,
        hop_count INTEGER NOT NULL DEFAULT 1,
        max_hops INTEGER NOT NULL DEFAULT 5,
        envelope_mode TEXT NOT NULL DEFAULT 'pointer',
        sensitivity_labels_json TEXT NOT NULL DEFAULT '[]',
        delivery_status TEXT NOT NULL DEFAULT 'queued_at_relay',
        queued_at_relay INTEGER NOT NULL,
        relayed_at INTEGER,
        fetched_at INTEGER,
        room_ack_at INTEGER,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        loop_guard_capped INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_hub_messages_to_seq ON hub_messages(to_name, seq);
      CREATE INDEX IF NOT EXISTS idx_hub_messages_expires ON hub_messages(expires_at);

      CREATE TABLE IF NOT EXISTS hub_subscriptions (
        subscription_id TEXT PRIMARY KEY,
        to_name TEXT NOT NULL DEFAULT '',
        cursor TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        expires_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS hub_tasks (
        task_id TEXT PRIMARY KEY,
        ask_id TEXT,
        message_id TEXT,
        to_name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        result_json TEXT NOT NULL DEFAULT 'null',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS hub_members (
        node TEXT PRIMARY KEY,
        machine TEXT NOT NULL DEFAULT '',
        hub TEXT NOT NULL DEFAULT '',
        sessions_json TEXT NOT NULL DEFAULT '[]',
        last_seen_at INTEGER NOT NULL
      );
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function hydrateHubMessage(row) {
  if (!row) return null;
  return {
    seq: Number(row.seq),
    cursor: formatHubCursor(row.seq),
    message_id: row.message_id,
    ask_id: row.ask_id ?? null,
    reply_to_id: row.reply_to_id ?? null,
    room: row.room || "global",
    from_name: row.from_name || "",
    from_session: row.from_session || "",
    from_machine: row.from_machine || "",
    to_name: row.to_name,
    text: row.text,
    attachments: safeJsonParse(row.attachments_json, []),
    expects_reply: Boolean(row.expects_reply),
    hop_count: row.hop_count ?? 1,
    max_hops: row.max_hops ?? 5,
    envelope_mode: row.envelope_mode || "pointer",
    sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
    delivery_status: row.delivery_status || "queued_at_relay",
    queued_at_relay: row.queued_at_relay ?? null,
    relayed_at: row.relayed_at ?? null,
    fetched_at: row.fetched_at ?? null,
    room_ack_at: row.room_ack_at ?? null,
    created_at: row.created_at ?? null,
    expires_at: row.expires_at ?? null,
    loop_guard_capped: Boolean(row.loop_guard_capped),
  };
}

function getHubRowBySeq(db, seq) {
  return db.prepare("SELECT * FROM hub_messages WHERE seq = ?").get(seq) || null;
}

function findHubRowByAnyRef(db, ref) {
  if (!ref) return null;
  const id = String(ref);
  const exact = db.prepare("SELECT * FROM hub_messages WHERE message_id = ?").get(id);
  if (exact) return exact;
  const byAsk = db.prepare("SELECT * FROM hub_messages WHERE ask_id = ? ORDER BY seq ASC LIMIT 1").get(id);
  if (byAsk) return byAsk;
  return null;
}

export function getHubMessage(db, idOrRef) {
  const row = findHubRowByAnyRef(db, idOrRef);
  if (row) return hydrateHubMessage(row);
  if (!idOrRef) return null;
  const prefix = `${String(idOrRef).replace(/[\\%_]/g, "\\$&")}%`;
  const matches = db
    .prepare("SELECT * FROM hub_messages WHERE message_id LIKE ? ESCAPE '\\' ORDER BY seq ASC LIMIT 2")
    .all(prefix);
  if (matches.length === 1) return hydrateHubMessage(matches[0]);
  return null;
}

export function insertHubMessage(db, msg = {}, { ttlMs = DEFAULT_HUB_TTL_MS, now = Date.now() } = {}) {
  if (!msg.to || typeof msg.to !== "string") throw new Error("hub message requires 'to'");
  const text = msg.text === undefined || msg.text === null ? "" : String(msg.text);
  const messageId = msg.message_id ? String(msg.message_id) : crypto.randomUUID();
  if (msg.message_id) {
    const existing = getHubMessage(db, messageId);
    if (existing && existing.message_id === messageId) return { ...existing, duplicate: true };
  }

  const replyRef = msg.reply_to_id || msg.ask_id || null;
  const parentRow = replyRef ? findHubRowByAnyRef(db, replyRef) : null;
  const parent = parentRow ? hydrateHubMessage(parentRow) : null;

  const explicitHop =
    msg.hop_count !== undefined && msg.hop_count !== null && Number.isFinite(Number(msg.hop_count))
      ? Number(msg.hop_count)
      : null;
  const explicitMax =
    msg.max_hops !== undefined && msg.max_hops !== null && Number.isFinite(Number(msg.max_hops))
      ? Number(msg.max_hops)
      : null;
  const hopCount = explicitHop ?? (parent ? (parent.hop_count || 1) + 1 : 1);
  const maxHops = explicitMax ?? (parent ? parent.max_hops || 5 : 5);
  const guard = applyLoopGuard({ hopCount, maxHops, expectsReply: Boolean(msg.expects_reply) });
  const askId = msg.ask_id ? String(msg.ask_id) : guard.expectsReply ? `ask-${messageId.slice(0, 8)}` : null;

  const fromRaw = msg.from_name ?? msg.from ?? "hub-client";
  const fromMachine = String(msg.from_machine ?? msg.fromMachine ?? "");
  const fromName =
    String(fromRaw).includes("/") || !fromMachine ? String(fromRaw || "hub") : `${fromMachine}/${fromRaw}`;

  const createdRaw = msg.created_at !== undefined && msg.created_at !== null ? Number(msg.created_at) : NaN;
  const createdAt = Number.isFinite(createdRaw) && createdRaw > 0 ? createdRaw : now;
  const expiresAt =
    msg.expires_at !== undefined && msg.expires_at !== null
      ? Number(msg.expires_at)
      : ttlMs > 0
        ? now + ttlMs
        : null;

  const sensitivityLabels = Array.isArray(msg.sensitivity_labels)
    ? msg.sensitivity_labels.filter(Boolean).map(String)
    : [];
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];

  db.exec("BEGIN IMMEDIATE");
  try {
    const info = db
      .prepare(
        `INSERT INTO hub_messages (
          message_id, ask_id, reply_to_id, room, from_name, from_session, from_machine, to_name,
          text, attachments_json, expects_reply, hop_count, max_hops, envelope_mode, sensitivity_labels_json,
          delivery_status, queued_at_relay, created_at, expires_at, loop_guard_capped
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued_at_relay', ?, ?, ?, ?)`
      )
      .run(
        messageId,
        askId,
        msg.reply_to_id ? String(msg.reply_to_id) : null,
        msg.room ? String(msg.room) : "global",
        fromName,
        msg.from_session ? String(msg.from_session) : "",
        fromMachine,
        msg.to,
        text,
        JSON.stringify(attachments),
        guard.expectsReply ? 1 : 0,
        guard.hopCount,
        guard.maxHops,
        msg.envelope_mode ? String(msg.envelope_mode) : "pointer",
        JSON.stringify(sensitivityLabels),
        now,
        createdAt,
        expiresAt,
        guard.loop_guard_capped ? 1 : 0
      );
    const seq = Number(info.lastInsertRowid);
    if (parent && parent.message_id !== messageId) {
      completeHubTaskForReply(db, parent, {
        message_id: messageId,
        from_name: fromName,
        text,
        hop_count: guard.hopCount,
        max_hops: guard.maxHops,
        received_at: now,
      });
    }
    if (guard.expectsReply && askId) {
      createHubTask(db, { ask_id: askId, message_id: messageId, to_name: msg.to, ttlMs, now });
    }
    db.exec("COMMIT");
    return { ...hydrateHubMessage(getHubRowBySeq(db, seq)) };
  } catch (error) {
    db.exec("ROLLBACK");
    // 併發重複 message_id：回傳既有列（冪等）
    const existing = getHubMessage(db, messageId);
    if (existing && existing.message_id === messageId) return { ...existing, duplicate: true };
    throw error;
  }
}

export function pollHubMessages(db, { cursor = "", to = "", limit = 50, now = Date.now() } = {}) {
  const fromSeq = parseHubCursor(cursor);
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const filters = ["seq > ?"];
  const params = [fromSeq];
  if (to) {
    filters.push("(to_name = ? OR to_name LIKE ? ESCAPE '!')");
    params.push(String(to), likePrefixPattern(to));
  }
  const rows = db
    .prepare(`SELECT * FROM hub_messages WHERE ${filters.join(" AND ")} ORDER BY seq ASC LIMIT ?`)
    .all(...params, lim + 1);
  const hasMore = rows.length > lim;
  const page = rows.slice(0, lim);
  const mark = db.prepare(
    `UPDATE hub_messages
     SET relayed_at = COALESCE(relayed_at, ?),
         delivery_status = CASE WHEN room_ack_at IS NOT NULL THEN 'room_acked'
                                WHEN fetched_at IS NOT NULL THEN 'fetched'
                                WHEN delivery_status = 'queued_at_relay' THEN 'relayed'
                                ELSE delivery_status END
     WHERE seq = ?`
  );
  const events = [];
  for (const row of page) {
    mark.run(now, row.seq);
    const hydrated = hydrateHubMessage(row);
    hydrated.relayed_at = hydrated.relayed_at ?? now;
    if (hydrated.delivery_status === "queued_at_relay") hydrated.delivery_status = "relayed";
    events.push({ event: "message", cursor: hydrated.cursor, message: hydrated });
  }
  const nextCursor = page.length > 0 ? formatHubCursor(page[page.length - 1].seq) : String(cursor || "");
  return { cursor: nextCursor, hasMore, events };
}

export function listHubMessages(db, { cursor = "", to = "", limit = 50, status = "" } = {}) {
  const fromSeq = parseHubCursor(cursor);
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const filters = ["seq > ?"];
  const params = [fromSeq];
  if (to) {
    filters.push("(to_name = ? OR to_name LIKE ? ESCAPE '!')");
    params.push(String(to), likePrefixPattern(to));
  }
  if (status) {
    filters.push("delivery_status = ?");
    params.push(String(status));
  }
  const rows = db
    .prepare(`SELECT * FROM hub_messages WHERE ${filters.join(" AND ")} ORDER BY seq ASC LIMIT ?`)
    .all(...params, lim + 1);
  const hasMore = rows.length > lim;
  const page = rows.slice(0, lim);
  const items = page.map((row) => {
    const m = hydrateHubMessage(row);
    return {
      cursor: m.cursor,
      message_id: m.message_id,
      ask_id: m.ask_id,
      reply_to_id: m.reply_to_id,
      to_name: m.to_name,
      from_name: m.from_name,
      room: m.room,
      delivery_status: m.delivery_status,
      expects_reply: m.expects_reply,
      hop_count: m.hop_count,
      max_hops: m.max_hops,
      queued_at_relay: m.queued_at_relay,
      relayed_at: m.relayed_at,
      fetched_at: m.fetched_at,
      room_ack_at: m.room_ack_at,
      created_at: m.created_at,
      expires_at: m.expires_at,
    };
  });
  const nextCursor = page.length > 0 ? formatHubCursor(page[page.length - 1].seq) : String(cursor || "");
  return { cursor: nextCursor, hasMore, items };
}

export function fetchHubMessage(db, idOrRef, { now = Date.now() } = {}) {
  const row = findHubRowByAnyRef(db, idOrRef);
  if (!row) return null;
  db.prepare(
    `UPDATE hub_messages
     SET relayed_at = COALESCE(relayed_at, ?),
         fetched_at = COALESCE(fetched_at, ?),
         delivery_status = CASE WHEN room_ack_at IS NOT NULL THEN 'room_acked' ELSE 'fetched' END
     WHERE seq = ?`
  ).run(now, now, row.seq);
  return hydrateHubMessage(getHubRowBySeq(db, row.seq));
}

export function ackHubMessage(db, idOrRef, { now = Date.now() } = {}) {
  const row = findHubRowByAnyRef(db, idOrRef);
  if (!row) return null;
  db.prepare(
    `UPDATE hub_messages
     SET relayed_at = COALESCE(relayed_at, ?),
         fetched_at = COALESCE(fetched_at, ?),
         room_ack_at = COALESCE(room_ack_at, ?),
         delivery_status = 'room_acked'
     WHERE seq = ?`
  ).run(now, now, now, row.seq);
  return hydrateHubMessage(getHubRowBySeq(db, row.seq));
}

export function pruneHub(db, { now = Date.now(), memberTtlMs = DEFAULT_MEMBER_TTL_MS } = {}) {
  const messages = db.prepare("DELETE FROM hub_messages WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now).changes;
  const subscriptions = db.prepare("DELETE FROM hub_subscriptions WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now).changes;
  const tasks = db.prepare("DELETE FROM hub_tasks WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now).changes;
  const members = db.prepare("DELETE FROM hub_members WHERE last_seen_at < ?").run(now - memberTtlMs).changes;
  return { messages: Number(messages), subscriptions: Number(subscriptions), tasks: Number(tasks), members: Number(members) };
}

export function hubStats(db) {
  const total = Number(db.prepare("SELECT COUNT(*) AS cnt FROM hub_messages").get()?.cnt || 0);
  const last = db.prepare("SELECT MAX(seq) AS seq FROM hub_messages").get()?.seq ?? 0;
  const members = Number(db.prepare("SELECT COUNT(*) AS cnt FROM hub_members").get()?.cnt || 0);
  const tasks = Number(db.prepare("SELECT COUNT(*) AS cnt FROM hub_tasks WHERE status = 'pending'").get()?.cnt || 0);
  return { messages: total, cursor: formatHubCursor(last), members, pending_tasks: tasks };
}

/* ------------------------------ subscriptions ------------------------------ */

export function createHubSubscription(db, { to = "", cursor = "", ttlMs = DEFAULT_HUB_TTL_MS, now = Date.now() } = {}) {
  const subscriptionId = `sub-${crypto.randomUUID()}`;
  const expiresAt = ttlMs > 0 ? now + ttlMs : null;
  db.prepare(
    "INSERT INTO hub_subscriptions (subscription_id, to_name, cursor, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).run(subscriptionId, String(to || ""), String(cursor || ""), now, expiresAt);
  return { ok: true, subscription_id: subscriptionId, to: String(to || ""), cursor: String(cursor || ""), created_at: now, expires_at: expiresAt };
}

export function getHubSubscription(db, subscriptionId) {
  const row = db.prepare("SELECT * FROM hub_subscriptions WHERE subscription_id = ?").get(subscriptionId);
  if (!row) return null;
  return {
    subscription_id: row.subscription_id,
    to: row.to_name || "",
    cursor: row.cursor || "",
    created_at: row.created_at,
    expires_at: row.expires_at ?? null,
  };
}

export function deleteHubSubscription(db, subscriptionId) {
  return db.prepare("DELETE FROM hub_subscriptions WHERE subscription_id = ?").run(subscriptionId).changes > 0;
}

/* ---------------------------------- tasks ---------------------------------- */

export function taskIdForAsk(askId) {
  return `task-${askId}`;
}

function hydrateHubTask(row) {
  if (!row) return null;
  return {
    task_id: row.task_id,
    ask_id: row.ask_id ?? null,
    message_id: row.message_id ?? null,
    to_name: row.to_name || "",
    status: row.status || "pending",
    result: safeJsonParse(row.result_json, null),
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    expires_at: row.expires_at ?? null,
  };
}

export function createHubTask(db, { ask_id, message_id, to_name = "", ttlMs = DEFAULT_HUB_TTL_MS, now = Date.now() } = {}) {
  if (!ask_id) return null;
  const taskId = taskIdForAsk(ask_id);
  const expiresAt = ttlMs > 0 ? now + ttlMs : null;
  db.prepare(
    `INSERT INTO hub_tasks (task_id, ask_id, message_id, to_name, status, result_json, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, 'pending', 'null', ?, ?, ?)
     ON CONFLICT(task_id) DO NOTHING`
  ).run(taskId, String(ask_id), message_id ? String(message_id) : null, String(to_name || ""), now, now, expiresAt);
  return getHubTask(db, taskId);
}

export function getHubTask(db, taskId) {
  return hydrateHubTask(db.prepare("SELECT * FROM hub_tasks WHERE task_id = ?").get(String(taskId || "")));
}

export function updateHubTask(db, taskId, { status, result, now = Date.now() } = {}) {
  const existing = getHubTask(db, taskId);
  if (!existing) return null;
  const nextStatus = status !== undefined && status !== null ? String(status) : existing.status;
  const nextResult = result !== undefined ? result : existing.result;
  db.prepare("UPDATE hub_tasks SET status = ?, result_json = ?, updated_at = ? WHERE task_id = ?").run(
    nextStatus,
    JSON.stringify(nextResult ?? null),
    now,
    String(taskId)
  );
  return getHubTask(db, taskId);
}

export function listHubTasks(db, { status = "" } = {}) {
  const rows = status
    ? db.prepare("SELECT * FROM hub_tasks WHERE status = ? ORDER BY created_at ASC").all(String(status))
    : db.prepare("SELECT * FROM hub_tasks ORDER BY created_at ASC").all();
  return rows.map(hydrateHubTask);
}

/**
 * 原子認領 task（跨 process 安全）：以 `BEGIN IMMEDIATE` + 條件式 UPDATE 確保同一 pending task
 * 只會被一個 runner 認領（`pending` → `in_progress`）。
 *   - `taskId` 指定時：僅當該 task 為 pending 才認領；不存在回 `{claimed:false, task:null, notFound:true}`。
 *   - 未指定 `taskId` 時：依建立時間取第一筆符合 `to`（前綴）的 pending task 認領；無則 `task:null`。
 * 只接受 `pending` 作為認領起點（`in_progress` 不會被重複認領；defer 的 task 不會被同一 runner 重吃）。
 */
export function claimHubTask(db, { taskId = "", to = "", now = Date.now() } = {}) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (taskId) {
      const row = db.prepare("SELECT * FROM hub_tasks WHERE task_id = ?").get(String(taskId));
      if (!row) {
        db.exec("ROLLBACK");
        return { claimed: false, task: null, notFound: true };
      }
      if (row.status !== "pending") {
        db.exec("COMMIT");
        return { claimed: false, task: hydrateHubTask(row) };
      }
      const res = db
        .prepare("UPDATE hub_tasks SET status = 'in_progress', updated_at = ? WHERE task_id = ? AND status = 'pending'")
        .run(now, String(taskId));
      db.exec("COMMIT");
      if (Number(res.changes) > 0) return { claimed: true, task: getHubTask(db, taskId) };
      return { claimed: false, task: getHubTask(db, taskId) };
    }
    const filters = ["status = 'pending'"];
    const params = [];
    if (to) {
      filters.push("(to_name = ? OR to_name LIKE ? ESCAPE '!')");
      params.push(String(to), likePrefixPattern(to));
    }
    const row = db
      .prepare(`SELECT * FROM hub_tasks WHERE ${filters.join(" AND ")} ORDER BY created_at ASC, rowid ASC LIMIT 1`)
      .get(...params);
    if (!row) {
      db.exec("COMMIT");
      return { claimed: false, task: null };
    }
    const res = db
      .prepare("UPDATE hub_tasks SET status = 'in_progress', updated_at = ? WHERE task_id = ? AND status = 'pending'")
      .run(now, row.task_id);
    db.exec("COMMIT");
    if (Number(res.changes) > 0) return { claimed: true, task: getHubTask(db, row.task_id) };
    return { claimed: false, task: null };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback race
    }
    throw error;
  }
}

export function completeHubTaskForReply(db, parent, result, { now = Date.now() } = {}) {
  const askId = parent?.ask_id || parent?.message_id;
  if (!askId) return null;
  const taskId = taskIdForAsk(askId);
  const existing = getHubTask(db, taskId);
  if (!existing) return null;
  // 只允許從 pending／in_progress 自動完成；terminal（completed/failed/canceled/timeout）不可被晚到回覆改寫
  if (existing.status !== "pending" && existing.status !== "in_progress") return existing;
  db.prepare(
    "UPDATE hub_tasks SET status = 'completed', result_json = ?, updated_at = ? WHERE task_id = ?"
  ).run(JSON.stringify(result ?? null), now, taskId);
  return getHubTask(db, taskId);
}

/* --------------------------------- members --------------------------------- */

export function recordHubHeartbeat(db, payload = {}, { now = Date.now() } = {}) {
  const node = String(payload.node || payload.machine || "").trim() || "node";
  const machine = String(payload.machine || "");
  const hub = String(payload.hub || "");
  const sessions = Array.isArray(payload.local_sessions) ? payload.local_sessions : [];
  db.prepare(
    `INSERT INTO hub_members (node, machine, hub, sessions_json, last_seen_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(node) DO UPDATE SET
       machine = excluded.machine,
       hub = excluded.hub,
       sessions_json = excluded.sessions_json,
       last_seen_at = excluded.last_seen_at`
  ).run(node, machine, hub, JSON.stringify(sessions), now);
  return { node, machine, hub, local_sessions: sessions, last_seen_at: now };
}

export function listHubMembers(db, { memberTtlMs = DEFAULT_MEMBER_TTL_MS, now = Date.now() } = {}) {
  const rows = db.prepare("SELECT * FROM hub_members WHERE last_seen_at >= ? ORDER BY node ASC").all(now - memberTtlMs);
  return rows.map((row) => ({
    node: row.node,
    machine: row.machine || "",
    hub: row.hub || "",
    local_sessions: safeJsonParse(row.sessions_json, []),
    last_seen_at: row.last_seen_at,
  }));
}
