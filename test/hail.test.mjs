import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

import { openStore } from "../src/store.mjs";
import { resolveIdentity } from "../src/identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { shouldSkipPiExtension } from "../src/adapters/harness/pi.mjs";
import { dispatchMessage, drainInbox, registerAgent, setAgentStatus, unregisterAgent, whoAgents } from "../src/router.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-test-"));
}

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

    // Wait briefly for watcher to register idle session in SQLite
    await new Promise((r) => setTimeout(r, 350));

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
