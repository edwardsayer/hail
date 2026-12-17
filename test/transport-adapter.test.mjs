import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  openStore,
  insertMessage,
  getMessage,
  getReceiptById,
  updateDeliveryStatus,
} from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { startRemoteRelay } from "../src/remote/connect.mjs";
import { createTransportRegistry } from "../src/adapters/transport/registry.mjs";
import { dispatchMessage, drainInbox, registerAgent } from "../src/router.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDirs(dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 25 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

function writeFixture(dir, name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, "utf8");
  return file;
}

// 一次性 RPC echo：回應 { id, ok, result: { received: req } }，用來檢視 Transport 送出的 envelope。
const ECHO_RPC_FIXTURE = `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { received: req } }) + "\\n");
  }
});
`;

// 前 N-1 次啟動直接失敗，第 N 次才真的啟動 connect server（測試指數退避重連）。
const FLAKY_CONNECT_FIXTURE = `
import fs from "node:fs";
import { spawn } from "node:child_process";
const [counterFile, thresholdRaw, cliPath, ...rest] = process.argv.slice(2);
const threshold = Number(thresholdRaw);
let count = 0;
try { count = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}
count += 1;
fs.writeFileSync(counterFile, String(count), "utf8");
if (count < threshold) process.exit(1);
const child = spawn(process.execPath, [cliPath, ...rest], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
`;

test("transport registry lists ssh/via/mcp and resolves machines by config", async () => {
  const prevMcp = process.env.HAIL_MCP2CLI;
  const home = makeTempDir("hail-transports-cli-");
  process.env.HAIL_MCP2CLI = path.join(home, "no-such-mcp2cli");
  try {
    const registry = createTransportRegistry();
    const list = registry.list();
    const byId = Object.fromEntries(list.map((r) => [r.id, r]));
    assert.deepEqual(Object.keys(byId).sort(), ["mcp", "ssh", "via"]);
    assert.equal(byId.ssh.available, true);
    assert.equal(byId.via.available, true);
    // mcp 為選配（mcp2cli）：此測試環境指定不存在的 mcp2cli → unavailable，但不影響 ssh/via
    assert.equal(byId.mcp.available, false);
    assert.equal(byId.mcp.reserved, false);
    assert.match(byId.mcp.reason, /mcp2cli/);

    assert.equal(registry.resolve({ name: "a", ssh: "host" }).id, "ssh");
    assert.equal(registry.resolve({ name: "b", via: "cmd" }).id, "via");
    assert.equal(registry.resolve({ name: "c", relay: true, transport: "relay" }), null);
    assert.equal(registry.resolve({ name: "d", transport: "mcp" }).id, "mcp");

    const unknown = await registry.send("nope", { op: "send", text: "x" });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.status, "unreachable");
    assert.match(unknown.error, /Unknown machine/);

    // ssh/via 無 cursor backlog，誠實回報不支援（cursor 保留）
    const sync = await registry.get("ssh").syncSince("cursor-42");
    assert.equal(sync.supported, false);
    assert.equal(sync.cursor, "cursor-42");
    assert.deepEqual(sync.messages, []);

    addMachine({ name: "hub", transport: "mcp", hub: "testhub", explicitHome: home });
    const mcpHealth = await registry.healthCheck("hub", { explicitHome: home });
    assert.equal(mcpHealth.ok, false);
    assert.equal(mcpHealth.status, "unavailable");

    // CLI `hail transports list --json` 與 registry 一致
    const out = execFileSync(
      process.execPath,
      [CLI_PATH, "transports", "list", "--json", "--home", home],
      { encoding: "utf8", windowsHide: true }
    );
    const parsed = JSON.parse(out);
    assert.deepEqual(parsed.map((r) => r.id).sort(), ["mcp", "ssh", "via"]);
  } finally {
    if (prevMcp === undefined) delete process.env.HAIL_MCP2CLI;
    else process.env.HAIL_MCP2CLI = prevMcp;
    cleanupDirs([home]);
  }
});

test("store persists queued_at_relay / relayed_at and migrates old databases", () => {
  const home = makeTempDir("hail-relay-store-");
  try {
    const store = openStore(home);
    const msg = insertMessage(store.db, {
      message_id: "relay-msg-1",
      from_session: "s1",
      from_name: "alpha",
      to_session: "laptop/agy",
      to_name: "laptop/agy",
      text: "queued offline",
      delivery_status: "queued_at_relay",
      queued_at_relay: 1111,
      relayed_at: 2222,
    });
    assert.equal(msg.queued_at_relay, 1111);
    assert.equal(msg.relayed_at, 2222);
    const receipt = getReceiptById(store.db, "relay-msg-1").receipt;
    assert.equal(receipt.queued_at_relay, 1111);
    assert.equal(receipt.relayed_at, 2222);

    // COALESCE：第一次寫入的時間不被覆寫
    updateDeliveryStatus(store.db, "relay-msg-1", "woken", { relayedAt: 3333, queuedAtRelay: 4444 });
    const after = getMessage(store.db, "relay-msg-1");
    assert.equal(after.relayed_at, 2222);
    assert.equal(after.queued_at_relay, 1111);
    assert.equal(after.delivery_status, "woken");

    // 模擬舊庫（缺新欄位）→ 重開必須補回 migration
    store.db.exec("ALTER TABLE messages DROP COLUMN relayed_at");
    store.db.exec("ALTER TABLE messages DROP COLUMN queued_at_relay");
    store.close();
    const reopened = openStore(home);
    const cols = reopened.db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name);
    assert.ok(cols.includes("queued_at_relay"));
    assert.ok(cols.includes("relayed_at"));
    reopened.close();
  } finally {
    cleanupDirs([home]);
  }
});

test("transport send enforces loop guard at max_hops and preserves hop/ask metadata", async () => {
  const dir = makeTempDir("hail-transport-guard-");
  try {
    const fixture = writeFixture(dir, "echo-rpc.mjs", ECHO_RPC_FIXTURE);
    addMachine({ name: "echo", via: `"${process.execPath}" "${fixture}"`, explicitHome: dir });
    const registry = createTransportRegistry();

    // 達 max_hops：Transport 端強制降級，op 不可再是 ask
    const capped = await registry.send(
      "echo",
      {
        op: "ask",
        from: "a",
        to: "worker",
        text: "loop",
        expectsReply: true,
        hopCount: 5,
        maxHops: 5,
        askId: "ask-original",
        room: "global",
      },
      { explicitHome: dir }
    );
    assert.equal(capped.ok, true);
    assert.equal(capped.loop_guard_capped, true);
    assert.equal(capped.result.received.expectsReply, false);
    // 帶 askId 的被降級訊息走 reply（保留 ask_id 關聯），不再走 ask
    assert.equal(capped.result.received.op, "reply");
    assert.equal(capped.result.received.hopCount, 5);
    assert.equal(capped.result.received.maxHops, 5);
    assert.equal(capped.result.received.askId, "ask-original");

    // 無 reply 參照且被降級 → 退回 send
    const cappedSend = await registry.send(
      "echo",
      { op: "ask", from: "a", to: "worker", text: "loop no refs", expectsReply: true, hopCount: 5, maxHops: 5 },
      { explicitHome: dir }
    );
    assert.equal(cappedSend.loop_guard_capped, true);
    assert.equal(cappedSend.result.received.op, "send");
    assert.equal(cappedSend.result.received.expectsReply, false);

    // 未達上限：完整保留 hop 與 expectsReply
    const allowed = await registry.send(
      "echo",
      {
        op: "ask",
        from: "a",
        to: "worker",
        text: "still ok",
        expectsReply: true,
        hopCount: 2,
        maxHops: 5,
        askId: "ask-2",
        room: "global",
      },
      { explicitHome: dir }
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.loop_guard_capped, false);
    assert.equal(allowed.result.received.expectsReply, true);
    assert.equal(allowed.result.received.op, "ask");
    assert.equal(allowed.result.received.hopCount, 2);
    assert.equal(allowed.result.received.maxHops, 5);
  } finally {
    cleanupDirs([dir]);
  }
});

test("router caps expects_reply at max_hops across --via connect and preserves ask_id/reply_to_id", async () => {
  const laptopHome = makeTempDir("hail-guard-laptop-");
  const vpsHome = makeTempDir("hail-guard-vps-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const registry = createHarnessRegistry();
  const laptopStore = openStore(laptopHome);
  let vpsStore = null;
  try {
    addMachine({
      name: "vps",
      via: `"${process.execPath}" "${CLI_PATH}" connect --home "${vpsHome}"`,
      explicitHome: laptopHome,
    });

    vpsStore = openStore(vpsHome);
    const vpsPi = { session_id: "vps-pi-guard", name: "pi-worker", harness: "pi", cwd: "/srv/app" };
    registerAgent(vpsStore, vpsPi, { status: "idle" });

    const laptopAgy = { session_id: "agy-guard-1", name: "agy-lead", harness: "antigravity", cwd: "D:/app" };
    const agySession = registerAgent(laptopStore, laptopAgy, { status: "idle" });

    // 本地父訊息已 hop 4／max 5 → 回覆將達 hop 5，必須被 Loop Guard 降級
    insertMessage(laptopStore.db, {
      message_id: "parent-guard-1",
      ask_id: "ask-near-limit",
      from_session: "vps/pi-worker",
      from_name: "vps/pi-worker",
      to_session: agySession.session_id,
      to_name: agySession.name,
      text: "original question",
      expects_reply: true,
      hop_count: 4,
      max_hops: 5,
      delivery_status: "read",
    });

    const capped = await dispatchMessage(laptopStore, registry, laptopAgy, {
      to: "vps/pi-worker",
      text: "capped reply",
      expectsReply: true,
      askId: "ask-near-limit",
      replyToId: "parent-guard-1",
    });
    assert.equal(capped.ok, true, `capped failed: ${JSON.stringify(capped)}`);
    assert.equal(capped.remote, "vps");
    assert.equal(capped.hop_count, 5);
    assert.equal(capped.max_hops, 5);
    assert.equal(capped.expects_reply, false);
    assert.equal(capped.loop_guard_capped, true);

    const cappedInbox = drainInbox(vpsStore, vpsPi, { markRead: true });
    assert.equal(cappedInbox.length, 1);
    assert.equal(cappedInbox[0].expects_reply, false);
    assert.equal(cappedInbox[0].hop_count, 5);
    assert.equal(cappedInbox[0].max_hops, 5);
    assert.equal(cappedInbox[0].reply_to_id, "parent-guard-1");
    assert.equal(cappedInbox[0].ask_id, "ask-near-limit");
    assert.equal(cappedInbox[0].from_name, "laptop/agy-lead");

    // 未達上限的 ask：ask_id 由遠端產生並回傳，hop 1／max 5 保留
    const askRes = await dispatchMessage(laptopStore, registry, laptopAgy, {
      to: "vps/pi-worker",
      text: "normal remote ask",
      expectsReply: true,
    });
    assert.equal(askRes.ok, true, `ask failed: ${JSON.stringify(askRes)}`);
    assert.equal(askRes.expects_reply, true);
    assert.equal(askRes.loop_guard_capped, false);
    assert.equal(askRes.hop_count, 1);
    assert.equal(askRes.max_hops, 5);
    assert.match(askRes.ask_id, /^ask-/);

    const askInbox = drainInbox(vpsStore, vpsPi, { markRead: true });
    assert.equal(askInbox.length, 1);
    assert.equal(askInbox[0].expects_reply, true);
    assert.equal(askInbox[0].ask_id, askRes.ask_id);
    assert.equal(askInbox[0].hop_count, 1);
    assert.equal(askInbox[0].max_hops, 5);
  } finally {
    vpsStore?.close();
    laptopStore.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([laptopHome, vpsHome]);
  }
});

test("relay reconnects with exponential backoff, reports health, and healthCheck pings peers", async () => {
  const laptopHome = makeTempDir("hail-backoff-laptop-");
  const vpsHome = makeTempDir("hail-backoff-vps-");
  const dir = makeTempDir("hail-backoff-fixture-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const transports = createTransportRegistry();
  const laptopStore = openStore(laptopHome);
  let vpsStore = null;
  let relay = null;
  try {
    addMachine({
      name: "vps",
      via: `"${process.execPath}" "${CLI_PATH}" connect --home "${vpsHome}"`,
      explicitHome: laptopHome,
    });
    const counterFile = path.join(dir, "counter.txt");
    const fixture = writeFixture(dir, "flaky-connect.mjs", FLAKY_CONNECT_FIXTURE);
    addMachine({
      name: "flaky",
      via: `"${process.execPath}" "${fixture}" "${counterFile}" 3 "${CLI_PATH}" connect --home "${vpsHome}"`,
      explicitHome: laptopHome,
    });
    addMachine({
      name: "dead",
      via: `"${process.execPath}" -e "process.exit(3)"`,
      explicitHome: laptopHome,
    });

    // healthCheck：可達（ping → pong）／程序退出（unreachable）／未知 machine
    const okHealth = await transports.healthCheck("vps", { explicitHome: laptopHome });
    assert.equal(okHealth.ok, true);
    assert.equal(okHealth.reachable, true);
    assert.equal(okHealth.status, "reachable");
    assert.equal(okHealth.transport, "via");
    assert.equal(typeof okHealth.latency_ms, "number");
    assert.equal(typeof okHealth.pong.ts, "number");

    const deadHealth = await transports.healthCheck("dead", { explicitHome: laptopHome });
    assert.equal(deadHealth.ok, false);
    assert.equal(deadHealth.reachable, false);
    assert.equal(deadHealth.status, "unreachable");

    const ghostHealth = await transports.healthCheck("ghost", { explicitHome: laptopHome });
    assert.equal(ghostHealth.ok, false);
    assert.equal(ghostHealth.status, "unknown_machine");

    // flaky relay：前兩次啟動失敗 → 指數退避 40ms → 80ms，第三次成功握手
    const laptopAgy = { session_id: "agy-backoff-1", name: "agy-lead", harness: "pi", cwd: "D:/app" };
    registerAgent(laptopStore, laptopAgy, { status: "idle" });
    const events = [];
    relay = startRemoteRelay({
      machineName: "flaky",
      localMachine: "laptop",
      explicitHome: laptopHome,
      registry: harnessRegistry,
      backoffBaseMs: 40,
      backoffFactor: 2,
      backoffMaxMs: 400,
      onEvent: (e) => events.push(e),
    });

    await waitFor(() => events.some((e) => e.type === "connected"), { timeoutMs: 10000 });
    const reconnects = events.filter((e) => e.type === "reconnecting");
    assert.deepEqual(reconnects.map((e) => e.attempt), [1, 2]);
    assert.deepEqual(reconnects.map((e) => e.delayMs), [40, 80]);

    const health = relay.health();
    assert.equal(health.connected, true);
    assert.equal(health.status, "connected");
    assert.equal(health.machine, "flaky");
    assert.equal(health.attempts, 2);
    assert.equal(typeof health.lastConnectedAt, "number");
    assert.equal(Number(fs.readFileSync(counterFile, "utf8")), 3);

    // 重連成功後可正常收到 relay 訊息（vps 端未設定 laptop machine → 本地佇列 → subscribe 推送）
    vpsStore = openStore(vpsHome);
    const vpsAgent = { session_id: "vps-agent-1", name: "vps-agent", harness: "pi", cwd: "/srv" };
    registerAgent(vpsStore, vpsAgent, { status: "idle" });
    await dispatchMessage(vpsStore, harnessRegistry, vpsAgent, {
      to: "laptop/agy-lead",
      text: "backoff ok",
      expectsReply: false,
    });
    const inbox = await waitFor(() => {
      const rows = drainInbox(laptopStore, laptopAgy);
      return rows.length > 0 ? rows : null;
    });
    assert.equal(inbox[0].text, "backoff ok");
    assert.equal(inbox[0].from_name, "flaky/vps-agent");
    assert.equal(typeof inbox[0].relayed_at, "number");
    assert.equal(typeof inbox[0].queued_at_relay, "number");
  } finally {
    await relay?.stop();
    vpsStore?.close();
    laptopStore.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([laptopHome, vpsHome, dir]);
  }
});

test("relay-type machine queues locally (queued_at_relay) and pushes queued_at_relay/relayed_at/hop over relay", async () => {
  const laptopHome = makeTempDir("hail-relaymachine-laptop-");
  const vpsHome = makeTempDir("hail-relaymachine-vps-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const laptopStore = openStore(laptopHome);
  let vpsStore = null;
  let relay = null;
  try {
    // vps 端：laptop 是 relay 型（對方撥入 subscribe，不主動撥號）
    addMachine({ name: "laptop", relay: true, explicitHome: vpsHome });
    // laptop 端：vps 走 --via connect
    addMachine({
      name: "vps",
      via: `"${process.execPath}" "${CLI_PATH}" connect --home "${vpsHome}"`,
      explicitHome: laptopHome,
    });

    vpsStore = openStore(vpsHome);
    const vpsAgent = { session_id: "vps-agent-relay", name: "vps-agent", harness: "pi", cwd: "/srv" };
    registerAgent(vpsStore, vpsAgent, { status: "idle" });

    const laptopAgy = { session_id: "agy-relaymachine-1", name: "agy-lead", harness: "pi", cwd: "D:/app" };
    registerAgent(laptopStore, laptopAgy, { status: "idle" });

    // 1) 離線佇列：dispatchMessage 對 relay 型 machine 不撥號，直接寫入本地 queued_at_relay
    const queued = await dispatchMessage(vpsStore, harnessRegistry, vpsAgent, {
      to: "laptop/agy-lead",
      text: "queued while offline",
      expectsReply: true,
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.delivery, "queued_at_relay");
    assert.equal(queued.remote, "laptop");
    assert.equal(queued.hop_count, 1);
    assert.equal(queued.max_hops, 5);
    assert.equal(queued.expects_reply, true);
    assert.equal(typeof queued.queued_at_relay, "number");
    assert.match(queued.ask_id, /^ask-/);

    const queuedRow = getMessage(vpsStore.db, queued.message_id);
    assert.equal(queuedRow.delivery_status, "queued_at_relay");
    assert.equal(typeof queuedRow.queued_at_relay, "number");
    assert.equal(queuedRow.relayed_at, null);
    assert.equal(queuedRow.to_name, "laptop/agy-lead");

    // 2) 對方連上（subscribe laptop）→ 推送 → laptop 收到，hop/ask_id 保留
    relay = startRemoteRelay({
      machineName: "vps",
      localMachine: "laptop",
      explicitHome: laptopHome,
      registry: harnessRegistry,
    });
    const firstInbox = await waitFor(() => {
      const rows = drainInbox(laptopStore, laptopAgy);
      return rows.length >= 1 ? rows : null;
    });
    assert.equal(firstInbox[0].text, "queued while offline");
    assert.equal(firstInbox[0].from_name, "vps/vps-agent");
    assert.equal(firstInbox[0].ask_id, queued.ask_id);
    assert.equal(firstInbox[0].expects_reply, true);
    assert.equal(firstInbox[0].hop_count, 1);
    assert.equal(firstInbox[0].max_hops, 5);
    assert.equal(typeof firstInbox[0].relayed_at, "number");
    assert.equal(typeof firstInbox[0].queued_at_relay, "number");

    // vps 端原訊息已被 relay 推送：relayed_at 寫入
    await waitFor(() => getMessage(vpsStore.db, queued.message_id).relayed_at);
    const pushedRow = getMessage(vpsStore.db, queued.message_id);
    assert.equal(typeof pushedRow.relayed_at, "number");
    assert.equal(typeof pushedRow.queued_at_relay, "number");

    // 3) 回覆：hop 遞增為 2、reply_to_id/ask_id 雙向保留
    const reply = await dispatchMessage(vpsStore, harnessRegistry, vpsAgent, {
      to: "laptop/agy-lead",
      text: "relay reply",
      expectsReply: false,
      askId: queued.ask_id,
      replyToId: queued.ask_id,
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.delivery, "queued_at_relay");
    assert.equal(reply.hop_count, 2);
    assert.equal(reply.max_hops, 5);
    const replyRow = getMessage(vpsStore.db, reply.message_id);
    assert.equal(replyRow.reply_to_id, queued.ask_id);
    assert.equal(replyRow.ask_id, queued.ask_id);

    const twoInbox = await waitFor(() => {
      const rows = drainInbox(laptopStore, laptopAgy);
      return rows.length >= 2 ? rows : null;
    });
    const second = twoInbox.find((m) => m.text === "relay reply");
    assert.ok(second, "relay reply should reach laptop");
    assert.equal(second.hop_count, 2);
    assert.equal(second.max_hops, 5);
    assert.equal(second.reply_to_id, queued.ask_id);
    assert.equal(second.ask_id, queued.ask_id);
    assert.equal(typeof second.relayed_at, "number");
  } finally {
    await relay?.stop();
    vpsStore?.close();
    laptopStore.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([laptopHome, vpsHome]);
  }
});
