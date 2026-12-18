import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { drainInbox, registerAgent } from "../src/router.mjs";
import { getHubMessage } from "../src/hub/store.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import {
  createMuseBridge,
  bridgeMuseMessagesToLocal,
  getMuseStatePath,
  readMuseState,
  registerMuseWebhook,
} from "../src/hub/muse-bridge.mjs";
import { readWebhooks } from "../src/adapters/webhook/config.mjs";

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

async function sendToMuse(url, { to = "muse-bot", from = "laptop/pi-agent", text, askId = null, hopCount = 1, maxHops = 4, expectsReply = true }) {
  const res = await hubRpc(url, "tools/call", {
    name: "room_send",
    arguments: {
      to,
      from,
      from_machine: "laptop",
      text,
      expects_reply: expectsReply,
      ask_id: askId,
      hop_count: hopCount,
      max_hops: maxHops,
    },
  });
  return res.structuredContent;
}

const execFileAsync = promisify(execFile);

// 非同步執行 CLI：Hub server 跑在本測試行程內，同步 execFileSync 會阻塞 event loop 導致 CLI HTTP timeout。
async function runCli(home, args, extraEnv = {}) {
  const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HAIL_HOME: home, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
  });
  return stdout;
}

test("Muse polling bridge: zero-wake check, fetch+ack on new mail, cursor state, rate limit and Loop Guard", async () => {
  const hubDir = makeTempDir("hail-muse-hub-");
  const home = makeTempDir("hail-muse-home-");
  const hub = await startHubServer({ dbPath: path.join(hubDir, "hub.db"), port: 0 });
  const store = openStore(home);
  try {
    const bridge = createMuseBridge({
      url: hub.url,
      alias: "muse-bot",
      hub: "hail-hub-muse",
      explicitHome: home,
    });

    // 1) 無新訊息：check() 零推論（唯讀，不改任何回條狀態）
    const empty = await bridge.check();
    assert.equal(empty.has_new, false);
    assert.equal(empty.count, 0);
    let wakeCalls = 0;
    const wakeMsgs = [];
    const idlePoll = await bridge.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      onWake: async (msgs) => {
        wakeCalls += 1;
        wakeMsgs.push(...msgs);
      },
    });
    assert.equal(idlePoll.has_new, false);
    assert.equal(idlePoll.woke, false);
    assert.equal(wakeCalls, 0);

    // 2) 有新訊息：check() 只回 metadata（不含正文、不改回條）；不喚醒、不取件
    const m1 = await sendToMuse(hub.url, { text: "muse hello", askId: "ask-muse-1" });
    const peek = await bridge.check();
    assert.equal(peek.has_new, true);
    assert.equal(peek.count, 1);
    assert.equal(peek.items[0].message_id, m1.message_id);
    assert.ok(!("text" in peek.items[0]), "events/list metadata must not expose body text");
    const beforePull = getHubMessage(hub.db, m1.message_id);
    assert.equal(beforePull.delivery_status, "queued_at_relay");
    assert.equal(beforePull.fetched_at, null);
    assert.equal(beforePull.room_ack_at, null);
    assert.equal(wakeCalls, 0);

    // 3) pollOnce：check → 限流通過 → room_fetch → room_ack → 喚醒 callback → cursor 落盤
    const first = await bridge.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      onWake: async (msgs) => {
        wakeCalls += 1;
        wakeMsgs.push(...msgs);
      },
    });
    assert.equal(first.has_new, true);
    assert.equal(first.woke, true);
    assert.equal(first.rate_limited, false);
    assert.equal(first.count, 1);
    assert.equal(first.messages[0].text, "muse hello");
    assert.equal(wakeCalls, 1);
    assert.equal(wakeMsgs.length, 1);
    const afterPull = getHubMessage(hub.db, m1.message_id);
    assert.equal(afterPull.delivery_status, "room_acked");
    assert.ok(afterPull.fetched_at);
    assert.ok(afterPull.room_ack_at);
    assert.equal(first.cursor, "c1");
    assert.equal(bridge.cursor, "c1");
    const stateFile = getMuseStatePath("muse-bot", home);
    assert.ok(fs.existsSync(stateFile));
    assert.equal(readMuseState("muse-bot", { explicitHome: home }).cursor, "c1");

    // 4) 新 bridge 實例自狀態檔續傳：不重收、不重複喚醒
    const resumed = createMuseBridge({ url: hub.url, alias: "muse-bot", explicitHome: home });
    assert.equal(resumed.cursor, "c1");
    const noMore = await resumed.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      onWake: async () => {
        wakeCalls += 1;
      },
    });
    assert.equal(noMore.has_new, false);
    assert.equal(noMore.woke, false);
    assert.equal(wakeCalls, 1);

    // 5) 喚醒限流：同窗第 3 次超過 maxWakes=2 → 不取件、不推進 cursor、不 ack
    await sendToMuse(hub.url, { text: "muse second batch 1", askId: "ask-muse-2" });
    await sendToMuse(hub.url, { text: "muse second batch 2", askId: "ask-muse-3" });
    const second = await resumed.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      onWake: async (msgs) => {
        wakeCalls += 1;
        wakeMsgs.push(...msgs);
      },
    });
    assert.equal(second.has_new, true);
    assert.equal(second.woke, true);
    assert.equal(second.count, 2);
    assert.equal(wakeCalls, 2);
    assert.equal(second.cursor, "c3");

    const m4 = await sendToMuse(hub.url, { text: "muse third", askId: "ask-muse-4" });
    const limited = await resumed.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      onWake: async () => {
        wakeCalls += 1;
      },
    });
    assert.equal(limited.has_new, true);
    assert.equal(limited.woke, false);
    assert.equal(limited.rate_limited, true);
    assert.ok(limited.retry_after_ms > 0);
    assert.equal(wakeCalls, 2);
    assert.equal(resumed.cursor, "c3");
    const untouched = getHubMessage(hub.db, m4.message_id);
    assert.equal(untouched.delivery_status, "queued_at_relay");
    assert.equal(untouched.fetched_at, null);
    assert.equal(untouched.room_ack_at, null);

    // 限流窗過後放行（注入時鐘）
    const later = await resumed.pollOnce({
      store,
      maxWakes: 2,
      windowMs: 60000,
      now: () => Date.now() + 120000,
      onWake: async (msgs) => {
        wakeCalls += 1;
        wakeMsgs.push(...msgs);
      },
    });
    assert.equal(later.woke, true);
    assert.equal(later.rate_limited, false);
    assert.equal(wakeCalls, 3);
    assert.equal(later.messages[0].message_id, m4.message_id);

    // 6) Loop Guard：hop_count 已達 max_hops 的訊息由 Hub 強制降級；Muse 回覆不繞過斷路器
    const capped = await sendToMuse(hub.url, {
      text: "loop capped ask",
      askId: "ask-muse-capped",
      hopCount: 4,
      maxHops: 4,
    });
    assert.equal(capped.expects_reply, false);
    assert.equal(capped.loop_guard_capped, true);
    const cappedRecord = getHubMessage(hub.db, capped.message_id);
    assert.equal(cappedRecord.expects_reply, false);
    assert.equal(cappedRecord.hop_count, 4);

    const pulledCapped = await resumed.pull();
    const cappedMsg = pulledCapped.messages.find((m) => m.message_id === capped.message_id);
    assert.ok(cappedMsg);
    assert.equal(cappedMsg.expects_reply, false);
    const cappedReply = await resumed.reply(cappedMsg, "muse capped reply", { expectsReply: true });
    assert.equal(cappedReply.ok, true);
    assert.equal(cappedReply.loop_guard_capped, true);
    assert.equal(cappedReply.expects_reply, false);
    assert.equal(cappedReply.hop_count, 5);
    assert.equal(cappedReply.max_hops, 4);
    const cappedReplyRow = getHubMessage(hub.db, cappedReply.message_id);
    assert.equal(cappedReplyRow.reply_to_id, cappedMsg.message_id);
    assert.equal(cappedReplyRow.ask_id, "ask-muse-capped");

    // 正常回覆：Muse room_send 帶 reply_to_id + ask_id，Hub 自動遞增 hop_count 並完成 task
    const pulledM1 = { ...m1, text: "muse hello", from_name: "laptop/pi-agent" };
    const normalReply = await resumed.reply(pulledM1, "muse normal reply", { expectsReply: false });
    assert.equal(normalReply.ok, true);
    assert.equal(normalReply.hop_count, 2);
    assert.equal(normalReply.expects_reply, false);
    const normalReplyRow = getHubMessage(hub.db, normalReply.message_id);
    assert.equal(normalReplyRow.reply_to_id, m1.message_id);
    assert.equal(normalReplyRow.ask_id, "ask-muse-1");
    const task = await hubRpc(hub.url, "io.modelcontextprotocol/tasks/get", { task_id: "task-ask-muse-1" });
    assert.equal(task.task.status, "completed");

    // 7) Muse 取件 → 寫入本地 store 喚醒本地 Agent（Pointer Envelope + DIFC taint）
    const piAgent = { session_id: "local-pi-1", name: "pi-worker", harness: "pi", cwd: "/app" };
    registerAgent(store, piAgent, { status: "idle" });
    const localBridge = await bridgeMuseMessagesToLocal({
      store,
      registry: createHarnessRegistry(),
      hub: "hail-hub-muse",
      messages: [pulledM1],
      to: "pi-worker",
    });
    assert.equal(localBridge.length, 1);
    assert.equal(localBridge[0].woke, true);
    const inbox = drainInbox(store, piAgent);
    const localMsg = inbox.find((m) => m.message_id === m1.message_id);
    assert.ok(localMsg);
    assert.equal(localMsg.envelope_mode, "pointer");
    assert.equal(localMsg.ask_id, "ask-muse-1");
    assert.equal(localMsg.hop_count, 1);
    assert.ok(localMsg.sensitivity_labels.includes("external:mcp:hail-hub-muse"));

    // 8) CLI：hail muse check / pull 走同一 bridge 契約
    const stateFile2 = path.join(home, "cli-muse-state.json");
    const cliCheck = JSON.parse(
      await runCli(home, ["muse", "check", "muse-bot", "--url", hub.url, "--state-file", stateFile2, "--json"])
    );
    assert.equal(cliCheck.has_new, true);
    assert.equal(cliCheck.count, 5);
    const cliPull = JSON.parse(
      await runCli(home, ["muse", "pull", "muse-bot", "--url", hub.url, "--state-file", stateFile2, "--json"])
    );
    assert.equal(cliPull.has_new, true);
    assert.equal(cliPull.woke, true);
    assert.equal(cliPull.cursor, "c5");
    assert.equal(cliPull.messages.length, 5);
  } finally {
    store.close();
    await hub.close();
    cleanupDirs([hubDir, home]);
  }
});

test("Muse webhook mode registers as webhook harness node with env-only credentials", () => {
  const home = makeTempDir("hail-muse-webhook-");
  const store = openStore(home);
  try {
    const reg = registerMuseWebhook({
      alias: "muse-bot",
      endpointUrl: "https://muse.example.test/hook",
      callbackUrl: "http://127.0.0.1:8790/hail/webhook/callback",
      room: "global",
      hmacSecretEnv: "MUSE_WEBHOOK_SECRET",
      explicitHome: home,
    });
    assert.equal(reg.mode, "webhook");
    assert.equal(reg.alias, "muse-bot");
    assert.equal(reg.session_id, "webhook:muse-bot");
    assert.equal(reg.webhook.auth.type, "hmac");
    assert.equal(reg.webhook.auth.secret_env, "MUSE_WEBHOOK_SECRET");
    assert.ok(!JSON.stringify(reg).includes("super-secret"), "no plaintext secret in registration");
    const stored = readWebhooks(home);
    assert.equal(stored["muse-bot"].endpoint_url, "https://muse.example.test/hook");
    assert.equal(stored["muse-bot"].auth.secret_env, "MUSE_WEBHOOK_SECRET");
    assert.ok(store.db.prepare("SELECT 1").get());
  } finally {
    store.close();
    cleanupDirs([home]);
  }
});
