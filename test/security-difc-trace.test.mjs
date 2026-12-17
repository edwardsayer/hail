import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  countUnread,
  getRoomPolicy,
  getSession,
  markMessageRead,
  openStore,
  setRoomPolicy,
  setSessionName,
} from "../src/store.mjs";
import {
  dispatchMessage,
  drainInbox,
  getTail,
  readMessageById,
  registerAgent,
  resetAgent,
  watchInbox,
} from "../src/router.mjs";
import { runHook } from "../src/hooks.mjs";
import { normalizeDelegation } from "../src/policy.mjs";
import { peekSession } from "../src/peek.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { resolveRewakeDir, supersedeWaiter, waitForRewake } from "../src/rewake.mjs";

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/hail.mjs");
const REPO_ROOT = path.dirname(path.dirname(CLI_PATH));

function makeTempHome(prefix = "hail-sec-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(home, args, extraEnv = {}) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HAIL_HOME: home,
      HOME: home,
      USERPROFILE: home,
      ...extraEnv,
    },
    encoding: "utf8",
    windowsHide: true,
  });
}

function runCliExpectFail(home, args, extraEnv = {}) {
  try {
    runCli(home, args, extraEnv);
    assert.fail(`Expected CLI to fail for: ${args.join(" ")}`);
  } catch (err) {
    return {
      status: err.status,
      stdout: String(err.stdout || ""),
      stderr: String(err.stderr || ""),
    };
  }
}

test("room isolation blocks cross-room dispatch/drain by default and preserves sender room on CLI send", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const alice = { session_id: "s-alice", name: "alice", harness: "pi", cwd: home, pid: process.pid };
    const bob = { session_id: "s-bob", name: "bob", harness: "pi", cwd: home, pid: process.pid };
    const carol = { session_id: "s-carol", name: "carol", harness: "pi", cwd: home, pid: process.pid };

    registerAgent(store, alice, { room: "alpha" });
    registerAgent(store, bob, { room: "beta" });
    registerAgent(store, carol, { room: "alpha" });

    // Same-room unicast succeeds without --cross-room
    const sameRoom = await dispatchMessage(store, null, alice, { to: "carol", text: "same room hello" });
    assert.equal(sameRoom.ok, true);
    assert.equal(drainInbox(store, carol, { markRead: true }).length, 1);

    // Cross-room unicast blocked by default
    const blocked = await dispatchMessage(store, null, alice, { to: "bob", text: "cross room leak" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.filtered, true);
    assert.equal(blocked.reason, "room_isolation_blocked");
    assert.equal(drainInbox(store, bob, { markRead: false }).length, 0);

    // Explicit --cross-room allows dispatch, and bob's default drain isolates by bob's room until --cross-room
    const allowed = await dispatchMessage(store, null, alice, {
      to: "bob",
      text: "explicit cross room",
      crossRoom: true,
    });
    assert.equal(allowed.ok, true);
    assert.equal(drainInbox(store, bob, { markRead: true }).length, 1);

    // When alice sends into room alpha with crossRoom=true to bob, bob's default beta-room drain excludes alpha messages
    const taggedAlpha = await dispatchMessage(store, null, alice, {
      to: "bob",
      text: "stays in alpha",
      room: "alpha",
      crossRoom: true,
    });
    assert.equal(taggedAlpha.ok, true);
    assert.equal(drainInbox(store, bob, { markRead: false }).length, 0);
    assert.equal(drainInbox(store, bob, { markRead: true, crossRoom: true }).length, 1);
  } finally {
    store.close();
  }

  // CLI send without --room preserves sender's registered non-global room
  try {
    runCli(home, ["reg", "--session", "cli-a", "--name", "cli-a", "--harness", "cli", "--room", "team-x"]);
    runCli(home, ["reg", "--session", "cli-b", "--name", "cli-b", "--harness", "cli", "--room", "team-x"]);
    const sent = JSON.parse(runCli(home, ["send", "--session", "cli-a", "--harness", "cli", "cli-b", "hello team-x", "--json"]));
    assert.equal(sent.ok, true);
    const whoamiA = JSON.parse(runCli(home, ["whoami", "--session", "cli-a", "--harness", "cli", "--json"]));
    assert.equal(whoamiA.room, "team-x");
    const drained = JSON.parse(runCli(home, ["drain", "--session", "cli-b", "--harness", "cli", "--mark-read", "--json"]));
    assert.equal(drained.length, 1);
    assert.equal(drained[0].room, "team-x");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("writer role allows sending but blocks drain, read, watch, tail, and peek", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const writer = { session_id: "s-writer", name: "ci-writer", harness: "cli", cwd: home, pid: process.pid };
    const peer = { session_id: "s-peer", name: "peer-1", harness: "pi", cwd: home, pid: process.pid };
    const regWriter = registerAgent(store, writer, { role: "writer" });
    assert.equal(regWriter.role, "writer");
    registerAgent(store, peer);

    // Writer CAN send notifications
    const sent = await dispatchMessage(store, null, writer, { to: "peer-1", text: "build passed" });
    assert.equal(sent.ok, true);

    // Send a message TO the writer so read/drain/watch have targets
    const inbound = await dispatchMessage(store, null, peer, { to: "ci-writer", text: "inbound" });
    assert.equal(inbound.ok, true);

    assert.throws(() => drainInbox(store, writer), (err) => err.code === "forbidden_role");
    await assert.rejects(
      () => readMessageById(store, writer, inbound.message_id),
      (err) => err.code === "forbidden_role"
    );
    await assert.rejects(() => watchInbox(store, writer, { timeoutMs: 20 }), (err) => err.code === "forbidden_role");
    assert.throws(() => getTail(store, { callerSession: regWriter }), (err) => err.code === "forbidden_role");
    await assert.rejects(
      () => peekSession(store.db, "peer-1", { callerSession: regWriter }),
      (err) => err.code === "forbidden_role"
    );
  } finally {
    store.close();
  }

  try {
    runCli(home, ["reg", "--session", "cli-w", "--name", "cli-w", "--harness", "cli", "--role", "writer"]);
    const drainErr = JSON.parse(runCliExpectFail(home, ["drain", "--session", "cli-w", "--harness", "cli", "--json"]).stderr);
    assert.equal(drainErr.code, "forbidden_role");
    const tailErr = JSON.parse(runCliExpectFail(home, ["tail", "--session", "cli-w", "--harness", "cli", "--json"]).stderr);
    assert.equal(tailErr.code, "forbidden_role");
    const peekErr = JSON.parse(runCliExpectFail(home, ["peek", "--session", "cli-w", "--harness", "cli", "peer-1", "--json"]).stderr);
    assert.equal(peekErr.code, "forbidden_role");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("DIFC taint propagates on drain/read/peek and blocks @all or uncleared flows until override", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    setRoomPolicy(store.db, "vault", { restricted: true, sensitivityLabels: ["secret"] });
    const policy = getRoomPolicy(store.db, "vault");
    assert.equal(policy.restricted, true);
    assert.deepEqual(policy.sensitivity_labels, ["secret"]);

    const vaultSrc = { session_id: "s-vault", name: "vault-src", harness: "pi", cwd: home, pid: process.pid };
    const reader = { session_id: "s-reader", name: "reader", harness: "pi", cwd: home, pid: process.pid };
    const pub = { session_id: "s-pub", name: "public-peer", harness: "pi", cwd: home, pid: process.pid };
    const cleared = { session_id: "s-cleared", name: "cleared-peer", harness: "pi", cwd: home, pid: process.pid };

    registerAgent(store, vaultSrc, { room: "vault", sensitivityLabels: ["secret"] });
    registerAgent(store, reader, { room: "global" });
    registerAgent(store, pub, { room: "global" });
    registerAgent(store, cleared, { room: "global", sensitivityLabels: ["room:vault", "secret"] });

    // Vault sends cross-room pointer message to reader (requires allowIfcOverride because reader is in global without clearance)
    const toReader = await dispatchMessage(store, null, vaultSrc, {
      to: "reader",
      text: "classified credential",
      crossRoom: true,
      allowIfcOverride: true,
    });
    assert.equal(toReader.ok, true);

    // Reader drains it and becomes tainted with room:vault and secret
    const drained = drainInbox(store, reader, { markRead: true, crossRoom: true });
    assert.equal(drained.length, 1);
    let readerRow = getSession(store.db, "s-reader");
    assert.ok(readerRow.taint_labels.includes("secret"));
    assert.ok(readerRow.taint_labels.includes("room:vault"));

    // Plain reg refresh must NOT clear taint_labels
    registerAgent(store, reader);
    readerRow = getSession(store.db, "s-reader");
    assert.ok(readerRow.taint_labels.includes("secret"));

    // Tainted reader cannot broadcast @all or send to uncleared public-peer
    const blockedAll = await dispatchMessage(store, null, reader, { to: "@all", text: "leak to all" });
    assert.equal(blockedAll.filtered, true);
    assert.equal(blockedAll.reason, "ifc_flow_blocked");

    const blockedPub = await dispatchMessage(store, null, reader, { to: "public-peer", text: "leak to pub" });
    assert.equal(blockedPub.filtered, true);
    assert.equal(blockedPub.reason, "ifc_flow_blocked");

    // Tainted reader CAN send to cleared-peer and CAN send with allowIfcOverride
    const okCleared = await dispatchMessage(store, null, reader, { to: "cleared-peer", text: "ok to cleared" });
    assert.equal(okCleared.ok, true);

    const okOverride = await dispatchMessage(store, null, reader, {
      to: "public-peer",
      text: "explicit override",
      allowIfcOverride: true,
    });
    assert.equal(okOverride.ok, true);
  } finally {
    store.close();
  }

  // CLI hail peek on a sensitive target taints the caller while leaving target unread messages untouched
  try {
    runCli(home, ["reg", "--session", "cli-obs", "--name", "cli-obs", "--harness", "cli"]);
    runCli(home, ["reg", "--session", "cli-pub", "--name", "cli-pub", "--harness", "cli"]);
    runCli(home, ["reg", "--session", "cli-sec", "--name", "cli-sec", "--harness", "cli", "--label", "top-secret"]);

    const peeked = JSON.parse(runCli(home, ["peek", "--session", "cli-obs", "--harness", "cli", "cli-sec", "--json"]));
    assert.ok(peeked.target_sensitivity_labels.includes("top-secret"));

    const obsAfter = JSON.parse(runCli(home, ["whoami", "--session", "cli-obs", "--harness", "cli", "--json"]));
    assert.ok(obsAfter.taint_labels.includes("top-secret"));

    const leaked = runCliExpectFail(home, ["send", "--session", "cli-obs", "--harness", "cli", "cli-pub", "exfil", "--json"]);
    const errJson = JSON.parse(leaked.stdout || leaked.stderr);
    assert.equal(errJson.filtered, true);
    assert.equal(errJson.code, "ifc_flow_blocked");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("parent-child delegation enforces allow_rooms, max_hops cap, and --no-peek", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  try {
    const parent = { session_id: "s-parent", name: "parent-lead", harness: "pi", cwd: home, pid: process.pid };
    const child = { session_id: "s-child", name: "child-worker", harness: "pi", cwd: home, pid: process.pid };
    const peerWork = { session_id: "s-work", name: "work-peer", harness: "pi", cwd: home, pid: process.pid };
    const peerOther = { session_id: "s-other", name: "other-peer", harness: "pi", cwd: home, pid: process.pid };

    registerAgent(store, parent, { room: "work" });
    registerAgent(store, peerWork, { room: "work" });
    registerAgent(store, peerOther, { room: "forbidden-room" });
    registerAgent(store, child, {
      room: "work",
      delegation: normalizeDelegation({
        parentSession: "s-parent",
        allowRooms: "work",
        maxHops: 2,
        noPeek: true,
      }),
    });

    // Denied cross-room into unpermitted room even with crossRoom=true
    const deniedRoom = await dispatchMessage(store, null, child, {
      to: "other-peer",
      text: "escape room",
      crossRoom: true,
    });
    assert.equal(deniedRoom.filtered, true);
    assert.equal(deniedRoom.reason, "delegation_room_denied");

    // Child max_hops capped at 2 even if caller requests maxHops=5
    const ask1 = await dispatchMessage(store, null, child, {
      to: "work-peer",
      text: "step 1",
      expectsReply: true,
      maxHops: 5,
    });
    assert.equal(ask1.ok, true);
    assert.equal(ask1.max_hops, 2);

    const replyFromPeer = await dispatchMessage(store, null, peerWork, {
      to: "child-worker",
      text: "step 2",
      askId: ask1.ask_id,
      replyToId: ask1.message_id,
      expectsReply: true,
    });
    assert.equal(replyFromPeer.hop_count, 2);
    assert.equal(replyFromPeer.expects_reply, false);
    assert.equal(replyFromPeer.loop_guard_capped, true);

    // Child --no-peek blocks peekSession
    const childRow = getSession(store.db, "s-child");
    await assert.rejects(
      () => peekSession(store.db, "work-peer", { callerSession: childRow }),
      (err) => err.code === "delegation_peek_denied"
    );
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test("state machine randomized trace tests uphold global unread, deduplication, rewake, alias, and security invariants", async () => {
  for (const seed of [101, 202, 303]) {
    const rand = createPrng(seed);
    const home = makeTempHome(`hail-trace-${seed}-`);
    const store = openStore(home);
    const rewakeDir = resolveRewakeDir(home);
    const registry = createHarnessRegistry([
      {
        id: "trace-codex",
        capabilities: ["hook-drain", "queue-while-busy"],
        deliver: async () => {
          if (rand() < 0.5) {
            return { status: "queued", consumeInbox: true, detail: "mock codex accepted" };
          }
          return { status: "queued", consumeInbox: false, detail: "mock codex unavailable" };
        },
      },
    ]);

    const peers = [
      { session_id: "t-a", name: "peer-a", harness: "trace-codex", cwd: home, pid: process.pid, room: "global" },
      { session_id: "t-b", name: "peer-b", harness: "claude-code", cwd: home, pid: process.pid, room: "global" },
      { session_id: "t-c", name: "peer-c", harness: "pi", cwd: home, pid: process.pid, room: "vault" },
      { session_id: "t-w", name: "peer-w", harness: "cli", cwd: home, pid: process.pid, room: "global", role: "writer" },
    ];
    setRoomPolicy(store.db, "vault", { restricted: true, sensitivityLabels: ["vault-secret"] });
    for (const p of peers) {
      registerAgent(store, p, { room: p.room, role: p.role || "peer" });
    }

    const consumedByMessageId = new Map();
    const recordConsumption = (msgId, via) => {
      const prev = consumedByMessageId.get(msgId);
      assert.equal(prev, undefined, `seed=${seed}: duplicate consumption of ${msgId} (${prev} vs ${via})`);
      consumedByMessageId.set(msgId, via);
    };

    try {
      for (let step = 0; step < 150; step++) {
        const op = Math.floor(rand() * 8);
        const actor = peers[Math.floor(rand() * peers.length)];
        const target = peers[Math.floor(rand() * peers.length)];

        if (op === 0) {
          // Unicast dispatch
          await dispatchMessage(store, registry, actor, {
            to: target.session_id,
            text: `msg-${seed}-${step}`,
            crossRoom: rand() < 0.3,
          });
        } else if (op === 1) {
          // Broadcast @all (writers/tainted peers must be blocked when tainted)
          const res = await dispatchMessage(store, registry, actor, {
            to: "@all",
            text: `bcast-${seed}-${step}`,
          });
          const actorRow = getSession(store.db, actor.session_id);
          if (actorRow.taint_labels.length > 0) {
            assert.equal(res.filtered, true, `seed=${seed} step=${step}: tainted actor leaked @all`);
            assert.equal(res.reason, "ifc_flow_blocked");
          } else if (res.ok && actorRow.room === "vault") {
            for (const r of res.recipients || []) {
              const recRow = getSession(store.db, r.to);
              assert.equal(recRow.room, "vault", `seed=${seed} step=${step}: vault @all leaked outside vault`);
            }
          }
        } else if (op === 2) {
          // Hook lifecycle events
          const ev = ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"][Math.floor(rand() * 5)];
          const hookRes = runHook(store, actor, {
            event: ev,
            hookInput: { session_id: actor.session_id, tool_name: "Bash" },
          });
          if (actor.role === "writer") {
            assert.equal(hookRes.messages.length, 0, `seed=${seed}: writer drained via hook`);
          }
          for (const m of hookRes.messages) recordConsumption(m.message_id, `hook:${ev}`);
        } else if (op === 3) {
          // Direct drainInbox
          if (actor.role === "writer") {
            assert.throws(() => drainInbox(store, actor, { markRead: true }), (e) => e.code === "forbidden_role");
          } else {
            const drained = drainInbox(store, actor, { markRead: true, crossRoom: rand() < 0.5 });
            for (const m of drained) recordConsumption(m.message_id, "drain");
          }
        } else if (op === 4) {
          // Direct readMessageById on an unread message
          const unread = store.db
            .prepare("SELECT message_id, to_session FROM messages WHERE read_at IS NULL AND delivery_status != 'dispatching' LIMIT 1")
            .get();
          if (unread) {
            const recipient = peers.find((p) => p.session_id === unread.to_session);
            if (recipient?.role === "writer") {
              await assert.rejects(
                () => readMessageById(store, recipient, unread.message_id),
                (e) => e.code === "forbidden_role"
              );
            } else if (recipient) {
              const read = await readMessageById(store, recipient, unread.message_id);
              if (read.marked_read) recordConsumption(read.message_id, "read");
            }
          }
        } else if (op === 5) {
          // markMessageRead idempotency
          const anyMsg = store.db.prepare("SELECT message_id FROM messages ORDER BY created_at DESC LIMIT 1").get();
          if (anyMsg) {
            const changed = markMessageRead(store.db, anyMsg.message_id);
            if (changed) recordConsumption(anyMsg.message_id, "markMessageRead");
          }
        } else if (op === 6) {
          // resetAgent or setSessionName
          if (rand() < 0.5) {
            resetAgent(store, actor, { room: actor.room, role: actor.role || "peer" });
          } else {
            setSessionName(store.db, actor.session_id, `alias-${Math.floor(rand() * 3)}`, false);
          }
        } else if (op === 7) {
          // Rewake waiter: writer is rejected; non-writer drains pre-existing unread OR stands down with 0 when superseded
          if (actor.role === "writer") {
            await assert.rejects(
              () => waitForRewake(store, actor, { rewakeDir, intervalMs: 20, timeoutMs: 200 }),
              (e) => e.code === "forbidden_role"
            );
          } else {
            const unreadBefore = countUnread(store.db, { sessionId: actor.session_id, name: actor.name });
            const pWait = waitForRewake(store, actor, { rewakeDir, pollMs: 20, timeoutMs: 200 });
            supersedeWaiter(rewakeDir, actor.session_id);
            const waitRes = await pWait;
            if (unreadBefore === 0) {
              assert.equal(waitRes.exitCode, 0);
              assert.equal(waitRes.messages.length, 0);
              assert.equal(countUnread(store.db, { sessionId: actor.session_id, name: actor.name }), 0);
            } else {
              for (const m of waitRes.messages) recordConsumption(m.message_id, "rewake");
            }
          }
        }

        // Global invariants asserted after EVERY step:
        const allRows = store.db.prepare("SELECT * FROM sessions").all();
        const nameKeys = new Set();
        for (const row of allRows) {
          assert.equal(nameKeys.has(row.name_key), false, `seed=${seed} step=${step}: duplicate name_key ${row.name_key}`);
          nameKeys.add(row.name_key);
          const actualUnread = countUnread(store.db, { sessionId: row.session_id, name: row.name });
          assert.equal(
            Number(row.unread_count),
            actualUnread,
            `seed=${seed} step=${step}: unread_count mismatch on ${row.session_id} (${row.unread_count} != ${actualUnread})`
          );
        }
      }
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});
