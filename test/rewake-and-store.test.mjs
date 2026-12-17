import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import {
  REWAKE_EXIT_CODE,
  claimWaiter,
  isWaiterActive,
  resolveRewakeDir,
  shouldSkipClaudeRewake,
  supersedeWaiter,
  waitForRewake,
} from "../src/rewake.mjs";
import { dispatchMessage, registerAgent } from "../src/router.mjs";
import { openStore } from "../src/store.mjs";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/hail.mjs");
const STORE_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/store.mjs")).href;
const REPO_ROOT = path.dirname(path.dirname(CLI_PATH));

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-rewake-store-"));
}

test("openStore handles concurrent cold starts across multiple processes without SQLITE_BUSY", async () => {
  const home = makeTempHome();
  try {
    const script = `
      import { openStore, upsertSession } from ${JSON.stringify(STORE_URL)};
      const idx = process.argv[1];
      const store = openStore(${JSON.stringify(home)});
      upsertSession(store.db, {
        session_id: "sess-" + idx,
        name: "worker",
        harness: "claude-code",
        cwd: ${JSON.stringify(REPO_ROOT)},
        pid: process.pid,
      });
      store.close();
    `;
    const workers = Array.from({ length: 6 }, (_, i) =>
      execFileAsync(process.execPath, ["--input-type=module", "-e", script, String(i)], {
        cwd: REPO_ROOT,
        windowsHide: true,
      })
    );
    await Promise.all(workers);

    const verify = openStore(home);
    try {
      const rows = verify.db.prepare("SELECT session_id, name FROM sessions ORDER BY session_id").all();
      assert.equal(rows.length, 6);
      assert.equal(new Set(rows.map((r) => r.name)).size, 6);
    } finally {
      verify.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("openStore migrates legacy pre-name_base DB concurrently without duplicate ALTER failures", async () => {
  const home = makeTempHome();
  try {
    const legacyDb = new DatabaseSync(path.join(home, "hail.db"));
    legacyDb.exec(`
      CREATE TABLE sessions (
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
      CREATE TABLE messages (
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
      INSERT INTO sessions (session_id, name, harness, cwd, last_seen_at, created_at)
      VALUES ('s1', 'dup', 'pi', 'D:/tmp', 1, 1), ('s2', 'dup', 'codex', 'D:/tmp', 2, 2);
    `);
    legacyDb.close();

    const script = `
      import { openStore } from ${JSON.stringify(STORE_URL)};
      const store = openStore(${JSON.stringify(home)});
      store.close();
    `;
    await Promise.all(
      Array.from({ length: 4 }, () =>
        execFileAsync(process.execPath, ["--input-type=module", "-e", script], {
          cwd: REPO_ROOT,
          windowsHide: true,
        })
      )
    );

    const store = openStore(home);
    try {
      const rows = store.db.prepare("SELECT session_id, name, name_base FROM sessions ORDER BY session_id").all();
      assert.deepEqual(
        rows.map((r) => ({ id: r.session_id, name: r.name, base: r.name_base })),
        [
          { id: "s1", name: "dup", base: "dup" },
          { id: "s2", name: "dup-2", base: "dup" },
        ]
      );
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("claude-code install includes Stop asyncRewake hook and deliver prefers active waiter", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const registry = createHarnessRegistry();
    const skillDir = path.join(home, "skills", "hail");
    const settingsPath = path.join(home, "settings.json");
    await registry.install("claude-code", { targetDir: skillDir, settingsPath });

    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const stopHooks = settings.hooks.Stop[0].hooks;
    assert.equal(stopHooks[0].command, "hail hook Stop --harness claude-code");
    assert.equal(stopHooks[1].command, "hail rewake --harness claude-code");
    assert.equal(stopHooks[1].asyncRewake, true);

    const receiver = {
      session_id: "cc-rewake-1",
      name: "cc-rewake",
      harness: "claude-code",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    const sender = {
      session_id: "pi-sender-1",
      name: "pi-sender",
      harness: "pi",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    registerAgent(store, receiver, { status: "idle" });
    registerAgent(store, sender, { status: "idle" });

    // No waiter active yet -> falls back to queued
    const before = await registry.deliver(receiver, "<hail/>", {}, { homeDir: home });
    assert.equal(before.status, "queued");

    // Active waiter -> deliver reports woken without consuming DB copy
    const rewakeDir = resolveRewakeDir(home);
    const claim = claimWaiter(rewakeDir, receiver.session_id);
    claim.beat();
    assert.equal(isWaiterActive(rewakeDir, receiver.session_id), true);

    const activeRes = await dispatchMessage(store, registry, sender, {
      to: "cc-rewake",
      text: "wake via asyncRewake",
    });
    assert.equal(activeRes.delivery, "woken");
    assert.match(activeRes.delivery_detail, /asyncRewake/);
    const row = store.db.prepare("SELECT read_at, delivery_status FROM messages WHERE message_id = ?").get(activeRes.message_id);
    assert.equal(row.read_at, null);
    assert.equal(row.delivery_status, "woken");

    claim.clearSignal();
    assert.equal(isWaiterActive(rewakeDir, receiver.session_id), false);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("waitForRewake wakes with exit code 2 on message and stands down with 0 when superseded", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const receiver = {
      session_id: "cc-waiter-1",
      name: "cc-waiter",
      harness: "claude-code",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    const sender = {
      session_id: "pi-sender-2",
      name: "pi-sender-2",
      harness: "pi",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    registerAgent(store, receiver, { status: "idle" });
    registerAgent(store, sender, { status: "idle" });

    const rewakeDir = resolveRewakeDir(home);
    const supersededPromise = waitForRewake(store, receiver, { rewakeDir, pollMs: 25, beatMs: 50 });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(supersedeWaiter(rewakeDir, receiver.session_id), true);
    const supersededRes = await supersededPromise;
    assert.equal(supersededRes.exitCode, 0);
    assert.equal(supersededRes.reason, "superseded");

    const wakePromise = waitForRewake(store, receiver, { rewakeDir, pollMs: 25, beatMs: 50 });
    await new Promise((r) => setTimeout(r, 60));
    await dispatchMessage(store, createHarnessRegistry(), sender, {
      to: "cc-waiter",
      text: "idle wake payload",
    });
    const wakeRes = await wakePromise;
    assert.equal(wakeRes.exitCode, REWAKE_EXIT_CODE);
    assert.equal(wakeRes.reason, "messages");
    assert.match(wakeRes.output, /Not an error: hail delivered inbound message/);
    assert.match(wakeRes.output, /idle wake payload/);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail rewake exits 2 with stderr message and exits 0 on SessionEnd supersede", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const receiver = {
      session_id: "cc-cli-rewake",
      name: "cc-cli-rewake",
      harness: "claude-code",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    const sender = {
      session_id: "pi-cli-sender",
      name: "pi-cli-sender",
      harness: "pi",
      cwd: REPO_ROOT,
      pid: process.pid,
    };
    registerAgent(store, receiver, { status: "idle" });
    registerAgent(store, sender, { status: "idle" });

    const child = spawn(
      process.execPath,
      [CLI_PATH, "rewake", "--home", home, "--harness", "claude-code"],
      {
        cwd: REPO_ROOT,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.stdin.end(JSON.stringify({ session_id: "cc-cli-rewake", hook_event_name: "Stop" }));

    const rewakeDir = resolveRewakeDir(home);
    const deadline = Date.now() + 5000;
    while (!isWaiterActive(rewakeDir, "cc-cli-rewake") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(isWaiterActive(rewakeDir, "cc-cli-rewake"), true);

    await dispatchMessage(store, createHarnessRegistry(), sender, {
      to: "cc-cli-rewake",
      text: "cli rewake ping",
    });

    const exitCode = await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(exitCode, REWAKE_EXIT_CODE);
    assert.match(stderr, /cli rewake ping/);

    // Now test SessionEnd superseding a second CLI rewake waiter
    const second = spawn(
      process.execPath,
      [CLI_PATH, "rewake", "--home", home, "--harness", "claude-code"],
      {
        cwd: REPO_ROOT,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    second.stdin.end(JSON.stringify({ session_id: "cc-cli-rewake", hook_event_name: "Stop" }));
    const deadline2 = Date.now() + 5000;
    while (!isWaiterActive(rewakeDir, "cc-cli-rewake") && Date.now() < deadline2) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(isWaiterActive(rewakeDir, "cc-cli-rewake"), true);

    // Trigger SessionEnd with session_id on stdin via spawn
    const endProc = spawn(
      process.execPath,
      [CLI_PATH, "hook", "SessionEnd", "--home", home, "--harness", "claude-code"],
      { cwd: REPO_ROOT, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }
    );
    endProc.stdin.end(JSON.stringify({ session_id: "cc-cli-rewake", hook_event_name: "SessionEnd" }));
    await new Promise((resolve) => endProc.on("exit", resolve));

    const secondExit = await new Promise((resolve) => second.on("exit", resolve));
    assert.equal(secondExit, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("shouldSkipClaudeRewake skips sdk-cli print mode and temp directories", () => {
  assert.equal(shouldSkipClaudeRewake({ env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, cwd: REPO_ROOT }), true);
  assert.equal(shouldSkipClaudeRewake({ env: { HAIL_DISABLE: "1" }, cwd: REPO_ROOT }), true);
  assert.equal(shouldSkipClaudeRewake({ env: {}, cwd: os.tmpdir() }), true);
  assert.equal(shouldSkipClaudeRewake({ env: { CLAUDE_CODE_ENTRYPOINT: "cli" }, cwd: REPO_ROOT }), false);
});
