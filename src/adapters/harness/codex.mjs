export const codexAdapter = {
  id: "codex",
  capabilities: ["hook-drain", "watch"],
  detect({ env = process.env }) {
    if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) {
      return { matched: true, sessionId: env.HAIL_SESSION_ID || env.CODEX_THREAD_ID || `codex-${process.pid}` };
    }
    return { matched: false };
  },
  getHookSnippet() {
    return {
      SessionStart: [{ type: "command", command: "hail register --harness codex --status idle --interactive-only" }],
      PostToolUse: [{ type: "command", command: "hail drain --mark-read" }],
      Stop: [{ type: "command", command: "hail drain --mark-read" }],
    };
  },
  async deliver() {
    return { status: "queued", detail: "awaiting Codex hook drain or app-server adapter" };
  },
};
