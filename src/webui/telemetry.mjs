// Hail 唯讀 WebUI 遙測投影。
// 此模組只以 openReadOnlyStore() 存取 hail.db；不呼叫任何資料庫寫入函式。
import fs from "node:fs";
import path from "node:path";
import { HailError } from "../errors.mjs";
import { evaluateSessionLiveness, getRoomPolicy, openReadOnlyStore, resolveHomeDir } from "../store.mjs";
import { getCliVersion, runDoctor } from "../doctor.mjs";
import { inspectReceipt } from "../router.mjs";
import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../adapters/workspace/registry.mjs";
import { getMachinesPath, listMachines } from "../remote/machines.mjs";
import { listWebhooks } from "../adapters/webhook/config.mjs";

export const API_VERSION = 1;
export const DEFAULT_PORT = 4245;
export const DEFAULT_INTERVAL_MS = 1000;
export const MAX_INTERVAL_MS = 5000;
export const MAX_STREAMS = 8;
export const MAX_MESSAGE_LIMIT = 200;
export const DEFAULT_MESSAGE_LIMIT = 50;
export const DEFAULT_STREAM_MESSAGE_LIMIT = 50;
export const DOCTOR_CACHE_MS = 5000;
export const SCHEDULES_REASON = "schedules table not present in this database";
export const RELAYS_REASON = "no relay cursor files under ~/.hail/relays";

export const DELIVERY_STATUSES = new Set([
  "sent",
  "queued",
  "woken",
  "dispatching",
  "accepted_by_transport",
  "read",
  "fetched_by_agent",
  "replied",
  "failed",
  "queued_at_relay",
]);

const WORKSPACE_IDS = ["herdr", "orca", "acp-host", "osc"];
const CLOUDBOTS = [
  { id: "cloudbot:webhook", label: "Webhook", protocol: "HTTP Webhook", stage: "cloudbots.webhook-adapter" },
  { id: "cloudbot:dot", label: "OpenAI Dot (MCP Events)", protocol: "MCP Events", stage: "cloudbots.openai-dot-mcp-events" },
  { id: "cloudbot:duet", label: "Claude Duet (MCP Tasks)", protocol: "MCP Tasks", stage: "cloudbots.claude-duet-mcp-tasks" },
  { id: "cloudbot:muse", label: "Muse Bot", protocol: "polling", stage: "cloudbots.muse-bot-bridge" },
];
const DANGEROUS_KEYS = new Set([
  "csrf_token",
  "ls_address",
  "agentapi_exe",
  "token",
  "secret",
  "hmac_secret",
  "password",
  "passwd",
  "authorization",
  "api_key",
  "access_token",
]);

export function apiEnvelope(data = {}, now = Date.now()) {
  return {
    ok: true,
    api_version: API_VERSION,
    read_only: true,
    generated_at: now,
    ...data,
  };
}

export function redactText(value) {
  let text = String(value ?? "");
  text = text.replace(
    /\b(csrf[_-]?token|hmac[_-]?secret|secret|token|password|passwd|api[_-]?key|authorization|access[_-]?token|bearer)\b(\s*[:=]\s*)(["']?)([^\s"',;)]{3,})/gi,
    (_match, key, separator, quote) => `${key}${separator}${quote}[REDACTED]`
  );
  text = text.replace(/\bbearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [REDACTED]");
  text = text.replace(/\b(?:sk|tvly|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/gi, "[REDACTED]");
  text = text.replace(/[A-Fa-f0-9]{40,}/g, "[REDACTED]");
  return text;
}

export function textExcerpt(value, maxCodePoints = 120) {
  const folded = redactText(String(value ?? "").replace(/\s+/gu, " ").trim());
  const points = Array.from(folded);
  if (points.length <= maxCodePoints) return folded;
  return `${points.slice(0, maxCodePoints).join("")}…`;
}

function safeJsonParse(value, fallback) {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizeLimit(raw, fallback = DEFAULT_MESSAGE_LIMIT) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(String(raw))) return null;
  const value = Number(raw);
  return Math.min(Math.max(value, 1), MAX_MESSAGE_LIMIT);
}

function roomCanShowBody(db, message) {
  if (message.room !== "global") return false;
  if (Array.isArray(message.sensitivity_labels) && message.sensitivity_labels.length > 0) return false;
  try {
    const policy = getRoomPolicy(db, message.room);
    if (policy?.restricted) return false;
    if (policy?.sensitivity_labels?.length) return false;
  } catch (error) {
    // 舊版唯讀資料庫可能還沒有 room_acl；此時沿用 room 名稱與 message labels 的最嚴預設。
    if (!/no such table:\s*room_acl/i.test(String(error?.message || error))) throw error;
  }
  return true;
}

function mapReceipt(receipt, row, db, includeBody = false, relayData = null) {
  const m = row ? { ...row, ...receipt } : receipt;
  const sensitivityLabels = Array.isArray(m.sensitivity_labels)
    ? m.sensitivity_labels
    : safeJsonParse(m.sensitivity_labels_json, []);
  const canShowBody = Boolean(row && roomCanShowBody(db, { ...m, sensitivity_labels: sensitivityLabels }));
  const attachmentCount = Array.isArray(m.attachments)
    ? m.attachments.length
    : safeJsonParse(m.attachments_json, []).length;
  const hop = Number(m.hop_count ?? 1);
  const maxHops = Number(m.max_hops ?? 5);
  const result = {
    message_id: m.message_id,
    ask_id: m.ask_id ?? null,
    reply_to_id: m.reply_to_id ?? null,
    broadcast_id: m.broadcast_id ?? null,
    is_broadcast: Boolean(m.is_broadcast),
    from_session: m.from_session,
    from_name: redactText(m.from_name || ""),
    to_session: m.to_session,
    to_name: redactText(m.to_name || ""),
    room: redactText(m.room || "global"),
    envelope_mode: m.envelope_mode || "inline",
    delivery_status: m.delivery_status || "sent",
    expects_reply: Boolean(m.expects_reply),
    hop_count: hop,
    max_hops: maxHops,
    loop_guard_budget: hop >= maxHops ? "exhausted" : "ok",
    created_at: m.created_at ?? null,
    accepted_at: m.accepted_at ?? null,
    fetched_at: m.fetched_at ?? null,
    queued_at_relay: m.queued_at_relay ?? null,
    relayed_at: m.relayed_at ?? null,
    read_at: m.read_at ?? null,
    replied_at: m.replied_at ?? null,
    receipt_detail: redactText(m.receipt_detail || ""),
    attachment_count: attachmentCount,
    text_withheld: !canShowBody,
    text_excerpt: canShowBody ? textExcerpt(m.text) : null,
    room_ack_reached: deriveRoomAck(m.message_id, m.relayed_at, m.fetched_at, relayData),
  };
  if (includeBody && canShowBody) result.text = redactText(m.text);
  return result;
}

// 本機 DB 沒有 room_ack 時戳；只能由 relay 狀態檔的 pending_acks 反推：
// relayed 且已 fetched、且 id 不在任何 pending_acks 中（且 relay 狀態可讀）→ 視為已 ack。
function deriveRoomAck(messageId, relayedAt, fetchedAt, relayData) {
  if (!messageId) return false;
  if (relayedAt === null || relayedAt === undefined) return false;
  if (fetchedAt === null || fetchedAt === undefined) return false;
  if (!relayData?.available || !relayData.pendingAckIds) return false;
  return !relayData.pendingAckIds.has(messageId);
}

function timelineFor(message, relayData = null) {
  const status = message.delivery_status;
  const roomAckReached = message.room_ack_reached === true ||
    deriveRoomAck(message.message_id, message.relayed_at, message.fetched_at, relayData);
  return [
    { stage: "sent", at: message.created_at ?? null, reached: message.created_at != null },
    { stage: "queued", at: null, reached: status === "queued" || status === "queued_at_relay" },
    { stage: "queued_at_relay", at: message.queued_at_relay ?? null, reached: message.queued_at_relay != null },
    { stage: "relayed_at", at: message.relayed_at ?? null, reached: message.relayed_at != null },
    { stage: "accepted_by_transport", at: message.accepted_at ?? null, reached: message.accepted_at != null },
    { stage: "fetched_by_agent", at: message.fetched_at ?? null, reached: message.fetched_at != null },
    { stage: "room_ack", at: null, reached: roomAckReached },
    { stage: "replied", at: message.replied_at ?? null, reached: message.replied_at != null },
  ];
}

function isDangerousKey(key) {
  const normalized = String(key).toLowerCase();
  if (DANGEROUS_KEYS.has(normalized)) return true;
  return /(?:csrf[_-]?)?token$/.test(normalized) || /secret$/.test(normalized) ||
    /password|passwd|authorization|api[_-]?key|access[_-]?token/.test(normalized) ||
    /ls[_-]?address$/.test(normalized) || /agentapi[_-]?exe$/.test(normalized);
}

function safePublicObject(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(safePublicObject);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (isDangerousKey(key)) continue;
    out[key] = safePublicObject(child);
  }
  return out;
}

function workspaceFromRow(row) {
  const raw = String(row.workspace_type || "");
  return WORKSPACE_IDS.includes(raw) ? raw : "osc";
}

function projectSession(row) {
  const liveness = evaluateSessionLiveness(row);
  const status = row.status === "offline" || !liveness.live
    ? "offline"
    : ["thinking", "tool", "busy"].includes(row.status)
      ? "busy"
      : "live";
  return {
    id: `session:${row.session_id}`,
    kind: "session",
    label: redactText(row.name || row.session_id),
    status,
    session_id: row.session_id,
    harness: row.harness || "unknown",
    workspace_type: workspaceFromRow(row),
    workspace_target: redactText(row.workspace_target || ""),
    cwd: redactText(row.cwd || ""),
    room: redactText(row.room || "global"),
    pid: row.pid ?? null,
    liveness,
    unread_count: Number(row.unread_count || 0),
    capabilities: safePublicObject(safeJsonParse(row.capabilities_json, [])),
    id_source: row.id_source || "",
    pid_source: row.pid_source || "",
    name_is_default: Boolean(row.name_is_default),
  };
}

function defaultGateway(hostId) {
  return {
    id: `gateway:${hostId}`,
    label: "Local Gateway",
    present: false,
    optional: true,
    mode: "relay+webui",
    status: "unavailable",
    cursor: null,
    queued_at_relay: 0,
  };
}

function readGatewaySnapshot(homeDir, hostId = "this-host", { rootFallback = true } = {}) {
  const filePath = path.join(homeDir, "gateway.json");
  if (!fs.existsSync(filePath)) return defaultGateway(hostId);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const scoped = parsed?.hosts?.[hostId] || parsed?.[hostId];
    const root = scoped || (rootFallback ? (parsed?.local_gateway || parsed || {}) : {});
    const statuses = new Set(["ok", "degraded", "offline", "unavailable"]);
    const status = statuses.has(root.status) ? root.status : root.connected === true ? "ok" : "unavailable";
    const cursor = typeof root.cursor === "string" || typeof root.cursor === "number" ? redactText(String(root.cursor)) : null;
    const queued = Number(root.queued_at_relay);
    const present = Boolean(scoped) || (rootFallback && parsed && typeof parsed === "object");
    if (!present) return defaultGateway(hostId);
    return {
      ...defaultGateway(hostId),
      present: true,
      status,
      cursor,
      queued_at_relay: Number.isFinite(queued) && queued > 0 ? Math.floor(queued) : 0,
    };
  } catch {
    return { ...defaultGateway(hostId), present: true, status: "degraded" };
  }
}

function relayEdgeStatus(host, hub) {
  if (host.status === "offline") return "offline";
  if (!hub.available) return "unavailable";
  if (host.gateway.present && host.gateway.status === "ok") return "active";
  if (host.relay) return "active";
  return "unavailable";
}

function safeSshTarget(value) {
  const raw = redactText(String(value || ""));
  try {
    const url = new URL(raw);
    if (url.protocol === "ssh:" || url.protocol === "http:" || url.protocol === "https:") {
      url.username = "";
      url.password = "";
      return `${url.protocol}//${url.host}`;
    }
  } catch {
    // OpenSSH host/user@host 格式不是 URL；只做已知秘密樣式遮罩。
  }
  return raw;
}

function buildTopology({ db, storeExists, homeDir, workspaceRegistry, harnessRegistry, now = Date.now() }) {
  const workspaceCapabilities = new Map(workspaceRegistry.list().map((item) => [item.id, Boolean(item.supportsDraftWait)]));
  const sessions = db
    ? db.prepare("SELECT * FROM sessions ORDER BY last_seen_at DESC, session_id ASC").all().map(projectSession)
    : [];
  const machinePath = getMachinesPath(homeDir);
  const machines = listMachines(homeDir);
  const relayData = parseRelayFiles(homeDir, now);
  const relayList = relayData.relays;
  const mcpMachines = machines.filter((m) => (m.transport || "") === "mcp" || Boolean(m.hub));
  const latestRelay = relayList.slice().sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0) || a.hub.localeCompare(b.hub))[0] || null;
  const localSessions = sessions;
  const localGateway = readGatewaySnapshot(homeDir);
  const localHost = {
    id: "host:this-host",
    host_id: "this-host",
    label: "this-host",
    role: "local",
    status: "online",
    transport_kind: "local",
    reachable: true,
    gateway: localGateway,
    workspaces: WORKSPACE_IDS.map((workspace) => ({
      workspace,
      supports_draft_wait: Boolean(workspaceCapabilities.get(workspace)),
      sessions: localSessions.filter((session) => session.workspace_type === workspace),
    })),
  };

  const remoteHosts = machines.map((machine) => {
    const hostId = redactText(String(machine.name || ""));
    const gateway = readGatewaySnapshot(homeDir, hostId, { rootFallback: false });
    const rawHub = machine.hub ? String(machine.hub) : null;
    const redactedHub = rawHub ? redactText(rawHub) : null;
    const relay = relayList.find((r) =>
      (redactedHub && r.hub === redactedHub) ||
      r.machine === hostId ||
      r.hub === hostId
    ) || null;
    const status = gateway.present && gateway.status === "offline"
      ? "offline"
      : gateway.present && gateway.status === "ok"
        ? "online"
        : "configured";
    const workspaces = WORKSPACE_IDS.map((workspace) => ({
      workspace,
      supports_draft_wait: Boolean(workspaceCapabilities.get(workspace)),
      sessions: [],
    }));
    return {
      id: `host:${hostId}`,
      host_id: hostId,
      label: hostId,
      role: "remote",
      status,
      transport_kind: machine.transport || (machine.via ? "via" : machine.ssh ? "ssh" : "relay"),
      ...(machine.ssh ? { ssh: safeSshTarget(machine.ssh) } : {}),
      ...(redactedHub ? { hub: redactedHub } : {}),
      ...(relay ? { relay } : {}),
      reachable: status === "online" ? true : status === "offline" ? false : null,
      gateway,
      workspaces,
    };
  });
  const hosts = [localHost, ...remoteHosts];
  const webhookNodes = (() => {
    try {
      return listWebhooks(homeDir);
    } catch {
      return [];
    }
  })();
  const webhookConfigured = webhookNodes.length;
  const webhookAliases = webhookNodes.map((node) => redactText(node.alias || "")).filter(Boolean).sort();
  const hasWebhookAdapter = Boolean(harnessRegistry && harnessRegistry.list().some((item) => item.id === "webhook"));
  const webhookAvailable = hasWebhookAdapter && webhookConfigured > 0;
  const hub = {
    id: "hub",
    kind: "hub",
    label: "Cloud Relay Hub",
    available: relayData.available,
    status: relayData.available ? "ok" : "unavailable",
    cursor: latestRelay?.last_cursor ?? null,
    updated_at: latestRelay?.updated_at ?? null,
    age_ms: latestRelay?.age_ms ?? null,
    reason: relayData.available
      ? null
      : mcpMachines.length > 0
        ? "mcp hub configured but no relay cursor state under ~/.hail/relays yet"
        : RELAYS_REASON,
  };
  const cloudbots = CLOUDBOTS.map((cloudbot) => {
    if (cloudbot.id === "cloudbot:webhook") {
      return {
        id: cloudbot.id,
        kind: "cloudbot",
        label: cloudbot.label,
        protocol: cloudbot.protocol,
        available: webhookAvailable,
        status: webhookAvailable ? "ok" : "unavailable",
        reason: webhookAvailable
          ? null
          : !hasWebhookAdapter
            ? "webhook harness adapter not registered"
            : "webhook adapter available but no webhook nodes configured (~/.hail/webhooks.json)",
        configured_count: webhookConfigured,
        aliases: webhookAliases,
        rate_limit: null,
      };
    }
    return {
      id: cloudbot.id,
      kind: "cloudbot",
      label: cloudbot.label,
      protocol: cloudbot.protocol,
      available: false,
      status: "unavailable",
      reason: `${cloudbot.stage} not implemented`,
      configured_count: 0,
      aliases: [],
      rate_limit: null,
    };
  });
  const edges = [];
  for (const host of hosts) {
    const status = relayEdgeStatus(host, hub);
    const cursor = host.relay?.last_cursor ?? host.gateway.cursor ?? null;
    edges.push({
      from: host.id,
      to: hub.id,
      kind: "relay",
      status,
      label: status === "offline" && host.gateway.queued_at_relay > 0
        ? `queued_at_relay ×${host.gateway.queued_at_relay}`
        : status === "active"
          ? `cursor ${cursor || "—"}`
          : "",
      cursor,
      queued_at_relay: host.gateway.queued_at_relay,
    });
  }
  for (const cloudbot of cloudbots) {
    edges.push({
      from: hub.id,
      to: cloudbot.id,
      kind: "serves",
      status: cloudbot.available ? "active" : "unavailable",
      label: cloudbot.protocol,
    });
  }
  for (const host of remoteHosts) {
    if (!["ssh", "via"].includes(host.transport_kind)) continue;
    const status = host.status === "offline" ? "offline" : host.status === "online" ? "active" : "unavailable";
    edges.push({
      from: localHost.id,
      to: host.id,
      kind: "direct",
      transport_kind: host.transport_kind,
      status,
      label: host.transport_kind,
    });
  }
  return apiEnvelope({
    hosts,
    hub,
    cloudbots,
    edges,
    sources: {
      sessions: storeExists ? "ok" : "empty",
      machines: remoteHosts.length > 0 ? "ok" : "empty",
      relays: relayData.available ? "ok" : "unavailable",
      schedules: db && hasTable(db, "schedules") ? "ok" : "unavailable",
      cloudbots: cloudbots.some((cloudbot) => cloudbot.available) ? "ok" : "unavailable",
    },
  }, now);
}

function parseRelayFiles(homeDir, now = Date.now()) {
  const relayDir = path.join(homeDir, "relays");
  const empty = { available: false, reason: RELAYS_REASON, relays: [], pendingAckIds: new Set() };
  if (!fs.existsSync(relayDir)) return empty;
  let files;
  try {
    files = fs.readdirSync(relayDir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".json"));
  } catch {
    return empty;
  }
  const relays = [];
  const pendingAckIds = new Set();
  for (const entry of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(relayDir, entry.name), "utf8"));
      const hub = redactText(typeof parsed.hub === "string" ? parsed.hub : path.basename(entry.name, ".json"));
      const machine = typeof parsed.machine === "string" && parsed.machine ? redactText(parsed.machine) : null;
      const cursor = parsed.last_cursor ?? parsed.cursor ?? null;
      const updatedAt = Number(parsed.updated_at ?? parsed.updatedAt ?? 0) || null;
      const pending = Array.isArray(parsed.pending_acks)
        ? parsed.pending_acks.filter((item) => typeof item === "string" && item)
        : [];
      for (const id of pending) pendingAckIds.add(id);
      relays.push({
        hub,
        machine,
        last_cursor: cursor === null ? null : redactText(String(cursor)),
        updated_at: updatedAt,
        age_ms: updatedAt ? Math.max(0, now - updatedAt) : null,
        pending_ack_count: pending.length,
      });
    } catch {
      // 壞掉的快照不外洩錯誤內文，也不會阻止其他面板載入。
    }
  }
  relays.sort((a, b) => a.hub.localeCompare(b.hub));
  if (relays.length === 0) return empty;
  return { available: true, relays, pendingAckIds };
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function columnNames(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
}

function projectSchedule(row, db) {
  const owner = row.owner_name || (row.owner_session
    ? db.prepare("SELECT name FROM sessions WHERE session_id = ?").get(row.owner_session)?.name || row.owner_session
    : null);
  return {
    schedule_id: redactText(row.schedule_id ?? ""),
    owner_session: row.owner_session ?? null,
    owner_name: redactText(owner || ""),
    mode: row.mode ?? null,
    next_run_at: row.next_run_at ?? null,
    interval_ms: row.interval_ms ?? null,
    if_idle: Boolean(row.if_idle),
    status: row.status ?? null,
    last_error: redactText(row.last_error || ""),
    created_at: row.created_at ?? null,
  };
}

function readSchedules(db, now) {
  if (!db || !hasTable(db, "schedules")) {
    return apiEnvelope({ available: false, reason: SCHEDULES_REASON, items: [] }, now);
  }
  const columns = columnNames(db, "schedules");
  const allowed = ["schedule_id", "owner_session", "owner_name", "mode", "next_run_at", "interval_ms", "if_idle", "status", "last_error", "created_at"];
  const selected = allowed.filter((key) => columns.has(key));
  if (!selected.includes("schedule_id")) {
    return apiEnvelope({ available: false, reason: "schedules schema is incomplete", items: [] }, now);
  }
  const rows = db.prepare(`SELECT ${selected.join(", ")} FROM schedules ORDER BY next_run_at ASC LIMIT 200`).all();
  return apiEnvelope({ available: true, items: rows.map((row) => projectSchedule(row, db)) }, now);
}

function projectHook(hook) {
  const out = {};
  for (const key of ["path", "exists", "status", "issues", "legacy_commands", "bridge_version", "cli_version", "version_drift"]) {
    if (key in (hook || {})) out[key] = safePublicObject(hook[key]);
  }
  return out;
}

function wakeMatrix(harnessRegistry, workspaceRegistry) {
  const harnesses = harnessRegistry.list().filter((item) => item.id !== "webhook").map((item) => item.id);
  const workspaces = workspaceRegistry.list().map((item) => item.id);
  const cells = [];
  for (const h of harnesses) {
    for (const w of workspaces) {
      let verdict = "push";
      let via = "harness";
      let note = "";
      if (h === "codex") {
        verdict = "queue";
        note = "harness codex queue --thread";
      } else if (h === "claude-code") {
        if (w === "herdr") {
          verdict = "push";
          via = "workspace";
          note = "workspace hc send --if idle";
        } else if (w === "acp-host") {
          verdict = "push";
          via = "workspace";
          note = "host-side watcher";
        } else {
          verdict = "hook_drain";
          via = "none";
          note = "活躍 asyncRewake waiter 時 runtime 可能為 push";
        }
      }
      cells.push({ harness: h, workspace: w, verdict, via, note });
    }
  }
  return { harness: harnesses, workspace: workspaces, cells };
}

export function createWebUiTelemetry({
  explicitHome,
  env = process.env,
  harnessRegistry = createHarnessRegistry(),
  workspaceRegistry = createWorkspaceRegistry(),
} = {}) {
  const homeDir = resolveHomeDir(explicitHome);
  let doctorCache = null;
  let doctorCachedAt = 0;

  function getDoctor() {
    const now = Date.now();
    if (!doctorCache || now - doctorCachedAt >= DOCTOR_CACHE_MS) {
      doctorCache = runDoctor({ explicitHome, env, workspaceRegistry });
      doctorCachedAt = now;
    }
    return doctorCache;
  }

  function withStore(callback) {
    const store = openReadOnlyStore(explicitHome);
    try {
      return callback(store.db, store.exists);
    } finally {
      store.close();
    }
  }

  function health() {
    const store = openReadOnlyStore(explicitHome);
    try {
      return apiEnvelope({
        cli_version: getCliVersion(),
        store_exists: store.exists,
        home_dir: store.homeDir,
        db_path: store.dbPath,
      });
    } finally {
      store.close();
    }
  }

  function deployment() {
    const report = getDoctor();
    const hooks = {
      claude: projectHook(report.hooks.claude),
      codex: projectHook(report.hooks.codex),
      antigravity: projectHook(report.hooks.antigravity),
      pi: projectHook(report.hooks.pi),
    };
    return apiEnvelope({
      status: report.status,
      cli_version: report.cli_version,
      storage: safePublicObject(report.storage),
      hooks,
      sessions: safePublicObject(report.sessions),
      wake_matrix: wakeMatrix(harnessRegistry, workspaceRegistry),
    });
  }

  function topology() {
    return withStore((db, exists) => buildTopology({
      db,
      storeExists: exists,
      homeDir,
      workspaceRegistry,
      harnessRegistry,
      now: Date.now(),
    }));
  }

  function messages({ searchParams, includeBody = false } = {}) {
    const limit = normalizeLimit(searchParams?.get("limit"), DEFAULT_MESSAGE_LIMIT);
    if (limit === null) throw new WebUiError("limit must be an integer from 1 to 200", "invalid_args", false);
    const include = includeBody ? "body" : searchParams?.get("include") || "summary";
    if (!new Set(["summary", "body"]).has(include)) throw new WebUiError("include must be summary or body", "invalid_args", false);
    const room = searchParams?.get("room");
    const statusRaw = searchParams?.get("status");
    const statuses = statusRaw ? statusRaw.split(",").map((value) => value.trim()).filter(Boolean) : [];
    if (statuses.some((status) => !DELIVERY_STATUSES.has(status))) throw new WebUiError("status contains an unknown delivery status", "invalid_args", false);
    const askId = searchParams?.get("ask_id");
    const broadcastId = searchParams?.get("broadcast_id");
    const session = searchParams?.get("session");
    const relayData = parseRelayFiles(homeDir, Date.now());
    return withStore((db) => {
      if (!db) return apiEnvelope({ count: 0, items: [] });
      const where = [];
      const params = [];
      if (room && room !== "all") { where.push("room = ?"); params.push(room); }
      if (askId) { where.push("ask_id = ?"); params.push(askId); }
      if (broadcastId) { where.push("broadcast_id = ?"); params.push(broadcastId); }
      if (session) {
        where.push("(from_session = ? OR to_session = ? OR from_name = ? OR to_name = ?)");
        params.push(session, session, session, session);
      }
      if (statuses.length) {
        where.push(`delivery_status IN (${statuses.map(() => "?").join(",")})`);
        params.push(...statuses);
      }
      const predicate = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = db.prepare(`SELECT * FROM messages ${predicate} ORDER BY created_at DESC, message_id DESC LIMIT ?`).all(...params, limit);
      const items = rows.map((row) => mapReceipt(row, row, db, include === "body", relayData));
      return apiEnvelope({ count: items.length, items });
    });
  }

  function messageDetail(id, { includeBody = false } = {}) {
    if (!id) throw new WebUiError("Message or broadcast ID is required", "invalid_args", false);
    const relayData = parseRelayFiles(homeDir, Date.now());
    return withStore((db) => {
      if (!db) throw new WebUiError(`Message or broadcast not found: ${id}`, "not_found", false);
      const receiptResult = inspectReceipt({ db, homeDir }, id);
      if (receiptResult.kind === "broadcast") {
        const recipientRows = db.prepare("SELECT * FROM messages WHERE broadcast_id = ? ORDER BY created_at ASC").all(receiptResult.broadcast_id);
        const recipients = recipientRows.map((row) => mapReceipt(row, row, db, false, relayData));
        const suppressionRows = hasTable(db, "broadcast_suppressions")
          ? db.prepare("SELECT * FROM broadcast_suppressions WHERE broadcast_id = ? ORDER BY created_at ASC").all(receiptResult.broadcast_id)
          : [];
        return apiEnvelope({
          ...safePublicObject(receiptResult),
          recipients,
          suppressions: suppressionRows.map((row) => projectSuppression(row, db)),
        });
      }
      const receipt = receiptResult.receipt;
      const row = db.prepare("SELECT * FROM messages WHERE message_id = ? LIMIT 1").get(receipt.message_id);
      const projected = mapReceipt(receipt, row, db, includeBody, relayData);
      return apiEnvelope({ kind: "message", receipt: projected, timeline: timelineFor(projected, relayData) });
    });
  }

  function loopGuard() {
    return withStore((db) => {
      if (!db || !hasTable(db, "broadcast_suppressions")) return apiEnvelope({ suppressions: [] });
      const rows = db.prepare(`
        SELECT bs.*,
          recipient.name AS recipient_name,
          sender.name AS sender_name
        FROM broadcast_suppressions AS bs
        LEFT JOIN sessions AS recipient ON recipient.session_id = bs.recipient_session
        LEFT JOIN sessions AS sender ON sender.session_id = bs.sender_session
        ORDER BY bs.created_at DESC
        LIMIT 100
      `).all();
      return apiEnvelope({ suppressions: rows.map((row) => projectSuppression(row)) });
    });
  }

  function schedules() {
    return withStore((db) => readSchedules(db, Date.now()));
  }

  function relays() {
    const data = parseRelayFiles(homeDir, Date.now());
    if (!data.available) return apiEnvelope({ available: false, reason: data.reason, relays: [] });
    return apiEnvelope({ available: true, relays: data.relays });
  }

  function snapshot() {
    const now = Date.now();
    const d = deployment();
    const t = topology();
    const m = messages({ searchParams: new URLSearchParams(`limit=${DEFAULT_STREAM_MESSAGE_LIMIT}`) });
    const g = loopGuard();
    return {
      deployment: { ...d, generated_at: now },
      topology: { ...t, generated_at: now },
      messages: { ...apiEnvelope({ count: m.count, items: m.items }, now) },
      loop_guard: { ...g, generated_at: now },
    };
  }

  return { homeDir, health, deployment, topology, messages, messageDetail, loopGuard, schedules, relays, snapshot };
}

export class WebUiError extends HailError {
  constructor(message, code = "internal_error", retryable = false, details) {
    super(message, { code, retryable, details });
    this.name = "WebUiError";
  }
}

function projectSuppression(row, db) {
  let recipientName = redactText(row.recipient_name || row.recipient_session || "");
  let senderName = redactText(row.sender_name || row.sender_session || "");
  if (db && !row.recipient_name && row.recipient_session) {
    recipientName = redactText(db.prepare("SELECT name FROM sessions WHERE session_id = ?").get(row.recipient_session)?.name || row.recipient_session);
  }
  if (db && !row.sender_name && row.sender_session) {
    senderName = redactText(db.prepare("SELECT name FROM sessions WHERE session_id = ?").get(row.sender_session)?.name || row.sender_session);
  }
  return {
    broadcast_id: row.broadcast_id,
    message_id: row.message_id,
    recipient_session: row.recipient_session,
    recipient_name: recipientName,
    sender_session: row.sender_session,
    sender_name: senderName,
    created_at: row.created_at ?? null,
    reply_used_at: row.reply_used_at ?? null,
  };
}
