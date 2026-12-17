import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 身分解析：把「session id」與「host PID」視為同一次解析的兩個輸出，
 * 並同時回報各自的來源（provenance），讓 `hail reg` 一行就能自我驗證，
 * 不必再靠 `who` / `--all` / 手動查程序樹補齊資訊。
 *
 * session id 優先序（第一條命中的即採用）：
 *   1. 明確旗標 --session          → id_source = "flag:--session"
 *   2. HAIL_SESSION_ID（宿主注入）  → "env:HAIL_SESSION_ID"
 *   3. PI_SESSION_ID（pi 內建）     → "env:PI_SESSION_ID"
 *   4. ORCA_AGENT_SESSION_ID（orca chat 身分，最穩定）
 *   5. ORCA_TAB_ID（orca terminal tab）
 *   6. ORCA_TERMINAL_HANDLE（orca 舊 handle，重開後可能失效，故排最後）
 *   7. HC_TERMINAL_ID（herdr 容器識別）
 *   8. 以上皆無 → `${harness}-${pid}`（pid fallback，非穩定）
 *
 * host PID 優先序：
 *   1. 明確旗標 --pid              → pid_source = "flag:--pid"
 *   2. 祖先程序掃描（pi / pi-bolt）→ pid_source = "ancestor:<exe>"
 *   3. 找不到 → process.pid        → pid_source = "self"（不可信，需靠 last_seen TTL）
 */

export const PI_ID_ENV_CHAIN = [
  "HAIL_SESSION_ID",
  "PI_SESSION_ID",
  "ORCA_AGENT_SESSION_ID",
  "ORCA_TAB_ID",
  "ORCA_TERMINAL_HANDLE",
  "HC_TERMINAL_ID",
];

export const PI_HOST_PATTERNS = [/^pi(-bolt)?(\.exe|\.cmd)?$/i, /^pi-bolt(-[a-z0-9_]+)?(\.exe)?$/i];

/** pid_source 以此為前綴者，代表 pid 由宿主直接提供，可信任做存活檢查。 */
const TRUSTED_PID_SOURCES = ["flag:--pid", "ancestor:", "host-file:", "env:"];

const HOST_HINT_TTL_MS = 10 * 60 * 1000;

export function hostHintFileName(sessionId) {
  return `${String(sessionId || "unknown").replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

export function isPeekDisabled(env = process.env) {
  return String(env?.HAIL_PEEK_DISABLE || "").trim() === "1";
}

export function readHostHintRaw(hostHintDir, sessionId) {
  if (!hostHintDir || !sessionId) return null;
  try {
    const raw = fs.readFileSync(path.join(hostHintDir, hostHintFileName(sessionId)), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function mergeHostHint(hostHintDir, sessionId, patch = {}, { env = process.env } = {}) {
  if (!hostHintDir || !sessionId) return false;
  const filePath = path.join(hostHintDir, hostHintFileName(sessionId));
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  const existing = readHostHintRaw(hostHintDir, sessionId) || {};
  const disabled = isPeekDisabled(env) || patch.peek_disabled === true;
  const next = {
    ...existing,
    ...patch,
    session_id: sessionId,
    updated_at: Date.now(),
  };
  if (disabled) {
    next.peek_disabled = true;
    delete next.transcript_path;
  }
  try {
    fs.mkdirSync(hostHintDir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    return false;
  }
}

/**
 * Harness（pi bridge）在進程內把真實 host pid 寫成提示檔（零延遲），
 * CLI 子進程優先用它，避免每次 `hail reg` 都啟動 powershell 掃程表。
 */
export function readHostHint(hostHintDir, sessionId, { now = Date.now() } = {}) {
  const hint = readHostHintRaw(hostHintDir, sessionId);
  if (Number(hint?.pid) > 0 && now - Number(hint.at || 0) <= HOST_HINT_TTL_MS) return hint;
  return null;
}

export function isTrustedPidSource(pidSource) {
  if (!pidSource) return false;
  return TRUSTED_PID_SOURCES.some((prefix) => pidSource.startsWith(prefix));
}

function parseWindowsProcessTable(raw) {
  const table = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [pid, ppid, name] = trimmed.split("|");
    const pidNum = Number(pid);
    if (!Number.isFinite(pidNum) || pidNum <= 0) continue;
    table.set(pidNum, { pid: pidNum, ppid: Number(ppid) || 0, name: name || "" });
  }
  return table;
}

function readProcessTable({ timeoutMs = 4000 } = {}) {
  if (process.platform === "win32") {
    const script = [
      "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name |",
      '  ForEach-Object { "{0}|{1}|{2}" -f $_.ProcessId, $_.ParentProcessId, $_.Name }',
    ].join("\n");
    const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    });
    return parseWindowsProcessTable(raw);
  }
  const raw = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,comm="], {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const table = new Map();
  for (const row of raw.trim().split("\n")) {
    const [pid, ppid, ...command] = row.trim().split(/\s+/);
    const pidNum = Number(pid);
    if (!Number.isFinite(pidNum) || pidNum <= 0) continue;
    table.set(pidNum, {
      pid: pidNum,
      ppid: Number(ppid) || 0,
      name: path.basename(command.join(" ")),
    });
  }
  return table;
}

/**
 * 從 startPid 往上找第一個符合 patterns 的祖先程序。
 * 回傳 { pid, name } 或 null（找不到 / 平台受限 / 逾時）。
 *
 * 讀取整張程序表在 Windows 需啟動 powershell（~1s），而 bridge 每輪 `watch --once`
 * 都會呼叫一次；因此結果寫入 tmpdir 快取（命中 10 分鐘、未命中 60 秒），
 * 避免短命 CLI 反覆掃描。
 */
export function findAncestorHost({ patterns = [], startPid = process.ppid, timeoutMs = 4000 } = {}) {
  if (!patterns.length || !startPid) return null;
  const cachePath = path.join(os.tmpdir(), "hail-hostpid-cache.json");
  const cacheKey = `${process.platform}:${startPid}:${patterns.map(String).join(",")}`;
  const now = Date.now();

  const readCache = () => {
    try {
      return JSON.parse(fs.readFileSync(cachePath, "utf8"));
    } catch {
      return {};
    }
  };
  const cached = readCache()[cacheKey];
  if (cached && now - cached.at < (cached.found ? 10 * 60 * 1000 : 60 * 1000)) {
    return cached.found ? { pid: cached.pid, name: cached.name } : null;
  }

  const writeCache = (entry) => {
    try {
      const all = readCache();
      all[cacheKey] = { ...entry, at: now };
      // 多個 CLI 程序可能同時更新快取：先寫暫存檔再 rename，避免讀到半寫入的 JSON。
      const tmpPath = `${cachePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(all), "utf8");
      fs.renameSync(tmpPath, cachePath);
    } catch {
      // 快取失敗不影響身分解析。
    }
  };

  let table;
  try {
    table = readProcessTable({ timeoutMs });
  } catch {
    // 沙盒或遠端 shell 可能看不到程序樹，交由呼叫端 fallback。
    return null;
  }
  let cursor = startPid;
  for (let depth = 0; depth < 64; depth++) {
    const entry = table.get(cursor);
    if (!entry) break;
    if (patterns.some((re) => re.test(entry.name))) {
      writeCache({ found: true, pid: entry.pid, name: entry.name });
      return { pid: entry.pid, name: entry.name };
    }
    if (!entry.ppid || entry.ppid === cursor) break;
    cursor = entry.ppid;
  }
  writeCache({ found: false });
  return null;
}

function pickEnvId(env, idCandidates) {
  for (const key of idCandidates) {
    const value = env?.[key];
    if (typeof value === "string" && value.trim()) {
      return { sessionId: value.trim(), idSource: `env:${key}` };
    }
  }
  return null;
}

/**
 * 單一原子操作：一次取得 session id + host pid + 兩者來源。
 *
 * @param {object} opts
 * @param {Record<string,string>} [opts.env] 身分來源環境變數
 * @param {string} [opts.harness] harness 名稱（fallback id 前綴）
 * @param {string[]} [opts.idCandidates] 依序嘗試的環境變數名稱
 * @param {RegExp[]} [opts.hostPatterns] 祖先程序名稱樣式
 * @param {string} [opts.explicitId] --session
 * @param {string} [opts.explicitIdSource] --id-source（由 bridge 等宿主透傳）
 * @param {string|number} [opts.explicitPid] --pid
 * @param {string} [opts.explicitPidSource] --pid-source
 * @param {boolean} [opts.resolvePid] 是否允許掃描程序樹
 */
export function resolveHostIdentity({
  env = process.env,
  harness = "cli",
  idCandidates = [],
  hostPatterns = [],
  hostHintDir = "",
  explicitId = "",
  explicitIdSource = "",
  explicitPid = 0,
  explicitPidSource = "",
  resolvePid = true,
} = {}) {
  let sessionId = "";
  let idSource = "";
  if (explicitId) {
    sessionId = explicitId;
    idSource = explicitIdSource || "flag:--session";
  } else {
    const fromEnv = pickEnvId(env, idCandidates);
    if (fromEnv) {
      sessionId = fromEnv.sessionId;
      idSource = fromEnv.idSource;
    }
  }

  // A matching host hint is authoritative even for short-lived CLI commands
  // that do not need a process-tree scan (e.g. hail reply/send).
  const hostHint = sessionId ? readHostHint(hostHintDir, sessionId) : null;
  if (!explicitId && hostHint?.session_id === sessionId && hostHint.id_source) {
    idSource = hostHint.id_source;
  }

  let pid = 0;
  let pidSource = "";
  const explicitPidNum = Number(explicitPid);
  if (Number.isFinite(explicitPidNum) && explicitPidNum > 0) {
    pid = explicitPidNum;
    pidSource = explicitPidSource || "flag:--pid";
  } else {
    // 1) 宿主自己公布的 pid（最快、最可信，不用掃程表）
    if (hostHint?.session_id === sessionId) {
      pid = Number(hostHint.pid);
      pidSource = `host-file:${hostHint.harness || harness}`;
    } else if (resolvePid && hostPatterns.length) {
      // 2) 祖先程序掃描（有快取，無提示檔时才跑）
      const found = findAncestorHost({ patterns: hostPatterns, env });
      if (found) {
        pid = found.pid;
        pidSource = `ancestor:${found.name}`;
      }
    }
  }
  if (!pid) {
    pid = process.pid;
    pidSource = explicitPidSource || "self";
  }

  if (!sessionId) {
    sessionId = `${harness}-${pid}`;
    idSource = `pid:${pidSource}`;
  }

  return {
    sessionId,
    idSource,
    pid,
    pidSource,
    // id 是否為穩定來源（可跨 CLI 呼叫重複命中同一 session）
    stableId: idSource.startsWith("env:") || idSource.startsWith("flag:"),
    // pid 是否可信任做存活檢查（否則是 "self"，需靠 TTL）
    trustedPid: isTrustedPidSource(pidSource),
  };
}
