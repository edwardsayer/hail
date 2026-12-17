import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  cancelSchedule,
  claimDueSchedules,
  completeScheduleRun,
  createSchedule,
  getSchedule,
  listSchedules,
  openStore,
} from "../src/store.mjs";
import { runHook } from "../src/hooks.mjs";
import { drainInbox, registerAgent } from "../src/router.mjs";
import {
  PI_CONTROL_PREFIX,
  parsePiNativeControl,
  piAdapter,
  processPiBridgeMessages,
} from "../src/adapters/harness/pi.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import {
  buildPiNativeControlText,
  executeSchedule,
  getProcessBirthMs,
  isHostAlive,
  isStepReady,
  parseDurationMs,
  parseMacroSteps,
  resolveHostBinding,
  runPtyMacro,
  runScheduleWorker,
  validateScheduleWorkspace,
} from "../src/schedule.mjs";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/hail.mjs");

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-schedule-test-"));
}

async function runCli(args, { env = {} } = {}) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    env: { ...process.env, HAIL_DISABLE: "0", ...env },
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
}

test("parseDurationMs & parseMacroSteps parse valid formats and reject invalid input", () => {
  assert.equal(parseDurationMs("500ms"), 500);
  assert.equal(parseDurationMs("10s"), 10000);
  assert.equal(parseDurationMs("15m"), 900000);
  assert.equal(parseDurationMs("1h30m"), 5400000);
  assert.equal(parseDurationMs("2d"), 172800000);
  assert.throws(() => parseDurationMs(""), /empty/i);
  assert.throws(() => parseDurationMs("0s"), /Invalid duration/i);
  assert.throws(() => parseDurationMs("abc"), /Invalid duration/i);
  assert.throws(() => parseDurationMs("-5m"), /Invalid duration/i);

  assert.deepEqual(parseMacroSteps(["/new", "/track-ingest core"]), ["/new", "/track-ingest core"]);
  assert.deepEqual(parseMacroSteps(['["/new", "/track-ingest remote"]']), ["/new", "/track-ingest remote"]);
  assert.throws(() => parseMacroSteps(["[bad json"]), /Invalid JSON array/i);
  assert.throws(() => parseMacroSteps([]), /At least one non-empty step/i);
});

test("schedules CRUD, CLI add/ls/rm (--no-worker), and SessionEnd hook cancellation", async () => {
  const home = makeTempHome();
  try {
    const addRes = await runCli([
      "schedule",
      "add",
      "Check status",
      "--in",
      "10m",
      "--every",
      "15m",
      "--if-idle",
      "--home",
      home,
      "--session",
      "pi-sched-owner",
      "--name",
      "sched-owner",
      "--harness",
      "pi",
      "--host-pid",
      String(process.pid),
      "--host-birth-ms",
      "1234567890",
      "--no-worker",
      "--json",
    ]);
    const added = JSON.parse(addRes.stdout);
    assert.ok(added.schedule.schedule_id.startsWith("sch-"));
    assert.equal(added.schedule.mode, "message");
    assert.equal(added.schedule.host_pid, process.pid);
    assert.equal(added.schedule.host_birth_ms, 1234567890);
    assert.equal(added.schedule.interval_ms, 900000);
    assert.equal(added.schedule.if_idle, true);

    const lsRes = await runCli(["schedule", "ls", "--home", home, "--session", "pi-sched-owner", "--json"]);
    const listed = JSON.parse(lsRes.stdout);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].schedule_id, added.schedule.schedule_id);

    // Prefix remove via CLI
    const prefix = added.schedule.schedule_id.slice(0, 8);
    const rmRes = await runCli(["schedule", "rm", prefix, "--home", home, "--json"]);
    const removed = JSON.parse(rmRes.stdout);
    assert.equal(removed.status, "cancelled");

    // Another schedule cancelled automatically on SessionEnd hook
    const store = openStore(home);
    try {
      const identity = { session_id: "claude-hook-sched", name: "claude-hook-sched", harness: "claude-code", cwd: home };
      registerAgent(store, identity, { status: "idle" });
      const s2 = createSchedule(store.db, {
        owner_session: identity.session_id,
        owner_name: identity.name,
        host_pid: process.pid,
        host_birth_ms: 12345,
        mode: "message",
        payload: { text: "follow up" },
        next_run_at: Date.now() + 60000,
      });
      assert.equal(s2.status, "active");

      const hookRes = runHook(store, identity, { event: "SessionEnd" });
      assert.equal(hookRes.unregistered, true);
      assert.equal(hookRes.cancelled_schedules, 1);
      assert.equal(getSchedule(store.db, s2.schedule_id).status, "cancelled");
      assert.equal(listSchedules(store.db, { ownerSession: identity.session_id }).length, 0);
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("claimDueSchedules BEGIN IMMEDIATE mutex prevents double-execution across concurrent workers", () => {
  const home = makeTempHome();
  const storeA = openStore(home);
  const storeB = openStore(home);
  try {
    const now = Date.now();
    const s = createSchedule(storeA.db, {
      owner_session: "owner-1",
      owner_name: "owner-1",
      host_pid: process.pid,
      host_birth_ms: 5000,
      mode: "message",
      payload: { text: "ping" },
      next_run_at: now - 100,
      created_at: now - 1000,
    });

    const claimA = claimDueSchedules(storeA.db, { workerId: "wA", hostPid: process.pid, hostBirthMs: 5000, now });
    const claimB = claimDueSchedules(storeB.db, { workerId: "wB", hostPid: process.pid, hostBirthMs: 5000, now });

    assert.equal(claimA.length, 1);
    assert.equal(claimA[0].schedule_id, s.schedule_id);
    assert.equal(claimB.length, 0);

    const done = completeScheduleRun(storeA.db, s.schedule_id, { now });
    assert.equal(done.status, "completed");
    assert.equal(done.run_count, 1);
  } finally {
    storeA.close();
    storeB.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("On-demand Scoped Worker spawns detached, delivers expects_reply=false callback, and exits cleanly", async () => {
  const home = makeTempHome();
  try {
    await runCli([
      "reg",
      "--home",
      home,
      "--session",
      "pi-worker-e2e",
      "--name",
      "worker-e2e",
      "--harness",
      "pi",
      "--pid",
      String(process.pid),
      "--pid-source",
      "flag:--pid",
      "--json",
    ]);

    const addRes = await runCli([
      "schedule",
      "add",
      "self reminder payload",
      "--in",
      "200ms",
      "--home",
      home,
      "--session",
      "pi-worker-e2e",
      "--harness",
      "pi",
      "--host-pid",
      String(process.pid),
      "--host-birth-ms",
      "0",
      "--json",
    ]);
    const added = JSON.parse(addRes.stdout);
    assert.equal(added.worker.spawned, true);
    assert.ok(added.worker.worker_pid > 0);

    // Wait up to 8s for detached scoped worker to deliver & self-terminate
    const deadline = Date.now() + 8000;
    let scheduleRow = null;
    while (Date.now() < deadline) {
      const store = openStore(home);
      try {
        scheduleRow = getSchedule(store.db, added.schedule.schedule_id);
      } finally {
        store.close();
      }
      if (scheduleRow?.status === "completed") break;
      await new Promise((r) => setTimeout(r, 150));
    }

    assert.equal(scheduleRow?.status, "completed");
    assert.equal(scheduleRow?.run_count, 1);

    const store = openStore(home);
    try {
      const inbox = drainInbox(store, { session_id: "pi-worker-e2e", name: "worker-e2e" }, { markRead: true });
      assert.equal(inbox.length, 1);
      assert.equal(inbox[0].text, "self reminder payload");
      assert.equal(inbox[0].expects_reply, false);
    } finally {
      store.close();
    }

    // Worker process should exit automatically when no active schedules remain
    const exitDeadline = Date.now() + 4000;
    let stillAlive = true;
    while (Date.now() < exitDeadline) {
      try {
        process.kill(added.worker.worker_pid, 0);
        await new Promise((r) => setTimeout(r, 100));
      } catch {
        stillAlive = false;
        break;
      }
    }
    assert.equal(stillAlive, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Scoped Worker cancels active schedules on host death and PID reuse without firing", async () => {
  const birth = getProcessBirthMs(process.pid);
  if (process.platform === "win32") {
    assert.ok(birth > 0, "Windows getProcessBirthMs should return positive epoch ms for current PID");
  }

  // Case A: dead host PID
  const deadCheck = isHostAlive(999999, 1000, { isAlive: () => false });
  assert.equal(deadCheck.alive, false);
  assert.equal(deadCheck.reason, "pid_not_alive");

  // Case B: PID still alive but birthTime drifted (OS PID reuse)
  const reuseCheck = isHostAlive(4321, 1000000, {
    isAlive: () => true,
    getBirthMs: () => 5000000,
  });
  assert.equal(reuseCheck.alive, false);
  assert.equal(reuseCheck.reason, "pid_reused");

  // NEVER bind host_pid to self CLI PID when pid_source is "self"
  const binding = resolveHostBinding({
    identity: { pid: 99999, pid_source: "self" },
    ppid: 4242,
    getBirthMs: (p) => (p === 4242 ? 777777 : 0),
  });
  assert.equal(binding.hostPid, 4242);
  assert.equal(binding.hostBirthMs, 777777);
  assert.equal(binding.hostPidSource, "ppid");

  const home = makeTempHome();
  try {
    const store = openStore(home);
    let schDeadId = "";
    let schReusedId = "";
    try {
      const owner = { session_id: "s-host-guard", name: "host-guard", harness: "pi", cwd: home };
      registerAgent(store, owner, { status: "idle" });
      schDeadId = createSchedule(store.db, {
        owner_session: owner.session_id,
        owner_name: owner.name,
        host_pid: 888888,
        host_birth_ms: 111111,
        mode: "message",
        payload: { text: "must not fire on dead host" },
        next_run_at: Date.now() - 10,
      }).schedule_id;
      schReusedId = createSchedule(store.db, {
        owner_session: owner.session_id,
        owner_name: owner.name,
        host_pid: 777777,
        host_birth_ms: 111111,
        mode: "message",
        payload: { text: "must not fire on reused PID" },
        next_run_at: Date.now() - 10,
      }).schedule_id;
    } finally {
      store.close();
    }

    const resDead = await runScheduleWorker({
      homeDir: home,
      hostPid: 888888,
      hostBirthMs: 111111,
      hostCheckMs: 0,
      isAlive: () => false,
    });
    assert.equal(resDead.stopped_reason, "pid_not_alive");
    assert.equal(resDead.executed, 0);
    assert.equal(resDead.cancelled, 1);

    const resReused = await runScheduleWorker({
      homeDir: home,
      hostPid: 777777,
      hostBirthMs: 111111,
      hostCheckMs: 0,
      isAlive: () => true,
      getBirthMs: () => 999999,
    });
    assert.equal(resReused.stopped_reason, "pid_reused");
    assert.equal(resReused.executed, 0);
    assert.equal(resReused.cancelled, 1);

    const verifyStore = openStore(home);
    try {
      assert.equal(getSchedule(verifyStore.db, schDeadId).status, "cancelled");
      assert.equal(getSchedule(verifyStore.db, schReusedId).status, "cancelled");
      assert.equal(drainInbox(verifyStore, { session_id: "s-host-guard", name: "host-guard" }).length, 0);
    } finally {
      verifyStore.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--if-idle defers execution while working and delivers once idle", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const owner = { session_id: "s-idle-check", name: "idle-check", harness: "pi", cwd: home };
    registerAgent(store, owner, { status: "working" });
    const sch = createSchedule(store.db, {
      owner_session: owner.session_id,
      owner_name: owner.name,
      host_pid: process.pid,
      host_birth_ms: 1,
      mode: "message",
      payload: { text: "defer until idle" },
      if_idle: true,
      next_run_at: Date.now() - 10,
    });

    const deferred = await executeSchedule(store, sch);
    assert.equal(deferred.ok, false);
    assert.equal(deferred.deferred, true);

    registerAgent(store, owner, { status: "idle" });
    const delivered = await executeSchedule(store, sch);
    assert.equal(delivered.ok, true);
    const msgs = drainInbox(store, owner, { markRead: true });
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].text, "defer until idle");
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("PTY multi-step macro rejects unsupported workspaces at creation time", async () => {
  const wsRegistry = createWorkspaceRegistry();
  assert.throws(
    () =>
      validateScheduleWorkspace({
        mode: "pty-macro",
        identity: { session_id: "s-osc", workspace_type: "osc", workspace_target: "tty" },
        workspaceRegistry: wsRegistry,
      }),
    (err) => err.code === "unsupported_workspace_macro" && /does not support PTY macro/.test(err.message)
  );
  assert.throws(
    () =>
      validateScheduleWorkspace({
        mode: "pty-macro",
        identity: { session_id: "s-acp", workspace_type: "acp-host", workspace_target: "acp-1" },
        workspaceRegistry: wsRegistry,
      }),
    (err) => err.code === "unsupported_workspace_macro"
  );
  assert.throws(
    () =>
      validateScheduleWorkspace({
        mode: "pty-macro",
        identity: {
          session_id: "orca_session_id:chat-9",
          id_source: "env:ORCA_AGENT_SESSION_ID",
          workspace_type: "orca",
          workspace_target: "orca_session_id:chat-9",
        },
        workspaceRegistry: wsRegistry,
      }),
    (err) => err.code === "unsupported_workspace_macro"
  );

  // CLI rejects osc immediately without writing DB
  const home = makeTempHome();
  try {
    await assert.rejects(
      () =>
        runCli(
          [
            "schedule",
            "add",
            "--in",
            "10s",
            "--steps",
            "/new",
            "--steps",
            "/track-ingest core",
            "--home",
            home,
            "--no-worker",
            "--json",
          ],
          {
            env: {
              TERM_PROGRAM: "vscode",
              HERDR_ENV: "",
              HC_TERMINAL_ID: "",
              HERDR_PANE_ID: "",
              ORCA_TAB_ID: "",
              ORCA_PANE_KEY: "",
              ORCA_TERMINAL_HANDLE: "",
              ORCA_AGENT_SESSION_ID: "",
              HAIL_HOST_MODE: "",
              ACP_SESSION_ID: "",
            },
          }
        ),
      (err) => /workspace does not support PTY macro/i.test(String(err.stderr || err.message))
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("PTY macro defers on user draft, waits for /new readiness before /track-ingest, and aborts on timeout", async () => {
  // 1) Defer on user draft
  let draftSent = 0;
  const draftWs = createWorkspaceRegistry([
    {
      id: "mock-ws",
      supportsDraftWait: true,
      supportsPtyMacro: true,
      async readScreen() {
        return { ok: true, connected: true, writable: true, user_draft_present: true, status: "idle", lines: ["> half typed"] };
      },
      async sendPtyInput() {
        draftSent += 1;
        return { ok: true };
      },
    },
  ]);

  const draftRes = await runPtyMacro(
    {
      owner_session: "s-1",
      workspace_type: "mock-ws",
      workspace_target: "pane-1",
      payload: { steps: ["/new", "/track-ingest core"] },
    },
    draftWs,
    { sleep: async () => {} }
  );
  assert.equal(draftRes.ok, false);
  assert.equal(draftRes.deferred, true);
  assert.equal(draftRes.error, "user_draft_present");
  assert.equal(draftSent, 0);

  // 2) Wait until readScreen shows New session started before sending step 2 (herdr & orca compatible)
  const sent = [];
  let screenCalls = 0;
  const wsReady = createWorkspaceRegistry([
    {
      id: "mock-ws",
      supportsDraftWait: true,
      supportsPtyMacro: true,
      async readScreen() {
        screenCalls += 1;
        if (screenCalls === 1) {
          return { ok: true, connected: true, writable: true, user_draft_present: false, status: "idle", lines: ["old context", "> "] };
        }
        if (screenCalls === 2) {
          // Still resetting — must NOT send step 2 yet
          return { ok: true, connected: true, writable: true, user_draft_present: false, status: "working", lines: ["Resetting session..."] };
        }
        return {
          ok: true,
          connected: true,
          writable: true,
          user_draft_present: false,
          status: "idle",
          lines: ["New session started", "> "],
        };
      },
      async sendPtyInput(_session, text) {
        sent.push(text);
        return { ok: true };
      },
    },
  ]);

  let fakeClock = 0;
  const okRes = await runPtyMacro(
    {
      owner_session: "s-1",
      workspace_type: "mock-ws",
      workspace_target: "pane-1",
      payload: { steps: ["/new", "/track-ingest core"], step_timeout_ms: 5000 },
    },
    wsReady,
    {
      readyPollMs: 10,
      sleep: async () => {
        fakeClock += 50;
      },
      now: () => fakeClock,
    }
  );
  assert.equal(okRes.ok, true);
  assert.deepEqual(sent, ["/new", "/track-ingest core"]);

  // 3) Timeout abort: never sends step 2 when /new never becomes ready
  const timeoutSent = [];
  const wsTimeout = createWorkspaceRegistry([
    {
      id: "mock-ws",
      supportsDraftWait: true,
      supportsPtyMacro: true,
      async readScreen() {
        return { ok: true, connected: true, writable: true, user_draft_present: false, status: "working", lines: ["Starting new session..."] };
      },
      async sendPtyInput(_session, text) {
        timeoutSent.push(text);
        return { ok: true };
      },
    },
  ]);

  // Adjust first initial readScreen to be idle so step 0 runs, then subsequent readScreens stay stuck
  let timeoutCall = 0;
  const wsTimeoutAdapter = wsTimeout.get("mock-ws");
  wsTimeoutAdapter.readScreen = async () => {
    timeoutCall += 1;
    if (timeoutCall === 1) {
      return { ok: true, connected: true, writable: true, user_draft_present: false, status: "idle", lines: ["> "] };
    }
    return { ok: true, connected: true, writable: true, user_draft_present: false, status: "working", lines: ["⠋ resetting..."] };
  };

  let timeoutClock = 0;
  const failRes = await runPtyMacro(
    {
      owner_session: "s-1",
      workspace_type: "mock-ws",
      workspace_target: "pane-1",
      payload: { steps: ["/new", "/track-ingest core"], step_timeout_ms: 200 },
    },
    wsTimeout,
    {
      readyPollMs: 50,
      sleep: async () => {
        timeoutClock += 80;
      },
      now: () => timeoutClock,
    }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.fatal, true);
  assert.match(failRes.error, /macro_step_ready_timeout:step_0/);
  assert.deepEqual(timeoutSent, ["/new"]);
  assert.equal(isStepReady({ lines: ["> "] }, { ok: true, connected: true, writable: true, status: "idle", lines: ["New session started", "> "] }, "/new"), true);
});

test("Real herdr/orca sendPtyInput adapters enforce connected handles & no synthetic spawning", async () => {
  const ws = createWorkspaceRegistry();
  const herdr = ws.get("herdr");
  const orca = ws.get("orca");
  assert.equal(herdr.supportsPtyMacro, true);
  assert.equal(orca.supportsPtyMacro, true);

  const herdrCommands = [];
  const herdrOk = await herdr.sendPtyInput(
    { workspace_type: "herdr", workspace_target: "t29" },
    "/new",
    {
      exec: (_bin, args, _opts, cb) => {
        herdrCommands.push(args);
        cb(null, "", "");
      },
    }
  );
  assert.equal(herdrOk.ok, true);
  assert.deepEqual(herdrCommands[0], ["send", "t29", "/new"]);

  const orcaCommands = [];
  const orcaOk = await orca.sendPtyInput(
    { workspace_type: "orca", workspace_target: "tab_7" },
    "/track-ingest core",
    {
      binary: "C:\\fake\\orca.exe",
      exec: (_bin, args) => {
        orcaCommands.push(args);
        if (args[0] === "terminal" && args[1] === "list") {
          return JSON.stringify({
            ok: true,
            result: { truncated: false, terminals: [{ handle: "term_live_7", tabId: "tab_7", connected: true }] },
          });
        }
        return JSON.stringify({ ok: true });
      },
    }
  );
  assert.equal(orcaOk.ok, true);
  assert.deepEqual(orcaCommands[1], [
    "terminal",
    "send",
    "--terminal",
    "term_live_7",
    "--text",
    "/track-ingest core",
    "--enter",
    "--json",
  ]);
});

test("Pi native control relay invokes ctx.newSession() only for self-originated control messages", async () => {
  const text = buildPiNativeControlText(["/new", "/track-ingest core"]);
  assert.ok(text.startsWith(PI_CONTROL_PREFIX));
  assert.ok(piAdapter.capabilities.includes("native-session-control"));

  assert.equal(parsePiNativeControl({ text, from_session: "pi-self" }, { selfSessionId: "pi-self" }).steps.length, 2);
  assert.equal(parsePiNativeControl({ text, from_session: "foreign-peer" }, { selfSessionId: "pi-self" }), null);

  let newSessionCalls = 0;
  const sentUserPrompts = [];
  const sentFollowUps = [];
  const events = [];

  const result = await processPiBridgeMessages(
    [
      // Foreign attempt must NOT invoke ctx.newSession() and is treated only as normal mail
      { message_id: "m1", from_session: "foreign-peer", text },
      // Valid self-originated control relay
      { message_id: "m2", from_session: "pi-self", text },
    ],
    {
      selfSessionId: "pi-self",
      ctx: {
        newSession: async () => {
          newSessionCalls += 1;
          events.push("newSession");
        },
      },
      onSessionChanged: () => {
        events.push("sessionChanged");
      },
      pi: {
        sendMessage: (msg) => {
          sentFollowUps.push(msg);
        },
        sendUserMessage: async (prompt) => {
          sentUserPrompts.push(prompt);
          events.push(`prompt:${prompt}`);
        },
      },
    }
  );

  assert.equal(result.handledControl, 1);
  assert.equal(result.deliveredNormal, 1);
  assert.equal(newSessionCalls, 1);
  assert.deepEqual(sentUserPrompts, ["/track-ingest core"]);
  assert.deepEqual(events, ["newSession", "sessionChanged", "prompt:/track-ingest core"]);
  assert.equal(sentFollowUps.length, 1);

  // Verify generated hail-bridge.ts embeds control relay support
  const extDir = makeTempHome();
  try {
    const installed = await piAdapter.install({ targetDir: extDir });
    const src = fs.readFileSync(installed.path, "utf8");
    assert.match(src, /newSession/);
    assert.match(src, /\[hail:pi-control\]/);
  } finally {
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});
