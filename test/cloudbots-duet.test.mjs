import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { dispatchMessage, drainInbox, registerAgent } from "../src/router.mjs";
import { getHubMessage } from "../src/hub/store.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import { createHubTasksClient, HubTasksError, matchesTaskTarget } from "../src/hub/tasks-client.mjs";
import { bridgeDuetTaskCompletion, watchTaskAndWakeLocal } from "../src/hub/task-bridge.mjs";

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

async function hubRpc(url, method, params = {}) {
  const res = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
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

async function askViaHub(url, { to, from = "laptop/pi-agent", askId, text, hopCount = 1, maxHops = 5 }) {
  const res = await hubRpc(url, "tools/call", {
    name: "room_send",
    arguments: {
      to,
      from,
      from_machine: "laptop",
      text,
      expects_reply: true,
      ask_id: askId,
      hop_count: hopCount,
      max_hops: maxHops,
    },
  });
  return res.structuredContent;
}

const MOCK_MCP2CLI_WATCH = `
const argv = process.argv.slice(2);
let baseUrl = "";
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--url") baseUrl = argv[++i];
  else rest.push(argv[i]);
}
const [hub, sub, ...subArgs] = rest;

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

if (sub === "watch") {
  let taskId = "";
  for (let i = 0; i < subArgs.length; i++) {
    if (subArgs[i] === "--task") taskId = subArgs[++i];
  }
  const result = await rpc("io.modelcontextprotocol/tasks/wait", { task_id: taskId, timeout_ms: 30000, poll_ms: 25 });
  process.stdout.write(JSON.stringify({ event: "task", task: result.task }) + "\\n");
  process.exit(0);
} else {
  process.stderr.write("unknown mock mcp2cli subcommand: " + sub + " " + subArgs.join(" ") + "\\n");
  process.exit(2);
}
`;

test("Duet MCP Tasks: long wait, timeout, task loop continuation, duplicate dedupe, reply and hop guard", async () => {
  const dir = makeTempDir("hail-duet-");
  const hub = await startHubServer({ dbPath: path.join(dir, "hub.db"), port: 0 });
  try {
    const duet = createHubTasksClient({
      url: hub.url,
      to: "duet-bot",
      from: "duet-bot",
      fromSession: "duet-1",
      fromMachine: "claude-duet",
    });
    const init = await duet.initialize();
    assert.equal(init.protocolVersion, "2026-07-28");
    assert.ok(init.capabilities["io.modelcontextprotocol/tasks"]);

    // 本機 ask → Hub 自動建 pending task
    const ask1 = await askViaHub(hub.url, {
      to: "duet-bot",
      askId: "ask-duet-1",
      text: "duet please handle this",
      maxHops: 4,
    });
    assert.equal(ask1.delivery, "queued_at_relay");
    const pending = await duet.list({ status: "pending" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].task_id, "task-ask-duet-1");
    assert.equal(pending[0].ask_id, "ask-duet-1");
    assert.equal(matchesTaskTarget(pending[0], "duet-bot"), true);
    assert.equal(matchesTaskTarget(pending[0], "other-bot"), false);
    assert.equal((await duet.list({ status: "pending", to: "other-bot" })).length, 0);

    // claim 的 to 前綴需跳脫 LIKE 萬用字元：to="%" 不得匹配 duet-bot 的 task
    const wildcardClient = createHubTasksClient({ url: hub.url, to: "%" });
    assert.equal(await wildcardClient.claimNext(), null);

    // 原子認領：pending → in_progress 只有一個 runner 成功；第二個 runner / 指定 claim 都拿不到
    const claimedFirst = await duet.claimNext();
    assert.ok(claimedFirst);
    assert.equal(claimedFirst.task_id, "task-ask-duet-1");
    assert.equal(claimedFirst.status, "in_progress");
    const duetOther = createHubTasksClient({ url: hub.url, to: "duet-bot" });
    assert.equal(await duetOther.claimNext(), null);
    const claimById = await duetOther.claim("task-ask-duet-1");
    assert.equal(claimById.claimed, false);
    assert.equal(claimById.task.status, "in_progress");

    // 長等待：task 在另一路更新為 completed → tasks/wait 立即返回 timed_out=false
    const waitPromise = duet.wait("task-ask-duet-1", { timeoutMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 80));
    await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: "task-ask-duet-1",
      status: "completed",
      result: { text: "completed by peer", note: "long wait" },
    });
    const waited = await waitPromise;
    assert.equal(waited.timed_out, false);
    assert.equal(waited.task.status, "completed");
    assert.equal(waited.task.result.text, "completed by peer");

    // 逾時：無進展時 tasks/wait 回 timed_out=true；可標 timeout，非法 status 被拒
    const askTimeout = await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-timeout", text: "will time out" });
    const timedOut = await duet.wait("task-ask-duet-timeout", { timeoutMs: 100, pollMs: 20 });
    assert.equal(timedOut.timed_out, true);
    assert.equal(timedOut.task.status, "pending");
    const markedTimeout = await duet.timeout("task-ask-duet-timeout", { reason: "ttl" });
    assert.equal(markedTimeout.status, "timeout");
    assert.equal(markedTimeout.result.reason, "ttl");
    await assert.rejects(() => duet.update("task-ask-duet-timeout", { status: "bogus" }), (e) => e instanceof HubTasksError);
    // terminal task 不可重新開啟（completed/failed/canceled/timeout 僅允許冪等同狀態更新）
    await assert.rejects(
      () => duet.update("task-ask-duet-timeout", { status: "pending" }),
      (e) => e instanceof HubTasksError
    );
    const reopenError = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: "task-ask-duet-timeout",
      status: "in_progress",
    }).catch((e) => e);
    assert.ok(reopenError instanceof Error);
    assert.equal(reopenError.rpc.data.code, "invalid_status_transition");

    // 晚到的 room_send 回覆不得把 timeout/failed 的 terminal task 改寫為 completed
    const lateReply = await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: {
        to: "laptop/pi-agent",
        from: "duet-bot",
        from_machine: "claude-duet",
        text: "late reply after timeout",
        reply_to_id: askTimeout.message_id,
        ask_id: "ask-duet-timeout",
      },
    });
    assert.equal(lateReply.structuredContent.ok, true);
    const stillTimeout = await duet.get("task-ask-duet-timeout");
    assert.equal(stillTimeout.status, "timeout");
    assert.equal(stillTimeout.result.reason, "ttl");

    const askFailed = await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-failed", text: "will fail" });
    const markedFailed = await duet.fail("task-ask-duet-failed", { error: "boom" });
    assert.equal(markedFailed.status, "failed");
    await hubRpc(hub.url, "tools/call", {
      name: "room_send",
      arguments: {
        to: "laptop/pi-agent",
        from: "duet-bot",
        from_machine: "claude-duet",
        text: "late reply after failure",
        reply_to_id: askFailed.message_id,
        ask_id: "ask-duet-failed",
      },
    });
    const stillFailed = await duet.get("task-ask-duet-failed");
    assert.equal(stillFailed.status, "failed");
    assert.equal(stillFailed.result.error, "boom");

    // 續接迴圈：認領 pending task → room_fetch 取原文 → onTask → completed + room_ack
    const ask2 = await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-2", text: "batch job for duet" });
    let seen = null;
    const loop = await duet.runLoop({
      maxIterations: 2,
      idleDelayMs: 20,
      onTask: async ({ task, message }) => {
        seen = { task_id: task.task_id, ask_id: task.ask_id, text: message?.text, delivery: message?.delivery_status };
        return { text: "duet handled batch", result: { text: "duet handled batch", handled: true } };
      },
    });
    assert.ok(seen, "onTask should run once");
    assert.equal(seen.task_id, "task-ask-duet-2");
    assert.equal(seen.ask_id, "ask-duet-2");
    assert.equal(seen.text, "batch job for duet");
    assert.equal(seen.delivery, "fetched");
    assert.equal(loop.processed.length, 1);
    assert.equal(loop.processed[0].status, "completed");
    const completedTask = await duet.get("task-ask-duet-2");
    assert.equal(completedTask.status, "completed");
    assert.equal(completedTask.result.handled, true);
    const ackedMsg = getHubMessage(hub.db, ask2.message_id);
    assert.equal(ackedMsg.delivery_status, "room_acked");
    assert.ok(ackedMsg.fetched_at);
    assert.ok(ackedMsg.room_ack_at);

    // 已處理完成的 task 不會被重複消費
    const secondLoop = await duet.runLoop({ maxIterations: 1, idleDelayMs: 10, onTask: async () => ({ defer: true }) });
    assert.equal(secondLoop.processed.length, 0);

    // defer：保留 in_progress，同一 loop 不重吃、其他 runner 也不得再認領
    await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-defer", text: "defer job" });
    let deferCalls = 0;
    const deferLoop = await duet.runLoop({
      maxIterations: 2,
      idleDelayMs: 10,
      onTask: async () => {
        deferCalls += 1;
        return { defer: true };
      },
    });
    assert.equal(deferCalls, 1, "deferred task must not be re-claimed in the same loop");
    assert.equal(deferLoop.processed.length, 1);
    assert.equal(deferLoop.processed[0].deferred, true);
    assert.equal((await duet.get("task-ask-duet-defer")).status, "in_progress");
    assert.equal(await duet.claimNext(), null);

    // reply 路徑：room_send 帶 reply_to_id + ask_id → task 自動 completed，hop_count 遞增
    await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-3", text: "needs room_send reply", maxHops: 4 });
    const pending3 = (await duet.list({ status: "pending" })).find((t) => t.task_id === "task-ask-duet-3");
    assert.ok(pending3);
    const replied = await duet.reply({ task: pending3, to: "laptop/pi-agent", text: "duet reply via room_send", hopCount: 2, maxHops: 4 });
    assert.equal(replied.ok, true);
    assert.equal(replied.hop_count, 2);
    assert.equal(replied.expects_reply, false);
    const replyRow = getHubMessage(hub.db, replied.message_id);
    assert.equal(replyRow.reply_to_id, pending3.message_id);
    assert.equal(replyRow.ask_id, "ask-duet-3");
    const taskAfterReply = await duet.get("task-ask-duet-3");
    assert.equal(taskAfterReply.status, "completed");
    assert.equal(taskAfterReply.result.text, "duet reply via room_send");

    // Loop Guard：hop_count 達 max_hops 時回覆被 Hub 降級為 expects_reply=false
    await askViaHub(hub.url, { to: "duet-bot", askId: "ask-duet-4", text: "loop capped probe", maxHops: 4 });
    const pending4 = (await duet.list({ status: "pending" })).find((t) => t.task_id === "task-ask-duet-4");
    assert.ok(pending4);
    const capped = await duet.reply({
      task: pending4,
      to: "laptop/pi-agent",
      text: "loop capped reply",
      expectsReply: true,
      hopCount: 4,
      maxHops: 4,
    });
    assert.equal(capped.expects_reply, false);
    assert.equal(capped.loop_guard_capped, true);
  } finally {
    await hub.close();
    cleanupDirs([dir]);
  }
});

test("Duet watch --task bridge wakes local session with pointer envelope, taint and idempotent dedupe", async () => {
  const hubDir = makeTempDir("hail-duet-hub-");
  const home = makeTempDir("hail-duet-home-");
  const fixtureDir = makeTempDir("hail-duet-fixture-");
  const hub = await startHubServer({ dbPath: path.join(hubDir, "hub.db"), port: 0 });
  const store = openStore(home);
  const harnessRegistry = createHarnessRegistry();
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  try {
    const mockPath = path.join(fixtureDir, "mock-mcp2cli-watch.mjs");
    fs.writeFileSync(mockPath, MOCK_MCP2CLI_WATCH, "utf8");
    addMachine({
      name: "cloudhub",
      transport: "mcp",
      hub: "hail-hub-duet",
      mcp2cli: `"${process.execPath}" "${mockPath}" --url "${hub.url}"`,
      explicitHome: home,
    });
    const piAgent = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    const agyAgent = { session_id: "local-agy-1", name: "agy-lead", harness: "pi", cwd: "/app" };
    registerAgent(store, piAgent, { status: "idle" });
    registerAgent(store, agyAgent, { status: "idle" });

    // 本機非同步長任務交給 Duet（Hub 建 pending task）
    const ask1 = await askViaHub(hub.url, {
      to: "duet-bot",
      from: "laptop/pi-worker",
      askId: "ask-duet-watch",
      text: "async long job for duet",
      maxHops: 5,
    });
    // Duet 完成 task（result 帶回覆文字與 hop）
    await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: "task-ask-duet-watch",
      status: "completed",
      result: { text: "duet async result", hop_count: 2, reply_to_id: ask1.message_id },
    });

    const bridged = await watchTaskAndWakeLocal({
      machineName: "cloudhub",
      taskId: "task-ask-duet-watch",
      store,
      registry: harnessRegistry,
      explicitHome: home,
      to: "pi-worker",
      hub: "hail-hub-duet",
      maxHops: 5,
      timeoutMs: 15000,
    });
    assert.equal(bridged.ok, true, `bridge failed: ${JSON.stringify(bridged)}`);
    assert.equal(bridged.task_id, "task-ask-duet-watch");
    assert.equal(bridged.woke, true);
    assert.equal(bridged.message_id, "duet-task-ask-duet-watch");

    const inbox = drainInbox(store, piAgent, { markRead: true });
    const msg = inbox.find((m) => m.message_id === "duet-task-ask-duet-watch");
    assert.ok(msg, "bridged completion should wake local session");
    assert.equal(msg.envelope_mode, "pointer");
    assert.equal(msg.text, "duet async result");
    assert.equal(msg.ask_id, "ask-duet-watch");
    assert.equal(msg.reply_to_id, ask1.message_id);
    assert.equal(msg.hop_count, 2);
    assert.equal(msg.max_hops, 5);
    assert.equal(msg.expects_reply, false);
    assert.equal(msg.delivery_status, "fetched_by_agent");
    assert.equal(msg.from_name, "hail-hub-duet/duet");
    assert.ok(msg.sensitivity_labels.includes("external:mcp:hail-hub-duet"));

    // 重複通知去重：再次 watch/bridge 不重複喚醒
    const again = await watchTaskAndWakeLocal({
      machineName: "cloudhub",
      taskId: "task-ask-duet-watch",
      store,
      registry: harnessRegistry,
      explicitHome: home,
      to: "pi-worker",
      hub: "hail-hub-duet",
      timeoutMs: 15000,
    });
    assert.equal(again.ok, true);
    assert.equal(again.duplicate, true);
    assert.equal(again.woke, false);
    assert.equal(drainInbox(store, piAgent).length, 0);

    // DIFC：pi-worker 讀過外部 taint 後，未加 override 不得外流
    const blocked = await dispatchMessage(store, harnessRegistry, piAgent, {
      to: "cloudhub/cloud-node",
      text: "tainted exfil attempt",
      expectsReply: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "ifc_flow_blocked");

    // 第二個 task：hop_count 已達 max_hops → 橋接入站訊息強制 Loop Guard 降級
    const ask2 = await askViaHub(hub.url, {
      to: "duet-bot",
      from: "laptop/agy-lead",
      askId: "ask-duet-watch-2",
      text: "second async job",
      maxHops: 5,
    });
    const completed2 = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: "task-ask-duet-watch-2",
      status: "completed",
      result: { text: "capped result", hop_count: 5, reply_to_id: ask2.message_id },
    });
    const bridged2 = await bridgeDuetTaskCompletion({
      store,
      registry: harnessRegistry,
      task: completed2.task,
      hub: "hail-hub-duet",
      to: "agy-lead",
      maxHops: 5,
    });
    assert.equal(bridged2.ok, true);
    assert.equal(bridged2.woke, true);
    const inbox2 = drainInbox(store, agyAgent);
    const msg2 = inbox2.find((m) => m.message_id === "duet-task-ask-duet-watch-2");
    assert.ok(msg2);
    assert.equal(msg2.hop_count, 5);
    assert.equal(msg2.max_hops, 5);
    assert.equal(msg2.expects_reply, false);
    assert.equal(msg2.hop_count, msg2.max_hops);

    // 外部 task result 不得降低 hop_count（以本機 parent.hop_count+1 為下限）
    const localClaude = { session_id: "local-claude-1", name: "claude-worker", harness: "claude-code", cwd: "/app" };
    const localDuet = { session_id: "local-duet-1", name: "duet-bot", harness: "pi", cwd: "/app" };
    registerAgent(store, localClaude, { status: "idle" });
    registerAgent(store, localDuet, { status: "idle" });
    // 本地先留下原始 ask（hop_count=3、ask_id 相同），模擬本機經 Hub 派給 Duet 的真實 parent 紀錄
    const localAsk3 = await dispatchMessage(store, harnessRegistry, localClaude, {
      to: "duet-bot",
      text: "hop floor job",
      expectsReply: true,
      askId: "ask-duet-watch-3",
      hopCount: 3,
      maxHops: 5,
    });
    assert.equal(localAsk3.ok, true, `local parent ask failed: ${JSON.stringify(localAsk3)}`);
    const ask3 = await askViaHub(hub.url, {
      to: "duet-bot",
      from: "laptop/claude-worker",
      askId: "ask-duet-watch-3",
      text: "hop floor job",
      hopCount: 3,
      maxHops: 5,
    });
    const completed3 = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/update", {
      task_id: "task-ask-duet-watch-3",
      status: "completed",
      result: { text: "lower hop attempt", hop_count: 1, reply_to_id: ask3.message_id },
    });
    const bridged3 = await bridgeDuetTaskCompletion({
      store,
      registry: harnessRegistry,
      task: completed3.task,
      hub: "hail-hub-duet",
      to: "claude-worker",
      maxHops: 5,
    });
    assert.equal(bridged3.ok, true);
    const inbox3 = drainInbox(store, localClaude);
    const msg3 = inbox3.find((m) => m.message_id === "duet-task-ask-duet-watch-3");
    assert.ok(msg3);
    assert.equal(msg3.hop_count, 4);
    assert.equal(msg3.max_hops, 5);
    assert.equal(msg3.expects_reply, false);

    // 非 completed task 不觸發喚醒
    const skipped = await bridgeDuetTaskCompletion({
      store,
      registry: harnessRegistry,
      task: { task_id: "task-x", status: "pending", result: null },
      hub: "hail-hub-duet",
      to: "pi-worker",
    });
    assert.equal(skipped.ok, false);
    assert.equal(skipped.reason, "task_not_completed");
  } finally {
    store.close();
    await hub.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([hubDir, home, fixtureDir]);
  }
});
