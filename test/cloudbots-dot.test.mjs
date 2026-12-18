import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore, getMessage } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { startRemoteRelay } from "../src/remote/connect.mjs";
import { dispatchMessage, drainInbox, registerAgent } from "../src/router.mjs";
import { getHubMessage, getHubTask, listHubMembers } from "../src/hub/store.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import {
  createHubEventsClient,
  formatHubPointerBell,
  HubEventsError,
} from "../src/hub/events-client.mjs";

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

async function waitFor(predicate, { timeoutMs = 10000, intervalMs = 25 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

async function hubRpc(url, method, params = {}, { token = "" } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) {
    const err = new Error(json.error.message || "rpc error");
    err.rpc = json.error;
    throw err;
  }
  return json.result;
}

// 精簡 mcp2cli shim（僅供本測試的 Dot 主動發訊 → 本機 mcp relay 喚醒驗證）
const MOCK_MCP2CLI = `
const argv = process.argv.slice(2);
let baseUrl = "";
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--url") baseUrl = argv[++i];
  else rest.push(argv[i]);
}
const [hub, sub, ...subArgs] = rest;
const node = process.env.HAIL_NODE || "";

async function rpc(method, params) {
  const res = await fetch(baseUrl + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "rpc error");
  return json.result;
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", () => resolve(data));
  });
}

if (sub === "events" && subArgs[0] === "poll") {
  let cursor = "";
  let limit = 50;
  for (let i = 1; i < subArgs.length; i++) {
    if (subArgs[i] === "--cursor") cursor = subArgs[++i];
    else if (subArgs[i] === "--limit") limit = Number(subArgs[++i]) || 50;
  }
  const result = await rpc("io.modelcontextprotocol/events/poll", { cursor, to: node || undefined, limit });
  for (const evt of result.events || []) emit(evt);
  emit({ event: "poll_end", cursor: result.cursor || cursor, hasMore: Boolean(result.hasMore) });
  process.exit(0);
} else if (sub === "events" && subArgs[0] === "stream") {
  let cursor = "";
  for (let i = 1; i < subArgs.length; i++) {
    if (subArgs[i] === "--cursor") cursor = subArgs[++i];
  }
  const res = await fetch(baseUrl + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "io.modelcontextprotocol/events/stream",
      params: { cursor, to: node || undefined },
    }),
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    process.stdout.write(decoder.decode(value, { stream: true }));
  }
  process.exit(0);
} else if (sub === "room_send") {
  const payload = JSON.parse((await readStdin()) || "{}");
  const result = await rpc("tools/call", {
    name: "room_send",
    arguments: {
      to: payload.to,
      text: payload.text,
      from: payload.from,
      from_session: payload.fromSession,
      from_machine: payload.fromMachine,
      expects_reply: payload.expectsReply,
      ask_id: payload.askId,
      reply_to_id: payload.replyToId,
      hop_count: payload.hopCount,
      max_hops: payload.maxHops,
      room: payload.room,
    },
  });
  emit(result.structuredContent || result);
  process.exit(0);
} else if (sub === "room_ack") {
  const result = await rpc("tools/call", { name: "room_ack", arguments: { message_id: subArgs[0] } });
  emit(result.structuredContent || result);
  process.exit(0);
} else if (sub === "events" && subArgs[0] === "heartbeat") {
  const payload = JSON.parse((await readStdin()) || "{}");
  const result = await rpc("io.modelcontextprotocol/events/heartbeat", payload);
  emit(result);
  process.exit(0);
} else {
  process.stderr.write("unknown mock mcp2cli subcommand: " + sub + " " + subArgs.join(" ") + "\\n");
  process.exit(2);
}
`;

test("Dot MCP Events: auth boundary, pointer bell → room_fetch → room_ack → reply, catch-up", async () => {
  const dir = makeTempDir("hail-dot-");
  const hub = await startHubServer({ dbPath: path.join(dir, "hub.db"), port: 0, mcpToken: "dot-secret" });
  try {
    // 未帶 token / 錯誤 token → 401（認證邊界）
    const noToken = await fetch(`${hub.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(noToken.status, 401);
    const wrong = await hubRpc(hub.url, "initialize", {}, { token: "wrong" }).catch((e) => e);
    assert.ok(wrong instanceof Error);
    // /health 不受 MCP token 限制，且回報認證模式
    const health = await fetch(`${hub.url}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.mcp_auth, "bearer");

    const dot = createHubEventsClient({
      url: hub.url,
      token: "dot-secret",
      to: "dot-bot",
      from: "dot-bot",
      fromSession: "dot-1",
      fromMachine: "openai-dot",
      profile: "openai-dot",
    });
    const init = await dot.initialize();
    assert.equal(init.protocolVersion, "2026-07-28");
    assert.ok(init.capabilities["io.modelcontextprotocol/events"]);
    assert.ok(init.capabilities["io.modelcontextprotocol/tasks"]);

    const sub = await dot.subscribe({ cursor: "" });
    assert.ok(sub.subscription_id.startsWith("sub-"));

    // 本機 Agent 經 Hub 向 Dot 發 ask（queued_at_relay）
    const ask = await hubRpc(
      hub.url,
      "tools/call",
      {
        name: "room_send",
        arguments: {
          to: "dot-bot",
          from: "laptop/pi-agent",
          from_machine: "laptop",
          from_session: "local-1",
          text: "hello dot, fetch me by id",
          expects_reply: true,
          ask_id: "ask-dot-1",
          hop_count: 1,
          max_hops: 4,
        },
      },
      { token: "dot-secret" }
    );
    const askPayload = ask.structuredContent;
    assert.equal(askPayload.delivery, "queued_at_relay");
    assert.equal(askPayload.expects_reply, true);

    // 門鈴 → doorbell 只帶 metadata（不含正文）
    const got = await dot.receiveOnce({ limit: 10 });
    assert.equal(got.deliveries.length, 1);
    const delivery = got.deliveries[0];
    assert.equal(delivery.pointer.message_id, askPayload.message_id);
    assert.equal(delivery.pointer.ask_id, "ask-dot-1");
    assert.equal(delivery.pointer.hop_count, 1);
    assert.equal(delivery.pointer.max_hops, 4);
    assert.match(delivery.pointer.bell, /room_fetch\(/);
    assert.match(delivery.pointer.bell, /room_ack\(/);
    assert.ok(!delivery.pointer.bell.includes("hello dot, fetch me by id"), "pointer bell must not carry body text");
    // room_fetch 取原文（fetched_at 推進）
    assert.equal(delivery.fetched.message_id, askPayload.message_id);
    assert.equal(delivery.fetched.text, "hello dot, fetch me by id");
    assert.equal(delivery.fetched.delivery_status, "fetched");
    // room_ack（room_ack_at 推進）
    assert.equal(delivery.acked, true);
    const afterAck = getHubMessage(hub.db, askPayload.message_id);
    assert.equal(afterAck.delivery_status, "room_acked");
    assert.ok(afterAck.fetched_at);
    assert.ok(afterAck.room_ack_at);
    assert.equal(dot.cursor, "c1");

    // 重複 poll 不重不漏
    const again = await dot.receiveOnce({ limit: 10 });
    assert.equal(again.deliveries.length, 0);

    // Dot 回覆（reply_to_id + ask_id）→ hop_count 遞增、task 自動 completed
    const reply = await dot.send({
      to: "laptop/pi-agent",
      text: "dot answer with fetched body",
      replyToId: askPayload.message_id,
      askId: "ask-dot-1",
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.hop_count, 2);
    assert.equal(reply.expects_reply, false);
    const replyRow = getHubMessage(hub.db, reply.message_id);
    assert.equal(replyRow.reply_to_id, askPayload.message_id);
    assert.equal(replyRow.ask_id, "ask-dot-1");
    assert.equal(replyRow.hop_count, 2);
    const task = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: "task-ask-dot-1" }, { token: "dot-secret" });
    assert.equal(task.task.status, "completed");
    assert.equal(task.task.result.text, "dot answer with fetched body");

    // Loop Guard：hop_count 達 max_hops 的 ask 由 Hub 端強制降級
    const capped = await dot.send({
      to: "laptop/pi-agent",
      text: "loop probe",
      expectsReply: true,
      hopCount: 4,
      maxHops: 4,
    });
    assert.equal(capped.expects_reply, false);
    assert.equal(capped.loop_guard_capped, true);

    // 離線補收：新 client 從 cursor="" 可補收全部事件（含較早訊息），且以 cursor 續傳只收新事件
    const catchup = createHubEventsClient({
      url: hub.url,
      token: "dot-secret",
      to: "dot-bot",
      cursor: "",
      profile: "openai-dot",
    });
    const backlog = await catchup.poll({ limit: 50 });
    assert.ok(backlog.events.length >= 1);
    assert.equal(backlog.events[0].message.message_id, askPayload.message_id);
    const noMore = await catchup.poll({ limit: 50 });
    assert.equal(noMore.events.length, 0);

    // 未認證 client 會收到 HubEventsError(401)
    const anon = createHubEventsClient({ url: hub.url, to: "dot-bot" });
    await assert.rejects(
      () => anon.initialize(),
      (err) => err instanceof HubEventsError && err.status === 401
    );

    // P1-1：fetch 失敗時 checkpoint 不前進，重試可重播未處理事件（不略過）
    const retry1 = await hubRpc(
      hub.url,
      "tools/call",
      {
        name: "room_send",
        arguments: {
          to: "dot-retry",
          from: "laptop/pi-agent",
          from_machine: "laptop",
          text: "retry one",
          expects_reply: false,
          ask_id: "ask-retry-1",
        },
      },
      { token: "dot-secret" }
    );
    const retry2 = await hubRpc(
      hub.url,
      "tools/call",
      {
        name: "room_send",
        arguments: {
          to: "dot-retry",
          from: "laptop/pi-agent",
          from_machine: "laptop",
          text: "retry two",
          expects_reply: false,
          ask_id: "ask-retry-2",
        },
      },
      { token: "dot-secret" }
    );
    const retryClient = createHubEventsClient({
      url: hub.url,
      token: "dot-secret",
      to: "dot-retry",
      profile: "openai-dot",
    });
    const originalFetchMessage = retryClient.fetchMessage;
    let failOnce = true;
    retryClient.fetchMessage = async (id) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("simulated fetch failure");
      }
      return originalFetchMessage(id);
    };
    await assert.rejects(() => retryClient.receiveOnce({ limit: 10 }), /simulated fetch failure/);
    assert.equal(retryClient.cursor, "", "checkpoint must not advance before event is processed");
    const untouched1 = getHubMessage(hub.db, retry1.structuredContent.message_id);
    assert.equal(untouched1.fetched_at, null);
    assert.equal(untouched1.room_ack_at, null);

    const recovered = await retryClient.receiveOnce({ limit: 10 });
    assert.equal(recovered.deliveries.length, 2);
    assert.deepEqual(
      recovered.deliveries.map((d) => d.fetched.text),
      ["retry one", "retry two"]
    );
    assert.ok(retryClient.cursor !== "");
    assert.equal(retryClient.cursor, recovered.cursor);
    for (const id of [retry1.structuredContent.message_id, retry2.structuredContent.message_id]) {
      const row = getHubMessage(hub.db, id);
      assert.equal(row.delivery_status, "room_acked");
    }
    assert.equal((await retryClient.receiveOnce({ limit: 10 })).deliveries.length, 0);

    const unsub = await dot.unsubscribe();
    assert.equal(unsub.removed, true);
  } finally {
    await hub.close();
    cleanupDirs([dir]);
  }
});

test("Dot initiated room_send wakes local agent through mcp relay (pointer envelope + DIFC taint)", async () => {
  const hubDir = makeTempDir("hail-dot-hub-");
  const home = makeTempDir("hail-dot-home-");
  const fixtureDir = makeTempDir("hail-dot-fixture-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const hub = await startHubServer({ dbPath: path.join(hubDir, "hub.db"), port: 0 });
  const store = openStore(home);
  let relay = null;
  try {
    const mockPath = path.join(fixtureDir, "mock-mcp2cli-hub.mjs");
    fs.writeFileSync(mockPath, MOCK_MCP2CLI, "utf8");
    addMachine({
      name: "cloudhub",
      transport: "mcp",
      hub: "hail-hub-dot",
      mcp2cli: `"${process.execPath}" "${mockPath}" --url "${hub.url}"`,
      explicitHome: home,
    });
    const localPi = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    const localAgy = { session_id: "local-agy-1", name: "agy-lead", harness: "pi", cwd: "/app" };
    registerAgent(store, localPi, { status: "idle" });
    registerAgent(store, localAgy, { status: "idle" });
    relay = startRemoteRelay({
      machineName: "cloudhub",
      localMachine: "laptop",
      explicitHome: home,
      registry: harnessRegistry,
    });
    await waitFor(() => listHubMembers(hub.db).some((m) => m.node === "laptop"));

    // Dot（外部雲端代理）主動向本機 Agent 發 ask
    const dot = createHubEventsClient({
      url: hub.url,
      to: "openai-dot",
      from: "dot-bot",
      fromSession: "dot-1",
      fromMachine: "openai-dot",
    });
    const sent = await dot.send({
      to: "laptop/pi-worker",
      text: "dot asks local agent",
      expectsReply: true,
      askId: "ask-dot-2",
      hopCount: 1,
      maxHops: 3,
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.delivery, "queued_at_relay");
    assert.equal(sent.expects_reply, true);

    // 本機 relay 收到 → 強制 Pointer Envelope＋DIFC taint，喚醒目標
    const inbox = await waitFor(() => {
      const rows = drainInbox(store, localPi, { markRead: true });
      return rows.length >= 1 ? rows : null;
    });
    const inbound = inbox.find((m) => m.message_id === sent.message_id);
    assert.ok(inbound, "dot message should reach local inbox");
    assert.equal(inbound.envelope_mode, "pointer");
    assert.equal(inbound.ask_id, "ask-dot-2");
    assert.equal(inbound.expects_reply, true);
    assert.equal(inbound.hop_count, 1);
    assert.equal(inbound.max_hops, 3);
    assert.equal(inbound.from_name, "openai-dot/dot-bot");
    assert.equal(inbound.delivery_status, "fetched_by_agent");
    assert.ok(inbound.sensitivity_labels.includes("external:mcp:hail-hub-dot"));

    // DIFC：讀過外部 taint 訊息的 session，未加 override 不得外流至未授權目標
    const blocked = await dispatchMessage(store, harnessRegistry, localPi, {
      to: "cloudhub/cloud-node",
      text: "tainted exfil attempt",
      expectsReply: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "ifc_flow_blocked");

    // 本機未 taint 的 Agent 回覆 → 經 mcp relay room_send 回 Hub → Dot 以 events poll 取回
    const replyRes = await dispatchMessage(store, harnessRegistry, localAgy, {
      to: "cloudhub/openai-dot",
      text: "local answer back to dot",
      expectsReply: false,
      askId: "ask-dot-2",
      replyToId: inbound.message_id,
    });
    assert.equal(replyRes.ok, true, `local reply failed: ${JSON.stringify(replyRes)}`);
    assert.equal(replyRes.transport, "mcp");
    const hubReply = getHubMessage(hub.db, replyRes.message_id);
    assert.equal(hubReply.to_name, "openai-dot");
    assert.equal(hubReply.reply_to_id, inbound.message_id);
    assert.equal(hubReply.ask_id, "ask-dot-2");
    assert.equal(hubReply.hop_count, 2);
    assert.equal(hubReply.expects_reply, false);

    const dotEvents = await dot.poll({ limit: 10 });
    const replyEvt = dotEvents.events.find((e) => e.message?.message_id === replyRes.message_id);
    assert.ok(replyEvt, "Dot should poll the local reply event");
    assert.equal(replyEvt.message.text, "local answer back to dot");

    // task 因回覆送達自動 completed
    const task = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: "task-ask-dot-2" });
    assert.equal(task.task.status, "completed");
    assert.equal(task.task.result.message_id, replyRes.message_id);

    // 形狀輔助：formatHubPointerBell 對空欄位穩定
    const bell = formatHubPointerBell({ message_id: "m-1", from_name: "x\ny", hop_count: 0, max_hops: 0 });
    assert.equal(bell.hop_count, 1);
    assert.equal(bell.max_hops, 5);
    assert.ok(!bell.bell.includes("\n"));
  } finally {
    await relay?.stop();
    store.close();
    await hub.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([hubDir, home, fixtureDir]);
  }
});
