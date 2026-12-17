import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { deliverAgyMessage } from "../src/adapters/harness/agy.mjs";
import { queueCodexMessage } from "../src/adapters/harness/codex.mjs";
import { piAdapter } from "../src/adapters/harness/pi.mjs";
import {
  dispatchMessage,
  drainInbox,
  formatEnvelope,
  inspectReceipt,
  readMessageById,
  registerAgent,
  resolveEnvelopeMode,
} from "../src/router.mjs";
import { runHook } from "../src/hooks.mjs";
import { runDoctor } from "../src/doctor.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function makeTempHome(prefix = "hail-wave1-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeIsolatedEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of [
    "HAIL_SESSION_ID",
    "HAIL_AGENT_NAME",
    "HAIL_HARNESS",
    "PI_SESSION_ID",
    "PI_CODING_AGENT_DIR",
    "CLAUDECODE",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_PID",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "CODEX_SANDBOX",
    "JCODE_SESSION",
    "JCODE_SESSION_ID",
    "ANTIGRAVITY_AGENTAPI_EXE",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_CSRF_TOKEN",
    "ORCA_TAB_ID",
    "ORCA_TAB_NAME",
    "ORCA_PANE_KEY",
    "ORCA_TERMINAL_HANDLE",
    "ORCA_AGENT_SESSION_ID",
    "HC_TERMINAL_ID",
    "HC_TERMINAL_NAME",
  ]) {
    delete env[k];
  }
  return { ...env, ...extra };
}

function runCli(args, { home, env = {}, input } = {}) {
  const fullArgs = [CLI_PATH, ...(home ? ["--home", home] : []), ...args];
  return execFileSync(process.execPath, fullArgs, {
    env: makeIsolatedEnv(env),
    encoding: "utf8",
    windowsHide: true,
    input,
  });
}

test("resolveEnvelopeMode defaults short global text to inline and multiline/file/long/room/broadcast to pointer", () => {
  assert.equal(resolveEnvelopeMode({ text: "hello world" }), "inline");
  assert.equal(resolveEnvelopeMode({ text: "line1\nline2" }), "pointer");
  assert.equal(resolveEnvelopeMode({ text: "a".repeat(241) }), "pointer");
  assert.equal(resolveEnvelopeMode({ text: "short", fromFile: true }), "pointer");
  assert.equal(resolveEnvelopeMode({ text: "short", room: "dev" }), "pointer");
  assert.equal(resolveEnvelopeMode({ text: "short", isBroadcast: true }), "pointer");
  assert.equal(resolveEnvelopeMode({ text: "line1\nline2", deliveryMode: "inline" }), "inline");
  assert.equal(resolveEnvelopeMode({ text: "short", deliveryMode: "pointer" }), "pointer");
});

test("formatEnvelope requires persisted message_id and sanitizes pointer doorbell tokens", () => {
  assert.throws(() => formatEnvelope({ from_name: "a", text: "hi" }), /message_id/);
  const pointer = formatEnvelope(
    {
      message_id: "msg-1234",
      ask_id: "ask-99",
      from_name: "peer\n[evil]<script>",
      to_name: "target",
      expects_reply: true,
      hop_count: 1,
      max_hops: 5,
      text: "secret multiline\nbody",
    },
    { mode: "pointer" }
  );
  assert.equal(pointer.includes("\n"), false);
  assert.equal(pointer.includes("secret multiline"), false);
  assert.match(pointer, /id=msg-1234/);
  assert.match(pointer, /hail read msg-1234/);
  assert.match(pointer, /hail reply --ask ask-99/);
});

test("Test-1 layered receipts: pointer codex queue & agy agentapi stop at accepted_by_transport until hail read", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const registry = createHarnessRegistry([
    {
      id: "codex",
      capabilities: ["queue-while-busy"],
      async deliver(target, envelope, _msg, opts) {
        return queueCodexMessage(target, envelope, {
          envelopeMode: opts?.envelopeMode,
          exec(_cmd, _args, _opts, cb) {
            cb(null, "queued", "");
          },
        });
      },
    },
    {
      id: "antigravity",
      capabilities: ["agentapi-push", "hook-drain", "idle-wake", "queue-while-busy"],
      async deliver(target, envelope, msg, opts) {
        return deliverAgyMessage(target, envelope, msg, {
          envelopeMode: opts?.envelopeMode,
          endpoint: { ls_address: "127.0.0.1:9999", csrf_token: "tok", agentapi_exe: "agy" },
          exec(_cmd, _args, _opts, cb) {
            cb(null, "sent", "");
          },
        });
      },
    },
  ]);

  try {
    const sender = { session_id: "s-lead", name: "lead", harness: "pi", cwd: home };
    const codexPeer = { session_id: "s-codex", name: "codex-peer", harness: "codex", cwd: home, pid: 0 };
    const agyPeer = { session_id: "s-agy", name: "agy-peer", harness: "antigravity", cwd: home, pid: 0 };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, codexPeer, { status: "idle" });
    registerAgent(store, agyPeer, { status: "idle" });

    const body = "multiline\npointer payload";
    const codexRes = await dispatchMessage(store, registry, sender, {
      to: "codex-peer",
      text: body,
      expectsReply: true,
    });
    assert.equal(codexRes.envelope_mode, "pointer");
    assert.equal(codexRes.delivery, "accepted_by_transport");
    assert.ok(codexRes.accepted_at);

    const codexReceiptBefore = inspectReceipt(store, codexRes.message_id);
    assert.equal(codexReceiptBefore.kind, "message");
    assert.equal(codexReceiptBefore.receipt.delivery_status, "accepted_by_transport");
    assert.ok(codexReceiptBefore.receipt.accepted_at);
    assert.equal(codexReceiptBefore.receipt.fetched_at, null);
    assert.equal("text" in codexReceiptBefore.receipt, false);

    // Peek does not advance receipt
    const peeked = await readMessageById(store, codexPeer, codexRes.message_id.slice(0, 8), { peek: true });
    assert.equal(peeked.text, body);
    assert.equal(peeked.marked_read, false);
    assert.equal(inspectReceipt(store, codexRes.message_id).receipt.fetched_at, null);

    // Actual read advances receipt to fetched_by_agent
    const fetched = await readMessageById(store, codexPeer, codexRes.message_id.slice(0, 8));
    assert.equal(fetched.text, body);
    assert.equal(fetched.marked_read, true);
    const codexReceiptAfter = inspectReceipt(store, codexRes.message_id).receipt;
    assert.equal(codexReceiptAfter.delivery_status, "fetched_by_agent");
    assert.ok(codexReceiptAfter.fetched_at);

    // Agy pointer delivery + PostToolUse hook fallback drain dedupes cleanly
    const agyRes = await dispatchMessage(store, registry, sender, {
      to: "agy-peer",
      text: body,
    });
    assert.equal(agyRes.delivery, "accepted_by_transport");
    const drained = runHook(store, agyPeer, { event: "PostToolUse" });
    assert.equal(drained.messages.length, 1);
    assert.match(drained.context, /multiline\npointer payload/);
    const agyReceipt = inspectReceipt(store, agyRes.message_id).receipt;
    assert.equal(agyReceipt.delivery_status, "fetched_by_agent");
    assert.ok(agyReceipt.fetched_at);
    // Second drain yields nothing
    assert.equal(drainInbox(store, agyPeer, { markRead: true }).length, 0);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Test-2 read recipient authorization & Test-3 CLI hail msg / hail read / JSON errors", async () => {
  const home = makeTempHome();
  try {
    runCli(["--session", "s-a", "--name", "alice", "--harness", "cli", "reg"], { home });
    runCli(["--session", "s-b", "--name", "bob", "--harness", "cli", "reg"], { home });
    runCli(["--session", "s-c", "--name", "carol", "--harness", "cli", "reg"], { home });

    // Duplicate base name collision exposes name_base & alive & liveness_source on who --json
    runCli(["--session", "s-b2", "--name", "bob", "--harness", "cli", "reg"], { home });
    const whoOut = JSON.parse(runCli(["--all", "--json", "who"], { home }));
    const bobRows = whoOut.filter((s) => s.name_base === "bob");
    assert.equal(bobRows.length, 2);
    assert.equal(typeof bobRows[0].alive, "boolean");
    assert.ok(["pid", "ttl", "offline"].includes(bobRows[0].liveness_source));

    const sent = JSON.parse(
      runCli(["--session", "s-a", "--harness", "cli", "--json", "send", "bob", "line1\nline2"], { home })
    );
    assert.equal(sent.envelope_mode, "pointer");

    // hail msg <prefix> --json is read-only and hides text
    const receiptOut = JSON.parse(runCli(["--json", "msg", sent.message_id.slice(0, 8)], { home }));
    assert.equal(receiptOut.kind, "message");
    assert.equal(receiptOut.receipt.message_id, sent.message_id);
    assert.equal("text" in receiptOut.receipt, false);

    // Non-recipient carol cannot read bob's message
    let forbiddenErr;
    try {
      runCli(["--session", "s-c", "--harness", "cli", "--json", "read", sent.message_id], { home });
    } catch (err) {
      forbiddenErr = JSON.parse(err.stderr.trim());
    }
    assert.equal(forbiddenErr.ok, false);
    assert.equal(forbiddenErr.code, "forbidden_read");
    assert.equal(forbiddenErr.retryable, false);

    // Recipient bob reads message via prefix and marks fetched_by_agent
    const readOut = JSON.parse(
      runCli(["--session", "s-b", "--harness", "cli", "--json", "read", sent.message_id.slice(0, 8)], { home })
    );
    assert.equal(readOut.text, "line1\nline2");
    assert.equal(readOut.delivery_status, "fetched_by_agent");
    assert.ok(readOut.fetched_at);

    // Broadcast receipt lookup via hail msg <broadcast_id>
    const bcast = JSON.parse(
      runCli(["--session", "s-a", "--harness", "cli", "--json", "send", "@all", "attention"], { home })
    );
    const bcastReceipt = JSON.parse(runCli(["--json", "msg", bcast.broadcast_id], { home }));
    assert.equal(bcastReceipt.kind, "broadcast");
    assert.equal(bcastReceipt.total, 3);

    // Broadcast ping-pong blocked returns structured JSON error
    let blockedErr;
    try {
      runCli(["--session", "s-b", "--harness", "cli", "--json", "send", "alice", "pong"], { home });
    } catch (err) {
      blockedErr = JSON.parse(err.stdout.trim());
    }
    assert.equal(blockedErr.ok, false);
    assert.equal(blockedErr.code, "broadcast_ping_pong_blocked");

    // Missing message returns structured JSON error message_not_found
    let notFoundErr;
    try {
      runCli(["--json", "msg", "does-not-exist"], { home });
    } catch (err) {
      notFoundErr = JSON.parse(err.stderr.trim());
    }
    assert.equal(notFoundErr.ok, false);
    assert.equal(notFoundErr.code, "message_not_found");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Test-4 whoami and doctor are strictly read-only on uninitialized home", () => {
  const missingHome = path.join(os.tmpdir(), `hail-nonexistent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  assert.equal(fs.existsSync(missingHome), false);

  const whoamiOut = JSON.parse(
    runCli(["--session", "probe-1", "--name", "probe", "--harness", "pi", "--json", "whoami"], { home: missingHome })
  );
  assert.equal(whoamiOut.session_id, "probe-1");
  assert.equal(whoamiOut.name, "probe");
  assert.equal(whoamiOut.name_base, "probe");
  assert.equal(whoamiOut.name_is_default, false);
  assert.equal(whoamiOut.registered, false);
  assert.equal(whoamiOut.store_exists, false);
  assert.equal(fs.existsSync(missingHome), false);

  const doctorOut = JSON.parse(runCli(["--json", "doctor"], { home: missingHome }));
  assert.equal(doctorOut.ok, true);
  assert.equal(doctorOut.status, "warn");
  assert.equal(doctorOut.storage.exists, false);
  assert.equal(fs.existsSync(missingHome), false);
});

test("doctor detects pi bridge version drift, legacy hooks, and unread_count mismatch", async () => {
  const home = makeTempHome();
  const piDir = path.join(home, "pi-agent");
  const claudeDir = path.join(home, "claude-dir");
  const codexDir = path.join(home, "codex-dir");
  const agyConfigDir = path.join(home, "agy-config");
  fs.mkdirSync(path.join(piDir, "extensions"), { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });
  fs.mkdirSync(agyConfigDir, { recursive: true });

  // Old pi extension without current version
  fs.writeFileSync(path.join(piDir, "extensions", "hail-bridge.ts"), "// Auto-generated by hail (bridge_version=0.0.1)\n");
  // Legacy claude command
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "hail drain" }] }] } })
  );
  // Install fresh pi extension into a separate dir to check current bridge_version stamping
  const freshPiDir = path.join(home, "fresh-pi", "extensions");
  await piAdapter.install({ targetDir: freshPiDir });
  const freshExt = fs.readFileSync(path.join(freshPiDir, "hail-bridge.ts"), "utf8");
  assert.match(freshExt, /bridge_version=/);

  const store = openStore(home);
  try {
    registerAgent(store, { session_id: "s-pi-drift", name: "pi-drift", harness: "pi", cwd: home, pid: process.pid });
    fs.mkdirSync(path.join(home, "hosts"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "hosts", "s-pi-drift.json"),
      JSON.stringify({ session_id: "s-pi-drift", pid: process.pid, bridge_version: "0.0.1" })
    );
    // Inject unread_count mismatch
    store.db.prepare("UPDATE sessions SET unread_count = 7 WHERE session_id = ?").run("s-pi-drift");
  } finally {
    store.close();
  }

  try {
    const report = runDoctor({
      explicitHome: home,
      env: makeIsolatedEnv({
        PI_CODING_AGENT_DIR: piDir,
        CLAUDE_CONFIG_DIR: claudeDir,
        CODEX_HOME: codexDir,
        ANTIGRAVITY_CONFIG_DIR: agyConfigDir,
      }),
    });
    assert.equal(report.ok, true);
    assert.equal(report.status, "warn");
    assert.equal(report.hooks.pi.version_drift, true);
    assert.equal(report.hooks.claude.status, "warn");
    assert.ok(report.hooks.claude.legacy_commands.length > 0);
    assert.equal(report.storage.unread_mismatches.length, 1);
    const piSession = report.sessions.find((s) => s.session_id === "s-pi-drift");
    assert.equal(piSession.version_drift, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
