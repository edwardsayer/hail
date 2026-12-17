import { execFile } from "node:child_process";
import { resolveHostIdentity } from "./host-identity.mjs";

/** jcode 的 id 來源鏈：自身 session token 最精確，其次宿主容器，最後才退回 PID。 */
export const JCODE_ID_ENV_CHAIN = [
  "HAIL_SESSION_ID",
  "JCODE_SESSION",
  "JCODE_SESSION_ID",
  "ORCA_AGENT_SESSION_ID",
  "ORCA_TAB_ID",
  "ORCA_TERMINAL_HANDLE",
  "HC_TERMINAL_ID",
];

export const JCODE_HOST_PATTERNS = [/^jcode(\.exe|\.cmd)?$/i];

/**
 * `jcode transcript -S <sid>` 需要 jcode 自己的 session key，而 session_id 可能是
 * 宿主注入的 id（HAIL_SESSION_ID / orca / herdr）。只有在確認為 jcode token 時才直接使用，
 * 其餘情況回空字串，讓 deliver 誠實地排隊而不是對錯的 session 注入。
 */
export function resolveJcodeSessionKey(session) {
  const raw = String(session?.session_id || "");
  const stripped = raw.startsWith("jcode-") ? raw.slice("jcode-".length) : raw;
  const source = String(session?.id_source || "");
  if (
    source === "env:JCODE_SESSION" ||
    source === "env:JCODE_SESSION_ID" ||
    source === "env:HAIL_SESSION_ID" ||
    source === "flag:--session"
  ) {
    return stripped;
  }
  return raw.startsWith("jcode-") ? stripped : "";
}

export const jcodeAdapter = {
  id: "jcode",
  capabilities: ["watch", "idle-wake", "steer"],
  detect({
    env = process.env,
    explicitHarness,
    sessionOverride = "",
    sessionSource = "",
    explicitPid,
    pidSource = "",
    hostHintDir = "",
    resolvePid = true,
  }) {
    const isJcode =
      explicitHarness === "jcode" || env.JCODE_SESSION || env.JCODE_SESSION_ID || env.JCODE_SOCKET;
    if (!isJcode) return { matched: false };

    const identity = resolveHostIdentity({
      env,
      harness: "jcode",
      idCandidates: JCODE_ID_ENV_CHAIN,
      hostPatterns: JCODE_HOST_PATTERNS,
      hostHintDir,
      explicitId: sessionOverride,
      explicitIdSource: sessionSource,
      explicitPid,
      explicitPidSource: pidSource,
      resolvePid,
    });

    return {
      matched: true,
      sessionId: identity.sessionId,
      idSource: identity.idSource,
      pid: identity.pid,
      pidSource: identity.pidSource,
    };
  },
  async deliver(targetSession, envelope) {
    // If targetSession carries a live jcode session id, try direct TUI injection via `jcode transcript`
    const jcodeSid = resolveJcodeSessionKey(targetSession);
    if (!jcodeSid) {
      return { status: "queued", detail: "jcode session key unavailable; waiting for watch/drain" };
    }
    return new Promise((resolve) => {
      execFile(
        "jcode",
        ["transcript", "-S", jcodeSid, "--mode", "send", envelope],
        { windowsHide: true, timeout: 4000 },
        (err) => {
          if (!err) {
            resolve({ status: "woken", detail: "injected via jcode transcript" });
          } else {
            resolve({ status: "queued", detail: `jcode transcript fallback to queue (${err.code || err.message})` });
          }
        }
      );
    });
  },
};
