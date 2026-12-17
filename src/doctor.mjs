import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostHintFileName } from "./adapters/harness/host-identity.mjs";
import { inspectMcp2cli } from "./adapters/transport/mcp.mjs";
import { evaluateSessionLiveness, openReadOnlyStore, resolveHomeDir } from "./store.mjs";

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");

export function getCliVersion() {
  try {
    return JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function isCommandOnPath(cmd, env = process.env) {
  if (!cmd) return false;
  if (path.isAbsolute(cmd) || cmd.includes(path.sep) || cmd.includes("/")) {
    return fs.existsSync(cmd);
  }
  const finder = process.platform === "win32" ? "where" : "which";
  try {
    execFileSync(finder, [cmd], { env, stdio: "ignore", windowsHide: true, timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function extractBridgeVersionFromExt(extPath) {
  try {
    const raw = fs.readFileSync(extPath, "utf8");
    const match = raw.match(/bridge_version=([0-9]+\.[0-9]+\.[0-9]+[^\s)]*)/);
    if (match) return match[1];
    const lit = raw.match(/const BRIDGE_VERSION = "([^"]+)"/);
    return lit ? lit[1] : null;
  } catch {
    return null;
  }
}

function inspectJsonHookFile(filePath, { namedKey = null } = {}) {
  if (!fs.existsSync(filePath)) {
    return { path: filePath, exists: false, status: "missing", issues: [], legacy_commands: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    return {
      path: filePath,
      exists: true,
      status: "invalid_json",
      issues: [`Malformed JSON: ${error.message}`],
      legacy_commands: [],
    };
  }
  const issues = [];
  const legacyCommands = [];
  const hooksObj = namedKey ? parsed?.hooks : parsed?.hooks ?? parsed;
  const serialized = JSON.stringify(parsed || {});
  const legacyPatterns = [
    /orca-send\.mjs/i,
    /\bhail\s+drain\b(?!.*--mark-read)/i,
    /\bpi-hail-bridge\b/i,
  ];
  for (const pat of legacyPatterns) {
    const match = serialized.match(pat);
    if (match) legacyCommands.push(match[0]);
  }
  if (!hooksObj || typeof hooksObj !== "object") {
    issues.push("No hooks object found");
  } else if (namedKey) {
    const stopEntries = Array.isArray(hooksObj.Stop) ? hooksObj.Stop : [];
    const hasStop = stopEntries.some((entry) => entry?.name === namedKey || /hail/i.test(JSON.stringify(entry)));
    if (!hasStop) issues.push(`Missing Stop hook entry for ${namedKey}`);
  } else {
    const stopEntries = Array.isArray(hooksObj.Stop) ? hooksObj.Stop : [];
    const hasHailStop = stopEntries.some((entry) =>
      Array.isArray(entry?.hooks) && entry.hooks.some((h) => /\bhail\b/i.test(String(h?.command || "")))
    );
    if (!hasHailStop) issues.push("Missing Stop hook command invoking hail");
  }
  const status = issues.length > 0 || legacyCommands.length > 0 ? "warn" : "ok";
  return { path: filePath, exists: true, status, issues, legacy_commands: legacyCommands };
}

function readHostHint(hostHintDir, sessionId) {
  if (!hostHintDir || !sessionId) return null;
  try {
    const file = path.join(hostHintDir, hostHintFileName(sessionId));
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function checkSessionReachability(session, { homeDir, hostHintDir, cliVersion, workspaceRegistry, env }) {
  const liveness = evaluateSessionLiveness(session);
  const hint = readHostHint(hostHintDir, session.session_id);
  const hasWorkspaceFallback = Boolean(
    workspaceRegistry && session.workspace_type && session.workspace_target
  );
  const issues = [];
  let mode = "hook_or_pull";
  let reachable = liveness.live;
  let bridgeVersion = hint?.bridge_version || null;
  let versionDrift = false;

  if (!liveness.live) {
    return {
      session_id: session.session_id,
      name: session.name,
      harness: session.harness,
      liveness,
      reachable: false,
      mode: "offline",
      bridge_version: bridgeVersion,
      version_drift: false,
      issues: [`Session not live (${liveness.reason})`],
    };
  }

  if (session.harness === "pi") {
    mode = "watch_waiter";
    if (!hint) {
      issues.push("Missing host hint file; watch waiter or bridge status unverified");
    } else if (!bridgeVersion) {
      versionDrift = true;
      issues.push(`Pi bridge version unknown (CLI ${cliVersion}); consider re-running: hail install pi`);
    } else if (bridgeVersion !== cliVersion) {
      versionDrift = true;
      issues.push(`Pi bridge version drift: bridge=${bridgeVersion} vs cli=${cliVersion}`);
    }
    const extPath = path.join(env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"), "extensions", "hail-bridge.ts");
    const extVersion = extractBridgeVersionFromExt(extPath);
    if (extVersion && extVersion !== cliVersion && !versionDrift) {
      versionDrift = true;
      bridgeVersion = extVersion;
      issues.push(`Installed pi extension version drift: ext=${extVersion} vs cli=${cliVersion}`);
    }
  } else if (session.harness === "antigravity") {
    if (hint?.ls_address && hint?.csrf_token) {
      const exe = hint.agentapi_exe || env.ANTIGRAVITY_AGENTAPI_EXE || "agy";
      if (isCommandOnPath(exe, env)) {
        mode = "agentapi_push";
      } else {
        mode = hasWorkspaceFallback ? "workspace_fallback" : "hook_drain";
        issues.push(`agy agentapi executable not reachable: ${exe}`);
      }
    } else {
      mode = hasWorkspaceFallback ? "workspace_fallback" : "hook_drain";
      issues.push("Missing antigravity agentapi endpoint in hosts/<sid>.json");
    }
  } else if (session.harness === "claude-code") {
    const waiterFile = path.join(homeDir, "rewake", `${hostHintFileName(session.session_id).replace(/\.json$/, "")}.waiter`);
    if (fs.existsSync(waiterFile)) {
      mode = "rewake_waiter";
    } else if (hasWorkspaceFallback) {
      mode = "workspace_fallback";
    } else {
      mode = "hook_drain";
      issues.push("No active rewake waiter or workspace fallback; relies on next hook drain");
    }
  } else if (session.harness === "codex") {
    const codexBin = env.CODEX_BIN || "codex";
    if (isCommandOnPath(codexBin, env)) {
      mode = "codex_queue";
    } else {
      mode = hasWorkspaceFallback ? "workspace_fallback" : "hook_drain";
      issues.push(`Codex binary not found on PATH (${codexBin}); queued messages wait for hook drain`);
    }
  } else if (session.harness === "jcode") {
    mode = env.JCODE_SESSION || env.JCODE_SESSION_ID ? "jcode_push" : "hook_drain";
  }

  return {
    session_id: session.session_id,
    name: session.name,
    harness: session.harness,
    workspace_type: session.workspace_type || "",
    workspace_target: session.workspace_target || "",
    liveness,
    reachable,
    mode,
    bridge_version: bridgeVersion,
    version_drift: versionDrift,
    issues,
  };
}

export function runDoctor({
  explicitHome,
  env = process.env,
  workspaceRegistry = null,
} = {}) {
  const cliVersion = getCliVersion();
  const homeDir = resolveHomeDir(explicitHome);
  const hostHintDir = path.join(homeDir, "hosts");
  const ro = openReadOnlyStore(explicitHome);

  const storage = {
    home_dir: homeDir,
    db_path: ro.dbPath,
    exists: ro.exists,
    writable: false,
    journal_mode: null,
    integrity: null,
    unread_mismatches: [],
    issues: [],
  };

  try {
    try {
      if (fs.existsSync(homeDir)) {
        fs.accessSync(homeDir, fs.constants.W_OK);
        if (!ro.exists || (() => { fs.accessSync(ro.dbPath, fs.constants.W_OK); return true; })()) {
          storage.writable = true;
        }
      } else {
        storage.issues.push(`Hail home directory does not exist yet: ${homeDir}`);
      }
    } catch (error) {
      storage.issues.push(`Home or DB not writable: ${error.message}`);
    }

    let sessions = [];
    if (!ro.exists) {
      storage.issues.push("Database hail.db does not exist yet (read-only check did not initialize it)");
    } else {
      try {
        storage.journal_mode = ro.db.prepare("PRAGMA journal_mode").get()?.journal_mode || null;
        const quick = ro.db.prepare("PRAGMA quick_check").get();
        storage.integrity = quick ? Object.values(quick)[0] : "unknown";
        if (storage.integrity !== "ok") {
          storage.issues.push(`SQLite quick_check reported: ${storage.integrity}`);
        }
        const cols = new Set(ro.db.prepare("PRAGMA table_info(messages)").all().map((c) => c.name));
        for (const reqCol of ["envelope_mode", "accepted_at", "fetched_at", "receipt_detail"]) {
          if (!cols.has(reqCol)) {
            storage.issues.push(`Schema missing Wave 1 column messages.${reqCol} (run any write command to migrate)`);
          }
        }
        const allSessions = ro.db.prepare("SELECT * FROM sessions ORDER BY last_seen_at DESC").all();
        for (const s of allSessions) {
          const actual = ro.db
            .prepare("SELECT COUNT(*) AS cnt FROM messages WHERE read_at IS NULL AND delivery_status != 'dispatching' AND (to_session = ? OR to_name = ?)")
            .get(s.session_id, s.name || s.session_id)?.cnt ?? 0;
          if (Number(s.unread_count) !== Number(actual)) {
            storage.unread_mismatches.push({
              session_id: s.session_id,
              name: s.name,
              stored_unread: Number(s.unread_count),
              actual_unread: Number(actual),
            });
          }
        }
        if (storage.unread_mismatches.length > 0) {
          storage.issues.push(`Unread count drift on ${storage.unread_mismatches.length} session(s)`);
        }
        sessions = allSessions.map((row) => ({
          ...row,
          capabilities: (() => {
            try {
              return JSON.parse(row.capabilities_json || "[]");
            } catch {
              return [];
            }
          })(),
        }));
      } catch (error) {
        storage.issues.push(`Database inspection failed: ${error.message}`);
      }
    }

    const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    const codexDir = env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const agyConfigDir = env.ANTIGRAVITY_CONFIG_DIR || path.join(os.homedir(), ".gemini", "config");
    const piExtPath = path.join(
      env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"),
      "extensions",
      "hail-bridge.ts"
    );

    const hooks = {
      claude: inspectJsonHookFile(path.join(claudeDir, "settings.json")),
      codex: inspectJsonHookFile(path.join(codexDir, "hooks.json")),
      antigravity: inspectJsonHookFile(path.join(agyConfigDir, "hooks.json"), { namedKey: "hail" }),
      pi: {
        path: piExtPath,
        exists: fs.existsSync(piExtPath),
        bridge_version: extractBridgeVersionFromExt(piExtPath),
        cli_version: cliVersion,
      },
    };
    hooks.pi.version_drift = Boolean(hooks.pi.exists && hooks.pi.bridge_version !== cliVersion);

    const liveSessions = [];
    for (const s of sessions) {
      const check = evaluateSessionLiveness(s);
      if (check.live || s.status !== "offline") {
        liveSessions.push(
          checkSessionReachability(s, { homeDir, hostHintDir, cliVersion, workspaceRegistry, env })
        );
      }
    }

    const hasError =
      storage.integrity && storage.integrity !== "ok" ||
      hooks.claude.status === "invalid_json" ||
      hooks.codex.status === "invalid_json" ||
      hooks.antigravity.status === "invalid_json";
    const hasWarn =
      storage.issues.length > 0 ||
      hooks.pi.version_drift ||
      [hooks.claude, hooks.codex, hooks.antigravity].some((h) => h.status === "warn") ||
      liveSessions.some((s) => s.issues.length > 0);

    // 選配外部 Transport：mcp2cli 未安裝只停用 mcp transport，不影響本機、ssh、via（不計入 warn／error）。
    const mcp2cliInfo = inspectMcp2cli({ env });
    const optional = {
      mcp2cli: {
        available: mcp2cliInfo.available,
        command: mcp2cliInfo.command,
        binary: mcp2cliInfo.binary,
        reason: mcp2cliInfo.reason || null,
      },
    };

    return {
      ok: !hasError,
      status: hasError ? "error" : hasWarn ? "warn" : "ok",
      cli_version: cliVersion,
      storage,
      hooks,
      optional,
      sessions: liveSessions,
    };
  } finally {
    ro.close();
  }
}
