// Gateway 故障矩陣。全部使用暫存目錄與隨機埠的隔離 Hub，不連接現用服務。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { startHubServer } from "../src/hub/server.mjs";
import { createHubEventsClient } from "../src/hub/events-client.mjs";
import { createMuseServer } from "../src/hub/muse-mcp.mjs";
import { createSessionWorker } from "../src/hub/muse-session.mjs";
import { acquireWorkerLock, createWorker, runWorker } from "../src/hub/muse-worker.mjs";
import { openStore, upsertSession, getMessage } from "../src/store.mjs";
import { readMessageById, dispatchMessage } from "../src/router.mjs";
import { runHook } from "../src/hooks.mjs";

const TOKEN = "x".repeat(36);

async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-life-"));
  const dbPath = path.join(tmp, "hub.db");
  let hub, muse, museUrl, port = 0;
  // Hub 與 Muse MCP 同在 VPS，離線與恢復一起發生；埠與資料庫保持不變。
  async function up() {
    hub = await startHubServer({ dbPath, port, mcpToken: "" });
    port = hub.port;
    muse = createMuseServer({ db: hub.db, token: TOKEN, log() {} });
    muse.listen(0, "127.0.0.1");
    await once(muse, "listening");
    museUrl = "http://127.0.0.1:" + muse.address().port + "/mcp";
  }
  async function down() {
    if (!hub) return;
    muse.closeAllConnections();
    muse.close();
    await hub.close();
    hub = null;
  }
  await up();
  const store = openStore(tmp);
  t.after(async () => {
    await down();
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const r = await fetch(museUrl, { method: "POST",
      headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const v = await r.json();
    if (v.error) throw Error(String(v.error.code));
    return v.result.structuredContent;
  };
  const agent = id => ({ session_id: id, name: id, harness: "codex", cwd: tmp, status: "working", pid: process.pid });
  const online = id => upsertSession(store.db, agent(id));
  const offline = id => store.db.prepare("UPDATE sessions SET status='offline' WHERE session_id=?").run(id);
  const wakes = [];
  const registry = {
    get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: async (target, envelope) => {
      wakes.push({ thread: target.session_id, id: /hail read ([\w-]+)/.exec(envelope)?.[1] ?? envelope });
      return { status: "accepted_by_transport", detail: "codex queue accepted the message" };
    }
  };
  // disk 模擬 muse-worker.json：每次重啟都從最後一次落盤內容還原。
  let disk = "{}", clock = Date.now();
  const hubUrl = () => "http://127.0.0.1:" + port;
  // Hub 同埠重啟後，避免 fetch 重用已斷線的 keep-alive 連線。
  const client = () => createHubEventsClient({ url: hubUrl(), headers: { connection: "close" } });
  const start = ({ thread = "thread-a", binding, hubClient = client() } = {}) => {
    const state = JSON.parse(disk);
    const worker = createSessionWorker({ hub: hubClient, store, registry, state, now: () => clock,
      thread: state.thread || thread, binding, save: v => { disk = JSON.stringify(v); } });
    return worker;
  };
  const read = (id, thread = "thread-a") => readMessageById(store, agent(thread), id);
  const reply = async (id, thread = "thread-a", text = "answer") => {
    const m = getMessage(store.db, id);
    return dispatchMessage(store, registry, agent(thread), { to: m.from_session, text, askId: id, replyToId: id });
  };
  const receipt = async id => (await call("hail_fetch", { message_id: id })).delivery;
  const inbox = async () => (await call("hail_inbox")).messages;
  // 逐案保存 ID、游標、收件 Thread、喚醒次數和回條。
  const record = async (label, ids) => {
    const state = JSON.parse(disk);
    const rows = [];
    for (const id of ids) {
      const local = getMessage(store.db, id);
      rows.push({ id, thread: local?.to_session ?? state.waiting?.[id]?.owner ?? null,
        wakes: wakes.filter(w => w.id === id).length, local: local?.delivery_status ?? null,
        hub: hub ? hub.db.prepare("SELECT delivery_status s FROM hub_messages WHERE message_id=?").get(id)?.s ?? null : "offline" });
    }
    t.diagnostic(JSON.stringify({ label, cursor: state.cursor ?? "", rows }));
  };
  return { tmp, up, down, call, store, agent, online, offline, registry, wakes, client, start, read, reply,
    receipt, inbox, record, hubUrl, disk: () => JSON.parse(disk), setDisk: v => { disk = JSON.stringify(v); },
    advance: ms => { clock += ms; }, db: () => hub.db };
}

const send = async (f, n) => {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push((await f.call("hail_send", { to: "hail-main", text: "m" + i })).message_id);
  return ids;
};

test("C1 Gateway 離線時 Muse 寄信，恢復後逐筆投遞一次且未讀不 ACK", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  const ids = await send(f, 5);
  await f.record("gateway-offline", ids);
  const worker = f.start();
  await worker.poll();
  await worker.poll();
  assert.equal(f.wakes.length, 3, "每分鐘最多喚醒 3 次");
  f.advance(60001);
  await worker.poll();
  await worker.poll();
  assert.deepEqual(f.wakes.map(w => w.id), ids);
  for (const id of ids) assert.equal(await f.receipt(id), "fetched");
  await f.record("recovered", ids);
});

test("C2 VPS 離線時本機回覆保留，恢復後只送達一次；回應遺失與 Muse 重送不重複", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  const [id] = await send(f, 1);
  const worker = f.start();
  await worker.poll();
  await f.read(id);
  const sent = await f.reply(id);
  await f.down();
  await assert.rejects(worker.poll());
  assert.equal(getMessage(f.store.db, sent.message_id).read_at, null);
  await f.record("vps-offline", [id, sent.message_id]);
  await f.up();
  await worker.poll();
  await worker.poll();
  assert.deepEqual((await f.inbox()).map(m => m.id), [sent.message_id]);
  assert.equal(await f.receipt(id), "room_acked");

  // Hub 已收件但回應遺失
  const second = (await f.reply(id, "thread-a", "again")).message_id;
  const lossy = f.client(), original = lossy.send;
  lossy.send = async args => { await original(args); throw Error("response lost"); };
  await assert.rejects(f.start({ hubClient: lossy }).poll(), /response lost/);
  assert.equal(getMessage(f.store.db, second).read_at, null);
  await f.start().poll();
  assert.equal((await f.inbox()).filter(m => m.id === second).length, 1);
  assert.ok(getMessage(f.store.db, second).read_at);

  const args = { to: "hail-main", text: "retry", idempotency_key: "key-1" };
  const first = await f.call("hail_send", args);
  assert.equal((await f.call("hail_send", args)).message_id, first.message_id);
  await f.record("vps-recovered", [id, sent.message_id, second]);
});

test("C3 入列、投遞未讀、已讀未確認三個時點重啟，重播與 ACK 正確", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  const [id] = await send(f, 1);
  await f.down();
  await f.up();
  await f.record("enqueued-restart", [id]);
  await f.start().poll();
  assert.equal(f.wakes.length, 1);

  await f.down();
  await f.up();
  await f.start().poll();
  assert.equal(f.wakes.length, 1);
  assert.equal(await f.receipt(id), "fetched");
  await f.record("delivered-unread-restart", [id]);

  await f.read(id);
  const failing = f.client();
  failing.ackMessage = async () => { throw Error("network"); };
  await assert.rejects(f.start({ hubClient: failing }).poll(), /network/);
  assert.equal(await f.receipt(id), "fetched");
  await f.down();
  await f.up();
  await f.start().poll();
  assert.equal(await f.receipt(id), "room_acked");
  assert.equal(f.wakes.length, 1);
  await f.record("read-unacked-restart", [id]);
});

test("C4 codex queue 進行中被強制終止，重啟後信件可追回且不重送", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  const [id] = await send(f, 1);
  const stateFile = path.join(f.tmp, "worker-state.json");
  const script = fileURLToPath(new URL("./fixtures/gateway-crash-child.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, f.hubUrl(), f.tmp, stateFile, "thread-a"],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  t.after(() => child.kill("SIGKILL"));
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  assert.equal(line, "dispatching");
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
  assert.equal(getMessage(f.store.db, id).delivery_status, "dispatching");

  f.setDisk(JSON.parse(fs.readFileSync(stateFile, "utf8")));
  const worker = f.start();
  await worker.poll();
  await worker.poll();
  await f.record("killed-during-queue", [id]);
  assert.equal(f.wakes.length, 0, "無法確認 queue 是否接受，不得再次喚醒");
  assert.equal(await f.receipt(id), "fetched", "未讀不可 ACK");
  const hook = runHook(f.store, f.agent("thread-a"), { event: "PostToolUse" });
  assert.deepEqual(hook.messages.map(m => m.message_id), [id]);
  await worker.poll();
  assert.equal(await f.receipt(id), "room_acked");
});

test("C5 換綁、舊 Thread 結束與重送交錯，舊信仍屬舊收件者", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  f.online("thread-b");
  let bound = "thread-a";
  const worker = f.start({ binding: () => bound });
  const args = { to: "hail-main", text: "old", idempotency_key: "old-1" };
  const old = (await f.call("hail_send", args)).message_id;
  f.offline("thread-a");
  bound = "thread-b";
  await worker.poll();
  assert.equal((await f.call("hail_send", args)).message_id, old);
  const fresh = (await f.call("hail_send", { to: "hail-main", text: "new" })).message_id;
  await worker.poll();
  const restarted = f.start({ binding: () => bound });
  await restarted.poll();
  assert.deepEqual(f.wakes, [{ thread: "thread-b", id: fresh }]);
  assert.equal(f.disk().waiting[old].owner, "thread-a");
  await f.record("old-thread-gone", [old, fresh]);

  f.online("thread-a");
  await restarted.poll();
  await restarted.poll();
  assert.deepEqual(f.wakes, [{ thread: "thread-b", id: fresh }, { thread: "thread-a", id: old }]);
  await f.record("old-thread-resumed", [old, fresh]);
});

test("C6 Hub 上已不存在的訊息不得卡住其他收件與回覆", async t => {
  const f = await fixture(t);
  f.online("thread-a");
  const worker = f.start();
  const [gone] = await send(f, 1);
  await worker.poll();
  await f.read(gone);
  const [kept] = await send(f, 1);
  f.db().prepare("DELETE FROM hub_messages WHERE message_id=?").run(gone);
  await worker.poll();
  await worker.poll();
  assert.equal(await f.receipt(kept), "fetched");

  // 尚未投遞就消失
  f.offline("thread-a");
  f.advance(60001);
  const [lost, next] = await send(f, 2);
  let bound = "thread-b";
  f.online("thread-b");
  const rebinding = f.start({ binding: () => bound });
  await rebinding.poll();
  f.db().prepare("DELETE FROM hub_messages WHERE message_id=?").run(lost);
  f.online("thread-a");
  await rebinding.poll();
  assert.equal(await f.receipt(next), "fetched");
  assert.equal(f.disk().waiting[lost], undefined);
  await f.record("missing-on-hub", [gone, kept, lost, next]);
});

test("C7 Yoda Worker：Hub 中斷與重啟後沿用已落盤回覆，不重跑回合", async t => {
  const f = await fixture(t);
  const id = (await f.call("hail_send", { to: "hail-yoda", text: "question" })).message_id;
  let disk = "{}", turns = 0;
  const start = hub => createWorker({ hub, address: "yoda/codex", state: JSON.parse(disk),
    save: v => { disk = JSON.stringify(v); }, wake: async () => "turn " + ++turns });
  const broken = f.client();
  broken.send = async () => { throw Error("hub offline"); };
  await assert.rejects(start(broken).poll(), /hub offline/);
  await f.down();
  await f.up();
  const failing = f.client();
  failing.ackMessage = async () => { throw Error("network"); };
  await assert.rejects(start(failing).poll(), /network/);
  await start(f.client()).poll();
  await start(f.client()).poll();
  assert.equal(turns, 1);
  assert.deepEqual((await f.inbox()).map(m => m.text), ["turn 1"]);
  assert.equal(await f.receipt(id), "room_acked");
  t.diagnostic(JSON.stringify({ label: "yoda", id, turns, state: JSON.parse(disk) }));
});

test("C8 同一狀態目錄只允許一個 Worker，持有者被終止後可接手", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-lock-"));
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); fs.rmSync(tmp, { recursive: true, force: true }); });
  process.chdir(tmp);
  const moduleUrl = new URL("../src/hub/muse-worker.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `const { acquireWorkerLock } = await import(${JSON.stringify(moduleUrl)});
     globalThis.release = acquireWorkerLock(); console.log("locked"); setInterval(() => {}, 1000);`],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  t.after(() => child.kill("SIGKILL"));
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  assert.equal(line, "locked");
  assert.throws(acquireWorkerLock, { code: "WORKER_LOCKED" });
  // 上鎖失敗要發生在讀憑證、讀游標與連 Hub 之前。
  await assert.rejects(runWorker("yoda/codex", { credential: "unused", signal: AbortSignal.abort() }),
    { code: "WORKER_LOCKED" });
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
  acquireWorkerLock()();
});
