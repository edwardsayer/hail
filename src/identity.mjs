import path from "node:path";

/**
 * Resolve current agent identity with strict precedence:
 * 1. Explicit CLI flag (--session) or HAIL_SESSION_ID env var (SDK/ACP host-injected).
 * 2. Harness-specific marker / adapter detect() (ignoring leaked ANTIGRAVITY_AGENTAPI_EXE when explicit harness/session is set).
 * 3. Fallback deterministic CLI session ID based on harness + pid.
 *
 * `id_source` / `pid_source` record where the session id and host PID came from,
 * so a single `hail reg` can report (and persist) verifiable provenance instead of
 * forcing the operator/agent to re-discover it with `who`, `--all` or DB queries.
 */
export function resolveIdentity({
  explicitSession,
  explicitSessionSource,
  explicitName,
  explicitHarness,
  explicitPid,
  explicitPidSource,
  hostHintDir = "",
  resolvePid = true,
  env = process.env,
  registry,
  workspaceRegistry,
} = {}) {
  const sessionOverride = explicitSession || env.HAIL_SESSION_ID || "";
  const sessionSource = explicitSession
    ? explicitSessionSource || "flag:--session"
    : env.HAIL_SESSION_ID
      ? "env:HAIL_SESSION_ID"
      : "";
  const harnessOverride = explicitHarness || env.HAIL_HARNESS || "";

  let detected = null;
  if (registry) {
    detected = registry.detect({
      env,
      explicitHarness: harnessOverride,
      sessionOverride,
      sessionSource,
      explicitPid,
      pidSource: explicitPidSource,
      hostHintDir,
      resolvePid,
    });
  }

  const wsDetected = workspaceRegistry ? workspaceRegistry.detect({ env }) : null;

  const explicitPidNum = Number(explicitPid);
  const detectedPidNum = Number(detected?.pid ?? undefined);
  const pid =
    Number.isFinite(explicitPidNum) && explicitPidNum > 0
      ? explicitPidNum
      : Number.isFinite(detectedPidNum) && detectedPidNum >= 0
        ? detectedPidNum
        : process.pid;
  const pidSource =
    explicitPidSource ||
    (Number.isFinite(explicitPidNum) && explicitPidNum > 0 ? "flag:--pid" : "") ||
    detected?.pidSource ||
    "self";

  const harness = harnessOverride || detected?.id || "cli";
  const session_id = sessionOverride || detected?.sessionId || `${harness}-${pid}`;
  const idSource = sessionSource || detected?.idSource || `pid:${pidSource}`;

  const folder = path.basename(process.cwd()) || "root";
  // The alias is how peers address this session; harness is a separate field,
  // so it is not repeated in the name.
  const defaultAlias = wsDetected?.tabName ? wsDetected.tabName : `${folder}-${pid}`;
  const requestedName = explicitName || env.HAIL_AGENT_NAME;

  return {
    session_id,
    name: requestedName || defaultAlias,
    name_is_default: !requestedName,
    harness,
    cwd: process.cwd(),
    pid,
    id_source: idSource,
    pid_source: pidSource,
    capabilities: detected?.capabilities || ["watch"],
    workspace_type: wsDetected?.workspaceType || "",
    workspace_target: wsDetected?.workspaceTarget || "",
  };
}
