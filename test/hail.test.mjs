import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawn, execFileSync } from "node:child_process";

import { getSession, openStore, upsertSession } from "../src/store.mjs";
import { resolveIdentity } from "../src/identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { shouldSkipPiExtension } from "../src/adapters/harness/pi.mjs";
import { queueCodexMessage } from "../src/adapters/harness/codex.mjs";
import { runHook } from "../src/hooks.mjs";
import { deliverAgyMessage, readAgyEndpoint, removeAgyEndpoint, writeAgyEndpoint } from "../src/adapters/harness/agy.mjs";
import { dispatchMessage, drainInbox, registerAgent, setAgentStatus, unregisterAgent, whoAgents } from "../src/router.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-test-"));
}

function makeIsolatedEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    "HC_TERMINAL_ID",
    "HC_TERMINAL_NAME",
    "HERDR_ENV",
    "HERDR_PANE_ID",
    "HERDR_TAB_NAME",
    "ORCA_TAB_ID",
    "ORCA_TAB_NAME",
    "ORCA_TERMINAL_HANDLE",
    "ORCA_AGENT_SESSION_ID",
    "HAIL_SESSION_ID",
    "HAIL_HARNESS",
    "HAIL_AGENT_NAME",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "CODEX_SANDBOX",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_PID",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT",
    "PI_SESSION_FILE",
    "PI_SESSION_ID",
    "JCODE_SESSION",
    "JCODE_SESSION_ID",
    "JCODE_SOCKET",
    "ANTIGRAVITY_AGENTAPI_EXE",
    "ANTIGRAVITY_CONVERSATION_ID",
  ]) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

test("Codex remains discoverable and keeps its alias across CLI operations", () => {
  const home = makeTempHome();
  const env = makeIsolatedEnv({
    CODEX_THREAD_ID: "codex-presence-test",
    HAIL_SESSION_ID: "",
    HAIL_AGENT_NAME: "",
  });
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [
    CLI_PATH, "--home", home, "--harness", "codex", "--json", ...args,
  ], { env, encoding: "utf8", windowsHide: true }));
  try {
    const registered = run("register", "--name", "my-codex");
    assert.equal(registered.session_id, env.CODEX_THREAD_ID);
    assert.equal(run("who").find((s) => s.session_id === registered.session_id)?.name, "my-codex");

    run("send", "my-codex", "ping", "--session", "other-sender", "--harness", "cli");
    assert.equal(run("watch", "--once", "--timeout", "500")[0]?.text, "ping");
    run("send", "other-sender", "pong");
    const reply = run("drain", "--session", "other-sender", "--harness", "cli")[0];
    assert.equal(reply.from_name, "my-codex");
    assert.equal(run("who").find((s) => s.session_id === registered.session_id)?.name, "my-codex");

    run("register", "--name", "renamed-codex");
    assert.equal(run("who").find((s) => s.session_id === registered.session_id)?.name, "renamed-codex");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("hail reg uses the herdr tab name as alias and --force rebuilds it", () => {
  const home = makeTempHome();
  const env = {
    ...process.env,
    HC_TERMINAL_ID: "t9",
    HC_TERMINAL_NAME: "hail-herdr-x",
    HAIL_AGENT_NAME: "",
    HAIL_SESSION_ID: "",
    CLAUDECODE: "",
    CLAUDE_CODE_ENTRYPOINT: "",
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDE_PID: "",
    PI_CODING_AGENT_DIR: "",
    PI_SESSION_FILE: "",
    CODEX_THREAD_ID: "",
    CODEX_SESSION_ID: "",
    CODEX_SANDBOX: "",
    JCODE_SESSION: "",
    JCODE_SESSION_ID: "",
    JCODE_SOCKET: "",
    ANTIGRAVITY_AGENTAPI_EXE: "",
  };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [
    CLI_PATH, "--home", home, "--session", "reg-force-test", "--json", ...args,
  ], { env, encoding: "utf8", windowsHide: true }));
  try {
    const first = run("reg");
    assert.equal(first.name, "hail-herdr-x");

    run("reg", "--name", "custom-name");
    const store = openStore(home);
    try {
      assert.equal(getSession(store.db, "reg-force-test")?.name, "custom-name");
    } finally {
      store.close();
    }

    const forced = run("reg", "--force");
    assert.equal(forced.reset, true);
    assert.equal(forced.name, "hail-herdr-x");

    run("unreg");
    const reopened = openStore(home);
    try {
      assert.equal(getSession(reopened.db, "reg-force-test")?.status, "offline");
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex installation preserves existing hooks and uses the hook payload session", () => {
  const home = makeTempHome();
  const hooksPath = path.join(home, "hooks.json");
  const existing = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "existing-hook" }] }] } };
  fs.writeFileSync(hooksPath, JSON.stringify(existing));
  const env = makeIsolatedEnv({
    CODEX_HOME: home,
    CODEX_THREAD_ID: "inherited-thread",
    HAIL_SESSION_ID: "",
    HAIL_AGENT_NAME: "",
    HAIL_DISABLE: "",
  });
  const run = (args, input) => execFileSync(process.execPath, [CLI_PATH, "--home", home, ...args], {
    cwd: path.dirname(path.dirname(CLI_PATH)), env, input, encoding: "utf8", windowsHide: true,
  });
  try {
    const installArgs = ["adapters", "install", "codex", "--json"];
    const first = JSON.parse(run(installArgs));
    assert.equal(first.path, hooksPath);
    assert.deepEqual(JSON.parse(fs.readFileSync(first.backup, "utf8")), existing);
    const installed = fs.readFileSync(hooksPath, "utf8");
    const { hooks } = JSON.parse(installed);
    assert.deepEqual(hooks.SessionStart[0], existing.hooks.SessionStart[0]);
    assert.deepEqual(first.hooks_added, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.deepEqual(JSON.parse(run(installArgs)).hooks_added, []);
    assert.equal(fs.readFileSync(hooksPath, "utf8"), installed);

    const sessionId = "hook-payload-session";
    const hook = (event, fields = {}) => {
      const command = hooks[event].at(-1).hooks[0].command;
      return run(command.split(" ").slice(1), JSON.stringify({ session_id: sessionId, ...fields }));
    };
    hook("SessionStart");
    assert.equal(JSON.parse(run(["who", "--json"]))[0]?.session_id, sessionId);
    const send = (message) => run(["send", sessionId, message, "--session", "sender", "--harness", "cli"]);
    send("tool message");
    const result = JSON.parse(hook("PostToolUse")).hookSpecificOutput;
    assert.equal(result.hookEventName, "PostToolUse");
    assert.match(result.additionalContext, /tool message/);
    send("stop message");
    assert.equal(hook("Stop", { stop_hook_active: true }), "");
    const stop = JSON.parse(hook("Stop", { stop_hook_active: false }));
    assert.equal(stop.decision, "block");
    assert.match(stop.reason, /stop message/);
    hook("SessionEnd");
    const sessions = JSON.parse(run(["who", "--all", "--json"]));
    assert.equal(sessions.find((s) => s.session_id === sessionId)?.status, "offline");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("identity precedence: HAIL_SESSION_ID overrides leaked ANTIGRAVITY_AGENTAPI_EXE", () => {
  const registry = createHarnessRegistry();
  const idPi = resolveIdentity({
    env: {
      ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe",
      PI_CODING_AGENT_DIR: "C:\\Users\\user\\.pi\\agent",
      HAIL_SESSION_ID: "pi-sess-42",
    },
    registry,
  });
  assert.equal(idPi.harness, "pi");
  assert.equal(idPi.session_id, "pi-sess-42");

  const idHost = resolveIdentity({
    explicitHarness: "codex",
    env: {
      ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe",
      HAIL_SESSION_ID: "sdk-host-turn-9",
    },
    registry,
  });
  assert.equal(idHost.harness, "codex");
  assert.equal(idHost.session_id, "sdk-host-turn-9");
});

test("router smart queuing and Loop Guard cap at max_hops", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const registry = createHarnessRegistry();
  try {
    const alice = { session_id: "s-alice", name: "alice", harness: "pi", cwd: home, capabilities: ["watch"] };
    const bob = { session_id: "s-bob", name: "bob", harness: "antigravity", cwd: home, capabilities: ["watch"] };
    registerAgent(store, alice, { status: "idle" });
    registerAgent(store, bob, { status: "thinking" });

    // 1. Bob is thinking -> queued
    const r1 = await dispatchMessage(store, registry, alice, {
      to: "bob",
      text: "hello bob",
      expectsReply: true,
      maxHops: 2,
    });
    assert.equal(r1.delivery, "queued");
    assert.equal(r1.hop_count, 1);
    assert.equal(r1.expects_reply, true);

    // 2. Bob drains and replies with expectsReply=true -> hop_count=2 reaches maxHops=2 -> capped!
    const unread = drainInbox(store, bob, { markRead: true });
    assert.equal(unread.length, 1);
    assert.equal(unread[0].ask_id, r1.ask_id);
    assert.equal(getSession(store.db, "s-bob").unread_count, 0);

    setAgentStatus(store, "s-bob", "idle");
    const r2 = await dispatchMessage(store, registry, bob, {
      to: "alice",
      text: "ack",
      expectsReply: true,
      askId: r1.ask_id,
      replyToId: r1.ask_id,
      maxHops: 2,
    });
    assert.equal(r2.hop_count, 2);
    assert.equal(r2.expects_reply, false);
    assert.equal(r2.loop_guard_capped, true);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("session aliases are globally unique and stable across refreshes", () => {
  const home = makeTempHome();
  const store = openStore(home);
  const register = (id, name) => upsertSession(store.db, {
    session_id: id, name, name_is_default: false, harness: "cli", cwd: home, pid: 0,
  });
  try {
    assert.equal(register("alias-a", "Alpha").name, "Alpha");
    assert.equal(register("alias-b", "alpha").name, "alpha-2");
    assert.equal(register("alias-c", "ALPHA").name, "ALPHA-3");
    assert.equal(register("alias-b", "alpha").name, "alpha-2");
    assert.equal(getSession(store.db, "ALPHA-2").session_id, "alias-b");
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("legacy duplicate aliases migrate before the unique index is installed", () => {
  const home = makeTempHome();
  const db = new DatabaseSync(path.join(home, "hail.db"));
  db.exec(`
    CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY, name TEXT NOT NULL, harness TEXT NOT NULL, cwd TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT 'global', status TEXT NOT NULL DEFAULT 'idle', detail TEXT DEFAULT '',
      pid INTEGER, capabilities_json TEXT NOT NULL DEFAULT '[]', workspace_type TEXT NOT NULL DEFAULT '',
      workspace_target TEXT NOT NULL DEFAULT '', unread_count INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE messages (
      message_id TEXT PRIMARY KEY, ask_id TEXT, reply_to_id TEXT, from_session TEXT NOT NULL,
      from_name TEXT NOT NULL, to_session TEXT NOT NULL, to_name TEXT NOT NULL, room TEXT NOT NULL DEFAULT 'global',
      text TEXT NOT NULL, attachments_json TEXT NOT NULL DEFAULT '[]', expects_reply INTEGER NOT NULL DEFAULT 0,
      hop_count INTEGER NOT NULL DEFAULT 1, max_hops INTEGER NOT NULL DEFAULT 5,
      delivery_status TEXT NOT NULL DEFAULT 'sent', created_at INTEGER NOT NULL, read_at INTEGER, replied_at INTEGER
    );
    INSERT INTO sessions (session_id,name,harness,cwd,last_seen_at,created_at) VALUES
      ('legacy-a','Tool','cli','.',1,1),
      ('legacy-b','tool','cli','.',2,2),
      ('legacy-c','tool-2','cli','.',3,3);
  `);
  db.close();
  try {
    const store = openStore(home);
    try {
      assert.deepEqual(
        store.db.prepare("SELECT session_id,name FROM sessions ORDER BY created_at").all().map((row) => ({ ...row })),
        [
          { session_id: "legacy-a", name: "Tool" },
          { session_id: "legacy-b", name: "tool-3" },
          { session_id: "legacy-c", name: "tool-2" },
        ]
      );
      assert.equal(store.db.prepare("PRAGMA index_list(sessions)").all().some((index) => index.name === "idx_sessions_name_key"), true);
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("broadcast fans out locally and blocks ping-pong until a one-time unicast override", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const register = (id, name, room = "global") => {
    const identity = { session_id: id, name, name_is_default: false, harness: "cli", cwd: home, pid: 0 };
    registerAgent(store, identity, { room, status: "idle" });
    return identity;
  };
  const alice = register("broadcast-alice", "Alpha");
  const bob = register("broadcast-bob", "Beta");
  register("broadcast-carl", "beta-tools");
  register("broadcast-dana", "Other", "elsewhere");
  try {
    const sent = await dispatchMessage(store, null, alice, { to: "@all beta", text: "hello group" });
    assert.equal(sent.total, 2);
    assert.equal(sent.recipients.length, 2);
    const records = store.db.prepare("SELECT * FROM messages WHERE broadcast_id = ?").all(sent.broadcast_id);
    assert.deepEqual(records.map((m) => m.to_session).sort(), ["broadcast-bob", "broadcast-carl"]);
    assert.ok(records.every((m) => m.is_broadcast === 1 && m.expects_reply === 0 && !m.ask_id));

    const blocked = await dispatchMessage(store, null, bob, { to: "Alpha", text: "ping-pong" });
    assert.equal(blocked.filtered, true);
    const unrelated = await dispatchMessage(store, null, bob, { to: "beta-tools", text: "separate conversation" });
    assert.equal(unrelated.ok, true);
    const blockedBroadcast = await dispatchMessage(store, null, bob, { to: "@all", text: "repeat" });
    assert.equal(blockedBroadcast.filtered, true);
    const countBeforeOverride = store.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n;
    const override = await dispatchMessage(store, null, bob, {
      to: "Alpha", text: "one reply", allowBroadcastReplyId: sent.broadcast_id,
    });
    assert.equal(override.ok, true);
    assert.equal(override.to, "Alpha");
    assert.equal(store.db.prepare("SELECT reply_to_id FROM messages WHERE message_id = ?").get(override.message_id).reply_to_id,
      records.find((m) => m.to_session === "broadcast-bob").message_id);
    const reused = await dispatchMessage(store, null, bob, {
      to: "Alpha", text: "second reply", allowBroadcastReplyId: sent.broadcast_id,
    });
    assert.equal(reused.filtered, true);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM messages").get().n, countBeforeOverride + 1);
    await assert.rejects(
      dispatchMessage(store, null, bob, { to: "@all", text: "question", expectsReply: true }),
      /one-way/
    );
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("send --all-prefix selects live local sessions by case-insensitive alias prefix", () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    for (const [id, name] of [["prefix-sender", "sender"], ["prefix-a", "Moly-one"], ["prefix-b", "moly-two"], ["prefix-c", "other"]]) {
      registerAgent(store, { session_id: id, name, name_is_default: false, harness: "cli", cwd: home, pid: 0 },
        { status: "idle" });
    }
    store.close();
    const result = JSON.parse(execFileSync(process.execPath, [
      CLI_PATH, "--home", home, "--session", "prefix-sender", "--name", "sender", "--harness", "cli",
      "--json", "send", "--all-prefix", "MOLY", "hello",
    ], { env: makeIsolatedEnv(), encoding: "utf8", windowsHide: true }));
    assert.equal(result.total, 2);
    const check = openStore(home);
    try {
      const rows = check.db.prepare("SELECT to_session FROM messages WHERE broadcast_id = ?").all(result.broadcast_id);
      assert.deepEqual(rows.map((r) => r.to_session).sort(), ["prefix-a", "prefix-b"]);
    } finally {
      check.close();
    }
  } finally {
    // Store was closed before launching the CLI.
    try { store.close(); } catch {}
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("send --file preserves UTF-8 multiline bodies and accepts piped stdin", () => {
  const home = makeTempHome();
  const bodyPath = path.join(home, "body.txt");
  const emptyPath = path.join(home, "empty.txt");
  const body = "第一行 🙂\r\n第二行\n";
  fs.writeFileSync(bodyPath, body, "utf8");
  fs.writeFileSync(emptyPath, "", "utf8");
  const run = (args, options = {}) => execFileSync(process.execPath, [
    CLI_PATH, "--home", home, "--session", "file-sender", "--harness", "cli", "--json", ...args,
  ], { env: makeIsolatedEnv(), encoding: "utf8", windowsHide: true, ...options });
  try {
    run(["send", "--to", "recipient", "--file", bodyPath]);
    run(["ask", "recipient", "--file", bodyPath]);
    run(["reply", "--to", "recipient", "--file", bodyPath]);
    run(["send", "--to", "recipient", "--file", "-"], { input: "piped\nbody" });
    const store = openStore(home);
    try {
      const rows = store.db.prepare("SELECT text FROM messages ORDER BY created_at").all();
      assert.deepEqual(rows.map((row) => row.text), [body, body, body, "piped\nbody"]);
    } finally {
      store.close();
    }
    assert.throws(() => run(["send", "recipient", "also positional", "--file", bodyPath]), /Use either/);
    assert.throws(() => run(["send", "recipient", "--file", emptyPath]), /cannot be empty/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex queue accepts the message without trying to resume a second writer", async () => {
  let invoked;
  const target = { session_id: "codex-thread-123" };
  const result = await queueCodexMessage(target, "hail envelope", {
    executable: "codex-test",
    exec(command, args, options, callback) {
      invoked = { command, args, options };
      callback(null, "queued", "");
    },
  });

  assert.equal(invoked.command, "codex-test");
  assert.deepEqual(invoked.args, ["queue", "--thread", "codex-thread-123", "--message", "hail envelope"]);
  assert.equal(invoked.args.includes("--resume"), false);
  assert.equal(invoked.options.windowsHide, true);
  assert.equal(result.status, "queued");
  assert.equal(result.consumeInbox, true);
  assert.match(result.detail, /processing may wait/);
});

test("Codex queue acceptance without a running server is retained until the thread is available", async () => {
  const result = await queueCodexMessage({ session_id: "codex-thread-123" }, "hail envelope", {
    exec(_command, _args, _options, callback) {
      // Codex CLI 0.174.0 prints this and exits 0 even when no app-server is running.
      callback(null, "Queued message abc for thread codex-thread-123.", "");
    },
  });
  assert.equal(result.status, "queued");
  assert.equal(result.consumeInbox, true);
});

test("Codex queue fallback leaves the Hail message queued when the app-server is unavailable", async () => {
  const result = await queueCodexMessage({ session_id: "codex-thread-123" }, "hail envelope", {
    exec(_command, _args, _options, callback) {
      callback(Object.assign(new Error("daemon unavailable"), { code: "ECONNREFUSED" }), "", "");
    },
  });
  assert.equal(result.status, "queued");
  assert.match(result.detail, /daemon unavailable/);
});

test("Codex queue acceptance consumes the Hail inbox item without a duplicate workspace send", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  let workspaceWakeCount = 0;
  let codexQueueCount = 0;
  const registry = createHarnessRegistry([{
    id: "codex",
    capabilities: ["queue-while-busy"],
    async deliver() {
      codexQueueCount += 1;
      return { status: "queued", consumeInbox: true, detail: "mock Codex queue accepted" };
    },
  }]);
  registry._workspaceRegistry = {
    async syncTitle() {},
    async setBadge() {},
    async hostWake() {
      workspaceWakeCount += 1;
      return { status: "woken", detail: "workspace send" };
    },
  };
  try {
    const sender = { session_id: "sender", name: "sender", harness: "pi", cwd: home, capabilities: ["watch"] };
    const target = { session_id: "codex-target", name: "codex-target", harness: "codex", cwd: home, status: "working", workspace_type: "herdr" };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, target, { status: "working", workspaceRegistry: registry._workspaceRegistry });
    const sent = await dispatchMessage(store, registry, sender, { to: target.name, text: "wake codex" });
    assert.equal(sent.delivery, "queued");
    assert.equal(workspaceWakeCount, 0);
    assert.equal(drainInbox(store, target).length, 0);
    assert.equal(getSession(store.db, target.session_id).unread_count, 0);

    const deferred = await dispatchMessage(store, registry, sender, {
      to: target.name,
      text: "respect if-idle",
      ifIdle: true,
    });
    assert.match(deferred.delivery_detail, /deferred/);
    assert.equal(codexQueueCount, 1);
    assert.equal(workspaceWakeCount, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex queue and lifecycle hook do not deliver the same message twice", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  let queuedMessages = 0;
  let hookDuringQueue;
  const targetIdentity = {
    session_id: "codex-hook-race",
    name: "codex-hook-race",
    harness: "codex",
    cwd: home,
    pid: 0,
    name_is_default: false,
  };
  const registry = createHarnessRegistry([{
    id: "codex",
    capabilities: ["queue-while-busy"],
    async deliver(target, envelope) {
      return queueCodexMessage(target, envelope, {
        exec(_command, _args, _options, callback) {
          queuedMessages += 1;
          // Model Codex firing a PostToolUse hook before queue's CLI returns.
          hookDuringQueue = runHook(store, targetIdentity, { event: "PostToolUse" });
          callback(null, "Queued message for thread", "");
        },
      });
    },
  }]);
  try {
    const sender = { session_id: "codex-hook-sender", name: "sender", harness: "cli", cwd: home, pid: 0 };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, targetIdentity, { status: "idle" });

    const sent = await dispatchMessage(store, registry, sender, {
      to: targetIdentity.name,
      text: "queue and hook race",
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.delivery, "queued");
    assert.equal(queuedMessages, 1);
    assert.equal(hookDuringQueue.messages.length, 0);
    assert.equal(hookDuringQueue.context, "");

    const laterHook = runHook(store, targetIdentity, { event: "PostToolUse" });
    assert.equal(laterHook.messages.length, 0);
    assert.equal(laterHook.context, "");
    const row = store.db.prepare("SELECT read_at, delivery_status FROM messages WHERE message_id = ?").get(sent.message_id);
    assert.ok(row.read_at);
    assert.equal(row.delivery_status, "read");
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex queue failure releases the message for the next hook drain", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const targetIdentity = {
    session_id: "codex-hook-fallback",
    name: "codex-hook-fallback",
    harness: "codex",
    cwd: home,
    pid: 0,
    name_is_default: false,
  };
  const registry = createHarnessRegistry([{
    id: "codex",
    capabilities: ["queue-while-busy"],
    async deliver(target, envelope) {
      return queueCodexMessage(target, envelope, {
        exec(_command, _args, _options, callback) {
          callback(Object.assign(new Error("queue unavailable"), { code: "ENOENT" }), "", "");
        },
      });
    },
  }]);
  try {
    const sender = { session_id: "codex-hook-fallback-sender", name: "sender", harness: "cli", cwd: home, pid: 0 };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, targetIdentity, { status: "idle" });
    const sent = await dispatchMessage(store, registry, sender, { to: targetIdentity.name, text: "fallback once" });
    assert.equal(sent.delivery, "queued");
    assert.match(sent.delivery_detail, /queue unavailable/);

    const firstHook = runHook(store, targetIdentity, { event: "PostToolUse" });
    assert.equal(firstHook.messages.length, 1);
    assert.match(firstHook.context, /fallback once/);
    const secondHook = runHook(store, targetIdentity, { event: "PostToolUse" });
    assert.equal(secondHook.messages.length, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("cross-process watch --once wakes up on inbound CLI ask and replies", async () => {
  const home = makeTempHome();
  try {
    // Spawn watcher in a child process acting as pi-worker
    const watcher = spawn(
      process.execPath,
      [CLI_PATH, "watch", "--once", "--json", "--home", home, "--session", "pi-99", "--name", "pi-worker", "--harness", "pi"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, HAIL_HOME: home },
      }
    );

    let stdout = "";
    let stderr = "";
    watcher.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    watcher.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

    // 等 watcher 完成註冊（身分解析可能包含 host pid 掃描，不保證 350ms 內完成）
    const registered = async () => {
      try {
        const rows = JSON.parse(
          execFileSync(process.execPath, [CLI_PATH, "who", "--all", "--json", "--home", home], {
            encoding: "utf8",
            windowsHide: true,
          })
        );
        return rows.some((s) => s.name === "pi-worker" && s.status === "idle");
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 15000;
    while (!(await registered()) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    // Send ask from another process (agy-1)
    const askOut = execFileSync(
      process.execPath,
      [
        CLI_PATH,
        "ask",
        "pi-worker",
        "please check auth.ts",
        "--json",
        "--home",
        home,
        "--session",
        "agy-1",
        "--name",
        "agy-lead",
        "--harness",
        "antigravity",
      ],
      { encoding: "utf8", windowsHide: true }
    );
    const askParsed = JSON.parse(askOut);
    assert.equal(askParsed.ok, true);
    assert.equal(askParsed.delivery, "woken");

    const exitCode = await new Promise((resolve) => watcher.on("close", resolve));
    assert.equal(exitCode, 0, `watcher stderr: ${stderr}`);
    const received = JSON.parse(stdout);
    assert.equal(received.length, 1);
    assert.equal(received[0].from_name, "agy-lead");
    assert.equal(received[0].text, "please check auth.ts");

    // Verify --skill works
    const skillOut = execFileSync(process.execPath, [CLI_PATH, "--skill"], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.match(skillOut, /Hail CLI Manual/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("who filters dead PIDs and unregister marks session offline", () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const alive = { session_id: "alive-1", name: "alive", harness: "pi", cwd: home, pid: process.pid };
    const dead = { session_id: "dead-1", name: "dead", harness: "pi", cwd: home, pid: 99999999 };
    registerAgent(store, alive, { status: "idle" });
    registerAgent(store, dead, { status: "idle" });

    const active = whoAgents(store);
    assert.deepEqual(active.map((s) => s.session_id), ["alive-1"]);

    const all = whoAgents(store, { includeAll: true });
    assert.equal(all.length, 2);

    assert.equal(unregisterAgent(store, "alive-1"), true);
    assert.equal(whoAgents(store).length, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("shouldSkipPiExtension skips print/rpc/subagent/temp sessions", () => {
  assert.equal(shouldSkipPiExtension({ argv: ["pi", "-p", "hi"], cwd: "D:/GitDev/agent-coder" }), true);
  assert.equal(shouldSkipPiExtension({ argv: ["pi", "--mode", "rpc"], cwd: "D:/GitDev/agent-coder" }), true);
  assert.equal(shouldSkipPiExtension({ argv: ["pi"], cwd: os.tmpdir() }), true);
  assert.equal(shouldSkipPiExtension({ argv: ["pi"], env: { PI_SUBAGENT: "1" }, cwd: "D:/GitDev/agent-coder" }), true);
  assert.equal(shouldSkipPiExtension({ argv: ["pi"], cwd: "D:/GitDev/agent-coder", hasUI: false }), true);
  assert.equal(shouldSkipPiExtension({ argv: ["pi"], env: {}, cwd: "D:/GitDev/agent-coder", hasUI: true }), false);
});

test("claude-code identity uses CLAUDE_CODE_SESSION_ID and CLAUDE_PID", () => {
  const registry = createHarnessRegistry();
  const id = resolveIdentity({
    env: { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "cc-sess-1", CLAUDE_PID: "4242" },
    registry,
  });
  assert.equal(id.harness, "claude-code");
  assert.equal(id.session_id, "cc-sess-1");
  assert.equal(id.pid, 4242);

  const injected = resolveIdentity({
    env: { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "cc-sess-1", HAIL_SESSION_ID: "host-injected" },
    registry,
  });
  assert.equal(injected.session_id, "host-injected");
});

test("claude-code adapter install writes user skill and merges hooks without clobbering existing hooks", async () => {
  const dir = makeTempHome();
  try {
    const settingsPath = path.join(dir, "settings.json");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        { theme: "dark", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "existing-hook" }] }] } },
        null,
        2
      )
    );

    const registry = createHarnessRegistry();
    const skillDir = path.join(dir, "skills", "hail");
    const first = await registry.install("claude-code", { targetDir: skillDir, settingsPath });
    assert.equal(first.installed, true);
    assert.equal(first.path, path.join(skillDir, "SKILL.md"));
    assert.ok(fs.existsSync(first.path));
    assert.deepEqual(first.hooks_added.sort(), ["PostToolUse", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "UserPromptSubmit"]);
    assert.ok(first.backup && fs.existsSync(first.backup));

    const afterFirst = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(afterFirst.theme, "dark");
    assert.equal(afterFirst.hooks.SessionStart.length, 2);
    assert.equal(afterFirst.hooks.SessionStart[0].hooks[0].command, "existing-hook");
    assert.equal(afterFirst.hooks.Stop[0].hooks[0].command, "hail hook Stop --harness claude-code");

    const second = await registry.install("claude-code", { targetDir: skillDir, settingsPath });
    assert.deepEqual(second.hooks_added, []);
    assert.equal(second.backup, "");
    const afterSecond = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(afterSecond.hooks.SessionStart.length, 2);
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith("settings.json.hail-backup-")).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hail hook bridge registers, drains additionalContext, and unregisters", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const target = { session_id: "cc-hook-sess", name: "cc-hook", harness: "claude-code", cwd: home, pid: process.pid };
    const sender = { session_id: "sender-1", name: "sender", harness: "pi", cwd: home, pid: process.pid };
    registerAgent(store, target, { status: "idle" });
    registerAgent(store, sender, { status: "idle" });
    await dispatchMessage(store, createHarnessRegistry(), sender, { to: "cc-hook", text: "ping from sender" });

    const hookArgs = [
      CLI_PATH,
      "hook",
      "PostToolUse",
      "--home",
      home,
      "--name",
      "cc-hook",
      "--harness",
      "claude-code",
    ];
    const hookInput = JSON.stringify({ session_id: "cc-hook-sess", hook_event_name: "PostToolUse" });
    const drained = execFileSync(process.execPath, hookArgs, { input: hookInput, encoding: "utf8", windowsHide: true });
    const payload = JSON.parse(drained);
    assert.equal(payload.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(payload.hookSpecificOutput.additionalContext, /ping from sender/);

    const empty = execFileSync(process.execPath, hookArgs, { input: hookInput, encoding: "utf8", windowsHide: true });
    assert.equal(empty.trim(), "");

    // Stop must be delivered as a continuation reason for every harness, and
    // must not loop when the harness reports stop_hook_active.
    await dispatchMessage(store, createHarnessRegistry(), sender, { to: "cc-hook", text: "stop from sender" });
    const stopArgs = [CLI_PATH, "hook", "Stop", "--home", home, "--name", "cc-hook", "--harness", "claude-code"];
    const stop = JSON.parse(execFileSync(process.execPath, stopArgs, {
      input: JSON.stringify({ session_id: "cc-hook-sess", hook_event_name: "Stop" }),
      encoding: "utf8",
      windowsHide: true,
    }));
    assert.equal(stop.decision, "block");
    assert.match(stop.reason, /stop from sender/);

    const loopGuard = execFileSync(process.execPath, stopArgs, {
      input: JSON.stringify({ session_id: "cc-hook-sess", hook_event_name: "Stop", stop_hook_active: true }),
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(loopGuard.trim(), "");

    const startOut = execFileSync(
      process.execPath,
      [
        CLI_PATH,
        "hook",
        "SessionStart",
        "--home",
        home,
        "--name",
        "cc-start",
        "--harness",
        "claude-code",
        "--pid",
        String(process.pid),
      ],
      {
        input: JSON.stringify({ session_id: "cc-start-sess", hook_event_name: "SessionStart" }),
        encoding: "utf8",
        windowsHide: true,
      }
    );
    assert.equal(startOut.trim(), "");
    assert.ok(whoAgents(store).some((s) => s.session_id === "cc-start-sess"));

    const endOut = execFileSync(
      process.execPath,
      [
        CLI_PATH,
        "hook",
        "SessionEnd",
        "--json",
        "--home",
        home,
        "--harness",
        "claude-code",
      ],
      {
        input: JSON.stringify({ session_id: "cc-start-sess", hook_event_name: "SessionEnd" }),
        encoding: "utf8",
        windowsHide: true,
      }
    );
    assert.equal(JSON.parse(endOut).unregistered, true);
    assert.ok(!whoAgents(store).some((s) => s.session_id === "cc-start-sess"));
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("agy reg persists agentapi endpoint host-file and unreg removes it", () => {
  const home = makeTempHome();
  const hostsDir = path.join(home, "hosts");
  const env = makeIsolatedEnv({
    HAIL_SESSION_ID: "",
    HAIL_AGENT_NAME: "",
    PI_CODING_AGENT_DIR: "",
    CLAUDECODE: "",
    CODEX_THREAD_ID: "",
    JCODE_SESSION: "",
    JCODE_SESSION_ID: "",
    ANTIGRAVITY_AGENTAPI_EXE: "C:\\fake\\agy.exe",
    ANTIGRAVITY_CONVERSATION_ID: "agy-conv-123",
    ANTIGRAVITY_LS_ADDRESS: "localhost:54321",
    ANTIGRAVITY_CSRF_TOKEN: "secret-csrf-xyz",
  });
  try {
    execFileSync(process.execPath, [CLI_PATH, "reg", "--home", home, "--name", "my-agy", "--pid", String(process.pid)], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    const ep = readAgyEndpoint(hostsDir, "agy-conv-123");
    assert.ok(ep);
    assert.equal(ep.ls_address, "localhost:54321");
    assert.equal(ep.csrf_token, "secret-csrf-xyz");
    assert.equal(ep.agentapi_exe, "C:\\fake\\agy.exe");

    execFileSync(process.execPath, [CLI_PATH, "unreg", "--home", home], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(readAgyEndpoint(hostsDir, "agy-conv-123"), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("agy deliver pushes via agentapi send-message and consumes inbox, or honestly falls back to queued", async () => {
  const home = makeTempHome();
  const hostsDir = path.join(home, "hosts");
  const store = openStore(home);
  try {
    writeAgyEndpoint(hostsDir, {
      sessionId: "agy-target-1",
      pid: process.pid,
      idSource: "env:ANTIGRAVITY_CONVERSATION_ID",
      env: {
        ANTIGRAVITY_LS_ADDRESS: "localhost:61234",
        ANTIGRAVITY_CSRF_TOKEN: "tok-target",
        ANTIGRAVITY_AGENTAPI_EXE: "C:\\bin\\agy.exe",
      },
    });

    let captured = null;
    const okRes = await deliverAgyMessage(
      { session_id: "agy-target-1", harness: "antigravity" },
      "<hail>hello</hail>",
      { from_name: "peer-a" },
      {
        hostHintDir: hostsDir,
        env: {
          PATH: "C:\\Windows",
          ANTIGRAVITY_CONVERSATION_ID: "sender-conv-should-not-leak",
          ANTIGRAVITY_LS_ADDRESS: "localhost:9999",
          ANTIGRAVITY_CSRF_TOKEN: "tok-sender",
        },
        exec(file, args, opts, cb) {
          captured = { file, args, opts };
          cb(null, '{"response":{"sendMessage":{}}}', "");
        },
      }
    );
    assert.equal(okRes.status, "woken");
    assert.equal(okRes.consumeInbox, true);
    assert.equal(captured.file, "C:\\bin\\agy.exe");
    assert.deepEqual(captured.args, ["agentapi", "send-message", "--title=hail from peer-a", "agy-target-1", "<hail>hello</hail>"]);
    assert.equal(captured.opts.env.ANTIGRAVITY_LS_ADDRESS, "localhost:61234");
    assert.equal(captured.opts.env.ANTIGRAVITY_CSRF_TOKEN, "tok-target");
    assert.equal(captured.opts.env.ANTIGRAVITY_CONVERSATION_ID, undefined);

    // When agentapi fails, deliver must honestly return queued without consumeInbox.
    const failRes = await deliverAgyMessage(
      { session_id: "agy-target-1", harness: "antigravity" },
      "<hail>hello</hail>",
      { from_name: "peer-a" },
      {
        hostHintDir: hostsDir,
        exec(_file, _args, _opts, cb) {
          cb(new Error("connect ECONNREFUSED"), "", "connection refused");
        },
      }
    );
    assert.equal(failRes.status, "queued");
    assert.ok(!failRes.consumeInbox);

    // Without an endpoint file, dispatchMessage must fall back to workspace hostWake instead of faking woken.
    removeAgyEndpoint(hostsDir, "agy-target-1");
    const sender = { session_id: "sender-agy-test", name: "sender-a", harness: "pi", cwd: home, pid: process.pid };
    const target = {
      session_id: "agy-no-ep",
      name: "agy-no-ep",
      harness: "antigravity",
      cwd: home,
      pid: process.pid,
      workspace_type: "herdr",
      workspace_target: "t99",
    };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, target, { status: "idle" });

    let wokeWith = null;
    const registry = createHarnessRegistry();
    registry._workspaceRegistry = {
      async setBadge() {},
      async hostWake(sess, envelope) {
        wokeWith = { session_id: sess.session_id, envelope };
        return { status: "woken", detail: "herdr hc send fallback" };
      },
    };
    const res = await dispatchMessage(store, registry, sender, { to: "agy-no-ep", text: "fallback test" });
    assert.equal(res.delivery, "woken");
    assert.equal(wokeWith?.session_id, "agy-no-ep");
    assert.match(wokeWith?.envelope || "", /fallback test/);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("agy hook bridge registers on SessionStart, drains via protojson on PreInvocation/Stop, and skips subagents/loops", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const env = makeIsolatedEnv({
    HAIL_SESSION_ID: "",
    HAIL_AGENT_NAME: "",
    HAIL_DISABLE: "",
    ANTIGRAVITY_CONVERSATION_ID: "",
    ANTIGRAVITY_AGENTAPI_EXE: "",
  });
  const realCwd = path.dirname(path.dirname(CLI_PATH));
  const runHookCli = (event, payload) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_PATH, "hook", event, "--home", home, "--harness", "antigravity", "--pid", String(process.pid)],
        { env, input: JSON.stringify(payload), encoding: "utf8", windowsHide: true }
      )
    );
  try {
    // Subagent SessionStart must be ignored and return {}
    const subRes = runHookCli("SessionStart", {
      hookEventName: "SessionStart",
      conversationId: "agy-sub-1",
      rootConversationId: "agy-main-1",
      cwd: realCwd,
    });
    assert.deepEqual(subRes, {});
    assert.equal(whoAgents(store).some((s) => s.session_id === "agy-sub-1"), false);

    // Main session SessionStart registers with real workspace cwd
    const startRes = runHookCli("SessionStart", {
      hookEventName: "SessionStart",
      conversationId: "agy-main-1",
      rootConversationId: "agy-main-1",
      cwd: realCwd,
    });
    assert.deepEqual(startRes, {});
    const registered = whoAgents(store).find((s) => s.session_id === "agy-main-1");
    assert.ok(registered);
    assert.equal(registered.harness, "antigravity");
    assert.equal(registered.cwd, realCwd);

    // Queue a fallback message and verify PreInvocation(invocationNum > 0) skips it,
    // while PreInvocation(invocationNum === 0) drains it as injectSteps.systemMessage.
    const sender = { session_id: "sender-agy-hook", name: "peer-h", harness: "pi", cwd: realCwd, pid: process.pid };
    registerAgent(store, sender, { status: "idle" });
    await dispatchMessage(store, createHarnessRegistry(), sender, { to: "agy-main-1", text: "queued for pre-inv" });

    const skippedPre = runHookCli("PreInvocation", {
      hookEventName: "PreInvocation",
      conversationId: "agy-main-1",
      rootConversationId: "agy-main-1",
      invocationNum: 1,
      cwd: realCwd,
    });
    assert.deepEqual(skippedPre, {});

    const preRes = runHookCli("PreInvocation", {
      hookEventName: "PreInvocation",
      conversationId: "agy-main-1",
      rootConversationId: "agy-main-1",
      invocationNum: 0,
      cwd: realCwd,
    });
    assert.match(preRes.injectSteps?.[0]?.systemMessage?.systemMessage || "", /queued for pre-inv/);

    // Subsequent PreInvocation with empty inbox returns {}
    assert.deepEqual(
      runHookCli("PreInvocation", {
        hookEventName: "PreInvocation",
        conversationId: "agy-main-1",
        rootConversationId: "agy-main-1",
        invocationNum: 0,
        cwd: realCwd,
      }),
      {}
    );

    // Stop drains unread into { decision: "continue", reason }, and guards continuationActive
    await dispatchMessage(store, createHarnessRegistry(), sender, { to: "agy-main-1", text: "queued for stop" });
    const stopLoopGuard = runHookCli("Stop", {
      hookEventName: "Stop",
      conversationId: "agy-main-1",
      rootConversationId: "agy-main-1",
      continuationActive: true,
      cwd: realCwd,
    });
    assert.deepEqual(stopLoopGuard, {});

    const stopRes = runHookCli("Stop", {
      hookEventName: "Stop",
      conversationId: "agy-main-1",
      rootConversationId: "agy-main-1",
      continuationActive: false,
      cwd: realCwd,
    });
    assert.equal(stopRes.decision, "continue");
    assert.match(stopRes.reason || "", /queued for stop/);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("歷史別名不可跨 Session 取件，dispatching 結束與舊庫升級會校正未讀", async () => {
  const { insertMessage, updateDeliveryStatus, countUnread } = await import("../src/store.mjs");
  const { readMessageById } = await import("../src/router.mjs");
  const home = makeTempHome();
  let store = openStore(home);
  try {
    const agent = { session_id: "new-id", name: "reused", harness: "codex", cwd: home };
    registerAgent(store, agent, { status: "idle" });
    const base = { from_session: "sender", from_name: "sender", to_name: agent.name, text: "test" };
    insertMessage(store.db, { ...base, message_id: "old-message", to_session: "old-id" });
    assert.equal(countUnread(store.db, { sessionId: agent.session_id, name: agent.name }), 0);
    await assert.rejects(readMessageById(store, agent, "old-message"), { code: "forbidden_read" });
    insertMessage(store.db, { ...base, message_id: "current", to_session: agent.session_id, delivery_status: "dispatching" });
    assert.equal(drainInbox(store, agent).length, 0);
    updateDeliveryStatus(store.db, "current", "queued");
    assert.equal(getSession(store.db, agent.session_id).unread_count, 1);
    store.db.exec("DELETE FROM hail_migrations; UPDATE sessions SET unread_count = 7");
    store.close();
    store = openStore(home);
    assert.equal(getSession(store.db, agent.session_id).unread_count, 1);
    assert.deepEqual(drainInbox(store, agent, { markRead: true }).map(m => m.message_id), ["current"]);
    assert.equal(getSession(store.db, agent.session_id).unread_count, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
