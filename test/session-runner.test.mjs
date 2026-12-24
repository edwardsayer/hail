// 持續性 Session：隔離 Hub 與暫存目錄，Codex queue 以假 registry 代替。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createMuseServer } from "../src/hub/muse-mcp.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import { createHubEventsClient } from "../src/hub/events-client.mjs";
import { createSessionRunner, bindSession } from "../src/hub/session-runner.mjs";
import { createSessionTools, createSessionMcp, SESSION_TOOLS } from "../src/hub/session-mcp.mjs";
import { openStore, upsertSession, getMessage } from "../src/store.mjs";

const ADDRESS = "yoda/session";
const SENDERS = { muse: { sender: "muse/muse", inbox: "muse" }, local: { sender: "local/r3", inbox: "local/r3" } };

async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-sess-"));
  const hub = await startHubServer({ dbPath: path.join(tmp, "hub.db"), port: 0, mcpToken: "" });
  const store = openStore(tmp);
  t.after(async () => { await hub.close(); store.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const client = createHubEventsClient({ url: "http://127.0.0.1:" + hub.port, headers: { connection: "close" } });
  bindSession({ store, thread: "thread-r3-a", pid: process.pid, cwd: tmp });
  const wakes = [], disk = {};
  const registry = {
    get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: async (target, envelope) => {
      wakes.push({ thread: target.session_id, envelope });
      return { status: "accepted_by_transport", detail: "codex queue accepted the message" };
    }
  };
  const start = () => createSessionRunner({ hub: client, address: ADDRESS, senders: SENDERS, store, registry,
    binding: () => JSON.parse(fs.readFileSync(path.join(tmp, "session.json"), "utf8")).thread,
    load: key => JSON.parse(disk[key] || "{}"), save: (key, value) => { disk[key] = JSON.stringify(value); } });
  const tools = createSessionTools({ store, registry, thread: () => "thread-r3-a" });
  const send = async (key, text) => (await client.send({ to: ADDRESS, from: SENDERS[key].sender,
    from_machine: SENDERS[key].sender.split("/")[0], text, expects_reply: true })).message_id;
  const replies = async key => {
    const out = [];
    for (const item of (await client.list({ to: SENDERS[key].inbox, limit: 50 })).items)
      out.push({ ...item, text: (await client.fetchMessage(item.message_id)).text });
    return out;
  };
  const delivery = id => hub.db.prepare("SELECT delivery_status s FROM hub_messages WHERE message_id=?").get(id).s;
  return { tmp, hub, store, registry, wakes, start, tools, send, replies, delivery };
}

test("兩個來源各往返兩輪，進同一個 Thread 且 reply_to_id 對應；重啟不重複投遞", async t => {
  const f = await fixture(t);
  let runner = f.start();
  for (const key of Object.keys(SENDERS)) {
    for (const round of [1, 2]) {
      const id = await f.send(key, `${key} round ${round}`);
      await runner.poll();
      assert.ok(f.wakes.at(-1).envelope.includes("hail read " + id));
      assert.ok(!f.wakes.at(-1).envelope.includes(`${key} round`), "正文不進指標");
      await runner.poll();
      assert.equal(f.delivery(id) === "room_acked", false, "未讀不 ACK");
      assert.equal((await f.tools("hail_read", { message_id: id })).text, `${key} round ${round}`);
      await f.tools("hail_reply", { message_id: id, text: `re ${key} ${round}` });
      await assert.rejects(f.tools("hail_reply", { message_id: id, text: "again" }), /Already replied/);
      runner = f.start();
      await runner.poll();
      await runner.poll();
      assert.equal(f.delivery(id), "room_acked");
      const got = (await f.replies(key)).filter(m => m.reply_to_id === id);
      assert.deepEqual(got.map(m => m.text), [`re ${key} ${round}`]);
    }
  }
  // 回覆寫往外部收件者時也會經過 registry；只有非 external 目標才是喚醒 Thread。
  const woken = f.wakes.filter(w => !w.thread.startsWith("external:"));
  assert.deepEqual(woken.map(w => w.thread), Array(4).fill("thread-r3-a"));
});

test("Codex 程序不在時不投遞，重新綁定同一 Thread 後補投一次", async t => {
  const f = await fixture(t);
  f.store.db.prepare("UPDATE sessions SET pid=? WHERE session_id=?").run(2 ** 22 + 1, "thread-r3-a");
  const runner = f.start();
  const id = await f.send("local", "while down");
  await runner.poll();
  assert.equal(f.wakes.length, 0);
  bindSession({ store: f.store, thread: "thread-r3-a", pid: process.pid, cwd: f.tmp });
  await runner.poll();
  await runner.poll();
  assert.equal(f.wakes.length, 1);
  assert.equal(getMessage(f.store.db, id).to_session, "thread-r3-a");
});

test("受限工具只能讀、回自己 Thread 的外部信", async t => {
  const f = await fixture(t);
  const runner = f.start();
  const id = await f.send("muse", "hello");
  await runner.poll();
  await assert.rejects(f.tools("hail_reply", { message_id: id, text: "x" }), /Read the message first/);
  await assert.rejects(f.tools("hail_read", { message_id: id.slice(0, 8) }), /Unavailable/);
  await assert.rejects(f.tools("hail_read", {}), /Unavailable/);
  upsertSession(f.store.db, { session_id: "other-thread", name: "other", harness: "codex", cwd: f.tmp, pid: process.pid });
  const other = createSessionTools({ store: f.store, registry: f.registry, thread: () => "other-thread" });
  await assert.rejects(other("hail_read", { message_id: id }), /Unavailable/);
  assert.deepEqual(SESSION_TOOLS.map(x => x.name), ["hail_read", "hail_reply"]);
  const rpc = createSessionMcp(f.tools);
  const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shell", arguments: {} } });
  assert.equal(res.body.result.isError, true);
});

test("Muse MCP 加開 Session 別名後可往返；未設定時拒絕該收件人", async t => {
  const f = await fixture(t);
  const token = "x".repeat(36);
  const connect = async sessionPeer => {
    const server = createMuseServer({ db: f.hub.db, token, log() {}, sessionPeer });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    return async (name, args = {}) => {
      const r = await fetch("http://127.0.0.1:" + server.address().port + "/mcp", { method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json", connection: "close" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      const v = await r.json();
      if (v.error) throw Error(String(v.error.code));
      return v.result.structuredContent;
    };
  };
  const plain = await connect();
  await assert.rejects(plain("hail_send", { to: "hail-yoda-session", text: "x" }), /-32602/);
  assert.equal((await plain("hail_who")).aliases["hail-yoda-session"], undefined);
  assert.throws(() => createMuseServer({ db: f.hub.db, token, sessionPeer: "hail-yoda=yoda/other" }), /session peer/);
  const muse = await connect("hail-yoda-session=" + ADDRESS);
  const runner = f.start();
  const { id } = await muse("hail_send", { to: "hail-yoda-session", text: "from muse", expects_reply: true });
  await runner.poll();
  await f.tools("hail_read", { message_id: id });
  await f.tools("hail_reply", { message_id: id, text: "back to muse" });
  await runner.poll();
  const { messages } = await muse("hail_inbox");
  assert.deepEqual(messages.map(m => [m.text, m.reply_to_id]), [["back to muse", id]]);
  assert.equal((await muse("hail_fetch", { message_id: id })).delivery, "room_acked");
});
