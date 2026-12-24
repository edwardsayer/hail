// VPS 持續性 Session：以共用 Session Gateway 把 Hub 信件交給 hc 託管的同一個 Codex Thread。
// 狀態全部放在專用的 HAIL_HOME。獨立推論模式（muse-worker.mjs yoda/codex）是另一個程式與收件地址，
// 停掉本程式即回到只由原 Worker 收件。
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createHubEventsClient } from "./events-client.mjs";
import { createSessionChannel, createSessionWorker } from "./muse-session.mjs";
import { acquireWorkerLock } from "./muse-worker.mjs";
import { boundThreads } from "./session-mcp.mjs";
import { openStore, upsertSession } from "../store.mjs";

// 兩個來源共用同一條資訊流標籤：它們進入同一個 Thread，內容本來就互相可見。
const HUB = "hail-hub-session";
// 原有收件程式的地址；另一個程式同時消費會互相搶信。
const RESERVED = ["local/codex", "yoda/codex"];
// 綁定時必須在 Codex 程序參數裡看到的限制，與 bin/hail-session-codex.sh 一致。
export const REQUIRED_CODEX_ARGS = [
  "--sandbox read-only", "--ask-for-approval never", "--disable shell_tool", "--disable unified_exec",
  "--disable multi_agent", "--disable hooks", "--disable apps", "--disable browser_use",
  "--disable computer_use", "--disable image_generation", "--disable view_image",
  "agents.enabled=false", 'web_search="disabled"'
];
const LOOSENING = ["--enable", "--dangerously-", "--full-auto", "danger-full-access", "workspace-write", "agents.enabled=true"];

export function createSessionRunner({ hub, address, senders, store, binding, load, save, registry, now }) {
  let workers;
  const build = () => workers ??= Object.entries(senders).map(([key, { sender, inbox }]) => {
    const state = load(key);
    return createSessionWorker({
      channel: createSessionChannel({ address, sender, inbox, peer: `external:${key}:session`, hub: HUB,
        requireAccept: true }),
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
export function bindSession({ store, thread, pid, cwd, commandLine }) {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(thread || "") || !Number.isInteger(pid) || pid <= 0)
    throw Error("bind 需要 Codex Thread ID 與 Codex 程序 PID");
  if (commandLine !== undefined) {
    const missing = REQUIRED_CODEX_ARGS.filter(arg => !` ${commandLine} `.includes(` ${arg} `));
    if (missing.length) throw Error("Codex 程序未以受限方式啟動，缺少：" + missing.join(", "));
    const loose = LOOSENING.filter(arg => commandLine.includes(arg));
    if (loose.length) throw Error("Codex 程序未以受限方式啟動，含放寬參數：" + loose.join(", "));
  }
  upsertSession(store.db, { session_id: thread, name: "hail-session", harness: "codex", cwd,
    status: "idle", pid, pid_source: "flag:pid" });
  const target = file(store.homeDir, "session.json");
  const threads = boundThreads(readJson(target, {}));
  writeJson(target, { thread, threads: [...new Set([...threads, thread])] });
}

export async function runSession({ signal, home: explicitHome, registry, log = console.error } = {}) {
  const store = openStore(explicitHome);
  const home = store.homeDir;
  let release, timer;
  try {
    const config = readJson(file(home, "session-config.json"));
    if (!config?.url || !config.address || !config.tokenFile || !Object.keys(config.senders ?? {}).length)
      throw Error("Invalid session config");
    if (RESERVED.includes(config.address)) throw Error("Session address is used by another worker");
    if (!readJson(file(home, "session.json"), {}).thread) throw Error("尚未 bind Codex Thread");
    release = acquireWorkerLock(file(home, "session-runner.lock"));
    const runner = createSessionRunner({
      hub: createHubEventsClient({ url: config.url, token: fs.readFileSync(config.tokenFile, "utf8").trim() }),
      address: config.address, senders: config.senders, store, ...(registry && { registry }),
      binding: () => readJson(file(home, "session.json"), {}).thread,
      load: key => readJson(file(home, `state-${key}.json`), {}),
      save: (key, value) => writeJson(file(home, `state-${key}.json`), value)
    });
    const report = e => log(new Date().toISOString(), e.name, e.code || e.message);
    timer = setInterval(() => runner.heartbeat().catch(report), 10000);
    await runner.heartbeat().catch(report);
    while (!signal?.aborted) {
      try { await runner.poll(); } catch (e) { report(e); await wait(8000); }
      await wait(2000, null, { signal }).catch(() => {});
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
    // 只支援 Linux：讀不到程序參數就不綁定。
    const commandLine = fs.readFileSync(`/proc/${Number(pid)}/cmdline`, "utf8").split("\0").join(" ");
    bindSession({ store, thread, pid: Number(pid), cwd: process.cwd(), commandLine });
    store.close();
    console.log("bound " + thread);
  } else if (op === "run") await runSession();
  else throw Error("Usage: session-runner bind <thread> <pid> | run");
}
