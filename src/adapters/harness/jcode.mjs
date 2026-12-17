import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SKILL_TEXT } from "../../skill.mjs";
import { removeSkillFile } from "./hook-config.mjs";
import { readHostHintRaw, resolveHostIdentity } from "./host-identity.mjs";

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

function normalizeJcodeContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const parts = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
    } else if (block && typeof block === "object") {
      if (typeof block.text === "string") parts.push(block.text);
      else if (typeof block.content === "string") parts.push(block.content);
      else if (typeof block.name === "string") parts.push(`[tool:${block.name}]`);
    }
  }
  return parts.join(" ").trim();
}

function truncateJcodePreview(text, maxChars = 500) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

function findJcodeSessionFile(jcodeSid, explicitHome = "") {
  if (!jcodeSid) return "";
  const home = explicitHome || process.env.JCODE_HOME || path.join(os.homedir(), ".jcode");
  const sessionsDir = path.join(home, "sessions");
  const direct = path.join(sessionsDir, `${jcodeSid}.json`);
  if (fs.existsSync(direct)) return direct;
  try {
    const entries = fs.readdirSync(sessionsDir);
    const match = entries.find((f) => f.endsWith(".json") && (f === jcodeSid || f.includes(jcodeSid)));
    return match ? path.join(sessionsDir, match) : "";
  } catch {
    return "";
  }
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
  async install({ targetDir, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".jcode", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    if (!dryRun) {
      fs.mkdirSync(skillDir, { recursive: true });
      const content = `---
name: hail
description: Cross-harness CLI walkie-talkie for multi-agent messaging and idle wake-up.
---

${SKILL_TEXT.trimEnd()}

## Jcode Integration
- Register inside your session with \`hail reg\` (uses \`JCODE_SESSION\` / \`JCODE_SESSION_ID\` so \`jcode transcript -S <sid> --mode send\` can wake your TUI).
- If started via an external workspace token without \`JCODE_SESSION\`, run \`hail watch --once\` in background between turns.
`;
      fs.writeFileSync(skillPath, content, "utf8");
    }
    return {
      id: "jcode",
      installed: true,
      path: skillPath,
      dryRun,
    };
  },
  async uninstall({ targetDir, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".jcode", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    const skillRemoved = removeSkillFile(skillPath, { dryRun });
    return {
      id: "jcode",
      uninstalled: skillRemoved,
      path: skillPath,
      skill_removed: skillRemoved,
      dryRun,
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
  async readTranscript(session, { limit = 8, maxBytes = 65536, hostHintDir = "", jcodeHome = "" } = {}) {
    const hint = readHostHintRaw(hostHintDir, session?.session_id);
    if (hint?.peek_disabled) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "peek_disabled_by_target" };
    }
    const jcodeSid = resolveJcodeSessionKey(session) || String(session?.session_id || "");
    const transcriptPath = hint?.transcript_path || session?.transcript_path || findJcodeSessionFile(jcodeSid, jcodeHome);
    if (!transcriptPath || !fs.existsSync(transcriptPath)) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "jcode transcript file not found" };
    }
    try {
      const stat = fs.statSync(transcriptPath);
      const raw = fs.readFileSync(transcriptPath, "utf8");
      const parsed = JSON.parse(raw);
      const rawMessages = Array.isArray(parsed?.messages) ? parsed.messages : [];
      const entries = [];
      for (const m of rawMessages) {
        if (!m || typeof m !== "object") continue;
        const text = truncateJcodePreview(normalizeJcodeContent(m.content ?? m.text ?? ""), 500);
        if (!text) continue;
        entries.push({
          role: String(m.role || "assistant"),
          type: String(m.type || "message"),
          summary: text,
          at: m.created_at || m.timestamp || null,
        });
      }
      const bounded = Math.max(1, Number(limit) || 8);
      const sliced = entries.slice(-bounded);
      return {
        ok: true,
        source: "transcript",
        path: transcriptPath,
        entries: sliced,
        truncated: entries.length > bounded || stat.size > maxBytes,
      };
    } catch (err) {
      return {
        ok: false,
        source: "unavailable",
        path: transcriptPath,
        entries: [],
        truncated: false,
        reason: err?.message || "jcode transcript parse failed",
      };
    }
  },
};
