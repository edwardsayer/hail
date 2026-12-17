import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore, insertMessage, getMessage } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { startRemoteRelay } from "../src/remote/connect.mjs";
import { createTransportRegistry } from "../src/adapters/transport/registry.mjs";
import {
  readRelayState,
  writeRelayState,
  inspectMcp2cli,
} from "../src/adapters/transport/mcp.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { dispatchMessage, drainInbox, readMessageById, registerAgent } from "../src/router.mjs";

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
    env: {
      ...process.env,
      HAIL_HOME: home,
      ...extraEnv,
    },
    encoding: "utf8",
    windowsHide: true,
  });
}

// 模擬 mcp2cli（MCP 2026-07-28 Server 的 CLI 邊緣）：hub 狀態存於 --state 指定的 JSON 檔。
const MOCK_MCP2CLI = `
import fs from "node:fs";

const argv = process.argv.slice(2);
let stateFile = null;
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--state") { stateFile = argv[++i]; } else rest.push(argv[i]);
}
const [hub, sub, ...subArgs] = rest;

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return { next: 1, messages: [], acks: [], members: {} }; }
}
function writeState(state) {
  const tmp = stateFile + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, stateFile);
}
function cursorNum(cursor) {
  const m = /^c(\\d+)$/.exec(String(cursor || ""));
  return m ? Number(m[1]) : 0;
}
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", () => resolve(data));
  });
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

if (sub === "events" && subArgs[0] === "poll") {
  let cursor = "";
  let limit = 50;
  for (let i = 1; i < subArgs.length; i++) {
    if (subArgs[i] === "--cursor") cursor = subArgs[++i];
    else if (subArgs[i] === "--limit") limit = Number(subArgs[++i]) || 50;
  }
  const state = readState();
  const from = cursorNum(cursor);
  const pending = (state.messages || []).filter((m) => cursorNum(m.cursor) > from);
  const batch = pending.slice(0, limit);
  for (const entry of batch) emit({ event: "message", cursor: entry.cursor, message: entry.message });
  const last = batch.length > 0 ? batch[batch.length - 1].cursor : cursor;
  emit({ event: "poll_end", cursor: last, hasMore: pending.length > batch.length });
  process.exit(0);
} else if (sub === "events" && subArgs[0] === "stream") {
  let cursor = "";
  for (let i = 1; i < subArgs.length; i++) {
    if (subArgs[i] === "--cursor") cursor = subArgs[++i];
  }
  let last = cursorNum(cursor);
  let dropped = 0;
  let signaled = false;
  const tick = () => {
    let cur;
    try { cur = readState(); } catch { return; }
    if (cur.stream_kill) process.exit(1);
    const dropLimit = cur.drop_after === null || cur.drop_after === undefined ? Infinity : Number(cur.drop_after);
    const fresh = (cur.messages || []).filter((m) => cursorNum(m.cursor) > last);
    for (const entry of fresh.slice(0, 3)) {
      emit({ event: "message", cursor: entry.cursor, message: entry.message });
      last = cursorNum(entry.cursor);
      dropped += 1;
      if (dropped >= dropLimit) process.exit(1);
    }
    if (!signaled) {
      signaled = true;
      // 首次 tick 完成（含任何 backlog 發送）才視為 stream 就緒
      emit({ event: "stream_ready", cursor: "c" + last });
    }
  };
  tick();
  setInterval(tick, 30);
  process.on("SIGTERM", () => process.exit(0));
} else if (sub === "room_send") {
  const payload = JSON.parse((await readStdin()) || "{}");
  const fresh = readState();
  const n = Number(fresh.next || 1);
  const cursor = "c" + n;
  const messageId = payload.messageId || payload.message_id || ("hubmsg-" + hub + "-" + n);
  const askId = payload.askId || (payload.expectsReply ? "ask-" + messageId.slice(0, 8) : null);
  const message = {
    message_id: messageId,
    ask_id: askId,
    reply_to_id: payload.replyToId || null,
    from_session: payload.fromSession || "",
    from_name: payload.from || "hub",
    to_name: payload.to,
    room: payload.room || "global",
    text: payload.text || "",
    expects_reply: Boolean(payload.expectsReply),
    hop_count: payload.hopCount ?? 1,
    max_hops: payload.maxHops ?? 5,
    created_at: Date.now(),
    queued_at_relay: Date.now(),
  };
  fresh.messages = [...(fresh.messages || []), { cursor, message }];
  fresh.next = n + 1;
  writeState(fresh);
  emit({ ok: true, message_id: messageId, ask_id: askId, cursor, delivery: "queued_at_relay", queued_at_relay: message.queued_at_relay });
  process.exit(0);
} else if (sub === "room_ack") {
  const id = subArgs[0];
  const fresh = readState();
  fresh.acks = Array.isArray(fresh.acks) ? fresh.acks : [];
  if (!fresh.acks.includes(id)) fresh.acks.push(id);
  writeState(fresh);
  emit({ ok: true, message_id: id });
  process.exit(0);
} else if (sub === "events" && subArgs[0] === "heartbeat") {
  const payload = JSON.parse((await readStdin()) || "{}");
  const fresh = readState();
  fresh.members = fresh.members || {};
  fresh.members[payload.node || "node"] = { ...payload, at: Date.now() };
  writeState(fresh);
  emit({ ok: true });
  process.exit(0);
} else {
  process.stderr.write("unknown mock mcp2cli subcommand: " + sub + " " + subArgs.join(" ") + "\\n");
  process.exit(2);
}
`;

function readHub(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { next: 1, messages: [], acks: [], members: {} };
  }
}

function writeHub(file, state) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function appendHubMessage(
  file,
  {
    message_id,
    to,
    from = "cloudbot",
    text,
    expects_reply = false,
    ask_id = null,
    reply_to_id = null,
    hop_count = 1,
    max_hops = 5,
    room = "global",
    created_at = Date.now(),
    sensitivity_labels = [],
  }
) {
  const state = readHub(file);
  const n = Number(state.next || 1);
  const cursor = `c${n}`;
  const msgId = message_id || `hubmsg-${n}`;
  state.messages = state.messages || [];
  state.messages.push({
    cursor,
    message: {
      message_id: msgId,
      ask_id,
      reply_to_id,
      from_session: from,
      from_name: from,
      to_name: to,
      room,
      text,
      expects_reply,
      hop_count,
      max_hops,
      created_at,
      queued_at_relay: created_at,
      ...(sensitivity_labels.length > 0 ? { sensitivity_labels } : {}),
    },
  });
  state.next = n + 1;
  writeHub(file, state);
  return { cursor, message_id: msgId };
}

function mcpMachineCommand(mockPath, stateFile) {
  return `"${process.execPath}" "${mockPath}" --state "${stateFile}"`;
}

test("mcp transport is optional: missing mcp2cli reports unavailable without affecting ssh/via or doctor health", async () => {
  const home = makeTempDir("hail-mcp-optional-");
  const prev = process.env.HAIL_MCP2CLI;
  const missing = path.join(home, "no-such-mcp2cli");
  process.env.HAIL_MCP2CLI = missing;
  try {
    const registry = createTransportRegistry();
    const list = registry.list();
    const byId = Object.fromEntries(list.map((r) => [r.id, r]));
    assert.deepEqual(Object.keys(byId).sort(), ["mcp", "ssh", "via"]);
    assert.equal(byId.ssh.available, true);
    assert.equal(byId.via.available, true);
    assert.equal(byId.mcp.available, false);
    assert.equal(byId.mcp.reserved, false);
    assert.match(byId.mcp.reason, /mcp2cli/);

    const store = openStore(home);
    store.close();
    const report = runDoctor({ explicitHome: home, env: { ...process.env, HAIL_MCP2CLI: missing } });
    assert.equal(report.optional.mcp2cli.available, false);
    assert.equal(report.optional.mcp2cli.command, missing);
    assert.equal(report.ok, true);
    assert.notEqual(report.status, "error");

    const out = runCli(home, ["transports", "list", "--json"], { HAIL_MCP2CLI: missing });
    const parsed = JSON.parse(out);
    const mcpInfo = parsed.find((r) => r.id === "mcp");
    assert.equal(mcpInfo.available, false);
    assert.equal(parsed.find((r) => r.id === "ssh").available, true);

    // 缺 mcp2cli 時 mcp machine 仍可設定，但 send 誠實回 unavailable（不影響其他 transport）
    addMachine({ name: "hub", transport: "mcp", hub: "testhub", explicitHome: home });
    const res = await registry.send(
      "hub",
      { op: "send", from: "a", to: "b", text: "hi", expectsReply: false },
      { explicitHome: home }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, "unavailable");
    assert.equal(inspectMcp2cli({ env: { ...process.env, HAIL_MCP2CLI: missing } }).available, false);

    // 有設定 mcp2cli（可執行檔存在）→ available true
    const okInfo = inspectMcp2cli({ env: { ...process.env, HAIL_MCP2CLI: `"${process.execPath}" mock` } });
    assert.equal(okInfo.available, true);
  } finally {
    if (prev === undefined) delete process.env.HAIL_MCP2CLI;
    else process.env.HAIL_MCP2CLI = prev;
    cleanupDirs([home]);
  }
});

test("PoC-2: mcp relay polls offline backlog (pointer envelope + DIFC taint), persists cursor, dedupes on replay, and reconnects to catch missed events", async () => {
  const home = makeTempDir("hail-mcp-poc2-");
  const fixtureDir = makeTempDir("hail-mcp-fixture-");
  const stateFile = path.join(home, "hub-state.json");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const store = openStore(home);
  let relay = null;
  try {
    const mockPath = writeFixture(fixtureDir, "mock-mcp2cli.mjs", MOCK_MCP2CLI);
    writeHub(stateFile, { next: 1, messages: [], acks: [], members: {} });
    addMachine({
      name: "mockhub",
      transport: "mcp",
      hub: "testhub",
      mcp2cli: mcpMachineCommand(mockPath, stateFile),
      explicitHome: home,
    });

    const laptopPi = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    registerAgent(store, laptopPi, { status: "idle" });

    // 離線期間（relay 未啟動）Hub 累積兩則訊息
    appendHubMessage(stateFile, {
      message_id: "hub-m1",
      to: "pi-worker",
      text: "offline hello 1",
      expects_reply: false,
    });
    appendHubMessage(stateFile, {
      message_id: "hub-m2",
      to: "pi-worker",
      text: "offline hello 2",
      expects_reply: true,
      ask_id: "ask-hub-2",
    });

    const events = [];
    relay = startRemoteRelay({
      machineName: "mockhub",
      localMachine: "laptop",
      explicitHome: home,
      registry: harnessRegistry,
      onEvent: (e) => events.push(e),
    });

    // 1) 先 poll 排空離線 backlog：Pointer Envelope + DIFC taint + 保留 hub message_id
    const inbox = await waitFor(() => {
      const rows = drainInbox(store, laptopPi);
      return rows.length >= 2 ? rows : null;
    });
    assert.deepEqual(
      inbox.map((m) => m.message_id),
      ["hub-m1", "hub-m2"]
    );
    for (const m of inbox) {
      assert.equal(m.envelope_mode, "pointer");
      assert.ok(m.sensitivity_labels.includes("external:mcp:testhub"), `missing taint: ${JSON.stringify(m.sensitivity_labels)}`);
      assert.equal(m.delivery_status, "accepted_by_transport");
      assert.equal(m.from_name, "mockhub/cloudbot");
      assert.equal(typeof m.relayed_at, "number");
      assert.equal(typeof m.queued_at_relay, "number");
    }
    assert.equal(inbox[1].ask_id, "ask-hub-2");
    assert.equal(inbox[1].expects_reply, true);
    // 接收者（sender 被標記 taint）也被記錄在 sender session 上
    const remoteSender = store.db.prepare("SELECT taint_labels_json FROM sessions WHERE session_id LIKE 'mockhub/%' LIMIT 1").get();
    assert.ok(remoteSender && remoteSender.taint_labels_json.includes("external:mcp:testhub"));

    // 2) 游標持久化到 ~/.hail/relays/<hub>.json（last_cursor + pending_acks）
    await waitFor(() => readRelayState("testhub", home).pending_acks.length === 2);
    const st = readRelayState("testhub", home);
    assert.equal(st.last_cursor, "c2");
    assert.deepEqual([...st.pending_acks].sort(), ["hub-m1", "hub-m2"]);
    assert.ok(fs.existsSync(path.join(home, "relays", "testhub.json")));

    // 3) 心跳：輕量 Hub 成員名單同步（立即一次）
    await waitFor(() => (readHub(stateFile).members || {}).laptop);
    const member = readHub(stateFile).members.laptop;
    assert.equal(member.node, "laptop");
    assert.ok(member.local_sessions.some((s) => s.name === "pi-worker"));

    // 4) 串流連上後：Hub 推送即時訊息；模擬串流斷線（drop_after=1 → 送出一則後退出）
    const hubState = readHub(stateFile);
    hubState.drop_after = 1;
    writeHub(stateFile, hubState);
    appendHubMessage(stateFile, {
      message_id: "hub-m3",
      to: "pi-worker",
      text: "live hello 3",
      expects_reply: false,
    });
    await waitFor(() => {
      const rows = drainInbox(store, laptopPi);
      return rows.length >= 3 ? rows : null;
    });
    await waitFor(() => events.some((e) => e.type === "connected"));
    const reconnects = await waitFor(() => {
      const list = events.filter((e) => e.type === "reconnecting");
      return list.length >= 1 ? list : null;
    });
    assert.equal(reconnects[0].attempt, 1);
    assert.ok(reconnects[0].delayMs >= 1);

    // 5) 斷線期間 Hub 再累積 m4/m5（離線暫存）→ 重連後 poll --cursor c3 補收不漏不重
    appendHubMessage(stateFile, {
      message_id: "hub-m4",
      to: "pi-worker",
      text: "offline hello 4",
      expects_reply: false,
    });
    appendHubMessage(stateFile, {
      message_id: "hub-m5",
      to: "pi-worker",
      text: "offline hello 5",
      expects_reply: false,
    });
    const all = await waitFor(() => {
      const rows = drainInbox(store, laptopPi);
      return rows.length >= 5 ? rows : null;
    });
    assert.deepEqual(
      all.map((m) => m.message_id),
      ["hub-m1", "hub-m2", "hub-m3", "hub-m4", "hub-m5"]
    );
    await waitFor(() => readRelayState("testhub", home).last_cursor === "c5");
    const countRows = () =>
      Number(store.db.prepare("SELECT COUNT(*) AS cnt FROM messages WHERE to_name = ?").get("pi-worker").cnt);
    assert.equal(countRows(), 5);

    // 6) 游標回捲（模擬處理到一半崩潰）→ 重送 m2..m5 必須全部以 message_id 去重（INSERT OR IGNORE 等價）
    await relay.stop();
    relay = null;
    const stRewind = readRelayState("testhub", home);
    stRewind.last_cursor = "c1";
    writeRelayState("testhub", stRewind, home);
    const duplicateEvents = [];
    relay = startRemoteRelay({
      machineName: "mockhub",
      localMachine: "laptop",
      explicitHome: home,
      registry: harnessRegistry,
      onEvent: (e) => {
        if (e.type === "duplicate") duplicateEvents.push(e);
      },
    });
    await waitFor(() => readRelayState("testhub", home).last_cursor === "c5");
    await waitFor(() => duplicateEvents.length >= 4);
    assert.deepEqual(
      duplicateEvents.map((e) => e.message_id).sort(),
      ["hub-m2", "hub-m3", "hub-m4", "hub-m5"]
    );
    assert.equal(countRows(), 5);
    assert.equal(drainInbox(store, laptopPi).length, 5);
  } finally {
    await relay?.stop();
    store.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([home, fixtureDir]);
  }
});

test("dispatchMessage to an mcp machine uses mcp2cli room_send and enforces loop guard metadata", async () => {
  const home = makeTempDir("hail-mcp-send-");
  const fixtureDir = makeTempDir("hail-mcp-send-fixture-");
  const stateFile = path.join(home, "hub-state.json");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const store = openStore(home);
  try {
    const mockPath = writeFixture(fixtureDir, "mock-mcp2cli.mjs", MOCK_MCP2CLI);
    writeHub(stateFile, { next: 1, messages: [], acks: [], members: {} });
    addMachine({
      name: "mockhub",
      transport: "mcp",
      hub: "testhub",
      mcp2cli: mcpMachineCommand(mockPath, stateFile),
      explicitHome: home,
    });
    const sender = { session_id: "agy-send-1", name: "agy-lead", harness: "antigravity", cwd: "D:/app" };
    const senderSession = registerAgent(store, sender, { status: "idle" });

    const askRes = await dispatchMessage(store, harnessRegistry, sender, {
      to: "mockhub/cloudbot",
      text: "outbound via hub",
      expectsReply: true,
    });
    assert.equal(askRes.ok, true, `askRes failed: ${JSON.stringify(askRes)}`);
    assert.equal(askRes.remote, "mockhub");
    assert.equal(askRes.transport, "mcp");
    assert.equal(askRes.delivery, "queued_at_relay");
    assert.equal(askRes.expects_reply, true);
    assert.match(askRes.ask_id, /^ask-/);
    assert.equal(askRes.loop_guard_capped, false);

    const afterAsk = readHub(stateFile).messages.at(-1);
    assert.equal(afterAsk.message.to_name, "cloudbot");
    assert.equal(afterAsk.message.text, "outbound via hub");
    assert.equal(afterAsk.message.expects_reply, true);
    assert.equal(afterAsk.message.hop_count, 1);
    assert.equal(afterAsk.message.max_hops, 5);
    assert.equal(afterAsk.message.ask_id, askRes.ask_id);
    assert.equal(afterAsk.message.from_machine, undefined); // room_send payload 保留 fromMachine 於 payload，不強制入庫
    assert.equal(afterAsk.message.from_session, "agy-send-1");

    // 本地父訊息已 hop 4／max 5 → 回覆達 hop 5，Router + mcp transport 雙邊套用 Loop Guard 降級
    insertMessage(store.db, {
      message_id: "parent-mcp-1",
      ask_id: "ask-near",
      from_session: "mockhub/cloudbot",
      from_name: "mockhub/cloudbot",
      to_session: senderSession.session_id,
      to_name: senderSession.name,
      text: "original",
      expects_reply: true,
      hop_count: 4,
      max_hops: 5,
      delivery_status: "read",
    });
    const capped = await dispatchMessage(store, harnessRegistry, sender, {
      to: "mockhub/cloudbot",
      text: "capped via hub",
      expectsReply: true,
      askId: "ask-near",
      replyToId: "parent-mcp-1",
    });
    assert.equal(capped.ok, true, `capped failed: ${JSON.stringify(capped)}`);
    assert.equal(capped.hop_count, 5);
    assert.equal(capped.max_hops, 5);
    assert.equal(capped.expects_reply, false);
    assert.equal(capped.loop_guard_capped, true);
    const afterCapped = readHub(stateFile).messages.at(-1);
    assert.equal(afterCapped.message.expects_reply, false);
    assert.equal(afterCapped.message.hop_count, 5);
    assert.equal(afterCapped.message.max_hops, 5);
    assert.equal(afterCapped.message.ask_id, "ask-near");
    assert.equal(afterCapped.message.reply_to_id, "parent-mcp-1");
  } finally {
    store.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([home, fixtureDir]);
  }
});

test("mcp relay sends room_ack only after fetched_by_agent (hail read / drain --mark-read), not on --peek", async () => {
  const home = makeTempDir("hail-mcp-ack-");
  const fixtureDir = makeTempDir("hail-mcp-ack-fixture-");
  const stateFile = path.join(home, "hub-state.json");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const store = openStore(home);
  let relay = null;
  try {
    const mockPath = writeFixture(fixtureDir, "mock-mcp2cli.mjs", MOCK_MCP2CLI);
    writeHub(stateFile, { next: 1, messages: [], acks: [], members: {} });
    addMachine({
      name: "mockhub",
      transport: "mcp",
      hub: "testhub",
      mcp2cli: mcpMachineCommand(mockPath, stateFile),
      explicitHome: home,
    });
    const laptopPi = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    registerAgent(store, laptopPi, { status: "idle" });

    appendHubMessage(stateFile, { message_id: "hub-a1", to: "pi-worker", text: "ack test 1" });
    appendHubMessage(stateFile, { message_id: "hub-a2", to: "pi-worker", text: "ack test 2" });

    const events = [];
    relay = startRemoteRelay({
      machineName: "mockhub",
      localMachine: "laptop",
      explicitHome: home,
      registry: harnessRegistry,
      onEvent: (e) => events.push(e),
    });
    await waitFor(() => drainInbox(store, laptopPi).length >= 2);
    await waitFor(() => events.some((e) => e.type === "connected"));
    await waitFor(() => readRelayState("testhub", home).pending_acks.length === 2);

    // --peek 不推進 fetched_by_agent → 不可觸發 room_ack
    const peeked = await readMessageById(store, laptopPi, "hub-a1", { peek: true });
    assert.equal(peeked.peek, true);
    assert.equal(peeked.marked_read, false);
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(readHub(stateFile).acks || [], []);

    // hail read（CLI，另一行程）→ fetched_by_agent → Relay 回傳 room_ack
    const readOut = JSON.parse(runCli(home, ["read", "hub-a1", "--session", "local-pi-1", "--name", "pi-worker", "--harness", "pi", "--json"]));
    assert.equal(readOut.message_id, "hub-a1");
    assert.equal(readOut.delivery_status, "fetched_by_agent");
    assert.equal(readOut.marked_read, true);
    await waitFor(() => (readHub(stateFile).acks || []).includes("hub-a1"));
    await waitFor(() => {
      const st = readRelayState("testhub", home);
      return st.pending_acks.length === 1 && st.pending_acks[0] === "hub-a2";
    });
    assert.equal((readHub(stateFile).acks || []).includes("hub-a2"), false);
    assert.equal(relay.health().pending_acks, 1);

    // hail drain --mark-read → 第二則也進入 fetched_by_agent → room_ack
    const drainOut = JSON.parse(
      runCli(home, ["drain", "--mark-read", "--session", "local-pi-1", "--name", "pi-worker", "--harness", "pi", "--json"])
    );
    assert.equal(drainOut.length, 1);
    assert.equal(drainOut[0].message_id, "hub-a2");
    await waitFor(() => (readHub(stateFile).acks || []).includes("hub-a2"));
    await waitFor(() => readRelayState("testhub", home).pending_acks.length === 0);
    assert.deepEqual([...readHub(stateFile).acks].sort(), ["hub-a1", "hub-a2"]);
    const stored = getMessage(store.db, "hub-a1");
    assert.equal(stored.delivery_status, "fetched_by_agent");
    assert.equal(typeof stored.fetched_at, "number");
  } finally {
    await relay?.stop();
    store.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([home, fixtureDir]);
  }
});
