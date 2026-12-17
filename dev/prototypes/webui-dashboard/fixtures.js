// dev/prototypes/webui-dashboard/fixtures.js
// 原型專用的假資料集（純前端，非正式 API 回應）。
// 形狀對齊 dev/specs/webui.dashboard.md §3 的 payload；情境：
//   healthy   — 一切健康（Lab 誠實 MVP 態：hub／cloudbots 未實作）
//   attention — 版本漂移、unread 落差、離線 session、受限房、Loop Guard 斷路、已失敗訊息
//   federated — 目標態模擬：多 Client 主機共用 Cloud Hub、Local Gateway、cursor 同步、離線 queued_at_relay
//   empty     — HAIL_HOME 尚未初始化（誠實空狀態）
//
// 註：fixture 內每筆 global 房訊息額外帶 `text` 欄位，僅用來讓原型的「摘要／全文」切換
// 模擬 GET /api/v1/messages?include=body 的結果；正式 API 預設不回傳 `text`。

const MIN = 60 * 1000;

const HARNESS_CAPS = {
  pi: ["watch", "idle-wake", "steer"],
  "claude-code": ["hook-drain", "idle-wake", "watch"],
  codex: ["hook-drain", "watch", "idle-wake", "queue-while-busy"],
  jcode: ["watch", "idle-wake", "steer"],
  antigravity: ["agentapi-push", "hook-drain", "idle-wake", "queue-while-busy", "watch"],
};

const WORKSPACES = [
  { id: "herdr", supports_draft_wait: true },
  { id: "orca", supports_draft_wait: false },
  { id: "acp-host", supports_draft_wait: false },
  { id: "osc", supports_draft_wait: false },
];

const CLOUDBOTS = [
  ["webhook", "Webhook", "HTTP Webhook"],
  ["dot", "OpenAI Dot (MCP Events)", "MCP Events"],
  ["duet", "Claude Duet (MCP Tasks)", "MCP Tasks"],
  ["muse", "Muse Bot", "polling"],
];

const HOSTS = {
  local: { host_id: "this-host", label: "this-host", role: "local", transport_kind: "local", platform: "win32" },
  office: { host_id: "office-mac", label: "office-mac", role: "remote", transport_kind: "ssh", ssh: "office-mac.local" },
  vps: { host_id: "vps-worker", label: "vps-worker", role: "remote", transport_kind: "via" },
};

const REASON_SCHEDULES = "schedules table not implemented (core.scheduled-callback-macro)";
const REASON_RELAYS = "relay cursor not implemented (remote.mcp2cli-transport)";

/** 靜態喚醒能力矩陣（來源：dev/adapters-status.md §1.2／§3）。 */
function wakeMatrix() {
  const harness = ["pi", "claude-code", "codex", "jcode", "antigravity"];
  const workspace = ["herdr", "orca", "acp-host", "osc"];
  const cells = [];
  for (const h of harness) {
    for (const w of workspace) {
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
          note = "活躍 asyncRewake waiter 時 runtime 為 push";
        }
      }
      cells.push({ harness: h, workspace: w, verdict, via, note });
    }
  }
  return { harness, workspace, cells };
}

const SESSIONS = {
  webui: {
    session_id: "01a28272-e3fa-72ec-b3e2-f296804bd9c2",
    name: "hail-webui",
    harness: "pi",
    cwd: "D:\\GitDev\\hail",
    workspace_type: "orca",
    workspace_target: "1eac969b-fbf1-49ea-a51b-e4908a0831c5",
    pid: 43200,
    id_source: "pi:sessionManager",
    pid_source: "flag:--pid",
  },
  core: {
    session_id: "c0fcd9b9-d073-4b9b-9800-03496aa860ef",
    name: "hail-core-2",
    harness: "antigravity",
    cwd: "D:\\GitDev\\hail",
    workspace_type: "orca",
    workspace_target: "42bb6c1e-abc0-453b-aa96-834222b24ff8",
    pid: 51524,
    id_source: "hook:conversationId",
    pid_source: "host-file:antigravity",
  },
  remote: {
    session_id: "01a282ac-5063-7527-971d-2bfbb61b79c7",
    name: "hail-remote-2",
    harness: "pi",
    cwd: "D:\\GitDev\\hail",
    workspace_type: "herdr",
    workspace_target: "t29",
    pid: 41940,
    id_source: "pi:sessionManager",
    pid_source: "host-file:pi",
  },
  trackman: {
    session_id: "01a27a54-f4d9-70ff-8f5d-3deb36e26d13",
    name: "trackman-main-4",
    harness: "pi",
    cwd: "D:\\GitDev\\trackman",
    workspace_type: "herdr",
    workspace_target: "t12",
    pid: 41088,
    id_source: "pi:sessionManager",
    pid_source: "flag:--pid",
  },
  build: {
    session_id: "6a1f0c22-4b2f-4b1a-9a51-1c2f5e7a9b01",
    name: "web-build",
    harness: "claude-code",
    cwd: "D:\\GitDev\\web",
    workspace_type: "herdr",
    workspace_target: "t31",
    pid: 37320,
    id_source: "env:CLAUDE_CODE_SESSION_ID",
    pid_source: "env:CLAUDE_PID",
  },
  lint: {
    session_id: "9b2d4e11-7c3a-4f5e-8d21-6a0c9e4f2b77",
    name: "web-lint",
    harness: "codex",
    cwd: "D:\\GitDev\\web",
    workspace_type: "acp-host",
    workspace_target: "acp-sess-31",
    pid: 28814,
    id_source: "env:CODEX_THREAD_ID",
    pid_source: "ancestor:codex",
  },
  docs: {
    session_id: "7c3e5f01-2a9b-4c8d-9e10-3f5a7b9c1d2e",
    name: "docs-bot",
    harness: "jcode",
    cwd: "D:\\Vaults\\docs",
    workspace_type: "osc",
    workspace_target: "",
    pid: 24118,
    id_source: "env:JCODE_SESSION",
    pid_source: "ancestor:jcode",
  },
  moly: {
    session_id: "01a273b0-2c5c-7431-a534-075d265c6774",
    name: "moly-webview",
    harness: "pi",
    cwd: "E:\\vaults\\beasts-origins",
    workspace_type: "orca",
    workspace_target: "3fc4183c-10cf-4d96-acaf-3abf666eb20d",
    pid: 37652,
    id_source: "pi:sessionManager",
    pid_source: "flag:--pid",
  },
  macUi: {
    session_id: "b3d4e5f6-0a1b-4c2d-9e3f-4a5b6c7d8e01",
    name: "mac-ui",
    harness: "pi",
    cwd: "/Users/dev/web",
    workspace_type: "orca",
    workspace_target: "w-orca-1",
    pid: 22110,
    id_source: "pi:sessionManager",
    pid_source: "flag:--pid",
  },
  macBuild: {
    session_id: "b3d4e5f6-0a1b-4c2d-9e3f-4a5b6c7d8e02",
    name: "mac-build",
    harness: "claude-code",
    cwd: "/Users/dev/web",
    workspace_type: "herdr",
    workspace_target: "t3",
    pid: 22188,
    id_source: "env:CLAUDE_CODE_SESSION_ID",
    pid_source: "env:CLAUDE_PID",
  },
  vpsBot: {
    session_id: "b3d4e5f6-0a1b-4c2d-9e3f-4a5b6c7d8e03",
    name: "vps-bot",
    harness: "codex",
    cwd: "/srv/app",
    workspace_type: "acp-host",
    workspace_target: "acp-9",
    pid: 9104,
    id_source: "env:CODEX_THREAD_ID",
    pid_source: "ancestor:codex",
  },
};

function sessionNode(s, opts = {}) {
  const status = opts.status || "live";
  const live = status !== "offline";
  return {
    id: `session:${s.session_id}`,
    kind: "session",
    label: s.name,
    status,
    session_id: s.session_id,
    harness: s.harness,
    workspace_type: s.workspace_type,
    workspace_target: s.workspace_target,
    cwd: s.cwd,
    room: opts.room || "global",
    pid: s.pid,
    liveness:
      opts.liveness ||
      (live
        ? { live: true, source: "pid", reason: "pid_alive" }
        : { live: false, source: "offline", reason: "pid_dead" }),
    unread_count: opts.unread ?? 0,
    capabilities: HARNESS_CAPS[s.harness],
    id_source: s.id_source,
    pid_source: s.pid_source,
    name_is_default: true,
  };
}

/** doctor.sessions[] 的單列（見 src/doctor.mjs checkSessionReachability）。 */
function doctorSession(s, { mode, reachable = true, bridgeVersion = null, drift = false, issues = [] }) {
  return {
    session_id: s.session_id,
    name: s.name,
    harness: s.harness,
    workspace_type: s.workspace_type,
    workspace_target: s.workspace_target,
    liveness: { live: true, source: "pid", reason: "pid_alive" },
    reachable,
    mode,
    bridge_version: bridgeVersion,
    version_drift: drift,
    issues,
  };
}

function gatewayFor(host_id, over = {}) {
  return {
    id: `gateway:${host_id}`,
    label: "Local Gateway",
    present: false,
    optional: true,
    mode: "relay+webui",
    status: "unavailable",
    cursor: null,
    queued_at_relay: 0,
    ...over,
  };
}

function buildHost(base, { status, gateway, sessions = [] }) {
  const inferredStatus = gateway?.present && gateway.status === "ok" ? "online" : base.role === "local" ? "online" : "configured";
  const hostStatus = status || inferredStatus;
  const grouped = WORKSPACES.map((w) => ({
    workspace: w.id,
    supports_draft_wait: w.supports_draft_wait,
    sessions: sessions.filter((s) => s.workspace_type === w.id),
  }));
  return {
    id: `host:${base.host_id}`,
    host_id: base.host_id,
    label: base.label,
    role: base.role,
    status: hostStatus,
    transport_kind: base.transport_kind,
    ...(base.ssh ? { ssh: base.ssh } : {}),
    gateway,
    workspaces: grouped,
  };
}

function hubNode({ available = false, cursor = null } = {}) {
  return {
    id: "hub",
    kind: "hub",
    label: "Cloud Relay Hub",
    available,
    status: available ? "ok" : "unavailable",
    cursor,
    reason: available ? null : REASON_RELAYS,
  };
}

function cloudbotNodes(available = false) {
  return CLOUDBOTS.map(([id, label, protocol]) => ({
    id: `cloudbot:${id}`,
    kind: "cloudbot",
    label,
    protocol,
    available,
    status: available ? "ok" : "unavailable",
    reason: available ? null : "cloudbots track not implemented",
  }));
}

/**
 * 拓蹼 v2：三區星狀（Client hosts ↔ Cloud Hub ↔ Cloudbots）。
 * hosts[i].workspaces[].sessions[] 為 Agent chips（工作區容器包覆）；
 * edges 提供 host→hub relay、hub→cloudbot serves、host→host direct 三類連線。
 */
function buildTopology({ hosts, hub, cloudbots, hostLinks = [], sessionsSource = "ok", machinesSource, relaysSource }) {
  const edges = [];
  for (const h of hosts) {
    const g = h.gateway;
    let status = "unavailable";
    if (h.status === "offline") status = "offline";
    else if (hub.available && g.present && g.status === "ok") status = "active";
    let label;
    if (h.status === "offline" && g.queued_at_relay > 0) label = `queued_at_relay ×${g.queued_at_relay}`;
    else if (status === "active") label = `cursor ${g.cursor || "—"}`;
    else label = "";
    edges.push({
      from: h.id,
      to: hub.id,
      kind: "relay",
      status,
      label,
      cursor: g.cursor,
      queued_at_relay: g.queued_at_relay,
    });
  }
  for (const cb of cloudbots) {
    edges.push({
      from: hub.id,
      to: cb.id,
      kind: "serves",
      status: cb.available ? "active" : "unavailable",
      label: cb.protocol,
    });
  }
  for (const l of hostLinks) {
    edges.push({
      from: `host:${l.from}`,
      to: `host:${l.to}`,
      kind: "direct",
      transport_kind: l.transport_kind,
      status: l.status,
      label: l.transport_kind,
    });
  }
  return {
    hosts,
    hub,
    cloudbots,
    edges,
    sources: {
      sessions: sessionsSource,
      machines: machinesSource ?? (hosts.length > 1 ? "ok" : sessionsSource === "empty" ? "empty" : "ok"),
      relays: relaysSource ?? (hub.available ? "ok" : "unavailable"),
      schedules: "unavailable",
      cloudbots: cloudbots.some((c) => c.available) ? "ok" : "unavailable",
    },
  };
}

/** 單筆訊息投影（對齊 spec §3.4）；未給的欄位補預設值。 */
function msg(m) {
  const hop = m.hop_count ?? 1;
  const max = m.max_hops ?? 5;
  return {
    ask_id: null,
    reply_to_id: null,
    broadcast_id: null,
    is_broadcast: false,
    room: "global",
    envelope_mode: "inline",
    expects_reply: false,
    hop_count: hop,
    max_hops: max,
    loop_guard_budget: hop >= max ? "exhausted" : "ok",
    accepted_at: null,
    fetched_at: null,
    read_at: null,
    replied_at: null,
    receipt_detail: "",
    attachment_count: 0,
    text_withheld: false,
    text_excerpt: null,
    ...m,
  };
}

const ID = {
  ask: "3f1c9a52-7d4e-4e8a-9b31-0c2d5e6f7a02",
  reply: "8c2e1f4a-1b2c-4d3e-9f40-a1b2c3d4e501",
  bcHealthy: "bc2a7e11-6c1d-4b8f-9a3e-5d6f7a8b9c01",
  bcHealthyOld: "bc0d8a10-1b2c-4d3e-8f40-a1b2c3d4e500",
  bcAttention: "bc7f3a21-9c1d-4b8f-8a3e-5d6f7a8b9c11",
};

const LONG_POINTER_TEXT =
  "webui 觀測儀表板的規格草案已放到 dev/specs/webui.dashboard.md。請先確認三個端點：" +
  "deployment、topology、messages 各自的欄位與脫敏規則，尤其是受限房（非 global）永不回內文、" +
  "hosts/*.json 的 csrf_token 不出現在任何回應。確認後再進原型。";

function healthyMessages(now) {
  const t = (min) => now - min * MIN;
  return [
    msg({
      message_id: ID.reply,
      ask_id: "ask-3f1c9a52",
      reply_to_id: ID.ask,
      from_session: SESSIONS.webui.session_id,
      from_name: SESSIONS.webui.name,
      to_session: SESSIONS.core.session_id,
      to_name: SESSIONS.core.name,
      delivery_status: "fetched_by_agent",
      envelope_mode: "inline",
      hop_count: 2,
      created_at: t(2),
      accepted_at: t(2) + 300,
      fetched_at: t(2) + 2200,
      read_at: t(2) + 2200,
      receipt_detail: "agy agentapi accepted",
      text_excerpt: "已補上 ref 與 hop 限制，可以直接開始實作。",
      text: "已補上 ref 與 hop 限制，可以直接開始實作。",
    }),
    msg({
      message_id: ID.ask,
      ask_id: "ask-3f1c9a52",
      from_session: SESSIONS.core.session_id,
      from_name: SESSIONS.core.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "replied",
      expects_reply: true,
      created_at: t(5),
      accepted_at: t(5) + 400,
      fetched_at: t(5) + 3000,
      read_at: t(5) + 3000,
      replied_at: t(2),
      receipt_detail: "agy agentapi accepted",
      text_excerpt: "webui 規格可以先確認 API 欄位嗎？",
      text: "webui 規格可以先確認 API 欄位嗎？",
    }),
    // 廣播 fan-out：4 位收件者、狀態不一
    ...["webui", "trackman", "build", "lint"].map((key, i) => {
      const s = SESSIONS[key];
      return msg({
        message_id: `b1c${i}0000-0000-4000-8000-00000000000${i + 1}`,
        broadcast_id: ID.bcHealthy,
        is_broadcast: true,
        from_session: SESSIONS.core.session_id,
        from_name: SESSIONS.core.name,
        to_session: s.session_id,
        to_name: s.name,
        delivery_status: i === 3 ? "accepted_by_transport" : i === 2 ? "read" : "fetched_by_agent",
        envelope_mode: "inline",
        created_at: t(11),
        accepted_at: t(11) + 500,
        fetched_at: i === 3 ? null : t(11) + 2500,
        read_at: i === 3 ? null : t(11) + 2500,
        receipt_detail: i === 3 ? "codex queue accepted" : "woken",
        text_excerpt: "今晚 8 點前完成 wave2 前置文件提醒。",
        text: "今晚 8 點前完成 wave2 前置文件提醒。",
      });
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e01",
      from_session: SESSIONS.remote.session_id,
      from_name: SESSIONS.remote.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "fetched_by_agent",
      envelope_mode: "pointer",
      created_at: t(18),
      accepted_at: t(18) + 500,
      fetched_at: t(17),
      read_at: t(17),
      receipt_detail: "pi bridge triggerTurn",
      text_excerpt: LONG_POINTER_TEXT.slice(0, 116) + "…",
      text: LONG_POINTER_TEXT,
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e02",
      from_session: SESSIONS.trackman.session_id,
      from_name: SESSIONS.trackman.name,
      to_session: SESSIONS.lint.session_id,
      to_name: SESSIONS.lint.name,
      delivery_status: "queued",
      created_at: t(25),
      receipt_detail: "queued while target is busy",
      text_excerpt: "等 web-lint 跑完再幫我看 webui dashboard 的 CSS。",
      text: "等 web-lint 跑完再幫我看 webui dashboard 的 CSS。",
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e03",
      from_session: SESSIONS.core.session_id,
      from_name: SESSIONS.core.name,
      to_session: SESSIONS.docs.session_id,
      to_name: SESSIONS.docs.name,
      delivery_status: "accepted_by_transport",
      envelope_mode: "pointer",
      created_at: t(33),
      accepted_at: t(33) + 700,
      receipt_detail: "agy agentapi accepted",
      text_excerpt: "docs-bot 請把 webui 規格連到 origin-journey 的演進脈絡。",
      text: "docs-bot 請把 webui 規格連到 origin-journey 的演進脈絡。",
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e04",
      from_session: SESSIONS.build.session_id,
      from_name: SESSIONS.build.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "read",
      created_at: t(40),
      accepted_at: t(40) + 300,
      fetched_at: t(40) + 900,
      read_at: t(40) + 900,
      receipt_detail: "rewake exit 2 → drained",
      text_excerpt: "build 綠燈，可以續推。",
      text: "build 綠燈，可以續推。",
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e05",
      ask_id: "ask-c4d5e6f7",
      from_session: SESSIONS.docs.session_id,
      from_name: SESSIONS.docs.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "fetched_by_agent",
      expects_reply: false,
      hop_count: 5,
      created_at: t(52),
      accepted_at: t(52) + 350,
      fetched_at: t(52) + 1800,
      read_at: t(52) + 1800,
      receipt_detail: "hop budget exhausted → expects_reply=false",
      text_excerpt: "第 5 跳：已達 hop 上限，不再自動回覆。",
      text: "第 5 跳：已達 hop 上限，不再自動回覆。",
    }),
    msg({
      message_id: "c4d5e6f7-1a2b-4c3d-9e4f-5a6b7c8d9e06",
      from_session: SESSIONS.lint.session_id,
      from_name: SESSIONS.lint.name,
      to_session: SESSIONS.docs.session_id,
      to_name: SESSIONS.docs.name,
      delivery_status: "failed",
      created_at: t(61),
      receipt_detail: "delivery failed: jcode session key not found",
      text_excerpt: "請同步 docs 目錄的規格連結。",
      text: "請同步 docs 目錄的規格連結。",
    }),
  ];
}

function healthyFixture(now) {
  const base = { ok: true, api_version: 1, read_only: true, generated_at: now };
  const sessions = ["webui", "core", "trackman", "build", "lint", "docs"].map((k) =>
    sessionNode(SESSIONS[k], { unread: k === "webui" ? 1 : 0 })
  );
  return {
    scenario: "healthy",
    now,
    health: {
      ...base,
      cli_version: "0.1.0",
      store_exists: true,
      home_dir: "C:\\Users\\user\\.hail",
      db_path: "C:\\Users\\user\\.hail\\hail.db",
      sse_clients: 1,
    },
    deployment: {
      ...base,
      status: "ok",
      cli_version: "0.1.0",
      storage: {
        home_dir: "C:\\Users\\user\\.hail",
        db_path: "C:\\Users\\user\\.hail\\hail.db",
        exists: true,
        writable: true,
        journal_mode: "wal",
        integrity: "ok",
        unread_mismatches: [],
        issues: [],
      },
      hooks: {
        claude: {
          path: "C:\\Users\\user\\.claude\\settings.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        codex: {
          path: "C:\\Users\\user\\.codex\\hooks.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        antigravity: {
          path: "C:\\Users\\user\\.gemini\\config\\hooks.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        pi: {
          path: "C:\\Users\\user\\.pi\\agent\\extensions\\hail-bridge.ts",
          exists: true,
          bridge_version: "0.1.0",
          cli_version: "0.1.0",
          version_drift: false,
        },
      },
      sessions: [
        doctorSession(SESSIONS.webui, { mode: "watch_waiter", bridgeVersion: "0.1.0" }),
        doctorSession(SESSIONS.core, { mode: "agentapi_push" }),
        doctorSession(SESSIONS.trackman, { mode: "watch_waiter", bridgeVersion: "0.1.0" }),
        doctorSession(SESSIONS.build, { mode: "rewake_waiter" }),
        doctorSession(SESSIONS.lint, { mode: "codex_queue" }),
        doctorSession(SESSIONS.docs, { mode: "jcode_push" }),
      ],
      wake_matrix: wakeMatrix(),
    },
    topology: buildTopology({
      hosts: [
        buildHost(HOSTS.local, {
          gateway: gatewayFor("this-host"),
          sessions,
        }),
        buildHost(HOSTS.office, {
          gateway: gatewayFor("office-mac"),
          sessions: [sessionNode(SESSIONS.macUi), sessionNode(SESSIONS.macBuild)],
        }),
        buildHost(HOSTS.vps, {
          gateway: gatewayFor("vps-worker"),
          sessions: [sessionNode(SESSIONS.vpsBot)],
        }),
      ],
      hub: hubNode(),
      cloudbots: cloudbotNodes(false),
      hostLinks: [
        { from: "this-host", to: "office-mac", transport_kind: "ssh", status: "active" },
        { from: "this-host", to: "vps-worker", transport_kind: "via", status: "active" },
      ],
    }),
    messages: (() => { const items = healthyMessages(now); return { ...base, count: items.length, items }; })(),
    loopGuard: {
      ...base,
      suppressions: [
        {
          broadcast_id: ID.bcHealthy,
          message_id: "b1c30000-0000-4000-8000-000000000004",
          recipient_session: SESSIONS.lint.session_id,
          recipient_name: SESSIONS.lint.name,
          sender_session: SESSIONS.core.session_id,
          sender_name: SESSIONS.core.name,
          created_at: now - 11 * MIN,
          reply_used_at: null,
        },
        {
          broadcast_id: ID.bcHealthyOld,
          message_id: "b0c00000-0000-4000-8000-000000000001",
          recipient_session: SESSIONS.webui.session_id,
          recipient_name: SESSIONS.webui.name,
          sender_session: SESSIONS.remote.session_id,
          sender_name: SESSIONS.remote.name,
          created_at: now - 3 * 24 * 60 * MIN,
          reply_used_at: now - 3 * 24 * 60 * MIN + 95 * 1000,
        },
      ],
    },
    schedules: { ...base, available: false, reason: REASON_SCHEDULES, items: [] },
    relays: { ...base, available: false, reason: REASON_RELAYS, relays: [] },
  };
}

function attentionMessages(now) {
  const t = (min) => now - min * MIN;
  return [
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e511",
      ask_id: "ask-d5e6f7a8",
      from_session: SESSIONS.core.session_id,
      from_name: SESSIONS.core.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "replied",
      expects_reply: true,
      created_at: t(4),
      accepted_at: t(4) + 400,
      fetched_at: t(4) + 2600,
      read_at: t(4) + 2600,
      replied_at: t(1),
      receipt_detail: "agy agentapi accepted",
      text_excerpt: "bridge 版本仍是 0.0.9，請先重跑 hail install pi。",
      text: "bridge 版本仍是 0.0.9，請先重跑 hail install pi。",
    }),
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e512",
      ask_id: "ask-d5e6f7a8",
      reply_to_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e511",
      from_session: SESSIONS.webui.session_id,
      from_name: SESSIONS.webui.name,
      to_session: SESSIONS.core.session_id,
      to_name: SESSIONS.core.name,
      delivery_status: "accepted_by_transport",
      envelope_mode: "pointer",
      hop_count: 2,
      created_at: t(1),
      accepted_at: t(1) + 300,
      receipt_detail: "agy agentapi accepted",
      text_excerpt: "收到，重跑 install 後再回報版本。",
      text: "收到，重跑 install 後再回報版本。",
    }),
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e513",
      from_session: SESSIONS.core.session_id,
      from_name: SESSIONS.core.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      room: "ops-private",
      delivery_status: "fetched_by_agent",
      envelope_mode: "pointer",
      created_at: t(8),
      accepted_at: t(8) + 500,
      fetched_at: t(8) + 2000,
      read_at: t(8) + 2000,
      receipt_detail: "pi bridge triggerTurn",
      text_withheld: true,
      text_excerpt: null,
    }),
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e514",
      from_session: SESSIONS.remote.session_id,
      from_name: SESSIONS.remote.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "fetched_by_agent",
      envelope_mode: "pointer",
      created_at: t(14),
      accepted_at: t(14) + 450,
      fetched_at: t(13),
      read_at: t(13),
      receipt_detail: "pi bridge triggerTurn",
      text_excerpt: "部署憑證已更新：csrf_token=[REDACTED]、Bearer [REDACTED]，請用 hail read 取得原文。",
      text: "部署憑證已更新：csrf_token=[REDACTED]、Bearer [REDACTED]，請用 hail read 取得原文。",
    }),
    // 廣播：一位收件者仍卡在 queued
    ...["webui", "trackman", "build", "lint"].map((key, i) => {
      const s = SESSIONS[key];
      return msg({
        message_id: `b2c${i}0000-0000-4000-8000-00000000002${i + 1}`,
        broadcast_id: ID.bcAttention,
        is_broadcast: true,
        from_session: SESSIONS.remote.session_id,
        from_name: SESSIONS.remote.name,
        to_session: s.session_id,
        to_name: s.name,
        delivery_status: i === 0 ? "queued" : i === 1 ? "failed" : "fetched_by_agent",
        created_at: t(21),
        accepted_at: i === 0 || i === 1 ? null : t(21) + 400,
        fetched_at: i === 0 || i === 1 ? null : t(21) + 2600,
        read_at: i === 0 || i === 1 ? null : t(21) + 2600,
        receipt_detail: i === 0 ? "queued while target is busy" : i === 1 ? "delivery failed: target offline" : "woken",
        text_excerpt: "請各軌回報今晚是否能完成文件審閱。",
        text: "請各軌回報今晚是否能完成文件審閱。",
      });
    }),
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e515",
      ask_id: "ask-d5e6f7a8",
      from_session: SESSIONS.docs.session_id,
      from_name: SESSIONS.docs.name,
      to_session: SESSIONS.webui.session_id,
      to_name: SESSIONS.webui.name,
      delivery_status: "fetched_by_agent",
      expects_reply: false,
      hop_count: 5,
      created_at: t(35),
      accepted_at: t(35) + 300,
      fetched_at: t(35) + 1700,
      read_at: t(35) + 1700,
      receipt_detail: "hop budget exhausted → expects_reply=false",
      text_excerpt: "第 5 跳：已達 hop 上限，不再自動回覆。",
      text: "第 5 跳：已達 hop 上限，不再自動回覆。",
    }),
    msg({
      message_id: "d5e6f7a8-1b2c-4d3e-9f40-a1b2c3d4e516",
      from_session: SESSIONS.lint.session_id,
      from_name: SESSIONS.lint.name,
      to_session: SESSIONS.core.session_id,
      to_name: SESSIONS.core.name,
      delivery_status: "queued",
      created_at: t(44),
      receipt_detail: "queued while target is busy",
      text_excerpt: "bridge 尚未更新，先排隊等 hail-core-2 回報。",
      text: "bridge 尚未更新，先排隊等 hail-core-2 回報。",
    }),
  ];
}

function attentionFixture(now) {
  const base = { ok: true, api_version: 1, read_only: true, generated_at: now };
  const live = [
    sessionNode(SESSIONS.webui, { unread: 1 }),
    sessionNode(SESSIONS.core, { status: "busy", unread: 0 }),
    sessionNode(SESSIONS.trackman, { unread: 0 }),
    sessionNode(SESSIONS.build, { unread: 0 }),
    sessionNode(SESSIONS.lint, { unread: 2 }),
    sessionNode(SESSIONS.docs, { unread: 0 }),
  ];
  const offline = [
    sessionNode(SESSIONS.moly, {
      status: "offline",
      unread: 3,
      liveness: { live: false, source: "offline", reason: "pid_dead" },
    }),
    sessionNode(
      {
        ...SESSIONS.docs,
        session_id: "7c3e5f01-2a9b-4c8d-9e10-3f5a7b9c1d2f",
        name: "docs-bot-old",
      },
      { status: "offline", liveness: { live: false, source: "offline", reason: "ttl_expired" } }
    ),
  ];
  return {
    scenario: "attention",
    now,
    health: {
      ...base,
      cli_version: "0.1.0",
      store_exists: true,
      home_dir: "C:\\Users\\user\\.hail",
      db_path: "C:\\Users\\user\\.hail\\hail.db",
      sse_clients: 2,
    },
    deployment: {
      ...base,
      status: "warn",
      cli_version: "0.1.0",
      storage: {
        home_dir: "C:\\Users\\user\\.hail",
        db_path: "C:\\Users\\user\\.hail\\hail.db",
        exists: true,
        writable: true,
        journal_mode: "wal",
        integrity: "ok",
        unread_mismatches: [
          { session_id: SESSIONS.webui.session_id, name: "hail-webui", stored_unread: 2, actual_unread: 1 },
        ],
        issues: ["Unread count drift on 1 session(s)"],
      },
      hooks: {
        claude: {
          path: "C:\\Users\\user\\.claude\\settings.json",
          exists: true,
          status: "warn",
          issues: ["Missing Stop hook command invoking hail"],
          legacy_commands: [],
        },
        codex: {
          path: "C:\\Users\\user\\.codex\\hooks.json",
          exists: true,
          status: "warn",
          issues: [],
          legacy_commands: ["hail drain"],
        },
        antigravity: {
          path: "C:\\Users\\user\\.gemini\\config\\hooks.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        pi: {
          path: "C:\\Users\\user\\.pi\\agent\\extensions\\hail-bridge.ts",
          exists: true,
          bridge_version: "0.0.9",
          cli_version: "0.1.0",
          version_drift: true,
        },
      },
      sessions: [
        doctorSession(SESSIONS.webui, {
          mode: "watch_waiter",
          bridgeVersion: "0.0.9",
          drift: true,
          issues: ["Pi bridge version drift: bridge=0.0.9 vs cli=0.1.0"],
        }),
        doctorSession(SESSIONS.core, {
          mode: "hook_drain",
          reachable: false,
          issues: ["Missing antigravity agentapi endpoint in hosts/<sid>.json"],
        }),
        doctorSession(SESSIONS.trackman, {
          mode: "watch_waiter",
          bridgeVersion: "0.0.9",
          drift: true,
          issues: ["Pi bridge version drift: bridge=0.0.9 vs cli=0.1.0"],
        }),
        doctorSession(SESSIONS.build, {
          mode: "hook_drain",
          issues: ["No active rewake waiter or workspace fallback; relies on next hook drain"],
        }),
        doctorSession(SESSIONS.lint, {
          mode: "codex_queue",
          issues: ["Codex binary not found on PATH (codex); queued messages wait for hook drain"],
        }),
        doctorSession(SESSIONS.docs, { mode: "hook_drain" }),
      ],
      wake_matrix: wakeMatrix(),
    },
    topology: buildTopology({
      hosts: [
        buildHost(HOSTS.local, {
          gateway: gatewayFor("this-host"),
          sessions: [...live, ...offline],
        }),
        buildHost(HOSTS.office, {
          gateway: gatewayFor("office-mac"),
          sessions: [sessionNode(SESSIONS.macUi, { status: "busy" }), sessionNode(SESSIONS.macBuild)],
        }),
        buildHost(HOSTS.vps, {
          status: "offline",
          gateway: gatewayFor("vps-worker", { present: true, status: "offline", queued_at_relay: 2 }),
          sessions: [
            sessionNode(SESSIONS.vpsBot, {
              status: "offline",
              liveness: { live: false, source: "offline", reason: "ttl_expired" },
            }),
          ],
        }),
      ],
      hub: hubNode(),
      cloudbots: cloudbotNodes(false),
      hostLinks: [
        { from: "this-host", to: "office-mac", transport_kind: "ssh", status: "active" },
        { from: "this-host", to: "vps-worker", transport_kind: "via", status: "offline" },
      ],
    }),
    messages: (() => { const items = attentionMessages(now); return { ...base, count: items.length, items }; })(),
    loopGuard: {
      ...base,
      suppressions: [
        {
          broadcast_id: ID.bcAttention,
          message_id: "b2c20000-0000-4000-8000-000000000023",
          recipient_session: SESSIONS.build.session_id,
          recipient_name: SESSIONS.build.name,
          sender_session: SESSIONS.remote.session_id,
          sender_name: SESSIONS.remote.name,
          created_at: now - 21 * MIN,
          reply_used_at: null,
        },
        {
          broadcast_id: ID.bcAttention,
          message_id: "b2c00000-0000-4000-8000-000000000021",
          recipient_session: SESSIONS.webui.session_id,
          recipient_name: SESSIONS.webui.name,
          sender_session: SESSIONS.remote.session_id,
          sender_name: SESSIONS.remote.name,
          created_at: now - 21 * MIN,
          reply_used_at: null,
        },
        {
          broadcast_id: ID.bcHealthyOld,
          message_id: "b0c00000-0000-4000-8000-000000000001",
          recipient_session: SESSIONS.webui.session_id,
          recipient_name: SESSIONS.webui.name,
          sender_session: SESSIONS.core.session_id,
          sender_name: SESSIONS.core.name,
          created_at: now - 2 * 24 * 60 * MIN,
          reply_used_at: now - 2 * 24 * 60 * MIN + 80 * 1000,
        },
      ],
    },
    schedules: { ...base, available: false, reason: REASON_SCHEDULES, items: [] },
    relays: { ...base, available: false, reason: REASON_RELAYS, relays: [] },
  };
}

function federatedFixture(now) {
  const base = { ok: true, api_version: 1, read_only: true, generated_at: now };
  const localSessions = ["webui", "core", "trackman", "build", "lint", "docs"].map((k) =>
    sessionNode(SESSIONS[k], { unread: k === "webui" ? 1 : 0 })
  );
  return {
    scenario: "federated",
    now,
    health: {
      ...base,
      cli_version: "0.1.0",
      store_exists: true,
      home_dir: "C:\\Users\\user\\.hail",
      db_path: "C:\\Users\\user\\.hail\\hail.db",
      sse_clients: 1,
    },
    deployment: {
      ...base,
      status: "ok",
      cli_version: "0.1.0",
      storage: {
        home_dir: "C:\\Users\\user\\.hail",
        db_path: "C:\\Users\\user\\.hail\\hail.db",
        exists: true,
        writable: true,
        journal_mode: "wal",
        integrity: "ok",
        unread_mismatches: [],
        issues: [],
      },
      hooks: {
        claude: {
          path: "C:\\Users\\user\\.claude\\settings.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        codex: {
          path: "C:\\Users\\user\\.codex\\hooks.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        antigravity: {
          path: "C:\\Users\\user\\.gemini\\config\\hooks.json",
          exists: true,
          status: "ok",
          issues: [],
          legacy_commands: [],
        },
        pi: {
          path: "C:\\Users\\user\\.pi\\agent\\extensions\\hail-bridge.ts",
          exists: true,
          bridge_version: "0.1.0",
          cli_version: "0.1.0",
          version_drift: false,
        },
      },
      sessions: [
        doctorSession(SESSIONS.webui, { mode: "watch_waiter", bridgeVersion: "0.1.0" }),
        doctorSession(SESSIONS.core, { mode: "agentapi_push" }),
        doctorSession(SESSIONS.trackman, { mode: "watch_waiter", bridgeVersion: "0.1.0" }),
        doctorSession(SESSIONS.build, { mode: "rewake_waiter" }),
        doctorSession(SESSIONS.lint, { mode: "codex_queue" }),
        doctorSession(SESSIONS.docs, { mode: "jcode_push" }),
      ],
      wake_matrix: wakeMatrix(),
    },
    topology: buildTopology({
      hosts: [
        buildHost(HOSTS.local, {
          gateway: gatewayFor("this-host", { present: true, status: "ok", cursor: "c-1042" }),
          sessions: localSessions,
        }),
        buildHost(HOSTS.office, {
          gateway: gatewayFor("office-mac", { present: true, status: "ok", cursor: "c-1039" }),
          sessions: [sessionNode(SESSIONS.macUi), sessionNode(SESSIONS.macBuild)],
        }),
        buildHost(HOSTS.vps, {
          status: "offline",
          gateway: gatewayFor("vps-worker", {
            present: true,
            status: "offline",
            cursor: "c-0980",
            queued_at_relay: 2,
          }),
          sessions: [
            sessionNode(SESSIONS.vpsBot, {
              status: "offline",
              liveness: { live: false, source: "offline", reason: "ttl_expired" },
            }),
          ],
        }),
      ],
      hub: hubNode({ available: true, cursor: "c-1042" }),
      cloudbots: cloudbotNodes(false),
      hostLinks: [
        { from: "this-host", to: "office-mac", transport_kind: "ssh", status: "active" },
        { from: "this-host", to: "vps-worker", transport_kind: "via", status: "offline" },
      ],
    }),
    messages: (() => { const items = healthyMessages(now); return { ...base, count: items.length, items }; })(),
    loopGuard: { ...base, suppressions: [] },
    schedules: { ...base, available: false, reason: REASON_SCHEDULES, items: [] },
    relays: {
      ...base,
      available: true,
      relays: [{ hub: "cloud-hub", last_cursor: "c-1042", updated_at: now - 40 * 1000 }],
    },
  };
}

function emptyFixture(now) {
  const base = { ok: true, api_version: 1, read_only: true, generated_at: now };
  const missingHook = (p) => ({ path: p, exists: false, status: "missing", issues: [], legacy_commands: [] });
  return {
    scenario: "empty",
    now,
    health: {
      ...base,
      cli_version: "0.1.0",
      store_exists: false,
      home_dir: "C:\\Users\\user\\.hail",
      db_path: "C:\\Users\\user\\.hail\\hail.db",
      sse_clients: 0,
    },
    deployment: {
      ...base,
      status: "warn",
      cli_version: "0.1.0",
      storage: {
        home_dir: "C:\\Users\\user\\.hail",
        db_path: "C:\\Users\\user\\.hail\\hail.db",
        exists: false,
        writable: false,
        journal_mode: null,
        integrity: null,
        unread_mismatches: [],
        issues: [
          "Hail home directory does not exist yet: C:\\Users\\user\\.hail",
          "Database hail.db does not exist yet (read-only check did not initialize it)",
        ],
      },
      hooks: {
        claude: missingHook("C:\\Users\\user\\.claude\\settings.json"),
        codex: missingHook("C:\\Users\\user\\.codex\\hooks.json"),
        antigravity: missingHook("C:\\Users\\user\\.gemini\\config\\hooks.json"),
        pi: {
          path: "C:\\Users\\user\\.pi\\agent\\extensions\\hail-bridge.ts",
          exists: false,
          bridge_version: null,
          cli_version: "0.1.0",
          version_drift: false,
        },
      },
      sessions: [],
      wake_matrix: wakeMatrix(),
    },
    topology: buildTopology({
      hosts: [buildHost(HOSTS.local, { gateway: gatewayFor("this-host"), sessions: [] })],
      hub: hubNode(),
      cloudbots: cloudbotNodes(false),
      hostLinks: [],
      sessionsSource: "empty",
    }),
    messages: { ...base, count: 0, items: [] },
    loopGuard: { ...base, suppressions: [] },
    schedules: { ...base, available: false, reason: REASON_SCHEDULES, items: [] },
    relays: { ...base, available: false, reason: REASON_RELAYS, relays: [] },
  };
}

export function buildFixture(scenario, now) {
  switch (scenario) {
    case "attention":
      return attentionFixture(now);
    case "federated":
      return federatedFixture(now);
    case "empty":
      return emptyFixture(now);
    case "healthy":
    default:
      return healthyFixture(now);
  }
}

export const SCENARIOS = [
  { id: "healthy", label: "健康" },
  { id: "attention", label: "需注意" },
  { id: "federated", label: "聯邦" },
  { id: "empty", label: "空狀態" },
];

export { HARNESS_CAPS, WORKSPACES };
