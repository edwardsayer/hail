import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  openStore,
  getMessage,
} from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { startRemoteRelay } from "../src/remote/connect.mjs";
import { dispatchMessage, drainInbox, registerAgent } from "../src/router.mjs";
import {
  openHubStore,
  insertHubMessage,
  getHubMessage,
  pollHubMessages,
  listHubMessages,
  fetchHubMessage,
  ackHubMessage,
  pruneHub,
  getHubTask,
  createHubSubscription,
  getHubSubscription,
  deleteHubSubscription,
  recordHubHeartbeat,
  listHubMembers,
} from "../src/hub/store.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import { startCli2McpServer } from "../src/hub/cli2mcp.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");
const REPO_ROOT = path.dirname(path.dirname(CLI_PATH));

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

function writeFixture(dir, name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, "utf8");
  return file;
}

function runCli(home, args, extraEnv = {}) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HAIL_HOME: home, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
  });
}

async function hubRpc(url, method, params = {}, id = 1) {
  const res = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const json = await res.json();
  if (json.error) {
    const err = new Error(json.error.message || "rpc error");
    err.rpc = json.error;
    throw err;
  }
  return json.result;
}

async function readStreamLines(url, params, onLine, { timeoutMs = 5000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "io.modelcontextprotocol/events/stream",
        params,
      }),
      signal: controller.signal,
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let evt;
        try {
          evt = JSON.parse(line);
        } catch {
          continue;
        }
        if (onLine(evt) === false) return;
      }
    }
  } catch (err) {
    if (err?.name !== "AbortError") throw err;
  } finally {
    clearTimeout(timer);
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }
}

// mcp2cli 的測試 shim：把 mcp2cli CLI 契約（events poll/stream、room_send、room_ack、events heartbeat）
// 轉成對 hail-hub 的 MCP 2026-07-28 HTTP JSON-RPC。
const MOCK_MCP2CLI_HUB = `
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

test("hub store: monotonic cursor, idempotent message_id, TTL prune, Loop Guard, tasks and members", () => {
  const dir = makeTempDir("hail-hub-store-");
  const hubStore = openHubStore(path.join(dir, "hub.db"));
  const db = hubStore.db;
  try {
    const m1 = insertHubMessage(
      db,
      { to: "laptop/a", text: "one", from_name: "cloudbot", from_machine: "cloud", expects_reply: true },
      { now: 1000, ttlMs: 5000 }
    );
    assert.equal(m1.cursor, "c1");
    assert.equal(m1.delivery_status, "queued_at_relay");
    assert.equal(m1.queued_at_relay, 1000);
    assert.equal(m1.from_name, "cloud/cloudbot");
    assert.match(m1.ask_id, /^ask-/);
    assert.equal(m1.hop_count, 1);
    assert.equal(m1.max_hops, 5);

    // 重複 message_id：冪等（不新增 cursor）
    const dup = insertHubMessage(
      db,
      { message_id: m1.message_id, to: "laptop/a", text: "one", expects_reply: true },
      { now: 2000 }
    );
    assert.equal(dup.duplicate, true);
    assert.equal(dup.cursor, "c1");

    const m2 = insertHubMessage(db, { to: "laptop/a", text: "two" }, { now: 1100, ttlMs: 5000 });
    assert.equal(m2.cursor, "c2");

    // 回覆未帶 hop_count → 由 parent 遞增（1 → 2）
    const r1 = insertHubMessage(
      db,
      { to: "cloud/bot", text: "reply", ask_id: m1.ask_id, reply_to_id: m1.message_id, expects_reply: true },
      { now: 1200, ttlMs: 5000 }
    );
    assert.equal(r1.hop_count, 2);
    assert.equal(r1.max_hops, 5);
    assert.equal(r1.expects_reply, true);
    const task = getHubTask(db, `task-${m1.ask_id}`);
    assert.equal(task.status, "completed");
    assert.equal(task.result.message_id, r1.message_id);
    assert.equal(task.result.hop_count, 2);

    // 達 max_hops：Hub 端 Loop Guard 強制降級
    const hop4 = insertHubMessage(
      db,
      { to: "cloud/bot", text: "hop4", hop_count: 4, max_hops: 5, expects_reply: true, ask_id: "ask-hop4", message_id: "msg-hop4" },
      { now: 1300, ttlMs: 5000 }
    );
    assert.equal(hop4.expects_reply, true);
    const hop5 = insertHubMessage(
      db,
      { to: "laptop/a", text: "hop5 reply", reply_to_id: "msg-hop4", ask_id: "ask-hop4", expects_reply: true },
      { now: 1400, ttlMs: 5000 }
    );
    assert.equal(hop5.hop_count, 5);
    assert.equal(hop5.expects_reply, false);
    assert.equal(hop5.loop_guard_capped, true);

    // poll：cursor 過濾、to 前綴匹配，並標記 relayed
    const poll = pollHubMessages(db, { cursor: "", to: "laptop", limit: 10, now: 1500 });
    assert.ok(poll.events.length >= 1);
    assert.equal(poll.events[0].event, "message");
    assert.equal(poll.events[0].cursor, "c1");
    assert.equal(poll.events[0].message.delivery_status, "relayed");
    assert.equal(poll.events[0].message.relayed_at, 1500);
    const afterPoll = getHubMessage(db, m1.message_id);
    assert.equal(afterPoll.delivery_status, "relayed");
    assert.equal(afterPoll.relayed_at, 1500);
    const page2 = pollHubMessages(db, { cursor: "c1", to: "laptop", limit: 1, now: 1600 });
    assert.equal(page2.events[0].cursor, "c2");
    assert.equal(page2.hasMore, true);

    const listed = listHubMessages(db, { cursor: "", to: "laptop", limit: 2 });
    assert.equal(listed.items.length, 2);
    assert.equal(listed.hasMore, true);
    assert.equal(listed.items[0].message_id, m1.message_id);
    assert.equal("text" in listed.items[0], false);

    // fetch → fetched；ack → room_acked（COALESCE 保留第一次時間戳）
    const fetched = fetchHubMessage(db, m1.message_id, { now: 1700 });
    assert.equal(fetched.delivery_status, "fetched");
    assert.equal(fetched.fetched_at, 1700);
    const acked = ackHubMessage(db, m1.message_id, { now: 1800 });
    assert.equal(acked.delivery_status, "room_acked");
    assert.equal(acked.room_ack_at, 1800);
    const acked2 = ackHubMessage(db, m1.message_id, { now: 1900 });
    assert.equal(acked2.room_ack_at, 1800);
    assert.equal(acked2.fetched_at, 1700);

    // subscriptions
    const sub = createHubSubscription(db, { to: "laptop", cursor: "c1", now: 1000, ttlMs: 1000 });
    assert.ok(sub.subscription_id.startsWith("sub-"));
    assert.equal(getHubSubscription(db, sub.subscription_id).to, "laptop");
    assert.equal(deleteHubSubscription(db, sub.subscription_id), true);

    // TTL prune：全部訊息（expires 6000~6400）在 now=7000 過期
    const pruned = pruneHub(db, { now: 7000 });
    assert.equal(pruned.messages, 5);
    assert.equal(getHubMessage(db, m1.message_id), null);

    // members heartbeat + TTL
    recordHubHeartbeat(db, { node: "laptop", machine: "laptop", local_sessions: [{ name: "pi" }] }, { now: 10_000 });
    assert.equal(listHubMembers(db, { now: 10_000 }).length, 1);
    assert.equal(listHubMembers(db, { now: 10_000 + 10 * 60_000 }).length, 0);
  } finally {
    hubStore.close();
    cleanupDirs([dir]);
  }
});

test("hail-hub MCP 2026-07-28 endpoint: initialize, tools, events, tasks, webhook ingress, stream and health", async () => {
  const dir = makeTempDir("hail-hub-http-");
  const hub = await startHubServer({ dbPath: path.join(dir, "hub.db"), port: 0, webhookToken: "secret-token" });
  try {
    const init = await hubRpc(hub.url, "initialize", {});
    assert.equal(init.protocolVersion, "2026-07-28");
    assert.equal(init.serverInfo.name, "hail-hub");
    assert.ok(init.capabilities.tools);
    assert.ok(init.capabilities["io.modelcontextprotocol/events"]);
    assert.ok(init.capabilities["io.modelcontextprotocol/tasks"]);

    const tools = await hubRpc(hub.url, "tools/list", {});
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ["room_ack", "room_fetch", "room_send"]);

    const sent = await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: { to: "cloudbot", from: "laptop/agy", text: "hello hub", expects_reply: true, room: "global" },
    });
    const sp = sent.structuredContent;
    assert.equal(sp.ok, true);
    assert.equal(sp.delivery, "queued_at_relay");
    assert.equal(sp.cursor, "c1");
    assert.match(sp.ask_id, /^ask-/);
    assert.equal(sp.expects_reply, true);
    assert.equal(typeof sp.queued_at_relay, "number");

    // 未知方法 → -32601
    const bad = await fetch(`${hub.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "nope/method", params: {} }),
    }).then((r) => r.json());
    assert.equal(bad.error.code, -32601);

    const listed = await hubRpc(hub.url, "io.modelcontextprotocol/events/list", { cursor: "" });
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].message_id, sp.message_id);

    const polled = await hubRpc(hub.url, "io.modelcontextprotocol/events/poll", { cursor: "", to: "cloudbot" });
    assert.equal(polled.events.length, 1);
    assert.equal(polled.events[0].event, "message");
    assert.equal(polled.events[0].cursor, "c1");
    assert.equal(polled.events[0].message.text, "hello hub");
    assert.equal(polled.events[0].message.delivery_status, "relayed");
    assert.equal(polled.cursor, "c1");
    assert.equal(polled.hasMore, false);
    const polled2 = await hubRpc(hub.url, "io.modelcontextprotocol/events/poll", { cursor: polled.cursor, to: "cloudbot" });
    assert.equal(polled2.events.length, 0);

    const ferried = await hubRpc(hub.url, "tools/call", { name: "room_fetch", arguments: { message_id: sp.message_id } });
    assert.equal(ferried.structuredContent.message.message_id, sp.message_id);
    assert.equal(ferried.structuredContent.message.delivery_status, "fetched");
    const acked = await hubRpc(hub.url, "tools/call", { name: "room_ack", arguments: { message_id: sp.message_id } });
    assert.equal(acked.structuredContent.delivery_status, "room_acked");
    assert.ok(acked.structuredContent.room_ack_at);

    // tasks：expects_reply ask → pending task；taks/list & get
    const taskList = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/list", {});
    assert.equal(taskList.tasks.length, 1);
    assert.equal(taskList.tasks[0].task_id, `task-${sp.ask_id}`);
    assert.equal(taskList.tasks[0].status, "pending");

    // Webhook Ingress：token 驗證（未帶 → 401，帶 → 202）並觸發 task completed
    const unauth = await fetch(`${hub.url}/webhooks/laptop/agy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "reply", reply_to_id: sp.message_id, ask_id: sp.ask_id }),
    });
    assert.equal(unauth.status, 401);
    const hookRes = await fetch(`${hub.url}/webhooks/laptop%2Fagy`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hail-token": "secret-token" },
      body: JSON.stringify({
        from: "cloudbot",
        from_machine: "cloud",
        text: "reply from webhook",
        reply_to_id: sp.message_id,
        ask_id: sp.ask_id,
      }),
    });
    assert.equal(hookRes.status, 202);
    const hookJson = await hookRes.json();
    assert.equal(hookJson.ok, true);
    assert.equal(hookJson.cursor, "c2");
    assert.equal(hookJson.hop_count, 2);
    const task = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: `task-${sp.ask_id}` });
    assert.equal(task.task.status, "completed");
    assert.equal(task.task.result.text, "reply from webhook");
    assert.equal(task.task.result.message_id, hookJson.message_id);
    const updated = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: `task-${sp.ask_id}`,
      status: "completed",
      result: { note: "manual" },
    });
    assert.equal(updated.task.result.note, "manual");

    // subscribe / unsubscribe
    const sub = await hubRpc(hub.url, "io.modelcontextprotocol/events/subscribe", { to: "laptop/agy", cursor: "c1" });
    assert.ok(sub.subscription_id.startsWith("sub-"));
    const unsub = await hubRpc(hub.url, "io.modelcontextprotocol/events/unsubscribe", { subscription_id: sub.subscription_id });
    assert.equal(unsub.removed, true);

    // heartbeat + members
    const hb = await hubRpc(hub.url, "io.modelcontextprotocol/events/heartbeat", {
      node: "laptop",
      machine: "laptop",
      local_sessions: [{ name: "agy" }],
    });
    assert.equal(hb.ok, true);
    const members = await hubRpc(hub.url, "io.modelcontextprotocol/events/members", {});
    assert.equal(members.members.length, 1);
    assert.equal(members.members[0].node, "laptop");

    const health = await fetch(`${hub.url}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.service, "hail-hub");
    assert.equal(health.protocol, "2026-07-28");
    assert.ok(health.messages >= 2);

    // events/stream NDJSON：連上後送出新訊息 → 立即收到 message 事件
    const streamed = [];
    const streamPromise = readStreamLines(
      hub.url,
      { cursor: "c2", to: "cloudbot" },
      (evt) => {
        streamed.push(evt);
        return evt.event !== "message";
      },
      { timeoutMs: 5000 }
    );
    await new Promise((r) => setTimeout(r, 180));
    const late = await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: { to: "cloudbot", from: "laptop/agy", text: "late message" },
    });
    assert.equal(late.structuredContent.cursor, "c3");
    await streamPromise;
    assert.equal(streamed[0].event, "stream_ready");
    const msgEvt = streamed.find((e) => e.event === "message");
    assert.ok(msgEvt, `no message event: ${JSON.stringify(streamed)}`);
    assert.equal(msgEvt.message.text, "late message");
    assert.equal(msgEvt.cursor, "c3");
  } finally {
    await hub.close();
    cleanupDirs([dir]);
  }
});

test("cli2mcp thin edge MCP server exposes the local hail store over MCP 2026-07-28", async () => {
  const home = makeTempDir("hail-cli2mcp-");
  const server = await startCli2McpServer({ explicitHome: home, port: 0 });
  const store = openStore(home);
  try {
    const pi = { session_id: "pi-edge-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    registerAgent(store, pi, { status: "idle" });

    const init = await hubRpc(server.url, "initialize", {});
    assert.equal(init.protocolVersion, "2026-07-28");
    assert.equal(init.serverInfo.name, "hail-cli2mcp");

    const tools = await hubRpc(server.url, "tools/list", {});
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ["room_ack", "room_fetch", "room_send"]);

    const sent = await hubRpc(server.url, "tools/call", {
      name: "room_send",
      arguments: { to: "pi-worker", from: "webclient", text: "hello from cli2mcp", expects_reply: false },
    });
    const payload = sent.structuredContent;
    assert.equal(payload.ok, true);
    assert.ok(["woken", "accepted_by_transport", "queued"].includes(payload.delivery), payload.delivery);
    const inbox = drainInbox(store, pi);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].text, "hello from cli2mcp");
    assert.equal(inbox[0].message_id, payload.message_id);

    const polled = await hubRpc(server.url, "io.modelcontextprotocol/events/poll", { cursor: "", to: "pi-worker" });
    assert.ok(polled.events.some((e) => e.message.message_id === payload.message_id));
    assert.match(polled.cursor, /^c\d+$/);

    const listed = await hubRpc(server.url, "io.modelcontextprotocol/events/list", { cursor: "" });
    assert.ok(listed.items.some((i) => i.message_id === payload.message_id));

    const fetched = await hubRpc(server.url, "tools/call", { name: "room_fetch", arguments: { message_id: payload.message_id } });
    assert.equal(fetched.structuredContent.message.text, "hello from cli2mcp");

    const acked = await hubRpc(server.url, "tools/call", { name: "room_ack", arguments: { message_id: payload.message_id } });
    assert.equal(acked.structuredContent.delivery_status, "fetched_by_agent");
    assert.equal(acked.structuredContent.marked, true);

    const sub = await hubRpc(server.url, "io.modelcontextprotocol/events/subscribe", { to: "pi-worker" });
    assert.ok(sub.subscription_id.startsWith("sub-"));
    const unsub = await hubRpc(server.url, "io.modelcontextprotocol/events/unsubscribe", { subscription_id: sub.subscription_id });
    assert.equal(unsub.removed, true);

    const storeRow = getMessage(store.db, payload.message_id);
    assert.equal(storeRow.delivery_status, "fetched_by_agent");
  } finally {
    await server.close();
    store.close();
    cleanupDirs([home]);
  }
});

test("PoC-3: cloud hub closed loop (offline queue → catch-up → ask_id wake → room_ack → hop increment)", async () => {
  const hubDir = makeTempDir("hail-hub-poc3-");
  const home = makeTempDir("hail-poc3-laptop-");
  const fixtureDir = makeTempDir("hail-poc3-fixture-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const hub = await startHubServer({ dbPath: path.join(hubDir, "hub.db"), port: 0 });
  const store = openStore(home);
  let relay = null;
  try {
    const mockPath = writeFixture(fixtureDir, "mock-mcp2cli-hub.mjs", MOCK_MCP2CLI_HUB);
    addMachine({
      name: "cloudhub",
      transport: "mcp",
      hub: "hail-hub-test",
      mcp2cli: `"${process.execPath}" "${mockPath}" --url "${hub.url}"`,
      explicitHome: home,
    });
    const laptopPi = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    const laptopAgy = { session_id: "local-agy-1", name: "agy-lead", harness: "pi", cwd: "/app" };
    registerAgent(store, laptopPi, { status: "idle" });
    registerAgent(store, laptopAgy, { status: "idle" });

    // 1) 關機暫存：Gateway 未啟動時，雲端節點先送 ask 到 Hub（queued_at_relay）
    const cloudSend = await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: {
        to: "laptop/pi-worker",
        from: "cloudbot",
        from_machine: "cloud-node",
        from_session: "cloud-1",
        text: "cloud hello while offline",
        expects_reply: true,
        ask_id: "ask-cloud-1",
        room: "global",
      },
    });
    const cloudPayload = cloudSend.structuredContent;
    assert.equal(cloudPayload.delivery, "queued_at_relay");
    assert.equal(cloudPayload.expects_reply, true);
    assert.ok(cloudPayload.queued_at_relay);
    const queuedRecord = getHubMessage(hub.db, cloudPayload.message_id);
    assert.equal(queuedRecord.delivery_status, "queued_at_relay");
    assert.equal(queuedRecord.relayed_at, null);
    const pendingTask = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: "task-ask-cloud-1" });
    assert.equal(pendingTask.task.status, "pending");

    // 2) 開機補收：Gateway 啟動 → mcp transport poll 補收 → 強制 Pointer Envelope + DIFC taint
    const events = [];
    relay = startRemoteRelay({
      machineName: "cloudhub",
      localMachine: "laptop",
      explicitHome: home,
      registry: harnessRegistry,
      onEvent: (e) => events.push(e),
    });
    const inbox = await waitFor(() => {
      const rows = drainInbox(store, laptopPi);
      return rows.length >= 1 ? rows : null;
    });
    assert.equal(inbox[0].message_id, cloudPayload.message_id);
    assert.equal(inbox[0].envelope_mode, "pointer");
    assert.equal(inbox[0].ask_id, "ask-cloud-1");
    assert.equal(inbox[0].expects_reply, true);
    assert.equal(inbox[0].hop_count, 1);
    assert.equal(inbox[0].max_hops, 5);
    assert.equal(inbox[0].from_name, "cloud-node/cloudbot");
    assert.ok(inbox[0].sensitivity_labels.includes("external:mcp:hail-hub-test"));
    assert.equal(inbox[0].delivery_status, "accepted_by_transport");
    const relayedRecord = getHubMessage(hub.db, cloudPayload.message_id);
    assert.equal(relayedRecord.delivery_status, "relayed");
    assert.ok(relayedRecord.relayed_at);

    // 心跳：輕量 Hub 成員名單
    await waitFor(() => listHubMembers(hub.db).some((m) => m.node === "laptop"));
    const member = listHubMembers(hub.db).find((m) => m.node === "laptop");
    assert.ok(member.local_sessions.some((s) => s.name === "pi-worker"));

    // 3) 本機目標執行 hail read → fetched_by_agent → Relay 對 Hub 回傳 room_ack
    const readOut = JSON.parse(
      runCli(home, [
        "read",
        cloudPayload.message_id,
        "--session",
        "local-pi-1",
        "--name",
        "pi-worker",
        "--harness",
        "pi",
        "--json",
      ])
    );
    assert.equal(readOut.delivery_status, "fetched_by_agent");
    assert.equal(readOut.marked_read, true);
    await waitFor(() => {
      const row = getHubMessage(hub.db, cloudPayload.message_id);
      return row && row.room_ack_at ? row : null;
    });
    const ackedRecord = getHubMessage(hub.db, cloudPayload.message_id);
    assert.equal(ackedRecord.delivery_status, "room_acked");
    assert.ok(ackedRecord.fetched_at);
    assert.ok(ackedRecord.room_ack_at);

    // 讀過外部 taint 訊息後，未加 --allow-ifc-override 不得外洩到未授權對象（DIFC 生效）
    const blocked = await dispatchMessage(store, harnessRegistry, laptopPi, {
      to: "cloudhub/cloud-node",
      text: "tainted exfil attempt",
      expectsReply: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "ifc_flow_blocked");

    // 4) 本機（未 taint 的 agy-lead）hail ask → Hub → 模擬雲端節點回覆 → ask_id 喚醒 + hop 遞增
    const askRes = await dispatchMessage(store, harnessRegistry, laptopAgy, {
      to: "cloudhub/cloud-node",
      text: "laptop ask to cloud",
      expectsReply: true,
    });
    assert.equal(askRes.ok, true, `ask failed: ${JSON.stringify(askRes)}`);
    assert.equal(askRes.remote, "cloudhub");
    assert.equal(askRes.transport, "mcp");
    assert.equal(askRes.delivery, "queued_at_relay");
    assert.equal(askRes.hop_count, 1);
    assert.equal(askRes.max_hops, 5);
    assert.equal(askRes.expects_reply, true);
    assert.match(askRes.ask_id, /^ask-/);
    const askRow = getHubMessage(hub.db, askRes.message_id);
    assert.equal(askRow.to_name, "cloud-node");
    assert.equal(askRow.from_name, "laptop/agy-lead");
    assert.equal(askRow.from_machine, "laptop");
    assert.equal(askRow.expects_reply, true);
    assert.equal(askRow.ask_id, askRes.ask_id);
    assert.equal(askRow.hop_count, 1);
    const askTask = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: `task-${askRes.ask_id}` });
    assert.equal(askTask.task.status, "pending");

    // 模擬雲端節點經 Webhook Ingress Router 回覆（未帶 hop_count → Hub 由 parent 遞增為 2）
    const hookReply = await fetch(`${hub.url}/webhooks/laptop%2Fagy-lead`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: "cloudbot",
        from_machine: "cloud-node",
        text: "cloud reply",
        reply_to_id: askRes.message_id,
        ask_id: askRes.ask_id,
      }),
    });
    assert.equal(hookReply.status, 202);
    const replyJson = await hookReply.json();
    assert.equal(replyJson.ok, true);
    assert.equal(replyJson.hop_count, 2);
    const replyId = replyJson.message_id;
    const replyRow = getHubMessage(hub.db, replyId);
    assert.equal(replyRow.hop_count, 2);
    assert.equal(replyRow.max_hops, 5);
    assert.equal(replyRow.reply_to_id, askRes.message_id);
    assert.equal(replyRow.ask_id, askRes.ask_id);

    // 回覆抵達本機 agy-lead：Pointer 門鈴 + ask_id 喚醒（idle 目標），hop_count=2
    const replyInbox = await waitFor(() => {
      const rows = drainInbox(store, laptopAgy);
      const hit = rows.find((m) => m.message_id === replyId);
      return hit ? rows : null;
    });
    const replyMsg = replyInbox.find((m) => m.message_id === replyId);
    assert.equal(replyMsg.ask_id, askRes.ask_id);
    assert.equal(replyMsg.reply_to_id, askRes.message_id);
    assert.equal(replyMsg.expects_reply, false);
    assert.equal(replyMsg.hop_count, 2);
    assert.equal(replyMsg.max_hops, 5);
    assert.equal(replyMsg.envelope_mode, "pointer");
    assert.equal(replyMsg.delivery_status, "accepted_by_transport");
    assert.ok(replyMsg.sensitivity_labels.includes("external:mcp:hail-hub-test"));

    // task 因回覆送達自動 completed（附回覆內容與 hop）
    const completedTask = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: `task-${askRes.ask_id}` });
    assert.equal(completedTask.task.status, "completed");
    assert.equal(completedTask.task.result.message_id, replyId);
    assert.equal(completedTask.task.result.hop_count, 2);
    assert.equal(completedTask.task.result.text, "cloud reply");

    // agy-lead 讀取回覆 → fetched_by_agent → room_ack 回 Hub
    const readReply = JSON.parse(
      runCli(home, ["read", replyId, "--session", "local-agy-1", "--name", "agy-lead", "--harness", "pi", "--json"])
    );
    assert.equal(readReply.delivery_status, "fetched_by_agent");
    await waitFor(() => {
      const row = getHubMessage(hub.db, replyId);
      return row && row.room_ack_at ? row : null;
    });
    assert.equal(getHubMessage(hub.db, replyId).delivery_status, "room_acked");

    // 5) Hub Loop Guard：回覆鏈達 max_hops 的 ask 被 Hub 端強制降級
    const capped = await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: {
        to: "laptop/agy-lead",
        from: "cloudbot",
        from_machine: "cloud-node",
        text: "loop guard probe",
        expects_reply: true,
        ask_id: askRes.ask_id,
        reply_to_id: replyId,
        hop_count: 5,
        max_hops: 5,
      },
    });
    assert.equal(capped.structuredContent.expects_reply, false);
    assert.equal(capped.structuredContent.loop_guard_capped, true);
    const cappedRecord = getHubMessage(hub.db, capped.structuredContent.message_id);
    assert.equal(cappedRecord.hop_count, 5);
    assert.equal(cappedRecord.expects_reply, false);
  } finally {
    await relay?.stop();
    store.close();
    await hub.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([hubDir, home, fixtureDir]);
  }
});
