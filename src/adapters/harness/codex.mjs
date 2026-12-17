import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { mergeJsonHooks, removeJsonHooks } from "./hook-config.mjs";
import { findAncestorHost, readHostHintRaw } from "./host-identity.mjs";
import { findCodexSessionTranscript, readHarnessTranscript } from "../../transcript.mjs";

const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"];

const CODEX_HOST_PATTERNS = [/^codex(-[a-z0-9_]+-pc-windows-msvc)?\.exe$/i, /^codex(?:-[\w-]+-(?:linux|darwin)[\w-]*)?$/i];
const CODEX_QUEUE_TIMEOUT_MS = 8000;

function findCodexHost() {
  return findAncestorHost({ patterns: CODEX_HOST_PATTERNS });
}

export function queueCodexMessage(targetSession, envelope, { exec = execFile, executable = process.env.CODEX_BIN || "codex", envelopeMode = "inline" } = {}) {
  return new Promise((resolve) => {
    // Deliberately omit --resume: a separate server must never take ownership of
    // a thread that may already be loaded by the interactive Codex process.
    exec(
      executable,
      ["queue", "--thread", targetSession.session_id, "--message", envelope],
      { windowsHide: true, timeout: CODEX_QUEUE_TIMEOUT_MS },
      (error, stdout = "", stderr = "") => {
        if (!error) {
          resolve({
            status: envelopeMode === "pointer" ? "accepted_by_transport" : "queued",
            consumeInbox: envelopeMode !== "pointer",
            detail: "codex queue accepted the message; processing may wait for the thread to become available",
          });
          return;
        }
        const detail = String(stderr || error.message || "codex queue failed").trim().slice(0, 240);
        resolve({ status: "queued", detail: `codex queue unavailable (${detail})` });
      }
    );
  });
}

export const codexAdapter = {
  id: "codex",
  capabilities: ["hook-drain", "watch", "idle-wake", "queue-while-busy"],
  detect({ env = process.env, explicitHarness, sessionOverride = env.HAIL_SESSION_ID, sessionSource = "", explicitPid, pidSource = "", resolvePid = true }) {
    const threadId = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
    if (explicitHarness !== "codex" && !threadId && !env.CODEX_SANDBOX) return { matched: false };

    const overridePid = Number(explicitPid);
    const hasOverridePid = Number.isFinite(overridePid) && overridePid > 0;
    const host = resolvePid && !hasOverridePid ? findCodexHost() : null;
    const pid = hasOverridePid ? overridePid : host?.pid || 0;
    const resolvedPidSource = pidSource || (hasOverridePid ? "flag:--pid" : host ? `ancestor:${host.name}` : "none");

    const sessionId = sessionOverride || threadId;
    // Without a visible host, a stable thread is managed by SessionEnd and staleness.
    return {
      matched: true,
      sessionId: sessionId || `codex-${pid || process.pid}`,
      idSource: sessionId ? sessionSource || (sessionOverride ? "env:HAIL_SESSION_ID" : "env:CODEX_THREAD_ID") : `pid:${resolvedPidSource}`,
      pid: pid || (sessionId ? 0 : undefined),
      pidSource: resolvedPidSource,
    };
  },
  getHookSnippet() {
    return Object.fromEntries(HOOK_EVENTS.map((event) => [
      event,
      [{ hooks: [{ type: "command", command: `hail hook ${event} --harness codex`, timeout: event === "SessionEnd" ? 3 : 15 }] }],
    ]));
  },
  async install({ targetDir, hooksPath, dryRun = false } = {}) {
    const file = hooksPath || path.join(targetDir || process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "hooks.json");
    const { added, backup } = mergeJsonHooks(file, this.getHookSnippet(), { dryRun });
    return { id: "codex", installed: true, path: file, hooks_added: added, backup, dryRun };
  },
  async uninstall({ targetDir, hooksPath, dryRun = false } = {}) {
    const file = hooksPath || path.join(targetDir || process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "hooks.json");
    const { removed, backup } = removeJsonHooks(file, { dryRun });
    return { id: "codex", uninstalled: removed.length > 0, path: file, hooks_removed: removed, backup, dryRun };
  },
  async deliver(targetSession, envelope, _msg, options) {
    return queueCodexMessage(targetSession, envelope, options);
  },
  async readTranscript(session, { limit = 8, maxBytes = 32768, hostHintDir = "", env = process.env } = {}) {
    const hint = readHostHintRaw(hostHintDir, session?.session_id);
    if (hint?.peek_disabled) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "peek_disabled_by_target" };
    }
    const codexHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const transcriptPath =
      hint?.transcript_path ||
      session?.transcript_path ||
      findCodexSessionTranscript(session?.session_id, { codexHome });
    if (!transcriptPath) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "codex transcript not found" };
    }
    return readHarnessTranscript("codex", transcriptPath, { limit, maxBytes });
  },
};
