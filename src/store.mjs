import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HailError, isSqliteBusyError as isBusyError } from "./errors.mjs";

const BUSY_TIMEOUT_MS = 5000;
const WAL_RETRY_MS = 10;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const isSqliteBusyError = isBusyError;

/**
 * `PRAGMA journal_mode = WAL` 需要獨佔鎖且不會諮詢 `busy_timeout`。
 * 多行程同時首次開啟同一個 DB 時，短暫重試等待另一端完成 WAL 切換。
 */
function enableWal(db) {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      return;
    } catch (error) {
      if (!isSqliteBusyError(error) || Date.now() >= deadline) {
        throw error;
      }
      sleepSync(WAL_RETRY_MS);
    }
  }
}

export function resolveHomeDir(explicitHome) {
  return path.resolve(explicitHome || process.env.HAIL_HOME || path.join(os.homedir(), ".hail"));
}

export function openStore(explicitHome) {
  const homeDir = resolveHomeDir(explicitHome);
  fs.mkdirSync(homeDir, { recursive: true });
  const dbPath = path.join(homeDir, "hail.db");
  const db = new DatabaseSync(dbPath);
  // 必須先設 busy_timeout 再切 WAL 與跑 schema migration，降低多 hook 併發開庫失敗。
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  enableWal(db);
  db.exec("PRAGMA foreign_keys = ON;");

  migrateSchema(db);

  return { db, homeDir, dbPath, close: () => db.close() };
}

export function openReadOnlyStore(explicitHome) {
  const homeDir = resolveHomeDir(explicitHome);
  const dbPath = path.join(homeDir, "hail.db");
  if (!fs.existsSync(dbPath)) {
    return { db: null, homeDir, dbPath, exists: false, close: () => {} };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  return { db, homeDir, dbPath, exists: true, close: () => db.close() };
}

/**
 * 將建表、舊欄位加法 migration 與別名去重統一收進單一 `BEGIN IMMEDIATE` 交易，
 * 避免多行程同時冷啟動或升級舊庫時互相踩踏 `ALTER TABLE` / 建索引。
 */
function migrateSchema(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_base TEXT NOT NULL DEFAULT '',
        name_key TEXT NOT NULL DEFAULT '',
        harness TEXT NOT NULL,
        cwd TEXT NOT NULL,
        room TEXT NOT NULL DEFAULT 'global',
        role TEXT NOT NULL DEFAULT 'peer',
        sensitivity_labels_json TEXT NOT NULL DEFAULT '[]',
        taint_labels_json TEXT NOT NULL DEFAULT '[]',
        delegation_json TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'idle',
        detail TEXT DEFAULT '',
        current_tool TEXT NOT NULL DEFAULT '',
        pid INTEGER,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        workspace_type TEXT NOT NULL DEFAULT '',
        workspace_target TEXT NOT NULL DEFAULT '',
        id_source TEXT NOT NULL DEFAULT '',
        pid_source TEXT NOT NULL DEFAULT '',
        name_is_default INTEGER NOT NULL DEFAULT 1,
        unread_count INTEGER NOT NULL DEFAULT 0,
        last_activity_at INTEGER,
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
        sensitivity_labels_json TEXT NOT NULL DEFAULT '[]',
        text TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        expects_reply INTEGER NOT NULL DEFAULT 0,
        hop_count INTEGER NOT NULL DEFAULT 1,
        max_hops INTEGER NOT NULL DEFAULT 5,
        delivery_status TEXT NOT NULL DEFAULT 'sent',
        envelope_mode TEXT NOT NULL DEFAULT 'inline',
        receipt_detail TEXT NOT NULL DEFAULT '',
        broadcast_id TEXT,
        is_broadcast INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        accepted_at INTEGER,
        fetched_at INTEGER,
        queued_at_relay INTEGER,
        relayed_at INTEGER,
        read_at INTEGER,
        replied_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_messages_to_unread
        ON messages(to_session, read_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_ask
        ON messages(ask_id);
      CREATE TABLE IF NOT EXISTS broadcast_suppressions (
        broadcast_id TEXT NOT NULL,
        recipient_session TEXT NOT NULL,
        sender_session TEXT NOT NULL,
        message_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        reply_used_at INTEGER,
        PRIMARY KEY (broadcast_id, recipient_session),
        FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS webhook_callback_limits (
        target_session TEXT PRIMARY KEY,
        window_started_at INTEGER NOT NULL,
        hit_count INTEGER NOT NULL,
        hit_times_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_broadcast_suppression_route
        ON broadcast_suppressions(recipient_session, sender_session, reply_used_at);
      CREATE TABLE IF NOT EXISTS room_acl (
        room TEXT PRIMARY KEY,
        sensitivity_labels_json TEXT NOT NULL DEFAULT '[]',
        restricted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedules (
        schedule_id TEXT PRIMARY KEY,
        owner_session TEXT NOT NULL,
        owner_name TEXT NOT NULL DEFAULT '',
        host_pid INTEGER NOT NULL DEFAULT 0,
        host_birth_ms INTEGER NOT NULL DEFAULT 0,
        room TEXT NOT NULL DEFAULT 'global',
        workspace_type TEXT NOT NULL DEFAULT '',
        workspace_target TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'message',
        payload_json TEXT NOT NULL DEFAULT '{}',
        next_run_at INTEGER NOT NULL,
        interval_ms INTEGER,
        if_idle INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        claimed_by TEXT NOT NULL DEFAULT '',
        claimed_at INTEGER,
        run_count INTEGER NOT NULL DEFAULT 0,
        last_run_at INTEGER,
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_schedules_status_next ON schedules(status, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_schedules_owner ON schedules(owner_session, status);
      CREATE INDEX IF NOT EXISTS idx_schedules_host ON schedules(host_pid, host_birth_ms, status);
    `);

    const existing = new Set(db.prepare("PRAGMA table_info(sessions)").all().map((c) => c.name));
    const additions = [
      ["id_source", "id_source TEXT NOT NULL DEFAULT ''"],
      ["pid_source", "pid_source TEXT NOT NULL DEFAULT ''"],
      // 既有 row 的 name 都是當時算出來的值，視為預設別名。
      ["name_is_default", "name_is_default INTEGER NOT NULL DEFAULT 1"],
      ["name_base", "name_base TEXT NOT NULL DEFAULT ''"],
      ["name_key", "name_key TEXT NOT NULL DEFAULT ''"],
      ["last_activity_at", "last_activity_at INTEGER"],
      ["current_tool", "current_tool TEXT NOT NULL DEFAULT ''"],
      ["role", "role TEXT NOT NULL DEFAULT 'peer'"],
      ["sensitivity_labels_json", "sensitivity_labels_json TEXT NOT NULL DEFAULT '[]'"],
      ["taint_labels_json", "taint_labels_json TEXT NOT NULL DEFAULT '[]'"],
      ["delegation_json", "delegation_json TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [column, ddl] of additions) {
      if (!existing.has(column)) db.exec(`ALTER TABLE sessions ADD COLUMN ${ddl}`);
    }

    const callbackLimitColumns = new Set(db.prepare("PRAGMA table_info(webhook_callback_limits)").all().map((c) => c.name));
    if (!callbackLimitColumns.has("hit_times_json")) {
      db.exec("ALTER TABLE webhook_callback_limits ADD COLUMN hit_times_json TEXT NOT NULL DEFAULT '[]'");
    }

    const messageColumns = new Set(db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name));
    if (!messageColumns.has("broadcast_id")) db.exec("ALTER TABLE messages ADD COLUMN broadcast_id TEXT");
    if (!messageColumns.has("is_broadcast")) db.exec("ALTER TABLE messages ADD COLUMN is_broadcast INTEGER NOT NULL DEFAULT 0");
    if (!messageColumns.has("envelope_mode")) db.exec("ALTER TABLE messages ADD COLUMN envelope_mode TEXT NOT NULL DEFAULT 'inline'");
    if (!messageColumns.has("receipt_detail")) db.exec("ALTER TABLE messages ADD COLUMN receipt_detail TEXT NOT NULL DEFAULT ''");
    if (!messageColumns.has("accepted_at")) db.exec("ALTER TABLE messages ADD COLUMN accepted_at INTEGER");
    if (!messageColumns.has("fetched_at")) db.exec("ALTER TABLE messages ADD COLUMN fetched_at INTEGER");
    // Wave 4 遠端中繼回條：queued_at_relay（暫存於中繼佇列時間）／relayed_at（經 Relay 拉回或推送時間）。
    if (!messageColumns.has("queued_at_relay")) db.exec("ALTER TABLE messages ADD COLUMN queued_at_relay INTEGER");
    if (!messageColumns.has("relayed_at")) db.exec("ALTER TABLE messages ADD COLUMN relayed_at INTEGER");
    if (!messageColumns.has("sensitivity_labels_json")) {
      db.exec("ALTER TABLE messages ADD COLUMN sensitivity_labels_json TEXT NOT NULL DEFAULT '[]'");
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_broadcast_recipient
      ON messages(broadcast_id, to_session) WHERE broadcast_id IS NOT NULL`);

    // Codex 投遞期間 dispatching 不列入未讀，釋放後須在同一筆寫入同步計數。
    db.exec(`CREATE TRIGGER IF NOT EXISTS hail_dispatch_unread
      AFTER UPDATE OF delivery_status ON messages
      WHEN OLD.delivery_status = 'dispatching' AND NEW.delivery_status != 'dispatching'
        AND NEW.read_at IS NULL
      BEGIN
        UPDATE sessions SET unread_count = (
          SELECT COUNT(*) FROM messages WHERE read_at IS NULL AND delivery_status != 'dispatching'
          AND (to_session = sessions.session_id OR (to_session = to_name AND to_name = sessions.name))
        ) WHERE session_id = NEW.to_session;
      END`);

    const used = new Set();
    const rows = db.prepare("SELECT session_id, name, name_base FROM sessions ORDER BY created_at, session_id").all();
    const reserved = new Set(rows.map((row) => normalizeName(row.name)));
    const update = db.prepare("UPDATE sessions SET name = ?, name_base = ?, name_key = ? WHERE session_id = ?");
    for (const row of rows) {
      const base = row.name_base || row.name;
      let alias = row.name;
      let key = normalizeName(alias);
      if (used.has(key)) {
        let suffix = 2;
        do {
          alias = `${base}-${suffix++}`;
          key = normalizeName(alias);
        } while (used.has(key) || (reserved.has(key) && key !== normalizeName(row.name)));
      }
      used.add(key);
      update.run(alias, base, key, row.session_id);
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_name_key ON sessions(name_key)");
    // 舊版會將同名歷史收件人的訊息重複計入。只校正快取，保留訊息及回條。
    db.exec("CREATE TABLE IF NOT EXISTS hail_migrations (id TEXT PRIMARY KEY)");
    if (db.prepare("INSERT OR IGNORE INTO hail_migrations VALUES (?)").run("recipient-id-v1").changes) {
      for (const row of db.prepare("SELECT session_id, name, unread_count FROM sessions").all()) {
        const actual = countUnread(db, { sessionId: row.session_id, name: row.name });
        if (actual !== row.unread_count) setSessionUnreadCount(db, row.session_id, actual);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function normalizeLabels(input) {
  const items = Array.isArray(input)
    ? input.flatMap((v) => String(v ?? "").split(","))
    : typeof input === "string"
      ? input.split(",")
      : [];
  const set = new Set();
  for (const raw of items) {
    const clean = raw.trim();
    if (clean) set.add(clean);
  }
  return [...set].sort();
}

export function setRoomPolicy(db, room, { restricted = false, sensitivityLabels = [] } = {}) {
  const roomName = String(room || "").trim() || "global";
  const labels = normalizeLabels(sensitivityLabels);
  const now = Date.now();
  db.prepare(`
    INSERT INTO room_acl (room, sensitivity_labels_json, restricted, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(room) DO UPDATE SET
      sensitivity_labels_json = excluded.sensitivity_labels_json,
      restricted = excluded.restricted,
      updated_at = excluded.updated_at
  `).run(roomName, JSON.stringify(labels), restricted ? 1 : 0, now);
  return getRoomPolicy(db, roomName);
}

export function getRoomPolicy(db, room) {
  const roomName = String(room || "").trim() || "global";
  const row = db.prepare("SELECT * FROM room_acl WHERE room = ?").get(roomName);
  if (!row) return null;
  return {
    room: row.room,
    restricted: Boolean(row.restricted),
    sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
    updated_at: row.updated_at,
  };
}

export function listRoomPolicies(db) {
  return db
    .prepare("SELECT * FROM room_acl ORDER BY room ASC")
    .all()
    .map((row) => ({
      room: row.room,
      restricted: Boolean(row.restricted),
      sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
      updated_at: row.updated_at,
    }));
}

export function addSessionTaintLabels(db, sessionId, labels) {
  const additions = normalizeLabels(labels);
  if (!sessionId || additions.length === 0) return getSession(db, sessionId);
  const existing = getSession(db, sessionId);
  if (!existing) return null;
  const merged = normalizeLabels([...(existing.taint_labels || []), ...additions]);
  db.prepare("UPDATE sessions SET taint_labels_json = ? WHERE session_id = ?").run(
    JSON.stringify(merged),
    existing.session_id
  );
  return getSession(db, existing.session_id);
}

export function upsertSession(db, session) {
  const now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(session.session_id);
    const requestedDefault = Boolean(session.name_is_default);
    const keepPinned = existing && existing.name_is_default === 0 && requestedDefault && !session.reset_name;
    const isDefault = session.reset_name ? true : keepPinned ? false : requestedDefault;
    const requestedBase = keepPinned ? existing.name_base || existing.name : session.name_base || session.name;
    const sameBase = existing && existing.name_base === requestedBase && !session.reset_name;
    const alias = sameBase
      ? existing.name
      : allocateSessionName(db, requestedBase, session.session_id);
    const preserveExistingStatus = Boolean(session.preserve_status) && existing && existing.status !== "offline";
    const resolvedStatus = preserveExistingStatus ? existing.status : session.status || "idle";
    const resolvedDetail = preserveExistingStatus ? existing.detail || "" : session.detail || "";
    const resolvedTool = preserveExistingStatus
      ? existing.current_tool || ""
      : session.current_tool !== undefined
        ? String(session.current_tool || "")
        : existing?.current_tool || "";
    const resolvedActivityAt = session.last_activity_at ?? null;
    const resolvedRoom =
      session.room !== undefined ? String(session.room || "").trim() || "global" : existing?.room || "global";
    const resolvedRole =
      session.role !== undefined ? String(session.role || "").trim() || "peer" : existing?.role || "peer";
    const resolvedSensitivity =
      session.sensitivity_labels !== undefined
        ? normalizeLabels(session.sensitivity_labels)
        : existing
          ? safeJsonParse(existing.sensitivity_labels_json, [])
          : [];
    const existingTaint = existing ? safeJsonParse(existing.taint_labels_json, []) : [];
    const resolvedTaint =
      session.taint_labels !== undefined
        ? normalizeLabels([...existingTaint, ...normalizeLabels(session.taint_labels)])
        : existingTaint;
    const existingDelegation = existing?.delegation_json ? safeJsonParse(existing.delegation_json, null) : null;
    const resolvedDelegation = session.delegation !== undefined ? session.delegation : existingDelegation;
    const resolvedUnread =
      session.unread_count !== undefined
        ? session.unread_count
        : existing
          ? existing.unread_count
          : countUnread(db, { sessionId: session.session_id, name: alias });
    const stmt = db.prepare(`
      INSERT INTO sessions (
        session_id, name, name_base, name_key, harness, cwd, room, role,
        sensitivity_labels_json, taint_labels_json, delegation_json,
        status, detail, current_tool, pid, capabilities_json,
        workspace_type, workspace_target, id_source, pid_source, name_is_default,
        unread_count, last_activity_at, last_seen_at, created_at
      ) VALUES (
        @session_id, @name, @name_base, @name_key, @harness, @cwd, @room, @role,
        @sensitivity_labels_json, @taint_labels_json, @delegation_json,
        @status, @detail, @current_tool, @pid, @capabilities_json,
        @workspace_type, @workspace_target, @id_source, @pid_source, @name_is_default,
        @unread_count, @last_activity_at, @now, @now
      )
      ON CONFLICT(session_id) DO UPDATE SET
        name = excluded.name,
        name_base = excluded.name_base,
        name_key = excluded.name_key,
        name_is_default = excluded.name_is_default,
        harness = excluded.harness,
        cwd = excluded.cwd,
        room = excluded.room,
        role = excluded.role,
        sensitivity_labels_json = excluded.sensitivity_labels_json,
        taint_labels_json = excluded.taint_labels_json,
        delegation_json = excluded.delegation_json,
        status = excluded.status,
        detail = excluded.detail,
        current_tool = excluded.current_tool,
        pid = excluded.pid,
        capabilities_json = excluded.capabilities_json,
        workspace_type = CASE WHEN excluded.workspace_type != '' THEN excluded.workspace_type ELSE sessions.workspace_type END,
        workspace_target = CASE WHEN excluded.workspace_target != '' THEN excluded.workspace_target ELSE sessions.workspace_target END,
        id_source = CASE WHEN excluded.id_source != '' THEN excluded.id_source ELSE sessions.id_source END,
        pid_source = CASE WHEN excluded.pid_source != '' THEN excluded.pid_source ELSE sessions.pid_source END,
        last_activity_at = CASE WHEN excluded.last_activity_at IS NOT NULL THEN excluded.last_activity_at ELSE sessions.last_activity_at END,
        last_seen_at = excluded.last_seen_at
    `);
    stmt.run({
      session_id: session.session_id,
      name: alias,
      name_base: requestedBase,
      name_key: normalizeName(alias),
      name_is_default: isDefault ? 1 : 0,
      harness: session.harness,
      cwd: session.cwd,
      room: resolvedRoom,
      role: resolvedRole,
      sensitivity_labels_json: JSON.stringify(resolvedSensitivity),
      taint_labels_json: JSON.stringify(resolvedTaint),
      delegation_json: resolvedDelegation ? JSON.stringify(resolvedDelegation) : "",
      status: resolvedStatus,
      detail: resolvedDetail,
      current_tool: resolvedTool,
      pid: session.pid ?? process.pid,
      capabilities_json: JSON.stringify(session.capabilities || []),
      workspace_type: session.workspace_type || "",
      workspace_target: session.workspace_target || "",
      id_source: session.id_source || "",
      pid_source: session.pid_source || "",
      unread_count: resolvedUnread,
      last_activity_at: resolvedActivityAt,
      now,
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getSession(db, session.session_id);
}

function normalizeName(name) {
  return String(name || "").normalize("NFKC").toLowerCase();
}

function allocateSessionName(db, base, sessionId = "") {
  const isTaken = db.prepare("SELECT 1 FROM sessions WHERE name_key = ? AND session_id != ? LIMIT 1");
  const normalizedBase = normalizeName(base);
  if (!isTaken.get(normalizedBase, sessionId)) return base;
  let suffix = 2;
  let candidate;
  do {
    candidate = `${base}-${suffix++}`;
  } while (isTaken.get(normalizeName(candidate), sessionId));
  return candidate;
}

/*
 * The name key is globally unique, including offline rows. This keeps a stable
 * alias from silently changing which historical session it addresses.
 */
export function getSession(db, sessionIdOrName) {
  const byId = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionIdOrName);
  if (byId) return hydrateSession(byId);
  const byName = db.prepare("SELECT * FROM sessions WHERE name_key = ?").get(normalizeName(sessionIdOrName));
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

export function evaluateSessionLiveness(session, { now = Date.now(), onlineTtlMs = 90 * 1000 } = {}) {
  if (!session) return { live: false, source: "offline", reason: "missing" };
  if (session.status === "offline") return { live: false, source: "offline", reason: "offline" };
  if (session.harness === "remote" || !session.pid || session.pid <= 0) {
    return {
      live: true,
      source: session.harness === "remote" ? "remote" : "ttl",
      reason: session.harness === "remote" ? "remote" : "virtual",
    };
  }
  const pidTrusted =
    !session.pid_source ||
    ["flag:", "ancestor:", "host-file:", "env:"].some((prefix) => session.pid_source.startsWith(prefix));
  if (pidTrusted) {
    return isPidAlive(session.pid)
      ? { live: true, source: "pid", reason: "pid_alive" }
      : { live: false, source: "offline", reason: "pid_dead" };
  }
  return now - session.last_seen_at <= onlineTtlMs
    ? { live: true, source: "ttl", reason: "heartbeat_ttl" }
    : { live: false, source: "offline", reason: "ttl_expired" };
}

export function listSessions(db, {
  room,
  includeAll = false,
  staleMs = 24 * 60 * 60 * 1000,
  onlineTtlMs = 90 * 1000,
} = {}) {
  const cutoff = Date.now() - staleMs;
  const rows = room
    ? db
        .prepare("SELECT * FROM sessions WHERE room = ? AND last_seen_at >= ? ORDER BY last_seen_at DESC")
        .all(room, cutoff)
    : db.prepare("SELECT * FROM sessions WHERE last_seen_at >= ? ORDER BY last_seen_at DESC").all(cutoff);

  const now = Date.now();
  const markOffline = db.prepare("UPDATE sessions SET status = 'offline' WHERE session_id = ?");
  const result = [];
  for (const row of rows) {
    const s = hydrateSession(row);
    const check = evaluateSessionLiveness(s, { now, onlineTtlMs });
    if (!check.live && s.status !== "offline") {
      markOffline.run(s.session_id);
      s.status = "offline";
    }
    if (!includeAll && !check.live) continue;
    result.push({
      ...s,
      name_base: s.name_base || s.name,
      alive: check.live,
      liveness_source: check.source,
      last_activity_sec: s.last_activity_at != null ? Math.max(0, Math.floor((now - s.last_activity_at) / 1000)) : null,
    });
  }
  return result;
}

export function unregisterSession(db, sessionId) {
  const info = db.prepare("UPDATE sessions SET status = 'offline' WHERE session_id = ?").run(sessionId);
  return info.changes > 0;
}

export function deleteSession(db, sessionId) {
  const info = db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
  return info.changes > 0;
}

/**
 * 為既有 row 換成稳定的 session_id（例如舊 bridge 註冊的 `pi-<pid>` → `PI_SESSION_ID`），
 * 同時改寫 messages 的 from/to 參照，避免未讀訊息變成孤兒。
 * 若目標 id 已存在則不做任何事（不覆蓋現有身分）。
 */
export function migrateSessionId(db, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return false;
  const source = db.prepare("SELECT session_id FROM sessions WHERE session_id = ?").get(fromId);
  if (!source) return false;
  if (db.prepare("SELECT session_id FROM sessions WHERE session_id = ?").get(toId)) return false;

  db.exec("BEGIN");
  try {
    db.prepare("UPDATE sessions SET session_id = ? WHERE session_id = ?").run(toId, fromId);
    db.prepare("UPDATE messages SET from_session = ? WHERE from_session = ?").run(toId, fromId);
    db.prepare("UPDATE messages SET to_session = ? WHERE to_session = ?").run(toId, fromId);
    db.exec("COMMIT");
    return true;
  } catch {
    db.exec("ROLLBACK");
    return false;
  }
}

/** 設定別名；isDefault=true 表示重新交給預設別名（tab 名 / <folder>-<pid>）跟隨。 */
export function setSessionName(db, sessionId, name, isDefault) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId);
    if (!row) { db.exec("COMMIT"); return null; }
    const alias = allocateSessionName(db, name, sessionId);
    db.prepare("UPDATE sessions SET name = ?, name_base = ?, name_key = ?, name_is_default = ? WHERE session_id = ?")
      .run(alias, name, normalizeName(alias), isDefault ? 1 : 0, sessionId);
    db.exec("COMMIT");
    return getSession(db, sessionId);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateSessionActivity(db, sessionId, { status, detail, currentTool, lastActivityAt } = {}) {
  const existing = getSession(db, sessionId);
  if (!existing) return null;
  const now = Date.now();
  const activityTs = lastActivityAt ?? now;
  const nextStatus = status ?? existing.status;
  const nextDetail = detail !== undefined ? String(detail) : existing.detail;
  const nextTool =
    currentTool !== undefined
      ? String(currentTool || "")
      : nextStatus === "tool" && detail !== undefined
        ? String(detail || "")
        : nextStatus === "idle"
          ? ""
          : existing.current_tool || "";
  db.prepare(
    "UPDATE sessions SET status = ?, detail = ?, current_tool = ?, last_activity_at = ?, last_seen_at = ? WHERE session_id = ?"
  ).run(nextStatus, nextDetail, nextTool, activityTs, now, existing.session_id);
  return getSession(db, existing.session_id);
}

export function updateSessionStatus(db, sessionId, status, detail = "", { currentTool, touchActivity = true } = {}) {
  if (touchActivity !== false) {
    return updateSessionActivity(db, sessionId, { status, detail, currentTool });
  }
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
      room, sensitivity_labels_json, text, attachments_json, expects_reply, hop_count, max_hops, delivery_status,
      envelope_mode, receipt_detail, broadcast_id, is_broadcast, created_at, accepted_at, fetched_at,
      queued_at_relay, relayed_at
    ) VALUES (
      @message_id, @ask_id, @reply_to_id, @from_session, @from_name, @to_session, @to_name,
      @room, @sensitivity_labels_json, @text, @attachments_json, @expects_reply, @hop_count, @max_hops, @delivery_status,
      @envelope_mode, @receipt_detail, @broadcast_id, @is_broadcast, @created_at, @accepted_at, @fetched_at,
      @queued_at_relay, @relayed_at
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
    sensitivity_labels_json: JSON.stringify(normalizeLabels(msg.sensitivity_labels || [])),
    text: msg.text,
    attachments_json: JSON.stringify(msg.attachments || []),
    expects_reply: msg.expects_reply ? 1 : 0,
    hop_count: msg.hop_count ?? 1,
    max_hops: msg.max_hops ?? 5,
    delivery_status: msg.delivery_status || "sent",
    envelope_mode: msg.envelope_mode || "inline",
    receipt_detail: msg.receipt_detail || "",
    broadcast_id: msg.broadcast_id ?? null,
    is_broadcast: msg.is_broadcast ? 1 : 0,
    created_at: msg.created_at ?? Date.now(),
    accepted_at: msg.accepted_at ?? null,
    fetched_at: msg.fetched_at ?? null,
    queued_at_relay: msg.queued_at_relay ?? null,
    relayed_at: msg.relayed_at ?? null,
  });
  return getMessage(db, msg.message_id);
}

function escapeLikePrefix(prefix) {
  return String(prefix).replace(/[\\%_]/g, "\\$&");
}

export function getMessage(db, idOrAsk) {
  if (!idOrAsk) return null;
  const exact = db
    .prepare("SELECT * FROM messages WHERE message_id = ? LIMIT 1")
    .get(idOrAsk);
  if (exact) return hydrateMessage(exact);
  const byAsk = db
    .prepare("SELECT * FROM messages WHERE ask_id = ? ORDER BY created_at ASC LIMIT 1")
    .get(idOrAsk);
  if (byAsk) return hydrateMessage(byAsk);
  return null;
}

export function resolveMessageByPrefix(db, idOrPrefix) {
  if (!idOrPrefix) {
    throw new HailError("Message ID is required.", { code: "invalid_args", retryable: false });
  }
  const exact = db.prepare("SELECT * FROM messages WHERE message_id = ? LIMIT 1").get(idOrPrefix);
  if (exact) return hydrateMessage(exact);

  const byAsk = db.prepare("SELECT * FROM messages WHERE ask_id = ? ORDER BY created_at ASC").all(idOrPrefix);
  if (byAsk.length === 1) return hydrateMessage(byAsk[0]);
  if (byAsk.length > 1) {
    throw new HailError(`Ambiguous ask ID ${idOrPrefix}; matches ${byAsk.length} messages.`, {
      code: "ambiguous_id",
      retryable: false,
      details: { matches: byAsk.map((m) => m.message_id) },
    });
  }

  const pattern = `${escapeLikePrefix(idOrPrefix)}%`;
  const prefixMatches = db
    .prepare("SELECT * FROM messages WHERE message_id LIKE ? ESCAPE '\\' ORDER BY created_at ASC LIMIT 10")
    .all(pattern);
  if (prefixMatches.length === 1) return hydrateMessage(prefixMatches[0]);
  if (prefixMatches.length > 1) {
    throw new HailError(`Ambiguous message ID prefix ${idOrPrefix}; matches ${prefixMatches.length} messages.`, {
      code: "ambiguous_id",
      retryable: false,
      details: { matches: prefixMatches.map((m) => m.message_id) },
    });
  }
  throw new HailError(`Message not found: ${idOrPrefix}`, { code: "message_not_found", retryable: false });
}

export function formatMessageReceipt(msg) {
  if (!msg) return null;
  return {
    message_id: msg.message_id,
    ask_id: msg.ask_id ?? null,
    reply_to_id: msg.reply_to_id ?? null,
    broadcast_id: msg.broadcast_id ?? null,
    from_session: msg.from_session,
    from_name: msg.from_name,
    to_session: msg.to_session,
    to_name: msg.to_name,
    room: msg.room,
    envelope_mode: msg.envelope_mode || "inline",
    delivery_status: msg.delivery_status,
    expects_reply: Boolean(msg.expects_reply),
    created_at: msg.created_at ?? null,
    accepted_at: msg.accepted_at ?? null,
    fetched_at: msg.fetched_at ?? null,
    queued_at_relay: msg.queued_at_relay ?? null,
    relayed_at: msg.relayed_at ?? null,
    read_at: msg.read_at ?? null,
    replied_at: msg.replied_at ?? null,
    receipt_detail: msg.receipt_detail || "",
  };
}

export function getReceiptById(db, idOrPrefix) {
  if (!idOrPrefix) {
    throw new HailError("Message or broadcast ID is required.", { code: "invalid_args", retryable: false });
  }
  const exactMsg = db.prepare("SELECT * FROM messages WHERE message_id = ? LIMIT 1").get(idOrPrefix);
  if (exactMsg) return { kind: "message", receipt: formatMessageReceipt(hydrateMessage(exactMsg)) };

  const broadcastRows = db
    .prepare("SELECT * FROM messages WHERE broadcast_id = ? ORDER BY created_at ASC")
    .all(idOrPrefix);
  if (broadcastRows.length > 0) {
    const receipts = broadcastRows.map((row) => formatMessageReceipt(hydrateMessage(row)));
    const statusCounts = {};
    for (const r of receipts) {
      statusCounts[r.delivery_status] = (statusCounts[r.delivery_status] || 0) + 1;
    }
    return {
      kind: "broadcast",
      broadcast_id: idOrPrefix,
      from_session: receipts[0].from_session,
      from_name: receipts[0].from_name,
      room: receipts[0].room,
      created_at: receipts[0].created_at,
      total: receipts.length,
      status_counts: statusCounts,
      recipients: receipts,
    };
  }

  const byAsk = db.prepare("SELECT * FROM messages WHERE ask_id = ? ORDER BY created_at ASC LIMIT 1").get(idOrPrefix);
  if (byAsk) return { kind: "message", receipt: formatMessageReceipt(hydrateMessage(byAsk)) };

  const pattern = `${escapeLikePrefix(idOrPrefix)}%`;
  const msgMatches = db
    .prepare("SELECT * FROM messages WHERE message_id LIKE ? ESCAPE '\\' ORDER BY created_at ASC LIMIT 10")
    .all(pattern);
  if (msgMatches.length === 1) {
    return { kind: "message", receipt: formatMessageReceipt(hydrateMessage(msgMatches[0])) };
  }
  if (msgMatches.length > 1) {
    throw new HailError(`Ambiguous message ID prefix ${idOrPrefix}.`, {
      code: "ambiguous_id",
      retryable: false,
      details: { matches: msgMatches.map((m) => m.message_id) },
    });
  }
  throw new HailError(`Message or broadcast not found: ${idOrPrefix}`, {
    code: "message_not_found",
    retryable: false,
  });
}

export function addBroadcastSuppression(db, { broadcastId, recipientSession, senderSession, messageId }) {
  db.prepare(`INSERT OR IGNORE INTO broadcast_suppressions
    (broadcast_id, recipient_session, sender_session, message_id, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(broadcastId, recipientSession, senderSession, messageId, Date.now());
}

export function getBroadcastSuppression(db, recipientSession, senderSession) {
  return db.prepare(`SELECT * FROM broadcast_suppressions
    WHERE recipient_session = ? AND sender_session = ? AND reply_used_at IS NULL
    ORDER BY created_at DESC LIMIT 1`).get(recipientSession, senderSession) || null;
}

export function getPendingBroadcastSuppressionsForRecipient(db, recipientSession) {
  return db.prepare(`SELECT * FROM broadcast_suppressions
    WHERE recipient_session = ? AND reply_used_at IS NULL`).all(recipientSession);
}

export function consumeBroadcastSuppression(db, broadcastId, recipientSession, senderSession) {
  return db.prepare(`UPDATE broadcast_suppressions SET reply_used_at = ?
    WHERE broadcast_id = ? AND recipient_session = ? AND sender_session = ? AND reply_used_at IS NULL`)
    .run(Date.now(), broadcastId, recipientSession, senderSession).changes > 0;
}

export function consumeWebhookCallbackSlotInTransaction(
  db,
  targetSession,
  { now = Date.now(), windowMs = 60_000, maxRequests = 5 } = {}
) {
  if (!targetSession) return { allowed: false, retryAfterMs: Math.max(1, windowMs), remaining: 0 };
  const target = String(targetSession);
  const window = Math.max(1, Number(windowMs) || 60_000);
  const max = Math.max(1, Math.floor(Number(maxRequests) || 5));
  // 清除沒有滑動窗內命中的 session row；每個近期活躍的原發訊者只保留一列。
  db.prepare("DELETE FROM webhook_callback_limits WHERE updated_at < ?").run(now - window);
  const row = db.prepare(
    "SELECT window_started_at, hit_count, hit_times_json, updated_at FROM webhook_callback_limits WHERE target_session = ?"
  ).get(target);
  let hitTimes = [];
  if (row) {
    try {
      const parsed = JSON.parse(row.hit_times_json || "[]");
      if (Array.isArray(parsed)) hitTimes = parsed.map(Number).filter(Number.isFinite);
    } catch {
      hitTimes = [];
    }
    // 舊版固定窗 row 遷移後沒有逐筆時間戳；將剩餘計數保守地視為都發生於最後一次更新時間。
    if (hitTimes.length === 0 && row.hit_count > 0) {
      hitTimes = Array(Math.min(max, Math.max(0, row.hit_count))).fill(Number(row.updated_at) || now);
    }
  }
  // 真正滑動窗：只保留距 now 小於 window 的命中，窗邊界不會重置整個 bucket。
  const activeHits = hitTimes.filter((timestamp) => now - timestamp < window).sort((a, b) => a - b);
  if (activeHits.length >= max) {
    const retryAfterMs = Math.max(1, activeHits[0] + window - now);
    return { allowed: false, retryAfterMs, remaining: 0 };
  }
  activeHits.push(now);
  const oldestHit = Math.min(...activeHits);
  db.prepare(`INSERT INTO webhook_callback_limits
    (target_session, window_started_at, hit_count, hit_times_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(target_session) DO UPDATE SET
      window_started_at = excluded.window_started_at,
      hit_count = excluded.hit_count,
      hit_times_json = excluded.hit_times_json,
      updated_at = excluded.updated_at`)
    .run(target, oldestHit, activeHits.length, JSON.stringify(activeHits), now);
  return { allowed: true, retryAfterMs: 0, remaining: Math.max(0, max - activeHits.length) };
}

/**
 * 公開交易包裝，供獨立 callback rate checks 與確定性測試使用；
 * Router 會在訊息 claim + insert 的既有交易中直接呼叫 InTransaction 版本。
 */
export function consumeWebhookCallbackSlot(
  db,
  targetSession,
  options = {}
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = consumeWebhookCallbackSlotInTransaction(db, targetSession, options);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateDeliveryStatus(
  db,
  messageId,
  status,
  { receiptDetail, envelopeMode, acceptedAt, fetchedAt, queuedAtRelay, relayedAt } = {}
) {
  const sets = ["delivery_status = ?"];
  const params = [status];
  if (receiptDetail !== undefined) {
    sets.push("receipt_detail = ?");
    params.push(String(receiptDetail || ""));
  }
  if (envelopeMode !== undefined) {
    sets.push("envelope_mode = ?");
    params.push(envelopeMode);
  }
  if (acceptedAt !== undefined) {
    sets.push("accepted_at = COALESCE(accepted_at, ?)");
    params.push(acceptedAt);
  }
  if (fetchedAt !== undefined) {
    sets.push("fetched_at = COALESCE(fetched_at, ?)");
    params.push(fetchedAt);
  }
  if (queuedAtRelay !== undefined) {
    sets.push("queued_at_relay = COALESCE(queued_at_relay, ?)");
    params.push(queuedAtRelay);
  }
  if (relayedAt !== undefined) {
    sets.push("relayed_at = COALESCE(relayed_at, ?)");
    params.push(relayedAt);
  }
  params.push(messageId);
  db.prepare(`UPDATE messages SET ${sets.join(", ")} WHERE message_id = ?`).run(...params);
}

export function markMessageRead(db, messageId, { asAgentFetch = false } = {}) {
  const message = db.prepare("SELECT to_session, to_name, envelope_mode, delivery_status FROM messages WHERE message_id = ?").get(messageId);
  if (!message) return false;
  const now = Date.now();
  const nextStatus = asAgentFetch || message.envelope_mode === "pointer" || message.delivery_status === "accepted_by_transport"
    ? "fetched_by_agent"
    : "read";
  const updated = db.prepare(`
    UPDATE messages
    SET read_at = COALESCE(read_at, ?),
        fetched_at = COALESCE(fetched_at, ?),
        delivery_status = CASE
          WHEN delivery_status IN ('sent','queued','woken','dispatching','accepted_by_transport','read') THEN ?
          ELSE delivery_status
        END
    WHERE message_id = ? AND (read_at IS NULL OR fetched_at IS NULL)
  `).run(now, now, nextStatus, messageId).changes > 0;
  if (updated && message.to_session) {
    setSessionUnreadCount(
      db,
      message.to_session,
      countUnread(db, { sessionId: message.to_session, name: message.to_name })
    );
  }
  return updated;
}

export function getUnreadMessages(db, { sessionId, name, markRead = false, room, crossRoom = false, skipQueuedPointers = false } = {}) {
  const filterByRoom = Boolean(room) && !crossRoom;
  const rows = filterByRoom
    ? db
        .prepare(
          `SELECT * FROM messages
           WHERE read_at IS NULL AND delivery_status != 'dispatching'
             AND (to_session = ? OR (to_session = to_name AND to_name = ?)) AND room = ?
           ORDER BY created_at ASC`
        )
        .all(sessionId, name || sessionId, room)
    : db
        .prepare(
          `SELECT * FROM messages
           WHERE read_at IS NULL AND delivery_status != 'dispatching' AND (to_session = ? OR (to_session = to_name AND to_name = ?))
           ORDER BY created_at ASC`
        )
        .all(sessionId, name || sessionId);
  // 已經交給 Codex Queue 的指標只由 hail read 消費。Queue 失敗時仍可走 Hook。
  const eligible = skipQueuedPointers ? rows.filter(row =>
    !(row.envelope_mode === "pointer" && row.delivery_status === "accepted_by_transport" && row.accepted_at &&
      row.receipt_detail?.startsWith('codex queue accepted'))
  ) : rows;
  if (!markRead) return eligible.map(hydrateMessage);

  const now = Date.now();
  const mark = db.prepare(`
    UPDATE messages
    SET read_at = ?,
        fetched_at = COALESCE(fetched_at, ?),
        delivery_status = CASE
          WHEN delivery_status = 'accepted_by_transport' OR envelope_mode = 'pointer' THEN 'fetched_by_agent'
          WHEN delivery_status IN ('sent','queued','woken','dispatching') THEN 'read'
          ELSE delivery_status
        END
    WHERE message_id = ? AND read_at IS NULL
  `);
  const messages = eligible
    .filter((row) => mark.run(now, now, row.message_id).changes > 0)
    .map((row) => hydrateMessage({
      ...row,
      read_at: now,
      fetched_at: row.fetched_at ?? now,
      delivery_status:
        row.delivery_status === "accepted_by_transport" || row.envelope_mode === "pointer"
          ? "fetched_by_agent"
          : ["sent", "queued", "woken", "dispatching"].includes(row.delivery_status)
            ? "read"
            : row.delivery_status,
    }));
  if (sessionId) {
    setSessionUnreadCount(db, sessionId, countUnread(db, { sessionId, name }));
  }
  return messages;
}

export function countUnread(db, { sessionId, name } = {}) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM messages
       WHERE read_at IS NULL AND delivery_status != 'dispatching' AND (to_session = ? OR (to_session = to_name AND to_name = ?))`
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
    role: row.role || "peer",
    sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
    taint_labels: safeJsonParse(row.taint_labels_json, []),
    delegation: row.delegation_json ? safeJsonParse(row.delegation_json, null) : null,
    capabilities: safeJsonParse(row.capabilities_json, []),
    name_is_default: row.name_is_default === undefined ? true : Boolean(row.name_is_default),
    last_activity_at: row.last_activity_at ?? null,
    current_tool: row.current_tool || "",
  };
}

function hydrateMessage(row) {
  return {
    ...row,
    sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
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

export function deserializeScheduleRow(row) {
  if (!row) return null;
  return {
    ...row,
    host_pid: Number(row.host_pid) || 0,
    host_birth_ms: Number(row.host_birth_ms) || 0,
    payload: safeJsonParse(row.payload_json, {}),
    interval_ms: row.interval_ms == null ? null : Number(row.interval_ms),
    if_idle: Boolean(row.if_idle),
    run_count: Number(row.run_count) || 0,
  };
}

export function createSchedule(db, schedule) {
  const now = Number(schedule.created_at) || Date.now();
  const scheduleId = String(schedule.schedule_id || `sch-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`);
  const intervalMs =
    schedule.interval_ms == null || Number(schedule.interval_ms) <= 0 ? null : Number(schedule.interval_ms);
  const nextRunAt = Number(schedule.next_run_at) || now + (intervalMs || 0);
  const payloadJson =
    typeof schedule.payload_json === "string"
      ? schedule.payload_json
      : JSON.stringify(schedule.payload ?? {});

  db.prepare(`
    INSERT INTO schedules (
      schedule_id, owner_session, owner_name, host_pid, host_birth_ms,
      room, workspace_type, workspace_target, mode, payload_json,
      next_run_at, interval_ms, if_idle, status, claimed_by, claimed_at,
      run_count, last_run_at, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, 0, NULL, '', ?, ?)
  `).run(
    scheduleId,
    String(schedule.owner_session),
    String(schedule.owner_name || ""),
    Number(schedule.host_pid) || 0,
    Number(schedule.host_birth_ms) || 0,
    String(schedule.room || "global"),
    String(schedule.workspace_type || ""),
    String(schedule.workspace_target || ""),
    String(schedule.mode || "message"),
    payloadJson,
    nextRunAt,
    intervalMs,
    schedule.if_idle ? 1 : 0,
    String(schedule.status || "active"),
    now,
    now
  );
  return getSchedule(db, scheduleId);
}

export function getSchedule(db, idOrPrefix) {
  const target = String(idOrPrefix || "").trim();
  if (!target) return null;
  const exact = db.prepare("SELECT * FROM schedules WHERE schedule_id = ?").get(target);
  if (exact) return deserializeScheduleRow(exact);

  const escaped = target.replace(/[\\%_]/g, "\\$&");
  const matches = db
    .prepare("SELECT * FROM schedules WHERE schedule_id LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 5")
    .all(`${escaped}%`);
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new HailError(`Ambiguous schedule id prefix "${target}" matches ${matches.length} schedules.`, {
      code: "ambiguous_schedule_id",
      retryable: false,
      details: { prefix: target, matches: matches.map((r) => r.schedule_id) },
    });
  }
  return deserializeScheduleRow(matches[0]);
}

export function listSchedules(db, { ownerSession, hostPid, hostBirthMs, includeAll = false, status } = {}) {
  const clauses = [];
  const params = [];
  if (ownerSession) {
    clauses.push("owner_session = ?");
    params.push(ownerSession);
  }
  if (hostPid !== undefined) {
    clauses.push("host_pid = ?");
    params.push(Number(hostPid) || 0);
  }
  if (hostBirthMs !== undefined) {
    clauses.push("host_birth_ms = ?");
    params.push(Number(hostBirthMs) || 0);
  }
  if (status) {
    clauses.push("status = ?");
    params.push(status);
  } else if (!includeAll) {
    clauses.push("status = 'active'");
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM schedules ${where} ORDER BY next_run_at ASC, created_at ASC`).all(...params);
  return rows.map(deserializeScheduleRow);
}

export function cancelSchedule(db, idOrPrefix, { reason = "" } = {}) {
  const existing = getSchedule(db, idOrPrefix);
  if (!existing) {
    throw new HailError(`Schedule not found: ${idOrPrefix}`, {
      code: "schedule_not_found",
      retryable: false,
      details: { schedule_id: idOrPrefix },
    });
  }
  const now = Date.now();
  db.prepare(`
    UPDATE schedules
    SET status = 'cancelled',
        claimed_by = '',
        claimed_at = NULL,
        last_error = CASE WHEN ? != '' THEN ? ELSE last_error END,
        updated_at = ?
    WHERE schedule_id = ? AND status = 'active'
  `).run(String(reason || ""), String(reason || ""), now, existing.schedule_id);
  return getSchedule(db, existing.schedule_id);
}

export function cancelSchedulesForOwner(db, ownerSession, reason = "session_ended") {
  if (!ownerSession) return 0;
  const now = Date.now();
  return db
    .prepare(`
      UPDATE schedules
      SET status = 'cancelled',
          claimed_by = '',
          claimed_at = NULL,
          last_error = ?,
          updated_at = ?
      WHERE owner_session = ? AND status = 'active'
    `)
    .run(String(reason || "session_ended"), now, String(ownerSession)).changes;
}

export function cancelSchedulesForHost(db, hostPid, hostBirthMs = 0, reason = "host_exited") {
  const pidNum = Number(hostPid) || 0;
  if (pidNum <= 0) return 0;
  const now = Date.now();
  return db
    .prepare(`
      UPDATE schedules
      SET status = 'cancelled',
          claimed_by = '',
          claimed_at = NULL,
          last_error = ?,
          updated_at = ?
      WHERE host_pid = ? AND host_birth_ms = ? AND status = 'active'
    `)
    .run(String(reason || "host_exited"), now, pidNum, Number(hostBirthMs) || 0).changes;
}

export function claimDueSchedules(
  db,
  { workerId = `wrk-${process.pid}`, hostPid, hostBirthMs, now = Date.now(), limit = 10, claimTtlMs = 60000 } = {}
) {
  const maxRows = Math.max(1, Number(limit) || 10);
  const staleBefore = now - Math.max(1000, Number(claimTtlMs) || 60000);
  db.exec("BEGIN IMMEDIATE");
  try {
    const clauses = [
      "status = 'active'",
      "next_run_at <= ?",
      "(claimed_by = '' OR claimed_at IS NULL OR claimed_at < ?)",
    ];
    const params = [now, staleBefore];
    if (hostPid !== undefined) {
      clauses.push("host_pid = ?");
      params.push(Number(hostPid) || 0);
      if (hostBirthMs !== undefined) {
        clauses.push("host_birth_ms = ?");
        params.push(Number(hostBirthMs) || 0);
      }
    }
    params.push(maxRows);
    const rows = db
      .prepare(`SELECT * FROM schedules WHERE ${clauses.join(" AND ")} ORDER BY next_run_at ASC, created_at ASC LIMIT ?`)
      .all(...params);
    const claimStmt = db.prepare(`
      UPDATE schedules
      SET claimed_by = ?, claimed_at = ?, updated_at = ?
      WHERE schedule_id = ?
        AND status = 'active'
        AND (claimed_by = '' OR claimed_at IS NULL OR claimed_at < ?)
    `);
    const claimed = [];
    for (const row of rows) {
      const res = claimStmt.run(String(workerId), now, now, row.schedule_id, staleBefore);
      if (res.changes > 0) {
        claimed.push(deserializeScheduleRow({ ...row, claimed_by: String(workerId), claimed_at: now, updated_at: now }));
      }
    }
    db.exec("COMMIT");
    return claimed;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function completeScheduleRun(
  db,
  scheduleId,
  { now = Date.now(), deferred = false, deferMs = 5000, error = "", fatal = false } = {}
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM schedules WHERE schedule_id = ?").get(scheduleId);
    if (!row || row.status !== "active") {
      db.exec("COMMIT");
      return deserializeScheduleRow(row);
    }
    if (deferred) {
      const nextAt = now + Math.max(250, Number(deferMs) || 5000);
      db.prepare(`
        UPDATE schedules
        SET claimed_by = '',
            claimed_at = NULL,
            next_run_at = ?,
            last_error = ?,
            updated_at = ?
        WHERE schedule_id = ? AND status = 'active'
      `).run(nextAt, String(error || ""), now, scheduleId);
    } else if (fatal) {
      db.prepare(`
        UPDATE schedules
        SET status = 'failed',
            claimed_by = '',
            claimed_at = NULL,
            last_run_at = ?,
            last_error = ?,
            updated_at = ?
        WHERE schedule_id = ? AND status = 'active'
      `).run(now, String(error || "schedule_failed"), now, scheduleId);
    } else if (row.interval_ms && Number(row.interval_ms) > 0) {
      const nextAt = now + Number(row.interval_ms);
      db.prepare(`
        UPDATE schedules
        SET status = 'active',
            claimed_by = '',
            claimed_at = NULL,
            run_count = run_count + 1,
            last_run_at = ?,
            next_run_at = ?,
            last_error = '',
            updated_at = ?
        WHERE schedule_id = ? AND status = 'active'
      `).run(now, nextAt, now, scheduleId);
    } else {
      db.prepare(`
        UPDATE schedules
        SET status = 'completed',
            claimed_by = '',
            claimed_at = NULL,
            run_count = run_count + 1,
            last_run_at = ?,
            last_error = '',
            updated_at = ?
        WHERE schedule_id = ? AND status = 'active'
      `).run(now, now, scheduleId);
    }
    db.exec("COMMIT");
    return getSchedule(db, scheduleId);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getNextScheduleTimeForHost(db, hostPid, hostBirthMs = 0) {
  const row =
    hostPid !== undefined && Number(hostPid) > 0
      ? db
          .prepare(
            "SELECT MIN(next_run_at) AS next_at FROM schedules WHERE status = 'active' AND host_pid = ? AND host_birth_ms = ?"
          )
          .get(Number(hostPid), Number(hostBirthMs) || 0)
      : db.prepare("SELECT MIN(next_run_at) AS next_at FROM schedules WHERE status = 'active'").get();
  return row && row.next_at != null ? Number(row.next_at) : null;
}
