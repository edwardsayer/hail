import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openStore, unregisterSession } from "../src/store.mjs";
import { dispatchMessage, registerAgent, resolveDeliveryStrategy } from "../src/router.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import { createTransportRegistry } from "../src/adapters/transport/registry.mjs";
import { jcodeAdapter } from "../src/adapters/harness/jcode.mjs";
import { orcaWorkspaceAdapter } from "../src/adapters/workspace/orca.mjs";
import { loadPluginManifest, validatePluginManifest } from "../src/plugin-manifest.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir(prefix = "hail-hardening-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("resolveDeliveryStrategy covers full capabilities matrix across idle, busy, awaiting_human, and offline", () => {
  assert.deepEqual(resolveDeliveryStrategy({ status: "offline" }, ["steer"]), {
    action: "queue",
    strategy: "offline-queue",
    allowWorkspaceFallback: false,
    reason: "queued: target is offline",
  });

  const busyIfIdle = resolveDeliveryStrategy({ status: "working" }, ["steer", "queue-while-busy"], { ifIdle: true });
  assert.equal(busyIfIdle.action, "queue");
  assert.equal(busyIfIdle.strategy, "defer-if-idle");

  // steer allowed while working, but never while awaiting_human
  const steerWorking = resolveDeliveryStrategy({ status: "working" }, ["watch", "steer"]);
  assert.equal(steerWorking.action, "deliver");
  assert.equal(steerWorking.strategy, "steer");
  assert.equal(steerWorking.allowWorkspaceFallback, false);

  const steerAwaitingHuman = resolveDeliveryStrategy({ status: "awaiting_human" }, ["watch", "steer"]);
  assert.equal(steerAwaitingHuman.action, "queue");
  assert.equal(steerAwaitingHuman.allowWorkspaceFallback, false);

  // hook-drain queues while working without deliver() attempt
  const claudeWorking = resolveDeliveryStrategy({ status: "working" }, ["hook-drain", "idle-wake", "watch"]);
  assert.equal(claudeWorking.action, "queue");
  assert.equal(claudeWorking.strategy, "hook-drain");

  // queue-while-busy delivers without workspace fallback
  const codexWorking = resolveDeliveryStrategy({ status: "tool" }, ["hook-drain", "queue-while-busy"]);
  assert.equal(codexWorking.action, "deliver");
  assert.equal(codexWorking.strategy, "queue-while-busy");
  assert.equal(codexWorking.allowWorkspaceFallback, false);

  // idle allows workspace fallback except for http-webhook
  const webhookIdle = resolveDeliveryStrategy({ status: "idle" }, ["http-webhook", "queue-while-busy"]);
  assert.equal(webhookIdle.action, "deliver");
  assert.equal(webhookIdle.strategy, "http-webhook");
  assert.equal(webhookIdle.allowWorkspaceFallback, false);

  const agyIdle = resolveDeliveryStrategy({ status: "idle" }, ["agentapi-push", "hook-drain"]);
  assert.equal(agyIdle.strategy, "agentapi-push");
  assert.equal(agyIdle.allowWorkspaceFallback, true);
});

test("dispatchMessage enforces capabilities matrix: skips deliver while hook-drain busy and suppresses busy workspace fallback", async () => {
  const home = makeTempDir();
  const store = openStore(home);
  try {
    const events = [];
    const customWs = createWorkspaceRegistry([
      {
        id: "mock-ws",
        supportsDraftWait: true,
        supportsPtyMacro: true,
        async setBadge() {
          return { synced: true };
        },
        async hostWake(session, envelope) {
          events.push({ type: "hostWake", target: session.session_id, envelope });
          return { status: "woken", detail: `mock-ws woke ${session.session_id}` };
        },
      },
    ]);
    const customRegistry = createHarnessRegistry([
      {
        id: "mock-hook-only",
        capabilities: ["hook-drain", "idle-wake"],
        async deliver(target) {
          events.push({ type: "deliver", target: target.session_id });
          return { status: "queued", detail: "no waiter" };
        },
      },
      {
        id: "mock-steer",
        capabilities: ["watch", "steer"],
        async deliver(target) {
          events.push({ type: "deliver", target: target.session_id });
          return { status: "queued", detail: "no steer handle" };
        },
      },
    ]);
    customRegistry._workspaceRegistry = customWs;

    const sender = { session_id: "s-sender", name: "sender", harness: "pi", cwd: home };
    const hookPeer = {
      session_id: "s-hook",
      name: "hook-peer",
      harness: "mock-hook-only",
      cwd: home,
      workspace_type: "mock-ws",
      workspace_target: "t1",
    };
    const steerPeer = {
      session_id: "s-steer",
      name: "steer-peer",
      harness: "mock-steer",
      cwd: home,
      workspace_type: "mock-ws",
      workspace_target: "t2",
    };

    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, hookPeer, { status: "working" });
    registerAgent(store, steerPeer, { status: "working" });

    // 1. Busy hook-drain must queue without invoking deliver() or hostWake()
    const rHookBusy = await dispatchMessage(store, customRegistry, sender, { to: "hook-peer", text: "wait hook" });
    assert.equal(rHookBusy.delivery, "queued");
    assert.equal(rHookBusy.delivery_strategy, "hook-drain");
    assert.equal(events.length, 0);

    // 2. Busy steer invokes deliver() ONLY, NOT workspace hostWake()
    const rSteerBusy = await dispatchMessage(store, customRegistry, sender, { to: "steer-peer", text: "try steer" });
    assert.equal(rSteerBusy.delivery, "queued");
    assert.equal(rSteerBusy.delivery_strategy, "steer");
    assert.deepEqual(events, [{ type: "deliver", target: "s-steer" }]);

    // 3. Idle hook-peer falls back to workspace hostWake() when deliver() returns queued
    events.length = 0;
    registerAgent(store, hookPeer, { status: "idle" });
    const rHookIdle = await dispatchMessage(store, customRegistry, sender, { to: "hook-peer", text: "wake now" });
    assert.equal(rHookIdle.delivery, "woken");
    assert.equal(rHookIdle.delivery_strategy, "idle-wake");
    assert.equal(events.length, 2);
    assert.equal(events[1].type, "hostWake");

    // 4. Offline peer is never woken
    events.length = 0;
    unregisterSession(store.db, "s-hook");
    const rOffline = await dispatchMessage(store, customRegistry, sender, { to: "hook-peer", text: "offline msg" });
    assert.equal(rOffline.delivery, "queued");
    assert.equal(rOffline.delivery_strategy, "offline-queue");
    assert.equal(events.length, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("orcaWorkspaceAdapter.hostWake wakes Orca chat via orca agent send and protects terminal panes by default", async () => {
  // 1. Orca Chat hostWake (ifIdle=true -> no --now; ifIdle=false -> includes --now)
  const sentCalls = [];
  const chatSession = {
    session_id: "orca_session_id:chat-77",
    id_source: "env:ORCA_AGENT_SESSION_ID",
    workspace_type: "orca",
    workspace_target: "orca_session_id:chat-77",
  };
  const chatIdle = await orcaWorkspaceAdapter.hostWake(chatSession, "[hail] hi chat", {
    ifIdle: true,
    binary: "C:\\fake\\orca.exe",
    exec: (_bin, args) => {
      sentCalls.push(args);
      return JSON.stringify({ ok: true });
    },
  });
  assert.equal(chatIdle.status, "woken");
  assert.deepEqual(sentCalls[0], ["agent", "send", "orca_session_id:chat-77", "[hail] hi chat", "--json"]);

  const chatNow = await orcaWorkspaceAdapter.hostWake(chatSession, "[hail] urgent", {
    ifIdle: false,
    binary: "C:\\fake\\orca.exe",
    exec: (_bin, args) => {
      sentCalls.push(args);
      return JSON.stringify({ ok: true });
    },
  });
  assert.equal(chatNow.status, "woken");
  assert.deepEqual(sentCalls[1], ["agent", "send", "orca_session_id:chat-77", "[hail] urgent", "--now", "--json"]);

  // Synthetic env refuses spawning orca
  const chatBlocked = await orcaWorkspaceAdapter.hostWake(chatSession, "hi", { env: { ORCA_AGENT_SESSION_ID: "chat-77" } });
  assert.equal(chatBlocked.status, "queued");

  // 2. Orca Terminal rejects unsolicited PTY hostWake by default
  const termSession = {
    session_id: "tab_99",
    workspace_type: "orca",
    workspace_target: "tab_99",
  };
  const termDefault = await orcaWorkspaceAdapter.hostWake(termSession, "wake", {
    binary: "C:\\fake\\orca.exe",
    exec: () => {
      throw new Error("should not invoke orca when allowTerminalPtyWake is false");
    },
  });
  assert.equal(termDefault.status, "queued");
  assert.match(termDefault.detail, /disabled by design/);

  // Explicit opt-in respects draft presence and idle check
  const termDraft = await orcaWorkspaceAdapter.hostWake(termSession, "wake", {
    allowTerminalPtyWake: true,
    binary: "C:\\fake\\orca.exe",
    exec: (_bin, args) => {
      if (args[1] === "list") {
        return JSON.stringify({ ok: true, result: { terminals: [{ handle: "t_live", tabId: "tab_99", connected: true }] } });
      }
      if (args[1] === "read") {
        return JSON.stringify({
          ok: true,
          result: { terminal: { handle: "t_live", status: "idle", tail: [">"], draft: "unsent text" } },
        });
      }
      throw new Error("send must not run when draft is present");
    },
  });
  assert.equal(termDraft.status, "queued");
  assert.match(termDraft.detail, /user draft present/);
});

test("jcodeAdapter install/uninstall supports --dry-run and readTranscript reads Jcode session JSON safely", async () => {
  const dir = makeTempDir("hail-jcode-");
  try {
    const skillDir = path.join(dir, "skills", "hail");
    const dryRes = await jcodeAdapter.install({ targetDir: skillDir, dryRun: true });
    assert.equal(dryRes.installed, true);
    assert.equal(dryRes.dryRun, true);
    assert.equal(fs.existsSync(dryRes.path), false);

    const instRes = await jcodeAdapter.install({ targetDir: skillDir });
    assert.equal(instRes.installed, true);
    assert.equal(fs.existsSync(instRes.path), true);
    const skillBody = fs.readFileSync(instRes.path, "utf8");
    assert.match(skillBody, /## Jcode Integration/);
    assert.match(skillBody, /jcode transcript -S/);

    const uninstRes = await jcodeAdapter.uninstall({ targetDir: skillDir });
    assert.equal(uninstRes.uninstalled, true);
    assert.equal(fs.existsSync(instRes.path), false);

    // readTranscript resolves <jcodeHome>/sessions/<sid>.json and formats string & structured blocks
    const jcodeHome = path.join(dir, ".jcode");
    const sessionsDir = path.join(jcodeHome, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "session_fox_42.json"),
      JSON.stringify({
        id: "session_fox_42",
        messages: [
          { role: "user", content: "Inspect router.mjs" },
          { role: "assistant", content: [{ type: "text", text: "Added resolveDeliveryStrategy" }] },
        ],
      }),
      "utf8"
    );

    const tr = await jcodeAdapter.readTranscript(
      { session_id: "session_fox_42", id_source: "env:JCODE_SESSION" },
      { jcodeHome, limit: 5 }
    );
    assert.equal(tr.ok, true);
    assert.equal(tr.source, "transcript");
    assert.equal(tr.entries.length, 2);
    assert.equal(tr.entries[0].summary, "Inspect router.mjs");
    assert.equal(tr.entries[1].summary, "Added resolveDeliveryStrategy");

    // HAIL_PEEK_DISABLE respected via hostHintDir
    const hostHintDir = path.join(dir, "hosts");
    fs.mkdirSync(hostHintDir, { recursive: true });
    fs.writeFileSync(
      path.join(hostHintDir, "session_fox_42.json"),
      JSON.stringify({ session_id: "session_fox_42", peek_disabled: true }),
      "utf8"
    );
    const blocked = await jcodeAdapter.readTranscript(
      { session_id: "session_fox_42", id_source: "env:JCODE_SESSION" },
      { jcodeHome, hostHintDir }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "peek_disabled_by_target");

    const missing = await jcodeAdapter.readTranscript(
      { session_id: "nonexistent", id_source: "env:JCODE_SESSION" },
      { jcodeHome }
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.source, "unavailable");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin.json conforms to agent-plugins.org v1.0.0 manifest schema and matches live registries", () => {
  const manifest = loadPluginManifest(REPO_ROOT);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const harnessRegistry = createHarnessRegistry();
  const workspaceRegistry = createWorkspaceRegistry();
  const transportRegistry = createTransportRegistry();

  const valid = validatePluginManifest(manifest, {
    rootDir: REPO_ROOT,
    packageJson: pkg,
    harnessRegistry,
    workspaceRegistry,
    transportRegistry,
  });
  assert.deepEqual(valid, { ok: true, errors: [] });

  // Non-standard top-level fields must be rejected (must live under extensions["dev.hail"])
  const invalid = validatePluginManifest(
    { ...manifest, hailLegacyTopLevel: true },
    { rootDir: REPO_ROOT, packageJson: pkg }
  );
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join("; "), /Disallowed non-standard top-level key: hailLegacyTopLevel/);
});
