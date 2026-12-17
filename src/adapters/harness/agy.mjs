import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SKILL_TEXT } from "../../skill.mjs";
import { resolveHomeDir } from "../../store.mjs";
import { mergeNamedJsonHook, removeNamedJsonHook, removeSkillFile } from "./hook-config.mjs";
import { hostHintFileName, isPeekDisabled, mergeHostHint, readHostHintRaw, resolveHostIdentity } from "./host-identity.mjs";
import { readHarnessTranscript } from "../../transcript.mjs";

const AGY_SEND_TIMEOUT_MS = 8000;
const AGY_HOOK_NAME = "hail";
const AGY_HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"];

/**
 * agy 的 id 來源鏈：宿主注入 > agy 自身 conversation id > 容器 id > PID。
 *
 * `ANTIGRAVITY_CONVERSATION_ID` 已實測確認：agy.exe 會將本機 Language Server
 * 位址（`ANTIGRAVITY_LS_ADDRESS`）、CSRF token（`ANTIGRAVITY_CSRF_TOKEN`）與
 * 目前對話 ID（`ANTIGRAVITY_CONVERSATION_ID`）注入子 shell 環境。
 * 註冊時將本機 endpoint 寫入 `<home>/hosts/<sid>.json`，發送端即可直接透過
 * `agy.exe agentapi send-message <sid> <envelope>` 即時喚醒 idle 或忙碌中的對話，
 * 不再需要常駐 `hail watch --once` 背景工作。
 */
export const AGY_ID_ENV_CHAIN = [
  "HAIL_SESSION_ID",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ORCA_AGENT_SESSION_ID",
  "ORCA_TAB_ID",
  "ORCA_TERMINAL_HANDLE",
  "HC_TERMINAL_ID",
];

export const AGY_HOST_PATTERNS = [/^agy(\.exe)?$/i, /^antigravity(-[a-z0-9_]+)?(\.exe)?$/i];

export function writeAgyEndpoint(
  hostHintDir,
  { sessionId, pid = 0, idSource = "", env = process.env } = {}
) {
  const lsAddress = String(env?.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const csrfToken = String(env?.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (!hostHintDir || !sessionId || !lsAddress || !csrfToken) return false;

  const patch = {
    session_id: sessionId,
    harness: "antigravity",
    pid: Number(pid) || 0,
    id_source: idSource || "",
    at: Date.now(),
    ls_address: lsAddress,
    csrf_token: csrfToken,
    agentapi_exe: String(env?.ANTIGRAVITY_AGENTAPI_EXE || "").trim() || "agy",
  };
  if (isPeekDisabled(env)) patch.peek_disabled = true;
  return mergeHostHint(hostHintDir, sessionId, patch, { env });
}

export function readAgyEndpoint(hostHintDir, sessionId) {
  if (!hostHintDir || !sessionId) return null;
  try {
    const raw = fs.readFileSync(path.join(hostHintDir, hostHintFileName(sessionId)), "utf8");
    const data = JSON.parse(raw);
    if (data?.ls_address && data?.csrf_token) {
      return {
        ls_address: String(data.ls_address),
        csrf_token: String(data.csrf_token),
        agentapi_exe: String(data.agentapi_exe || "agy"),
        pid: Number(data.pid) || 0,
      };
    }
  } catch {
    // Missing or malformed endpoint file -> fallback to queued.
  }
  return null;
}

export function removeAgyEndpoint(hostHintDir, sessionId) {
  if (!hostHintDir || !sessionId) return false;
  try {
    fs.unlinkSync(path.join(hostHintDir, hostHintFileName(sessionId)));
    return true;
  } catch {
    return false;
  }
}

export function deliverAgyMessage(
  targetSession,
  envelope,
  msg,
  { exec = execFile, hostHintDir, endpoint, env = process.env, timeoutMs = AGY_SEND_TIMEOUT_MS, envelopeMode } = {}
) {
  const resolvedDir = hostHintDir || path.join(resolveHomeDir(), "hosts");
  const targetEndpoint = endpoint || readAgyEndpoint(resolvedDir, targetSession?.session_id);
  if (!targetEndpoint?.ls_address || !targetEndpoint?.csrf_token) {
    return Promise.resolve({
      status: "queued",
      detail: "agy agentapi endpoint unavailable; waiting for watch/drain or workspace fallback",
    });
  }

  const executable = targetEndpoint.agentapi_exe || "agy";
  const title = msg?.from_name ? `hail from ${msg.from_name}` : "hail message";
  const childEnv = { ...env };
  delete childEnv.ANTIGRAVITY_CONVERSATION_ID;
  delete childEnv.ANTIGRAVITY_TRAJECTORY_ID;
  delete childEnv.ANTIGRAVITY_SOURCE_METADATA;
  childEnv.ANTIGRAVITY_LS_ADDRESS = targetEndpoint.ls_address;
  childEnv.ANTIGRAVITY_CSRF_TOKEN = targetEndpoint.csrf_token;
  const effectiveMode = envelopeMode || msg?.envelope_mode || "inline";

  return new Promise((resolve) => {
    exec(
      executable,
      ["agentapi", "send-message", `--title=${title}`, targetSession.session_id, envelope],
      { env: childEnv, windowsHide: true, timeout: timeoutMs },
      (error, _stdout = "", stderr = "") => {
        if (!error) {
          resolve({
            status: effectiveMode === "pointer" ? "accepted_by_transport" : "woken",
            consumeInbox: effectiveMode !== "pointer",
            detail: `agy agentapi send-message (${targetEndpoint.ls_address})`,
          });
          return;
        }
        const detail = String(stderr || error.message || "agy agentapi send-message failed").trim().slice(0, 240);
        resolve({ status: "queued", detail: `agy agentapi unavailable (${detail})` });
      }
    );
  });
}

export const agyAdapter = {
  id: "antigravity",
  capabilities: ["agentapi-push", "hook-drain", "idle-wake", "queue-while-busy", "watch"],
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
    // Only match ANTIGRAVITY_AGENTAPI_EXE when not overridden by other harness-specific markers
    const leaked =
      env.PI_CODING_AGENT_DIR ||
      env.CLAUDECODE ||
      env.CODEX_THREAD_ID ||
      env.JCODE_SESSION ||
      env.JCODE_SESSION_ID;
    const isAgy = explicitHarness === "antigravity" || (env.ANTIGRAVITY_AGENTAPI_EXE && !leaked);
    if (!isAgy) return { matched: false };

    const identity = resolveHostIdentity({
      env,
      harness: "agy",
      idCandidates: AGY_ID_ENV_CHAIN,
      hostPatterns: AGY_HOST_PATTERNS,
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
  getHookSnippet() {
    return Object.fromEntries(
      AGY_HOOK_EVENTS.map((event) => [
        event,
        [{ type: "command", command: `hail hook ${event} --harness antigravity`, timeout: 10 }],
      ])
    );
  },
  async install({ targetDir, hooksPath, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".agents", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    const resolvedHooksPath = hooksPath || path.join(os.homedir(), ".gemini", "config", "hooks.json");
    if (!dryRun) {
      fs.mkdirSync(skillDir, { recursive: true });
      const content = `---
name: hail
description: Cross-harness CLI walkie-talkie for multi-agent messaging and idle wake-up.
---

${SKILL_TEXT.trimEnd()}

## Antigravity Direct Delivery (\`agentapi\`) & Hooks
- \`SessionStart\` hook auto-registers this conversation on startup, and \`PreInvocation\` / \`Stop\` hooks drain any queued fallback messages.
- Running \`hail reg\` once inside the session publishes its local \`agentapi\` endpoint (\`~/.hail/hosts/<session>.json\`), upgrading delivery to instant push via \`agy agentapi send-message\` even while idle — **no background \`hail watch\` job is needed**.
- Run \`hail unreg\` when shutting down a session to mark it offline and clean up its endpoint file.
`;
      fs.writeFileSync(skillPath, content, "utf8");
    }
    const { added, backup } = mergeNamedJsonHook(resolvedHooksPath, AGY_HOOK_NAME, this.getHookSnippet(), { dryRun });
    return {
      id: "antigravity",
      installed: true,
      path: skillPath,
      hooks_path: resolvedHooksPath,
      hooks_added: added,
      backup,
      dryRun,
    };
  },
  async uninstall({ targetDir, hooksPath, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".agents", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    const resolvedHooksPath = hooksPath || path.join(os.homedir(), ".gemini", "config", "hooks.json");
    const removed = removeSkillFile(skillPath, { dryRun });
    const { removed: hooksRemoved, backup } = removeNamedJsonHook(resolvedHooksPath, AGY_HOOK_NAME, { dryRun });
    return {
      id: "antigravity",
      uninstalled: removed || hooksRemoved.length > 0,
      path: skillPath,
      hooks_path: resolvedHooksPath,
      skill_removed: removed,
      hooks_removed: hooksRemoved,
      backup,
      dryRun,
    };
  },
  async deliver(targetSession, envelope, msg, options) {
    return deliverAgyMessage(targetSession, envelope, msg, options);
  },
  async readTranscript(session, { limit = 8, maxBytes = 32768, hostHintDir = "", env = process.env } = {}) {
    const hint = readHostHintRaw(hostHintDir, session?.session_id);
    if (hint?.peek_disabled) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "peek_disabled_by_target" };
    }
    const agyHome = env.ANTIGRAVITY_HOME || path.join(os.homedir(), ".gemini", "antigravity-cli");
    const defaultPath = session?.session_id
      ? path.join(agyHome, "brain", session.session_id, ".system_generated", "logs", "transcript.jsonl")
      : "";
    const transcriptPath = hint?.transcript_path || session?.transcript_path || defaultPath;
    if (!transcriptPath) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "antigravity transcript path missing" };
    }
    return readHarnessTranscript("antigravity", transcriptPath, { limit, maxBytes });
  },
};
