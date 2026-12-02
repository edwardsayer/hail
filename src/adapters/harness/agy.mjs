import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SKILL_TEXT } from "../../skill.mjs";

export const agyAdapter = {
  id: "antigravity",
  capabilities: ["watch", "idle-wake", "monitor-command"],
  detect({ env = process.env }) {
    // Only match ANTIGRAVITY_AGENTAPI_EXE when not overridden by other harness-specific markers
    if (env.ANTIGRAVITY_AGENTAPI_EXE && !env.PI_CODING_AGENT_DIR && !env.CLAUDECODE && !env.CODEX_THREAD_ID && !env.JCODE_SESSION) {
      return { matched: true, sessionId: env.HAIL_SESSION_ID || `agy-${process.pid}` };
    }
    return { matched: false };
  },
  async install({ targetDir } = {}) {
    const skillDir = targetDir || path.join(os.homedir(), ".agents", "skills", "hail");
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, "SKILL.md");
    const content = `---
name: hail
description: Cross-harness CLI walkie-talkie for multi-agent messaging and idle wake-up.
---

${SKILL_TEXT}

## Antigravity Background Watcher
- Only keep a background \`hail watch --once\` command running in **interactive** main sessions when idle; **do not** start background watchers inside \`-p\` print mode, subagents, or ephemeral Temp directories.
- Run \`hail unregister\` when shutting down a session if applicable.
`;
    fs.writeFileSync(skillPath, content, "utf8");
    return { id: "antigravity", installed: true, path: skillPath };
  },
  async deliver() {
    return { status: "woken", detail: "queued for Agy background `hail watch --once`" };
  },
};
