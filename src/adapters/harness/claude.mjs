export const claudeAdapter = {
  id: "claude-code",
  capabilities: ["hook-drain", "watch"],
  detect({ env = process.env }) {
    if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) {
      return { matched: true, sessionId: env.HAIL_SESSION_ID || `claude-${process.pid}` };
    }
    return { matched: false };
  },
  getHookSnippet() {
    return {
      SessionStart: [{ type: "command", command: "hail register --harness claude-code --status idle --interactive-only" }],
      PostToolUse: [{ type: "command", command: "hail drain --mark-read" }],
      Stop: [{ type: "command", command: "hail drain --mark-read" }],
      SessionEnd: [{ type: "command", command: "hail unregister" }],
    };
  },
  async deliver() {
    return { status: "queued", detail: "awaiting Claude hook drain (PostToolUse/Stop) or watcher" };
  },
};
