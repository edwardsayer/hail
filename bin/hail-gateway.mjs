import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { openReadOnlyStore, getSession, evaluateSessionLiveness } from "../src/store.mjs";
import { runWorker } from "../src/hub/muse-worker.mjs";

const dir = path.join(process.env.HAIL_HOME || path.join(os.homedir(), ".hail"), "gateway");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
process.chdir(dir);
const [op, arg] = process.argv.slice(2);
if (op === "bind") {
  const thread = arg || process.env.CODEX_THREAD_ID;
  const store = openReadOnlyStore();
  const session = store.db && thread && getSession(store.db, thread);
  store.close();
  if (!session || session.session_id !== thread || session.harness !== "codex" ||
      session.room !== "global" || session.role === "writer" || !evaluateSessionLiveness(session).live)
    throw Error("需要存活的 global Codex Session 完整 ID");
  const tmp = "binding." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ thread }), { mode: 0o600 });
  fs.renameSync(tmp, "binding.json");
  // 寫入要求不等於交接成功。以 Worker 保存完舊收件者後的游標檔為準。
  const deadline = Date.now() + 10000;
  for (;;) {
    const active = fs.existsSync("muse-worker.json") &&
      JSON.parse(fs.readFileSync("muse-worker.json", "utf8")).thread;
    if (active === thread) {
      console.log("hail-main -> " + thread);
      break;
    }
    if (Date.now() >= deadline || !active) {
      console.error("已登記，尚未生效。Gateway 完成交接前，新訊息仍屬原收件者。");
      process.exitCode = 2;
      break;
    }
    await delay(250);
  }
} else if (op === "run") {
  if (!fs.existsSync("binding.json")) throw Error("請先執行 bind");
  if (process.argv[5]) process.env.CODEX_BIN = process.argv[5];
  const host = arg || "yoda@yoda";
  if (!/^[a-z0-9][a-z0-9_.@-]*$/i.test(host)) throw Error("Invalid SSH target");
  const log = event => {
    if (fs.existsSync("gateway.log") && fs.statSync("gateway.log").size > 1048576)
      fs.renameSync("gateway.log", "gateway.log.old");
    fs.appendFileSync("gateway.log", new Date().toISOString() + " " + event + "\n");
  };
  // SSH 確認轉送埠成功後才從同一條連線取得憑證。管線關閉後遠端 cat 會結束。
  for (;;) {
    const abort = new AbortController();
    const tunnel = spawn(process.argv[4] || process.env.HAIL_SSH || "ssh", ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
      "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ExitOnForwardFailure=yes",
      "-L", "127.0.0.1:18942:127.0.0.1:18941", host, "cat hail-e2e-1223/hub.key && cat >/dev/null"],
      { windowsHide: true, stdio: ["pipe","pipe","ignore"] });
    tunnel.once("close", () => abort.abort());
    tunnel.once("error", () => abort.abort());
    const lines = createInterface({ input: tunnel.stdout });
    const timeout = setTimeout(() => tunnel.kill(), 30000);
    try {
      const first = await Promise.race([once(lines, "line"), once(lines, "close")]);
      clearTimeout(timeout);
      if (!/^[a-f0-9]{64}$/i.test(first[0] || "")) throw Error("SSH unavailable");
      log("connected " + tunnel.pid);
      await runWorker("local/codex", { credential: first[0], signal: abort.signal });
    } catch (error) { log(error.code || error.name); }
    finally {
      clearTimeout(timeout);
      lines.close();
      tunnel.kill();
    }
    log("reconnecting");
    await delay(5000);
  }
} else throw Error("Usage: hail-gateway bind [thread] | run [ssh-host]");
