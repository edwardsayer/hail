import path from "node:path";

/**
 * Resolve current agent identity with strict precedence:
 * 1. Explicit CLI flag (--session) or HAIL_SESSION_ID env var (SDK/ACP host-injected).
 * 2. Harness-specific marker / adapter detect() (ignoring leaked ANTIGRAVITY_AGENTAPI_EXE when explicit harness/session is set).
 * 3. Fallback deterministic CLI session ID based on harness + pid.
 */
export function resolveIdentity({
  explicitSession,
  explicitName,
  explicitHarness,
  explicitPid,
  env = process.env,
  registry,
  workspaceRegistry,
} = {}) {
  const sessionOverride = explicitSession || env.HAIL_SESSION_ID || "";
  const harnessOverride = explicitHarness || env.HAIL_HARNESS || "";

  let detected = null;
  if (registry) {
    detected = registry.detect({ env, explicitHarness: harnessOverride });
  }

  const wsDetected = workspaceRegistry ? workspaceRegistry.detect({ env }) : null;

  const pid = Number.isFinite(Number(explicitPid)) && Number(explicitPid) > 0 ? Number(explicitPid) : process.pid;
  const harness = harnessOverride || detected?.id || "cli";
  const session_id = sessionOverride || detected?.sessionId || `${harness}-${pid}`;
  const folder = path.basename(process.cwd()) || "root";
  const defaultAlias = wsDetected?.tabName ? `${harness}@${wsDetected.tabName}` : `${harness}-${folder}-${pid}`;
  const name = explicitName || env.HAIL_AGENT_NAME || defaultAlias;

  return {
    session_id,
    name,
    harness,
    cwd: process.cwd(),
    pid,
    capabilities: detected?.capabilities || ["watch"],
    workspace_type: wsDetected?.workspaceType || "",
    workspace_target: wsDetected?.workspaceTarget || "",
  };
}
