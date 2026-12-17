import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveIdentity } from "../src/identity.mjs";
import { resolveHostIdentity } from "../src/adapters/harness/host-identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { resolveJcodeSessionKey } from "../src/adapters/harness/jcode.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import {
  listSessions,
  migrateSessionId,
  openStore,
  setSessionName,
  upsertSession,
} from "../src/store.mjs";

const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "hail.mjs");

function makeTempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hail-idtest-"));
  return home;
}

function cleanups(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
}

test("pi identity prefers the harness session id and reports its source", () => {
  const registry = createHarnessRegistry();
  const workspaceRegistry = createWorkspaceRegistry();

  const identity = resolveIdentity({
    env: { PI_SESSION_FILE: "C:\\s.jsonl", PI_SESSION_ID: "pi-sess-abc" },
    registry,
    workspaceRegistry,
    resolvePid: false,
  });
  assert.equal(identity.session_id, "pi-sess-abc");
  assert.equal(identity.id_source, "env:PI_SESSION_ID");
  assert.equal(identity.pid_source, "self");

  // 同一環境重跑一次必須命中同一個身分（hail reg 的冪等前提）
  const again = resolveIdentity({
    env: { PI_SESSION_FILE: "C:\\s.jsonl", PI_SESSION_ID: "pi-sess-abc" },
    registry,
    workspaceRegistry,
    resolvePid: false,
  });
  assert.equal(again.session_id, identity.session_id);
});

test("pi identity falls back to orca tab id, then to the host pid", () => {
  const registry = createHarnessRegistry();

  const orcaChat = resolveHostIdentity({
    env: { ORCA_AGENT_SESSION_ID: "orca-chat-7" },
    harness: "pi",
    idCandidates: ["HAIL_SESSION_ID", "PI_SESSION_ID", "ORCA_AGENT_SESSION_ID", "ORCA_TAB_ID"],
    resolvePid: false,
  });
  assert.equal(orcaChat.sessionId, "orca-chat-7");
  assert.equal(orcaChat.idSource, "env:ORCA_AGENT_SESSION_ID");

  const orcaTab = resolveHostIdentity({
    env: { ORCA_TAB_ID: "tab-42" },
    harness: "pi",
    idCandidates: ["HAIL_SESSION_ID", "PI_SESSION_ID", "ORCA_AGENT_SESSION_ID", "ORCA_TAB_ID"],
    resolvePid: false,
  });
  assert.equal(orcaTab.sessionId, "tab-42");
  assert.equal(orcaTab.idSource, "env:ORCA_TAB_ID");

  // 沒有任何穩定來源時退回 pid（來源要標成 pid:self，讓存活判定改走 TTL）
  const pidFallback = resolveHostIdentity({ env: {}, harness: "pi", idCandidates: ["PI_SESSION_ID"], resolvePid: false });
  assert.equal(pidFallback.sessionId, `pi-${process.pid}`);
  assert.equal(pidFallback.idSource, "pid:self");
  assert.equal(pidFallback.trustedPid, false);

  assert.ok(registry.get("pi"));
});

test("host-file hint supplies the real host pid without scanning the process tree", () => {
  const home = makeTempHome();
  const hostsDir = path.join(home, "hosts");
  fs.mkdirSync(hostsDir, { recursive: true });
  const hostPid = process.pid + 1000;
  fs.writeFileSync(
    path.join(hostsDir, "pi-sess-hint.json"),
    JSON.stringify({ session_id: "pi-sess-hint", pid: hostPid, harness: "pi", id_source: "pi:sessionManager", at: Date.now() }),
    "utf8"
  );

  try {
    const identity = resolveHostIdentity({
      env: { PI_SESSION_ID: "pi-sess-hint" },
      harness: "pi",
      idCandidates: ["PI_SESSION_ID"],
      hostHintDir: hostsDir,
    });
    assert.equal(identity.sessionId, "pi-sess-hint");
    assert.equal(identity.pid, hostPid);
    assert.equal(identity.pidSource, "host-file:pi");
    assert.equal(identity.trustedPid, true);

    const cliIdentity = resolveHostIdentity({
      env: { PI_SESSION_ID: "pi-sess-hint" },
      harness: "pi",
      idCandidates: ["PI_SESSION_ID"],
      hostHintDir: hostsDir,
      resolvePid: false,
    });
    assert.equal(cliIdentity.idSource, "pi:sessionManager");
    assert.equal(cliIdentity.pid, hostPid);
    assert.equal(cliIdentity.pidSource, "host-file:pi");
  } finally {
    cleanups(home);
  }
});

test("default alias follows tab renames while --name stays pinned and --reset-name releases it", () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const base = {
      session_id: "pi-sess-name",
      harness: "pi",
      cwd: home,
      pid: process.pid,
      id_source: "env:PI_SESSION_ID",
      pid_source: "flag:--pid",
      name_is_default: true,
    };

    upsertSession(store.db, { ...base, name: "tab-one" });
    let row = store.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get("pi-sess-name");
    assert.equal(row.name, "tab-one");

    // 預設別名：跟著 tab 改名更新
    upsertSession(store.db, { ...base, name: "tab-two" });
    row = store.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get("pi-sess-name");
    assert.equal(row.name, "tab-two");
    assert.equal(Boolean(row.name_is_default), true);

    // 顯式 --name：黏住，不被後續預設別名覆蓋
    upsertSession(store.db, { ...base, name: "pinned", name_is_default: false });
    upsertSession(store.db, { ...base, name: "tab-three" });
    row = store.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get("pi-sess-name");
    assert.equal(row.name, "pinned");
    assert.equal(Boolean(row.name_is_default), false);

    // --reset-name：交還預設別名
    setSessionName(store.db, "pi-sess-name", "tab-three", true);
    row = store.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get("pi-sess-name");
    assert.equal(row.name, "tab-three");
    assert.equal(Boolean(row.name_is_default), true);
  } finally {
    store.close();
    cleanups(home);
  }
});

test("presence liveness: trusted pids are checked, self pids fall back to the heartbeat TTL", () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const common = {
      name: "x",
      harness: "pi",
      cwd: home,
      room: "global",
      status: "idle",
      capabilities: [],
      name_is_default: true,
    };
    // 可信 pid 但程序已不存在 → offline
    upsertSession(store.db, {
      ...common,
      session_id: "dead",
      pid: 999999,
      pid_source: "flag:--pid",
      id_source: "env:PI_SESSION_ID",
    });
    // self pid（短命 CLI）：靠 last_seen 心跳，剛註冊仍在線上
    upsertSession(store.db, {
      ...common,
      session_id: "self-fresh",
      pid: 999998,
      pid_source: "self",
      id_source: "env:PI_SESSION_ID",
    });

    const online = listSessions(store.db).map((s) => s.session_id);
    assert.ok(online.includes("self-fresh"), "self pid 應靠 TTL 維持線上");
    assert.ok(!online.includes("dead"), "不存在的可信 pid 應判 offline");

    // 心跳過期 → offline
    store.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE session_id = ?").run(Date.now() - 10 * 60 * 1000, "self-fresh");
    const afterTtl = listSessions(store.db, { onlineTtlMs: 90 * 1000 }).map((s) => s.session_id);
    assert.ok(!afterTtl.includes("self-fresh"), "TTL 過期後應判 offline");
  } finally {
    store.close();
    cleanups(home);
  }
});

test("legacy <harness>-<pid> session is adopted on stable registration, keeping message links", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    upsertSession(store.db, {
      session_id: "pi-legacy-pid",
      name: "1",
      harness: "pi",
      cwd: home,
      room: "global",
      status: "idle",
      pid: process.pid,
      capabilities: [],
    });
    store.db
      .prepare(
        "INSERT INTO messages (message_id, from_session, from_name, to_session, to_name, room, text, expects_reply, hop_count, max_hops, delivery_status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
      )
      .run("m-1", "peer", "peer", "pi-legacy-pid", "1", "global", "hi", 0, 1, 5, "sent", Date.now());

    assert.equal(migrateSessionId(store.db, "pi-legacy-pid", "pi-sess-new"), true);
    const moved = store.db.prepare("SELECT session_id, name FROM sessions WHERE session_id = ?").get("pi-sess-new");
    assert.equal(moved.name, "1", "別名應保留");
    const msg = store.db.prepare("SELECT to_session FROM messages WHERE message_id = ?").get("m-1");
    assert.equal(msg.to_session, "pi-sess-new", "訊息參照應跟著改寫");

    // 目標 id 已存在時不得覆蓋
    upsertSession(store.db, { session_id: "other", name: "o", harness: "pi", cwd: home });
    assert.equal(migrateSessionId(store.db, "pi-sess-new", "other"), false);
  } finally {
    store.close();
    cleanups(home);
  }
});

test("jcode identity uses JCODE_SESSION and only injects real jcode session keys", () => {
  const registry = createHarnessRegistry();

  const identity = resolveIdentity({
    env: { JCODE_SESSION: "jc-sess-9" },
    registry,
    resolvePid: false,
  });
  assert.equal(identity.harness, "jcode");
  assert.equal(identity.session_id, "jc-sess-9");
  assert.equal(identity.id_source, "env:JCODE_SESSION");

  // 同一環境重跑命中同一身分
  const again = resolveIdentity({ env: { JCODE_SESSION: "jc-sess-9" }, registry, resolvePid: false });
  assert.equal(again.session_id, identity.session_id);

  // deliver 只對真正的 jcode session key 注入，其餘排隊
  assert.equal(resolveJcodeSessionKey({ session_id: "jc-sess-9", id_source: "env:JCODE_SESSION" }), "jc-sess-9");
  assert.equal(resolveJcodeSessionKey({ session_id: "jcode-legacy-1", id_source: "" }), "legacy-1");
  assert.equal(resolveJcodeSessionKey({ session_id: "t29", id_source: "env:HC_TERMINAL_ID" }), "");
  assert.equal(resolveJcodeSessionKey({ session_id: "host-turn-3", id_source: "env:ORCA_TAB_ID" }), "");
});

test("jcode identity accepts JCODE_SESSION_ID from newer jcode builds", () => {
  const registry = createHarnessRegistry();

  const identity = resolveIdentity({
    env: { JCODE_SESSION_ID: "session_hedgehog_1" },
    registry,
    resolvePid: false,
  });
  assert.equal(identity.harness, "jcode");
  assert.equal(identity.session_id, "session_hedgehog_1");
  assert.equal(identity.id_source, "env:JCODE_SESSION_ID");

  // 新的 JCODE_SESSION_ID 是可直接注入的 jcode session key
  assert.equal(resolveJcodeSessionKey(identity), "session_hedgehog_1");

  // 舊的 JCODE_SESSION 仍優先，避免同一環境同時存在時行為改變
  const both = resolveIdentity({
    env: { JCODE_SESSION: "jc-old", JCODE_SESSION_ID: "jc-new" },
    registry,
    resolvePid: false,
  });
  assert.equal(both.session_id, "jc-old");
  assert.equal(both.id_source, "env:JCODE_SESSION");
});

test("agy identity prefers HAIL_SESSION_ID then its own conversation id", () => {
  const registry = createHarnessRegistry();

  const hostInjected = resolveIdentity({
    env: { ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe", HAIL_SESSION_ID: "agy-host-1" },
    registry,
    resolvePid: false,
  });
  assert.equal(hostInjected.harness, "antigravity");
  assert.equal(hostInjected.session_id, "agy-host-1");
  assert.equal(hostInjected.id_source, "env:HAIL_SESSION_ID");

  const conversation = resolveIdentity({
    env: { ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe", ANTIGRAVITY_CONVERSATION_ID: "conv-77" },
    registry,
    resolvePid: false,
  });
  assert.equal(conversation.session_id, "conv-77");
  assert.equal(conversation.id_source, "env:ANTIGRAVITY_CONVERSATION_ID");

  // 沒有穩定來源時退回 pid 身分（再由 pid_source 決定存活策略）
  const pidFallback = resolveIdentity({
    env: { ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe" },
    registry,
    resolvePid: false,
  });
  assert.equal(pidFallback.session_id, `agy-${process.pid}`);
  assert.equal(pidFallback.id_source, "pid:self");

  // 洩漏的其他 harness marker 不得讓 agy 誤配
  const leaked = resolveIdentity({
    env: { ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe", CLAUDECODE: "1" },
    registry,
    resolvePid: false,
  });
  assert.equal(leaked.harness, "claude-code");
});

test("hail reg is a single idempotent command that reports provenance", async () => {
  const home = makeTempHome();
  const env = { ...process.env, HAIL_HOME: home, PI_SESSION_ID: "pi-reg-once", PI_SESSION_FILE: "x.jsonl" };
  for (const key of ["HAIL_SESSION_ID", "ORCA_AGENT_SESSION_ID", "ORCA_TAB_ID", "HC_TERMINAL_ID", "JCODE_SESSION_ID"]) delete env[key];

  try {
    const { execFileSync } = await import("node:child_process");
    const run = () =>
      execFileSync(process.execPath, [CLI_PATH, "reg", "--json", "--home", home], {
        encoding: "utf8",
        env,
        windowsHide: true,
      });

    const first = JSON.parse(run());
    const second = JSON.parse(run());
    assert.equal(first.session_id, "pi-reg-once");
    assert.equal(second.session_id, "pi-reg-once", "重複 reg 不得產生新身分");
    assert.equal(first.id_source, "env:PI_SESSION_ID");

    const rows = JSON.parse(
      execFileSync(process.execPath, [CLI_PATH, "who", "--all", "--json", "--home", home], {
        encoding: "utf8",
        env,
        windowsHide: true,
      })
    ).filter((s) => s.harness === "pi");
    assert.equal(rows.length, 1, "只應存在一筆 pi presence");
    assert.equal(rows[0].id_source, "env:PI_SESSION_ID");
  } finally {
    cleanups(home);
  }
});
