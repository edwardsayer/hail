// VPS 持續性 Session：以共用 Session Gateway 把 Hub 信件交給 hc 託管的同一個 Codex Thread。
// 狀態全部放在專用的 HAIL_HOME。獨立推論模式（muse-worker.mjs yoda/codex）是另一個程式與收件地址，
// 停掉本程式即回到只由原 Worker 收件。
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createHubEventsClient } from "./events-client.mjs";
import { createSessionChannel, createSessionWorker } from "./muse-session.mjs";
import { acquireWorkerLock } from "./muse-worker.mjs";
import { openStore, upsertSession } from "../store.mjs";

// 兩個來源共用同一條資訊流標籤：它們進入同一個 Thread，內容本來就互相可見。
const HUB = "hail-hub-session";

export function createSessionRunner({ hub, address, senders, store, binding, load, save, registry, now }) {
  let workers;
  const build = () => workers ??= Object.entries(senders).map(([key, { sender, inbox }]) => {
    const state = load(key);
    return createSessionWorker({
      channel: createSessionChannel({ address, sender, inbox, peer: `external:${key}:session`, hub: HUB }),
      hub, store, state, binding, thread: state.thread || binding(),
      save: value => save(key, value), ...(registry && { registry }), ...(now && { now })
    });
  });
  return {
    async poll() {
      const failures = [];
      for (const worker of build()) await worker.poll().catch(error => failures.push(error));
      if (failures.length) throw failures[0];
    },
    heartbeat: () => build()[0].heartbeat()
  };
}

const file = (home, name) => path.join(home, name);
function readJson(target, fallback) {
  return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf8")) : fallback;
}
function writeJson(target, value) {
  fs.writeFileSync(target + ".tmp", JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(target + ".tmp", target);
}

// 由操作者指定 Thread 與其 Codex 程序；程序結束後該收件者視為離線，新信留在 Hub 端游標之後。
export function bindSession({ store, thread, pid, cwd }) {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(thread || "") || !Number.isInteger(pid) || pid <= 0)
    throw Error("bind 需要 Codex Thread ID 與 Codex 程序 PID");
  upsertSession(store.db, { session_id: thread, name: "hail-session", harness: "codex", cwd,
    status: "idle", pid, pid_source: "flag:pid" });
  writeJson(file(store.homeDir, "session.json"), { thread });
}

export async function runSession({ signal } = {}) {
  const store = openStore();
  const home = store.homeDir;
  let release, timer;
  try {
    const config = readJson(file(home, "session-config.json"));
    if (!config?.url || !config.address || !config.tokenFile || !config.senders) throw Error("Invalid session config");
    release = acquireWorkerLock(file(home, "session-runner.lock"));
    const runner = createSessionRunner({
      hub: createHubEventsClient({ url: config.url, token: fs.readFileSync(config.tokenFile, "utf8").trim() }),
      address: config.address, senders: config.senders, store,
      binding: () => readJson(file(home, "session.json"), {}).thread,
      load: key => readJson(file(home, `state-${key}.json`), {}),
      save: (key, value) => writeJson(file(home, `state-${key}.json`), value)
    });
    const report = e => console.error(new Date().toISOString(), e.name, e.code || e.message);
    timer = setInterval(() => runner.heartbeat().catch(report), 10000);
    await runner.heartbeat().catch(report);
    while (!signal?.aborted) {
      try { await runner.poll(); } catch (e) { report(e); await wait(8000); }
      await wait(2000);
    }
  } finally {
    clearInterval(timer);
    store.close();
    release?.();
  }
}

if (import.meta.main) {
  const [op, thread, pid] = process.argv.slice(2);
  if (op === "bind") {
    const store = openStore();
    bindSession({ store, thread, pid: Number(pid), cwd: process.cwd() });
    store.close();
    console.log("bound " + thread);
  } else if (op === "run") await runSession();
  else throw Error("Usage: session-runner bind <thread> <pid> | run");
}
