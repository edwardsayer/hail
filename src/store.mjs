import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function resolveHomeDir(explicitHome) {
  return path.resolve(explicitHome || process.env.HAIL_HOME || path.join(os.homedir(), ".hail"));
}

export function openStore(explicitHome) {
  const homeDir = resolveHomeDir(explicitHome);
  fs.mkdirSync(homeDir, { recursive: true });
  const dbPath = path.join(homeDir, "hail.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      harness TEXT NOT NULL,
      cwd TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT 'global',
      status TEXT NOT NULL DEFAULT 'idle',
      detail TEXT DEFAULT '',
      pid INTEGER,
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      workspace_type TEXT NOT NULL DEFAULT '',
      workspace_target TEXT NOT NULL DEFAULT '',
      unread_count INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_name ON sessions(name);
    CREATE INDEX IF NOT EXISTS idx_sessions_room ON sessions(room);

    CREATE TABLE IF NOT EXISTS messages (
      message_id TEXT PRIMARY KEY,
      ask_id TEXT,
      reply_to_id TEXT,
      from_session TEXT NOT NULL,
      from_name TEXT NOT NULL,
      to_session TEXT NOT NULL,
      to_name TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT 'global',
      text TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      expects_reply INTEGER NOT NULL DEFAULT 0,
      hop_count INTEGER NOT NULL DEFAULT 1,
      max_hops INTEGER NOT NULL DEFAULT 5,
      delivery_status TEXT NOT NULL DEFAULT 'sent',
      created_at INTEGER NOT NULL,
      read_at INTEGER,
      replied_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_messages_to_unread
      ON messages(to_session, read_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_ask
      ON messages(ask_id);
  `);

  return { db, homeDir, dbPath, close: () => db.close() };
}

export function upsertSession(db, session) {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT INTO sessions (
      session_id, name, harness, cwd, room, status, detail, pid, capabilities_json,
      workspace_type, workspace_target, unread_count, last_seen_at, created_at
    ) VALUES (
      @session_id, @name, @harness, @cwd, @room, @status, @detail, @pid, @capabilities_json,
      @workspace_type, @workspace_target, @unread_count, @now, @now
    )
    ON CONFLICT(session_id) DO UPDATE SET
      name = excluded.name,
      harness = excluded.harness,
      cwd = excluded.cwd,
      room = excluded.room,
      status = excluded.status,
      detail = excluded.detail,
      pid = excluded.pid,
      capabilities_json = excluded.capabilities_json,
      workspace_type = CASE WHEN excluded.workspace_type != '' THEN excluded.workspace_type ELSE sessions.workspace_type END,
      workspace_target = CASE WHEN excluded.workspace_target != '' THEN excluded.workspace_target ELSE sessions.workspace_target END,
      last_seen_at = excluded.last_seen_at
  `);
  stmt.run({
    session_id: session.session_id,
    name: session.name,
    harness: session.harness,
    cwd: session.cwd,
    room: session.room || "global",
    status: session.status || "idle",
    detail: session.detail || "",
    pid: session.pid ?? process.pid,
    capabilities_json: JSON.stringify(session.capabilities || []),
    workspace_type: session.workspace_type || "",
    workspace_target: session.workspace_target || "",
    unread_count: session.unread_count ?? 0,
    now,
  });
  return getSession(db, session.session_id);
}

export function getSession(db, sessionIdOrName) {
  const byId = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionIdOrName);
  if (byId) return hydrateSession(byId);
  const byName = db
    .prepare("SELECT * FROM sessions WHERE name = ? ORDER BY last_seen_at DESC LIMIT 1")
    .get(sessionIdOrName);
  return byName ? hydrateSession(byName) : null;
}

export function isPidAlive(pid) {
  if (!pid || typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means process exists but we lack permission; ESRCH means it does not exist
    return err?.code === "EPERM";
  }
}

export function listSessions(db, { room, includeAll = false, staleMs = 24 * 60 * 60 * 1000 } = {}) {
  const cutoff = Date.now() - staleMs;
  const rows = room
    ? db
        .prepare("SELECT * FROM sessions WHERE room = ? AND last_seen_at >= ? ORDER BY last_seen_at DESC")
        .all(room, cutoff)
    : db.prepare("SELECT * FROM sessions WHERE last_seen_at >= ? ORDER BY last_seen_at DESC").all(cutoff);

  const hydrated = rows.map(hydrateSession);
  if (includeAll) return hydrated;

  const markOffline = db.prepare("UPDATE sessions SET status = 'offline' WHERE session_id = ?");
  return hydrated.filter((s) => {
    if (s.status === "offline") return false;
    // Remote or explicit virtual sessions (pid <= 0 or harness === 'remote') are not checked against local PIDs
    if (s.harness === "remote" || !s.pid || s.pid <= 0) return true;
    if (isPidAlive(s.pid)) return true;
    markOffline.run(s.session_id);
    return false;
  });
}

export function unregisterSession(db, sessionId) {
  const info = db.prepare("UPDATE sessions SET status = 'offline' WHERE session_id = ?").run(sessionId);
  return info.changes > 0;
}

export function updateSessionStatus(db, sessionId, status, detail = "") {
  const now = Date.now();
  db.prepare("UPDATE sessions SET status = ?, detail = ?, last_seen_at = ? WHERE session_id = ?").run(
    status,
    detail,
    now,
    sessionId
  );
  return getSession(db, sessionId);
}

export function insertMessage(db, msg) {
  const stmt = db.prepare(`
    INSERT INTO messages (
      message_id, ask_id, reply_to_id, from_session, from_name, to_session, to_name,
      room, text, attachments_json, expects_reply, hop_count, max_hops, delivery_status, created_at
    ) VALUES (
      @message_id, @ask_id, @reply_to_id, @from_session, @from_name, @to_session, @to_name,
      @room, @text, @attachments_json, @expects_reply, @hop_count, @max_hops, @delivery_status, @created_at
    )
  `);
  stmt.run({
    message_id: msg.message_id,
    ask_id: msg.ask_id ?? null,
    reply_to_id: msg.reply_to_id ?? null,
    from_session: msg.from_session,
    from_name: msg.from_name,
    to_session: msg.to_session,
    to_name: msg.to_name,
    room: msg.room || "global",
    text: msg.text,
    attachments_json: JSON.stringify(msg.attachments || []),
    expects_reply: msg.expects_reply ? 1 : 0,
    hop_count: msg.hop_count ?? 1,
    max_hops: msg.max_hops ?? 5,
    delivery_status: msg.delivery_status || "sent",
    created_at: msg.created_at ?? Date.now(),
  });
  return getMessage(db, msg.message_id);
}

export function getMessage(db, idOrAsk) {
  const row = db
    .prepare("SELECT * FROM messages WHERE message_id = ? OR ask_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(idOrAsk, idOrAsk);
  return row ? hydrateMessage(row) : null;
}

export function updateDeliveryStatus(db, messageId, status) {
  db.prepare("UPDATE messages SET delivery_status = ? WHERE message_id = ?").run(status, messageId);
}

export function getUnreadMessages(db, { sessionId, name, markRead = false } = {}) {
  const rows = db
    .prepare(
      `SELECT * FROM messages
       WHERE read_at IS NULL AND (to_session = ? OR to_name = ?)
       ORDER BY created_at ASC`
    )
    .all(sessionId, name || sessionId);
  const hydrated = rows.map(hydrateMessage);
  if (markRead && hydrated.length > 0) {
    const now = Date.now();
    const upd = db.prepare(
      "UPDATE messages SET read_at = ?, delivery_status = CASE WHEN delivery_status IN ('sent','queued','woken') THEN 'read' ELSE delivery_status END WHERE message_id = ?"
    );
    for (const m of hydrated) {
      upd.run(now, m.message_id);
      m.read_at = now;
    }
  }
  return hydrated;
}

export function countUnread(db, { sessionId, name } = {}) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM messages
       WHERE read_at IS NULL AND (to_session = ? OR to_name = ?)`
    )
    .get(sessionId, name || sessionId);
  return row ? Number(row.cnt) : 0;
}

export function setSessionUnreadCount(db, sessionId, unread) {
  db.prepare("UPDATE sessions SET unread_count = ? WHERE session_id = ?").run(unread, sessionId);
}

export function markMessageReplied(db, askOrMsgId) {
  if (!askOrMsgId) return;
  const now = Date.now();
  db.prepare("UPDATE messages SET replied_at = ?, delivery_status = 'replied' WHERE message_id = ? OR ask_id = ?").run(
    now,
    askOrMsgId,
    askOrMsgId
  );
}

export function tailMessages(db, { limit = 20, room } = {}) {
  const rows = room
    ? db.prepare("SELECT * FROM messages WHERE room = ? ORDER BY created_at DESC LIMIT ?").all(room, limit)
    : db.prepare("SELECT * FROM messages ORDER BY created_at DESC LIMIT ?").all(limit);
  return rows.reverse().map(hydrateMessage);
}

function hydrateSession(row) {
  return {
    ...row,
    capabilities: safeJsonParse(row.capabilities_json, []),
  };
}

function hydrateMessage(row) {
  return {
    ...row,
    expects_reply: Boolean(row.expects_reply),
    attachments: safeJsonParse(row.attachments_json, []),
  };
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}
