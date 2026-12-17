#!/usr/bin/env node
// dev/prototypes/webui-dashboard/selfcheck.mjs
// 確定性自檢（零外部依賴、不開瀏覽器）：
//   - index.html 結構、import map 目標與零外部 CDN 引用
//   - import map 內容 sha256 ≡ serve.mjs CSP hash
//   - 三情境 fixture 形狀對齊 dev/specs/webui.dashboard.md §3/§4
//   - prototype 資產 SHA-256（approved_rev 基準）
//
// 用法：node dev/prototypes/webui-dashboard/selfcheck.mjs

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture, SCENARIOS } from "./fixtures.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

let failures = 0;
let passed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

const REQUIRED_FILES = [
  "index.html",
  "app.js",
  "ui.js",
  "fixtures.js",
  "theme.css",
  "serve.mjs",
  "views/deployment.js",
  "views/topology.js",
  "views/messages.js",
  "vendor/preact.module.js",
  "vendor/preact-hooks.module.js",
  "vendor/htm.module.js",
];

/* ---------- 1. 檔案與 HTML 結構 ---------- */

for (const rel of REQUIRED_FILES) check(`file exists: ${rel}`, exists(rel));

const htmlText = read("index.html");
check("index.html: lang=zh-Hant", /<html lang="zh-Hant">/.test(htmlText));
check("index.html: single #app mount", (htmlText.match(/<div id="app">/g) || []).length === 1);
check("index.html: module entry ./app.js", /<script type="module" src="\.\/app\.js"><\/script>/.test(htmlText));
check("index.html: css link ./theme.css", /<link rel="stylesheet" href="\.\/theme\.css" \/>/.test(htmlText));
check("index.html: zero external URLs (no CDN)", !/https?:\/\//.test(htmlText));

const imMatch = htmlText.match(/<script type="importmap">([\s\S]*?)<\/script>/);
check("index.html: inline importmap present", Boolean(imMatch));

let importMap = null;
if (imMatch) {
  try {
    importMap = JSON.parse(imMatch[1]);
  } catch (err) {
    check("importmap: valid JSON", false, err.message);
  }
}
check("importmap: valid JSON", Boolean(importMap));
if (importMap) {
  const entries = Object.entries(importMap.imports || {});
  check("importmap: 3 specifiers (preact, preact/hooks, htm)", entries.length === 3, entries.map(([k]) => k).join(","));
  for (const [spec, target] of entries) {
    const rel = target.replace(/^\.\//, "");
    check(`importmap: ${spec} -> ${target} exists`, exists(rel));
  }
}

// CSP import-map hash 必須與 serve.mjs 一致
if (imMatch) {
  const hash = `sha256-${crypto.createHash("sha256").update(imMatch[1], "utf8").digest("base64")}`;
  const serveText = read("serve.mjs");
  check("serve.mjs: CSP importmap hash matches index.html", serveText.includes(hash), hash);
}

/* ---------- 2. Fixture 形狀（spec §3 / §4） ---------- */

const REQUIRED_ITEM_FIELDS = [
  "message_id",
  "ask_id",
  "reply_to_id",
  "broadcast_id",
  "is_broadcast",
  "from_session",
  "from_name",
  "to_session",
  "to_name",
  "room",
  "envelope_mode",
  "delivery_status",
  "expects_reply",
  "hop_count",
  "max_hops",
  "loop_guard_budget",
  "created_at",
  "accepted_at",
  "fetched_at",
  "read_at",
  "replied_at",
  "receipt_detail",
  "attachment_count",
  "text_excerpt",
  "text_withheld",
];

const DENYLIST_KEYS = [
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
];

const VALID_STATUS = new Set([
  "sent",
  "queued",
  "woken",
  "dispatching",
  "accepted_by_transport",
  "read",
  "fetched_by_agent",
  "replied",
  "failed",
]);
const WORKSPACE_IDS = new Set(["herdr", "orca", "acp-host", "osc"]);

function scanDenylistKeys(value, trail = "$", hits = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanDenylistKeys(v, `${trail}[${i}]`, hits));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (DENYLIST_KEYS.includes(k.toLowerCase())) hits.push(`${trail}.${k}`);
      scanDenylistKeys(v, `${trail}.${k}`, hits);
    }
  }
  return hits;
}

for (const sc of SCENARIOS) {
  const fx = buildFixture(sc.id, NOW);
  const tag = `[${sc.id}]`;

  check(`${tag} fixture sections`, ["health", "deployment", "topology", "messages", "loopGuard", "schedules", "relays"].every((k) => k in fx));

  // deployment / wake matrix
  const wm = fx.deployment.wake_matrix;
  check(`${tag} wake_matrix has 5 harness x 4 workspace = 20 cells`, wm.cells.length === 20 && wm.harness.length === 5 && wm.workspace.length === 4);
  check(
    `${tag} wake_matrix cells cover all combos`,
    wm.harness.every((h) => wm.workspace.every((w) => wm.cells.some((c) => c.harness === h && c.workspace === w)))
  );
  check(`${tag} hooks keys`, ["claude", "codex", "antigravity", "pi"].every((k) => k in fx.deployment.hooks));

  // topology v2（三區星狀：hosts / hub / cloudbots / edges）
  const topo = fx.topology;
  check(`${tag} topology hosts include this-host`, Array.isArray(topo.hosts) && topo.hosts.some((h) => h.role === "local" && h.host_id === "this-host"));
  let hostsOk = true;
  let gwOk = true;
  let wsOk = true;
  for (const h of topo.hosts) {
    if (!h.id || !h.host_id || !h.label || !h.role || !["configured", "online", "offline"].includes(h.status) || !h.transport_kind) hostsOk = false;
    if (h.role === "remote" && !["ssh", "via"].includes(h.transport_kind)) hostsOk = false;
    if (h.transport_kind === "via" && ("via" in h || "remoteCmd" in h)) hostsOk = false;
    const g = h.gateway;
    if (
      !g ||
      !g.id ||
      typeof g.present !== "boolean" ||
      g.optional !== true ||
      g.mode !== "relay+webui" ||
      !["ok", "degraded", "offline", "unavailable"].includes(g.status) ||
      !("cursor" in g) ||
      typeof g.queued_at_relay !== "number"
    ) {
      gwOk = false;
    }
    if (!Array.isArray(h.workspaces) || h.workspaces.length !== 4) wsOk = false;
    for (const w of h.workspaces || []) {
      if (!WORKSPACE_IDS.has(w.workspace)) wsOk = false;
      if (typeof w.supports_draft_wait !== "boolean" || !Array.isArray(w.sessions)) wsOk = false;
      for (const s of w.sessions || []) {
        if (!s.id || !s.label || !s.harness || !["live", "busy", "offline"].includes(s.status)) wsOk = false;
        if (s.workspace_type !== w.workspace) wsOk = false;
        if (!s.session_id || !s.cwd || !s.liveness) wsOk = false;
      }
    }
  }
  check(`${tag} topology hosts well-formed`, hostsOk);
  check(`${tag} topology gateway fields well-formed`, gwOk);
  check(`${tag} topology workspaces: 4 containers per host with agent fields`, wsOk);
  check(
    `${tag} hub node fields (id/available/cursor/reason)`,
    Boolean(topo.hub) && topo.hub.id === "hub" && typeof topo.hub.available === "boolean" && "cursor" in topo.hub && (topo.hub.available || typeof topo.hub.reason === "string")
  );
  check(
    `${tag} cloudbots = 4 with label/protocol/available`,
    Array.isArray(topo.cloudbots) && topo.cloudbots.length === 4 && topo.cloudbots.every((c) => c.id.startsWith("cloudbot:") && c.label && c.protocol && typeof c.available === "boolean")
  );
  check(`${tag} cloudbots all unavailable (MVP honest)`, topo.cloudbots.every((c) => c.available === false));
  const ids = new Set([...topo.hosts.map((h) => h.id), topo.hub.id, ...topo.cloudbots.map((c) => c.id)]);
  check(`${tag} topology edges reference existing ids`, topo.edges.every((e) => ids.has(e.from) && ids.has(e.to)));
  check(
    `${tag} each host has a relay edge to hub`,
    topo.hosts.every((h) => topo.edges.some((e) => e.from === h.id && e.to === topo.hub.id && e.kind === "relay"))
  );
  check(
    `${tag} each cloudbot has a serves edge from hub`,
    topo.cloudbots.every((c) => topo.edges.some((e) => e.from === topo.hub.id && e.to === c.id && e.kind === "serves"))
  );
  check(
    `${tag} remote hosts have direct host links`,
    topo.hosts.filter((h) => h.role === "remote").every((h) => topo.edges.some((e) => e.kind === "direct" && (e.from === h.id || e.to === h.id)))
  );
  check(
    `${tag} direct edges carry transport_kind + status`,
    topo.edges.filter((e) => e.kind === "direct").every((e) => ["ssh", "via"].includes(e.transport_kind) && ["active", "offline"].includes(e.status))
  );
  check(`${tag} all edge status in enum (active/offline/unavailable)`, topo.edges.every((e) => ["active", "offline", "unavailable"].includes(e.status)));
  check(`${tag} sources keys`, ["sessions", "machines", "relays", "schedules", "cloudbots"].every((k) => k in topo.sources));

  // messages
  const items = fx.messages.items;
  check(`${tag} messages.count === items.length`, fx.messages.count === items.length, String(items.length));
  let itemShapeOk = true;
  let budgetOk = true;
  let restrictedOk = true;
  let globalOk = true;
  let statusOk = true;
  let idsUnique = new Set(items.map((m) => m.message_id)).size === items.length;
  for (const m of items) {
    for (const f of REQUIRED_ITEM_FIELDS) if (!(f in m)) itemShapeOk = false;
    if (!VALID_STATUS.has(m.delivery_status)) statusOk = false;
    const exhausted = Number(m.hop_count) >= Number(m.max_hops);
    if (m.loop_guard_budget !== (exhausted ? "exhausted" : "ok")) budgetOk = false;
    if (m.room !== "global") {
      // 受限房：必須 withheld、不得帶 text_excerpt / text
      if (m.text_withheld !== true || m.text_excerpt !== null || "text" in m) restrictedOk = false;
    } else {
      if (typeof m.text_excerpt !== "string" || m.text_excerpt.length === 0) globalOk = false;
      if (m.text_withheld !== false) globalOk = false;
      // 摘要上限 120 code points + 省略號
      if ([...m.text_excerpt].length > 121) globalOk = false;
    }
  }
  check(`${tag} messages.items required fields`, itemShapeOk);
  check(`${tag} messages.message_id unique`, idsUnique);
  check(`${tag} messages.delivery_status in enum`, statusOk);
  check(`${tag} loop_guard_budget consistent (hop>=max -> exhausted)`, budgetOk);
  check(`${tag} restricted-room rule (text_withheld, no text_excerpt/text)`, restrictedOk);
  check(`${tag} global-room excerpt present & <= 121 code points`, globalOk);
  const exhaustedCount = items.filter((m) => m.loop_guard_budget === "exhausted").length;
  check(`${tag} has exhausted example unless empty`, sc.id === "empty" ? exhaustedCount === 0 : exhaustedCount >= 1);

  // loopGuard
  check(`${tag} suppressions array`, Array.isArray(fx.loopGuard.suppressions));
  check(
    `${tag} suppressions reference existing broadcast ids or placeholders`,
    fx.loopGuard.suppressions.every((s) => typeof s.broadcast_id === "string" && s.broadcast_id.length > 0 && "reply_used_at" in s)
  );

  // degraded endpoints
  check(`${tag} schedules available=false + reason`, fx.schedules.available === false && typeof fx.schedules.reason === "string" && fx.schedules.items.length === 0);
  check(
    `${tag} relays honest availability shape`,
    fx.relays.available === true
      ? Array.isArray(fx.relays.relays) && fx.relays.relays.length > 0
      : typeof fx.relays.reason === "string" && Array.isArray(fx.relays.relays) && fx.relays.relays.length === 0
  );

  // 結構 denylist（JSON 鍵名）
  const hits = scanDenylistKeys(fx);
  check(`${tag} no denylist keys anywhere`, hits.length === 0, hits.slice(0, 3).join(", "));
}

// 每個情境的代表性斷言
const healthy = buildFixture("healthy", NOW);
const attention = buildFixture("attention", NOW);
const federated = buildFixture("federated", NOW);
const empty = buildFixture("empty", NOW);
check("[healthy] status ok & store exists", healthy.deployment.status === "ok" && healthy.health.store_exists === true);
check("[attention] status warn, version drift & unread mismatch", attention.deployment.status === "warn" && attention.deployment.hooks.pi.version_drift === true && attention.deployment.storage.unread_mismatches.length === 1);
check("[attention] has offline agent", attention.topology.hosts.some((h) => h.workspaces.some((w) => w.sessions.some((s) => s.status === "offline"))));
check("[attention] has offline client host", attention.topology.hosts.some((h) => h.status === "offline"));
check("[attention] has restricted-room message (room !== global)", attention.messages.items.some((m) => m.room !== "global" && m.text_withheld === true));
check("[healthy] hub unavailable (MVP honest)", healthy.topology.hub.available === false && healthy.topology.hub.reason.length > 0);
check(
  "[federated] hub available + cursor, >=2 hosts with gateway cursor",
  federated.topology.hub.available === true &&
    Boolean(federated.topology.hub.cursor) &&
    federated.topology.hosts.filter((h) => h.gateway.present && h.gateway.status === "ok" && h.gateway.cursor).length >= 2
);
check(
  "[federated] offline host queued_at_relay>0 with offline relay edge + label",
  federated.topology.hosts.some((h) => {
    if (h.status !== "offline" || !(h.gateway.queued_at_relay > 0)) return false;
    const e = federated.topology.edges.find((x) => x.from === h.id && x.kind === "relay");
    return e && e.status === "offline" && /queued_at_relay/.test(e.label);
  })
);
check(
  "[federated] active relay edges originate from online hosts",
  federated.topology.edges
    .filter((e) => e.kind === "relay" && e.status === "active")
    .every((e) => federated.topology.hosts.find((h) => h.id === e.from)?.status === "online")
);
check(
  "[federated] active relay edge labels show cursor",
  federated.topology.edges.filter((e) => e.kind === "relay" && e.status === "active").every((e) => /^cursor /.test(e.label))
);
const emptyAgents = empty.topology.hosts.reduce((n, h) => n + h.workspaces.reduce((m, w) => m + w.sessions.length, 0), 0);
check(
  "[empty] store absent, 0 messages, this-host only with 0 agents",
  empty.health.store_exists === false && empty.messages.items.length === 0 && empty.topology.hosts.length === 1 && empty.topology.hosts[0].role === "local" && emptyAgents === 0 && empty.topology.hub.available === false
);
check("[empty] sources.sessions === empty", empty.topology.sources.sessions === "empty");

/* ---------- 3. Prototype 資產 hash（approved_rev 基準） ---------- */

const hashFiles = [
  "index.html",
  "app.js",
  "ui.js",
  "fixtures.js",
  "theme.css",
  "views/deployment.js",
  "views/topology.js",
  "views/messages.js",
].sort();
const h = crypto.createHash("sha256");
for (const rel of hashFiles) {
  h.update(rel, "utf8");
  h.update("\0");
  h.update(read(rel), "utf8");
  h.update("\0");
}
const rev = h.digest("hex").slice(0, 12);
console.log(`REV ${rev}  (files: ${hashFiles.join(", ")})`);

/* ---------- summary ---------- */

console.log(`\nselfcheck: ${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
