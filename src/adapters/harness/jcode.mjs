import { execFile } from "node:child_process";

export const jcodeAdapter = {
  id: "jcode",
  capabilities: ["watch", "idle-wake", "steer"],
  detect({ env = process.env }) {
    if (env.JCODE_SESSION || env.JCODE_SOCKET) {
      return { matched: true, sessionId: env.HAIL_SESSION_ID || env.JCODE_SESSION || `jcode-${process.pid}` };
    }
    return { matched: false };
  },
  async deliver(targetSession, envelope) {
    // If targetSession carries a live jcode session id, try direct TUI injection via `jcode transcript`
    const jcodeSid = targetSession.session_id.replace(/^jcode-/, "");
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
