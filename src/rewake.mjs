import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { shouldSkipInteractiveRegistration } from "./hooks.mjs";
import { drainInbox, formatEnvelope } from "./router.mjs";

export const REWAKE_EXIT_CODE = 2;
export const WAITER_LEASE_MS = 5000;
const DEFAULT_POLL_MS = 250;
const DEFAULT_BEAT_MS = 1000;

export const REWAKE_HEADER =
  "Not an error: hail delivered inbound message(s) while this session was idle.";

export function resolveRewakeDir(homeDir) {
  return path.join(homeDir, "rewake");
}

function claimPath(rewakeDir, sessionId) {
  const key = crypto.createHash("sha256").update(String(sessionId)).digest("hex").slice(0, 16);
  return path.join(rewakeDir, `${key}.waiter`);
}

function signalPath(file) {
  return `${file}.live`;
}

function readToken(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * 以 owner-scoped token 宣告自己為該 session 最新的 rewake waiter。
 * claim 檔只會被更新的 token 覆寫、永不 unlink，避免休眠或 SIGSTOP 恢復的舊 waiter 誤刪新 claim。
 */
export function claimWaiter(rewakeDir, sessionId, token = crypto.randomUUID()) {
  fs.mkdirSync(rewakeDir, { recursive: true });
  const file = claimPath(rewakeDir, sessionId);
  try {
    if (fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file, { force: true });
  } catch {
    // 檔案不存在時略過
  }
  fs.writeFileSync(file, token, { encoding: "utf8", mode: 0o600 });
  const liveFile = signalPath(file);
  return {
    token,
    beat() {
      try {
        fs.writeFileSync(liveFile, token, { encoding: "utf8", mode: 0o600 });
      } catch {
        // 心跳寫入失敗不中斷主流程
      }
    },
    clearSignal() {
      try {
        if (readToken(liveFile) === token) fs.rmSync(liveFile, { force: true });
      } catch {
        // 過期的 .live 檔會依 lease TTL 自然失效
      }
    },
    superseded() {
      return readToken(file) !== token;
    },
  };
}

/**
 * 由 SessionEnd 或 unreg 呼叫：若該 session 曾啟用過 waiter，以新 token 覆寫讓其自動退場。
 */
export function supersedeWaiter(rewakeDir, sessionId) {
  if (!rewakeDir || !sessionId) return false;
  const file = claimPath(rewakeDir, sessionId);
  if (!fs.existsSync(file)) return false;
  claimWaiter(rewakeDir, sessionId, crypto.randomUUID());
  return true;
}

/**
 * 檢查目標 session 目前是否有尚未被取代且心跳新鮮的 asyncRewake waiter。
 */
export function isWaiterActive(rewakeDir, sessionId, now = Date.now(), leaseMs = WAITER_LEASE_MS) {
  if (!rewakeDir || !sessionId) return false;
  const file = claimPath(rewakeDir, sessionId);
  const token = readToken(file);
  if (!token) return false;
  const liveFile = signalPath(file);
  if (readToken(liveFile) !== token) return false;
  try {
    return now - fs.statSync(liveFile).mtimeMs < leaseMs;
  } catch {
    return false;
  }
}

export function shouldSkipClaudeRewake({ env = process.env, cwd = process.cwd() } = {}) {
  if (String(env.CLAUDE_CODE_ENTRYPOINT || "").trim() === "sdk-cli") return true;
  return shouldSkipInteractiveRegistration({ env, cwd });
}

export function formatRewakeOutput(messages) {
  return `${REWAKE_HEADER}\n\n${messages.map((m) => formatEnvelope(m, { mode: "inline" })).join("\n\n")}\n`;
}

/**
 * 等待此 session 的下一批未讀訊息；收到時消費未讀並回傳 exit code 2 喚醒 Claude，
 * 若被更新的 Stop waiter 或 SessionEnd 取代則以 exit code 0 安靜退場。
 */
export async function waitForRewake(
  store,
  identity,
  {
    rewakeDir = resolveRewakeDir(store.homeDir),
    pollMs = DEFAULT_POLL_MS,
    beatMs = DEFAULT_BEAT_MS,
    timeoutMs = 0,
    signal,
  } = {}
) {
  const claim = claimWaiter(rewakeDir, identity.session_id);
  claim.beat();
  const start = Date.now();
  let lastBeat = start;

  try {
    while (!signal?.aborted) {
      if (claim.superseded()) {
        return { exitCode: 0, reason: "superseded", messages: [], output: "" };
      }

      const pending = drainInbox(store, identity, { markRead: false });
      if (pending.length > 0) {
        if (claim.superseded()) {
          return { exitCode: 0, reason: "superseded", messages: [], output: "" };
        }
        const messages = drainInbox(store, identity, { markRead: true });
        if (messages.length > 0) {
          return {
            exitCode: REWAKE_EXIT_CODE,
            reason: "messages",
            messages,
            output: formatRewakeOutput(messages),
          };
        }
      }

      const now = Date.now();
      if (timeoutMs > 0 && now - start >= timeoutMs) {
        return { exitCode: 0, reason: "timeout", messages: [], output: "" };
      }
      if (now - lastBeat >= beatMs) {
        claim.beat();
        lastBeat = now;
      }

      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return { exitCode: 0, reason: "aborted", messages: [], output: "" };
  } finally {
    claim.clearSignal();
  }
}
