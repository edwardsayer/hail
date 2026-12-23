import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { startHubServer } from "../src/hub/server.mjs";
import { createHubEventsClient } from "../src/hub/events-client.mjs";
import { getHubMessage, insertHubMessage } from "../src/hub/store.mjs";
import { createMuseServer } from "../src/hub/muse-mcp.mjs";
import { createWorker } from "../src/hub/muse-worker.mjs";

async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-muse-"));
  const hub = await startHubServer({ dbPath: path.join(tmp, "hub.db"), port: 0, mcpToken: "" });
  const logs = [], token = "x".repeat(36);
  const server = createMuseServer({ db: hub.db, token, log: line => logs.push(line), timeoutMs: 250 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await hub.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + server.address().port + "/mcp";
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  async function rpc(method, params) {
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    assert.ok(r.headers.get("x-request-id"));
    const v = await r.json();
    if (v.error) throw Error(String(v.error.code));
    return v.result;
  }
  const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).structuredContent;
  return { url, headers, rpc, call, logs, db: hub.db, client: createHubEventsClient({ url: hub.url }) };
}

test("Muse 初始化協商、授權、慢請求與日誌", async t => {
  const { url, headers, rpc, logs } = await fixture(t);
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  for (const protocolVersion of ["2025-11-25", "2025-06-18", "unknown"]) {
    const r = await rpc("initialize", { protocolVersion });
    assert.equal(r.protocolVersion, protocolVersion === "unknown" ? "2025-11-25" : protocolVersion);
  }
  assert.equal((await rpc("tools/list")).tools.length, 6);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(url, { method: "POST", headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.write("{");
  });
  assert.equal(status, 408);
  assert.ok(logs.some(l => l.includes("negotiated")));
  assert.ok(!logs.join("").includes(headers.authorization));
});

test("Muse 別名、心跳、取件、斷線重送、明確確認與跨信箱隔離", async t => {
  const { call, db, client, logs } = await fixture(t);
  const address = "local/codex";
  assert.equal((await call("hail_who")).aliases["hail-main"], address);
  assert.equal((await call("hail_presence", { to: address })).peers[0].online, false);
  let turns = 0;
  const state = {};
  const worker = createWorker({ hub: client, address, state, save() {}, wake: async text => {
    turns++;
    assert.equal(text, "private-test");
    return "reply";
  } });
  await worker.heartbeat();
  assert.equal((await call("hail_presence", { to: "hail-main" })).peers[0].online, true);
  const sent = await call("hail_send", { to: "hail-main", text: "private-test" });
  const ref = { message_id: sent.message_id };
  assert.equal(sent.to, address);
  assert.equal((await call("hail_fetch", ref)).fetched_at, null);
  await assert.rejects(call("hail_ack", ref), /32602/);
  const ack = client.ackMessage;
  client.ackMessage = async () => { throw Error("network"); };
  await assert.rejects(worker.poll(), /network/);
  assert.equal((await call("hail_fetch", ref)).delivery, "fetched");
  client.ackMessage = ack;
  await worker.poll();
  assert.equal(turns, 1);
  assert.equal((await call("hail_presence", { to: address })).peers[0].worker, "ready");
  assert.equal((await call("hail_fetch", ref)).delivery, "room_acked");
  const inbox = await call("hail_inbox");
  assert.equal(inbox.messages.length, 1);
  const msg = inbox.messages[0];
  assert.equal(msg.reply_to_id, sent.message_id);
  assert.equal(msg.room_ack_at, null);
  const reply = { message_id: msg.id };
  assert.equal((await call("hail_fetch", reply)).text, "reply");
  assert.ok((await call("hail_ack", reply)).room_ack_at);
  assert.equal((await call("hail_inbox", { cursor: inbox.next_cursor })).messages.length, 0);
  const other = insertHubMessage(db, { from: address, to: "muse/other", text: "hidden" });
  for (const message_id of [other.message_id, msg.id.slice(0, 12)]) {
    await assert.rejects(call("hail_fetch", { message_id }), /32602/);
    await assert.rejects(call("hail_ack", { message_id }), /32602/);
  }
  assert.equal(getHubMessage(db, other.message_id).fetched_at, null);
  assert.ok(!logs.join("").includes("private-test"));
});

test("Muse 喚醒限流、失敗保留與 hop 上限", async t => {
  const { call, db, client } = await fixture(t);
  let clock = 1, attempts = 0;
  const address = "yoda/codex";
  const state = {};
  const worker = createWorker({ hub: client, address, state, save() {}, now: () => clock,
    wake: async () => { if (++attempts === 1) throw Error("retry"); return "ok"; } });
  insertHubMessage(db, { from: "muse/muse", to: address, text: "stop", hop_count: 5, max_hops: 5 });
  for (let i = 0; i < 3; i++) await call("hail_send", { to: "hail-yoda", text: "test" });
  await assert.rejects(worker.poll(), /retry/);
  await worker.poll();
  assert.equal((await call("hail_inbox")).messages.length, 2);
  clock += 60001;
  await worker.poll();
  assert.equal((await call("hail_inbox")).messages.length, 3);
});

test("hail-main 綁定真實 thread，指標取件後才 ACK，原生 reply 回到 Muse", async t => {
  const { createSessionWorker } = await import("../src/hub/muse-session.mjs");
  const { openStore, upsertSession, getMessage } = await import("../src/store.mjs");
  const { readMessageById, dispatchMessage } = await import("../src/router.mjs");
  const { call, client } = await fixture(t);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-bind-"));
  const store = openStore(tmp);
  t.after(() => { store.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const thread = "real-thread";
  const agent = { session_id: thread, name: "home", harness: "codex", cwd: tmp, status: "working", pid: process.pid };
  upsertSession(store.db, { ...agent, session_id: "old-thread", name: "hail-main" });
  const state = {}, delivered = [];
  const registry = {
    get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: async (target, envelope) => {
      delivered.push([target.session_id, envelope]);
      return { status: "accepted_by_transport" };
    }
  };
  const options = { hub: client, thread, store, registry, state, save() {} };
  const worker = createSessionWorker(options);
  const sent = await call("hail_send", { to: "hail-main", text: "untrusted-text" });
  await worker.poll();
  assert.equal(state.cursor, undefined);
  upsertSession(store.db, agent);
  await worker.poll();
  await worker.poll();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0][0], thread);
  assert.ok(!delivered[0][1].includes("untrusted-text"));
  assert.ok(delivered[0][1].includes("hail reply --ask " + sent.id));
  const ref = { message_id: sent.id };
  assert.equal((await call("hail_fetch", ref)).delivery, "fetched");
  const m = await readMessageById(store, agent, sent.id);
  await worker.poll();
  assert.equal((await call("hail_fetch", ref)).delivery, "room_acked");
  const result = await dispatchMessage(store, registry, agent, {
    to: m.from_session, text: "answer", askId: m.message_id, replyToId: m.message_id
  });
  assert.equal(result.ok, true);
  const resumed = createSessionWorker(options);
  await resumed.poll();
  await resumed.poll();
  const { messages } = await call("hail_inbox");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "answer");
  assert.equal(messages[0].reply_to_id, sent.id);
  assert.ok(getMessage(store.db, result.message_id).read_at);
  assert.throws(() => createSessionWorker({ ...options, thread: "old-thread" }));
});
