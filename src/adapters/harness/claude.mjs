import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWaiterActive, resolveRewakeDir } from "../../rewake.mjs";
import { SKILL_TEXT } from "../../skill.mjs";
import { resolveHomeDir } from "../../store.mjs";
import { mergeJsonHooks, removeJsonHooks, removeSkillFile } from "./hook-config.mjs";
import { readHostHintRaw } from "./host-identity.mjs";
import { readHarnessTranscript } from "../../transcript.mjs";

const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"];

function hookCommand(event) {
  return `hail hook ${event} --harness claude-code`;
}

/**
 * Merge hail hook groups into a Claude Code settings.json.
 * Existing hooks (TempoTerm / Orca / user hooks) are preserved; hail groups are
 * only appended when the event has no `hail hook` entry yet.
 */
export function mergeClaudeHooks(settingsPath, snippet, opts = {}) {
  return mergeJsonHooks(settingsPath, snippet, opts);
}

export const claudeAdapter = {
  id: "claude-code",
  capabilities: ["hook-drain", "idle-wake", "watch"],
  detect({ env = process.env } = {}) {
    // CLAUDE_CODE_SESSION_ID is stable for the whole Claude Code session, unlike
    // the PID of each short-lived hook process. CLAUDE_PID records the live host
    // process so presence checks do not mark the session offline immediately.
    const sessionId = env.HAIL_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || "";
    const hostPid = Number(env.CLAUDE_PID);
    if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_CODE_SESSION_ID || hostPid > 0) {
      const pid = Number.isFinite(hostPid) && hostPid > 0 ? hostPid : undefined;
      return {
        matched: true,
        sessionId: sessionId || `claude-${pid || process.pid}`,
        pid,
      };
    }
    return { matched: false };
  },
  getHookSnippet() {
    const snippet = {};
    for (const event of HOOK_EVENTS) {
      if (event === "Stop") {
        snippet[event] = [
          {
            hooks: [
              { type: "command", command: hookCommand(event), timeout: 15 },
              { type: "command", command: "hail rewake --harness claude-code", asyncRewake: true, timeout: 86400 },
            ],
          },
        ];
      } else {
        snippet[event] = [
          { hooks: [{ type: "command", command: hookCommand(event), timeout: 15 }] },
        ];
      }
    }
    return snippet;
  },
  async install({ targetDir, settingsPath, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".claude", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    if (!dryRun) {
      fs.mkdirSync(skillDir, { recursive: true });
      const content = `---
name: hail
description: Cross-harness CLI walkie-talkie for multi-agent messaging and idle wake-up.
---

${SKILL_TEXT.trimEnd()}

## Claude Code Integration
- Hooks installed in \`~/.claude/settings.json\` run \`hail hook <Event>\` (sync drain) plus \`hail rewake --harness claude-code\` (\`asyncRewake\` on \`Stop\` for idle wake-up via exit code 2).
- Reply with \`hail reply --ask <askId> "<answer>"\`. Do not acknowledge messages whose \`expects_reply="false"\`.
`;
      fs.writeFileSync(skillPath, content, "utf8");
    }

    const file = settingsPath || path.join(os.homedir(), ".claude", "settings.json");
    const merged = mergeClaudeHooks(file, this.getHookSnippet(), { dryRun });
    return {
      id: "claude-code",
      installed: true,
      path: skillPath,
      settings: file,
      hooks_added: merged.added,
      backup: merged.backup,
      dryRun,
    };
  },
  async uninstall({ targetDir, settingsPath, dryRun = false } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".claude", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    const skillRemoved = removeSkillFile(skillPath, { dryRun });

    const file = settingsPath || path.join(os.homedir(), ".claude", "settings.json");
    const unmerged = removeJsonHooks(file, { dryRun });
    return {
      id: "claude-code",
      uninstalled: skillRemoved || unmerged.removed.length > 0,
      path: skillPath,
      skill_removed: skillRemoved,
      settings: file,
      hooks_removed: unmerged.removed,
      backup: unmerged.backup,
      dryRun,
    };
  },
  async deliver(targetSession, _envelope, _msg, options = {}) {
    const rewakeDir = options.rewakeDir || resolveRewakeDir(options.homeDir || resolveHomeDir());
    if (isWaiterActive(rewakeDir, targetSession?.session_id)) {
      return { status: "woken", detail: "claude asyncRewake waiter active" };
    }
    return { status: "queued", detail: "awaiting Claude hook drain (PostToolUse/Stop) or watcher" };
  },
  async readTranscript(session, { limit = 8, maxBytes = 32768, hostHintDir = "" } = {}) {
    const hint = readHostHintRaw(hostHintDir, session?.session_id);
    if (hint?.peek_disabled) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "peek_disabled_by_target" };
    }
    const transcriptPath = hint?.transcript_path || session?.transcript_path || "";
    if (!transcriptPath) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "claude transcript_path missing in hosts hint" };
    }
    return readHarnessTranscript("claude-code", transcriptPath, { limit, maxBytes });
  },
};
