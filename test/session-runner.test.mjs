// 持續性 Session：隔離 Hub 與暫存目錄，Codex queue 以假 registry 代替。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createMuseServer } from "../src/hub/muse-mcp.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import { createHubEventsClient } from "../src/hub/events-client.mjs";
import { createSessionRunner, bindSession, runSession, REQUIRED_CODEX_ARGS } from "../src/hub/session-runner.mjs";
import { createSessionChannel } from "../src/hub/muse-session.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { createSessionTools, createSessionMcp, boundThreads, SESSION_TOOLS } from "../src/hub/session-mcp.mjs";
import { openStore, upsertSession, getMessage } from "../src/store.mjs";
import { dispatchMessage } from "../src/router.mjs";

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
  let clock = Date.now();
  const registry = {
    get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: async (target, envelope) => {
      wakes.push({ thread: target.session_id, envelope });
      return { status: "accepted_by_transport", detail: "codex queue accepted the message" };
    }
  };
  const start = (useRegistry = registry) => createSessionRunner({ hub: client, address: ADDRESS, senders: SENDERS,
    store, registry: useRegistry, now: () => clock,
    binding: () => JSON.parse(fs.readFileSync(path.join(tmp, "session.json"), "utf8")).thread,
    load: key => JSON.parse(disk[key] || "{}"), save: (key, value) => { disk[key] = JSON.stringify(value); } });
  const threads = () => JSON.parse(fs.readFileSync(path.join(tmp, "session.json"), "utf8")).threads;
  const tools = createSessionTools({ store, registry, threads });
  const send = async (key, text) => (await client.send({ to: ADDRESS, from: SENDERS[key].sender,
    from_machine: SENDERS[key].sender.split("/")[0], text, expects_reply: true })).message_id;
  const replies = async key => {
    const out = [];
    for (const item of (await client.list({ to: SENDERS[key].inbox, limit: 50 })).items)
      out.push({ ...item, text: (await client.fetchMessage(item.message_id)).text });
    return out;
  };
  const delivery = id => hub.db.prepare("SELECT delivery_status s FROM hub_messages WHERE message_id=?").get(id).s;
  return { tmp, hub, store, registry, wakes, start, tools, send, replies, delivery,
    advance: ms => { clock += ms; }, state: key => JSON.parse(disk[key]) };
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
  const other = createSessionTools({ store: f.store, registry: f.registry, threads: () => ["other-thread"] });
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

const woken = f => f.wakes.filter(w => !w.thread.startsWith("external:"));
const local = (f, id) => getMessage(f.store.db, id);

test("codex queue 不可用時保留待投遞，恢復後通知一次", async t => {
  const f = await fixture(t);
  const before = process.env.CODEX_BIN;
  process.env.CODEX_BIN = path.join(f.tmp, "no-such-codex");
  t.after(() => { if (before === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = before; });
  const warn = t.mock.method(console, "warn", () => {});
  const broken = f.start(createHarnessRegistry());
  const id = await f.send("muse", "queue broken");
  await broken.poll();
  await broken.poll();
  assert.equal(warn.mock.calls.length, 1, "退避期間不重送");
  f.advance(60001);
  await broken.poll();
  assert.equal(local(f, id).delivery_status, "queued");
  assert.match(local(f, id).receipt_detail, /codex queue unavailable/);
  assert.ok(warn.mock.calls.length >= 2, "每次重送失敗都留紀錄");
  const runner = f.start();
  await runner.poll();
  await runner.poll();
  await runner.poll();
  assert.equal(woken(f).length, 1);
  assert.ok(woken(f)[0].envelope.includes("hail read " + id));
  assert.equal(local(f, id).delivery_status, "accepted_by_transport");
});

test("投遞途中接收程式消失，重啟後補送通知", async t => {
  const f = await fixture(t);
  const hang = { get: f.registry.get, deliver: () => new Promise(() => {}) };
  const id = await f.send("local", "killed mid notify");
  f.start(hang).poll();
  while (local(f, id)?.delivery_status !== "dispatching") await new Promise(r => setTimeout(r, 20));
  const runner = f.start();
  await runner.poll();
  await runner.poll();
  assert.equal(woken(f).length, 1);
});

test("換綁後舊 Thread 仍能回覆已投給它的信；未綁定過的不行", async t => {
  const f = await fixture(t);
  const runner = f.start();
  const id = await f.send("local", "before rebind");
  await runner.poll();
  bindSession({ store: f.store, thread: "thread-r3-b", pid: process.pid, cwd: f.tmp });
  await f.tools("hail_read", { message_id: id });
  await f.tools("hail_reply", { message_id: id, text: "from old thread" });
  await runner.poll();
  await runner.poll();
  assert.deepEqual((await f.replies("local")).map(m => m.reply_to_id), [id]);
});

test("非外部來源的信不可讀", async t => {
  const f = await fixture(t);
  upsertSession(f.store.db, { session_id: "peer-thread", name: "peer", harness: "codex", cwd: f.tmp, pid: process.pid });
  const res = await dispatchMessage(f.store, f.registry, { session_id: "peer-thread", name: "peer", harness: "codex", cwd: f.tmp },
    { to: "thread-r3-a", text: "internal" });
  await assert.rejects(f.tools("hail_read", { message_id: res.message_id }), /Unavailable/);
});

test("綁定要求受限啟動參數，啟動腳本逐項具備；輸入錯誤拒絕", async t => {
  const f = await fixture(t);
  const script = fs.readFileSync(new URL("../bin/hail-session-codex.sh", import.meta.url), "utf8")
    .replace(/\\\r?\n/g, " ").replace(/-c '([^']*)'/g, "-c $1").replace(/\s+/g, " ");
  for (const arg of REQUIRED_CODEX_ARGS) assert.ok(script.includes(" " + arg + " "), arg);
  const base = { store: f.store, thread: "thread-r3-a", pid: process.pid, cwd: f.tmp };
  bindSession({ ...base, commandLine: "codex " + REQUIRED_CODEX_ARGS.join(" ") });
  assert.throws(() => bindSession({ ...base, commandLine: "codex resume thread-r3-a" }), /受限/);
  assert.throws(() => bindSession({ ...base, commandLine: "codex " + REQUIRED_CODEX_ARGS.join(" ").replace("read-only", "danger-full-access") }), /read-only/);
  assert.throws(() => bindSession({ ...base, thread: "x" }), /bind/);
  assert.throws(() => bindSession({ ...base, pid: 0 }), /bind/);
});

test("本機 Gateway 的 channel 常數不變，既有檢查點可沿用", () => {
  const session = createSessionChannel({ address: "a/b", sender: "c/d", inbox: "c", peer: "p", hub: "hail-hub-muse" });
  assert.equal(session.label, "external:mcp:hail-hub-muse");
  assert.equal(session.requireAccept, false);
  const source = fs.readFileSync(new URL("../src/hub/muse-session.mjs", import.meta.url), "utf8");
  assert.match(source, /address: "local\/codex", sender: "muse\/muse", inbox: "muse",\s+peer: "external:muse:local", hub: "hail-hub-muse"/);
});

test("runSession：同一目錄只跑一個，重啟沿用檢查點不重複通知", async t => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.tmp, "hub.key"), "k".repeat(32));
  const config = extra => fs.writeFileSync(path.join(f.tmp, "session-config.json"), JSON.stringify({
    url: "http://127.0.0.1:" + f.hub.port, address: ADDRESS, tokenFile: path.join(f.tmp, "hub.key"),
    senders: SENDERS, ...extra }));
  config({ address: "yoda/codex" });
  // 帶逾時訊號：守衛失效時測試要失敗而不是卡住。
  await assert.rejects(runSession({ home: f.tmp, signal: AbortSignal.timeout(2000) }), /another worker/);
  config({});
  const id = await f.send("muse", "via runSession");
  const until = async check => { while (!check()) await new Promise(r => setTimeout(r, 50)); };
  const run = () => {
    const stop = new AbortController();
    const done = runSession({ home: f.tmp, registry: f.registry, signal: stop.signal, log() {} });
    return { stop: async () => { stop.abort(); await done; }, done };
  };
  const first = run();
  await until(() => fs.existsSync(path.join(f.tmp, "state-muse.json")) && woken(f).length === 1);
  await assert.rejects(runSession({ home: f.tmp, signal: AbortSignal.timeout(2000), registry: f.registry }),
    { code: "WORKER_LOCKED" });
  await first.stop();
  const state = JSON.parse(fs.readFileSync(path.join(f.tmp, "state-muse.json"), "utf8"));
  assert.ok(state.routes[id]);
  const second = run();
  await new Promise(r => setTimeout(r, 500));
  await second.stop();
  assert.equal(woken(f).length, 1);
});

test("一封持續通知失敗的信不堵住後續的信，重送指數退避", async t => {
  const f = await fixture(t);
  t.mock.method(console, "warn", () => {});
  let bad, tries = 0;
  const flaky = { get: f.registry.get, deliver: async (target, envelope) => {
    if (bad && envelope.includes(bad)) { tries++; return { status: "queued", detail: "refused" }; }
    return f.registry.deliver(target, envelope);
  } };
  bad = await f.send("local", "always fails");
  const runner = f.start(flaky);
  await runner.poll();
  const good = [await f.send("local", "second"), await f.send("local", "third")];
  for (let i = 0; i < 60; i++) { f.advance(60001); await runner.poll(); }
  for (const id of good) assert.equal(woken(f).filter(w => w.envelope.includes(id)).length, 1);
  assert.ok(tries >= 2 && tries <= 8, "一小時內重送次數受退避限制：" + tries);
});

test("通知回報失敗但 Thread 已讀已回時，回覆不需等它存活", async t => {
  const f = await fixture(t);
  t.mock.method(console, "warn", () => {});
  const id = await f.send("muse", "accepted but reported failed");
  const runner = f.start({ get: f.registry.get, deliver: async (target, envelope) =>
    target.session_id.startsWith("external:") ? f.registry.deliver(target, envelope) : { status: "queued", detail: "timeout" } });
  await runner.poll();
  await f.tools("hail_read", { message_id: id });
  await f.tools("hail_reply", { message_id: id, text: "done" });
  f.store.db.prepare("UPDATE sessions SET status='offline' WHERE session_id=?").run("thread-r3-a");
  await runner.poll();
  await runner.poll();
  assert.deepEqual((await f.replies("muse")).map(m => m.reply_to_id), [id]);
});

test("本機副本已接受或已讀時不重新排入 codex queue", async t => {
  const f = await fixture(t);
  const channel = createSessionChannel({ address: ADDRESS, sender: "muse/muse", inbox: "muse",
    peer: "external:muse:session", hub: "hail-hub-session", requireAccept: true });
  const message = { message_id: "11111111-2222-3333-4444-555555555555", text: "x", expects_reply: true };
  const call = () => channel.deliver({ store: f.store, registry: f.registry, thread: "thread-r3-a", message });
  await call();
  await call();
  assert.equal(woken(f).length, 1);
  await f.tools("hail_read", { message_id: message.message_id });
  f.store.db.prepare("UPDATE messages SET delivery_status='queued' WHERE message_id=?").run(message.message_id);
  await call();
  assert.equal(woken(f).length, 1);
});

test("舊格式 session.json 仍可讀回，重新 bind 併入舊值", async t => {
  const f = await fixture(t);
  const file = path.join(f.tmp, "session.json");
  fs.writeFileSync(file, JSON.stringify({ thread: "thread-old-1" }));
  bindSession({ store: f.store, thread: "thread-r3-a", pid: process.pid, cwd: f.tmp });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).threads, ["thread-old-1", "thread-r3-a"]);
  assert.deepEqual(boundThreads({ thread: "a" }), ["a"]);
});

test("綁定拒絕後加的放寬參數", async t => {
  const f = await fixture(t);
  const base = { store: f.store, thread: "thread-r3-a", pid: process.pid, cwd: f.tmp };
  for (const extra of ["--enable shell_tool", "--dangerously-bypass-approvals-and-sandbox", "--sandbox danger-full-access"])
    assert.throws(() => bindSession({ ...base, commandLine: `codex ${REQUIRED_CODEX_ARGS.join(" ")} ${extra}` }), /放寬/);
});

test("CLI bind 讀取程序參數並拒絕未受限的程序", { skip: process.platform !== "linux" }, async t => {
  const f = await fixture(t);
  const script = fileURLToPath(new URL("../src/hub/session-runner.mjs", import.meta.url));
  const res = spawnSync(process.execPath, [script, "bind", "thread-r3-a", String(process.pid)],
    { env: { ...process.env, HAIL_HOME: f.tmp }, encoding: "utf8" });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /受限/);
});
