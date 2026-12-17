import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readHostHintRaw, resolveHostIdentity, PI_ID_ENV_CHAIN, PI_HOST_PATTERNS } from "./host-identity.mjs";
import { readHarnessTranscript } from "../../transcript.mjs";

const CLI_BIN_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../bin/hail.mjs");
const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../package.json");
const BRIDGE_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

/**
 * bridge 會把 node 路徑寫死進 extension；若直接寫 process.execPath，在 fnm 環境下
 * 會變成`fnm_multishells/<pid>_*` 這種消亡後被清理的臨時 symlink，重開後整支失效。
 * 因此優先回退到 fnm default alias，最後才用 PATH 上的 node。
 */
function resolveStableNodePath() {
  const current = process.execPath;
  if (!/fnm_multishells/i.test(current)) return current;

  const candidates = [];
  if (process.env.FNM_DIR) {
    candidates.push(
      path.join(process.env.FNM_DIR, "aliases", "default", process.platform === "win32" ? "node.exe" : "bin/node")
    );
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // 忽略無法存取的候選路徑
    }
  }
  return "node";
}

export const PI_CONTROL_PREFIX = "[hail:pi-control] ";

export function parsePiNativeControl(message, { selfSessionId = "" } = {}) {
  if (!message || typeof message.text !== "string") return null;
  if (!message.text.startsWith(PI_CONTROL_PREFIX)) return null;
  if (selfSessionId && String(message.from_session || "") !== String(selfSessionId)) {
    return null;
  }
  try {
    const raw = message.text.slice(PI_CONTROL_PREFIX.length).trim();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const steps = Array.isArray(parsed.steps)
      ? parsed.steps.map((s) => String(s ?? "").trim()).filter(Boolean)
      : [];
    const action = typeof parsed.action === "string" ? parsed.action.trim() : "";
    if (action !== "new_session_then_prompt" && steps.length === 0) return null;
    return { action: action || "new_session_then_prompt", steps };
  } catch {
    return null;
  }
}

export async function processPiBridgeMessages(messages, { pi, ctx, selfSessionId = "", onSessionChanged } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const controlMessages = [];
  const normalMessages = [];
  for (const msg of list) {
    const parsed = parsePiNativeControl(msg, { selfSessionId });
    if (parsed) {
      controlMessages.push({ msg, control: parsed });
    } else {
      normalMessages.push(msg);
    }
  }

  let deliveredNormal = 0;
  if (normalMessages.length > 0 && typeof pi?.sendMessage === "function") {
    pi.sendMessage(
      { customType: "hail", content: JSON.stringify(normalMessages), display: true },
      { triggerTurn: true, deliverAs: "followUp" }
    );
    deliveredNormal = normalMessages.length;
  }

  let handledControl = 0;
  const errors = [];
  for (const { control } of controlMessages) {
    const { action, steps } = control;
    const wantsNewSession =
      action === "new_session_then_prompt" || (steps[0] && steps[0].trim().toLowerCase() === "/new");
    const followUps =
      steps[0] && steps[0].trim().toLowerCase() === "/new" ? steps.slice(1) : steps;

    if (wantsNewSession) {
      if (typeof ctx?.newSession !== "function") {
        errors.push("ctx.newSession unavailable");
        continue;
      }
      try {
        await ctx.newSession();
        if (typeof onSessionChanged === "function") {
          await onSessionChanged(ctx);
        }
      } catch (err) {
        errors.push(err?.message || "ctx.newSession failed");
        continue;
      }
    }

    for (const step of followUps) {
      if (typeof pi?.sendUserMessage === "function") {
        await pi.sendUserMessage(step);
      } else if (typeof pi?.sendMessage === "function") {
        pi.sendMessage(
          { customType: "hail-control", content: step, display: true },
          { triggerTurn: true, deliverAs: "followUp" }
        );
      }
    }
    handledControl += 1;
  }

  return { handledControl, deliveredNormal, errors };
}

export function shouldSkipPiExtension({ argv = process.argv, env = process.env, cwd = process.cwd(), hasUI = true } = {}) {
  if (env.HAIL_FORCE === "1") return false;
  if (env.HAIL_DISABLE === "1" || env.PI_HAIL_DISABLE === "1" || env.PI_SUBAGENT === "1") return true;
  if (hasUI === false) return true;

  // Skip print / rpc / json / ephemeral test sessions
  const nonInteractiveFlags = new Set(["-p", "--print", "--no-session"]);
  if (argv.some((a) => nonInteractiveFlags.has(a))) return true;
  const modeIdx = argv.indexOf("--mode");
  if (modeIdx !== -1 && ["rpc", "json"].includes(argv[modeIdx + 1])) return true;

  // Skip OS temp e2e test directories
  const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
  const cwdNorm = path.resolve(cwd).toLowerCase();
  if (cwdNorm.startsWith(tmpNorm)) return true;

  return false;
}

function buildPiExtSource() {
  const binLit = JSON.stringify(CLI_BIN_PATH);
  const nodeLit = JSON.stringify(resolveStableNodePath());
  const versionLit = JSON.stringify(BRIDGE_VERSION);
  // 與 CLI 端共用同一條 id 鏈，避免 bridge 與 `hail reg` 註冊到不同身分。
  const envChainLit = JSON.stringify(PI_ID_ENV_CHAIN);
  return `// Auto-generated by hail (bridge_version=${BRIDGE_VERSION})
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function shouldSkip(ctx) {
  if (process.env.HAIL_FORCE === "1") return false;
  if (process.env.HAIL_DISABLE === "1" || process.env.PI_HAIL_DISABLE === "1" || process.env.PI_SUBAGENT === "1") return true;
  if (ctx && ctx.hasUI === false) return true;
  const argv = process.argv || [];
  if (argv.includes("-p") || argv.includes("--print") || argv.includes("--no-session")) return true;
  const modeIdx = argv.indexOf("--mode");
  if (modeIdx !== -1 && ["rpc", "json"].includes(argv[modeIdx + 1])) return true;
  const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
  if (path.resolve(process.cwd()).toLowerCase().startsWith(tmpNorm)) return true;
  return false;
}

const ID_ENV_CHAIN = ${envChainLit};
const BRIDGE_VERSION = ${versionLit};
const PI_CONTROL_PREFIX = ${JSON.stringify(PI_CONTROL_PREFIX)};

function parseBridgeControlMessage(msg, selfSessionId) {
  if (!msg || typeof msg.text !== "string") return null;
  if (!msg.text.startsWith(PI_CONTROL_PREFIX)) return null;
  if (selfSessionId && String(msg.from_session || "") !== String(selfSessionId)) return null;
  try {
    const parsed = JSON.parse(msg.text.slice(PI_CONTROL_PREFIX.length).trim());
    if (!parsed || typeof parsed !== "object") return null;
    const steps = Array.isArray(parsed.steps)
      ? parsed.steps.map((s) => String(s ?? "").trim()).filter(Boolean)
      : [];
    const action = typeof parsed.action === "string" ? parsed.action.trim() : "new_session_then_prompt";
    if (action !== "new_session_then_prompt" && steps.length === 0) return null;
    return { action, steps };
  } catch {
    return null;
  }
}

// bridge 跑在 harness 進程內，因此 id 與 host pid 一次取得並標注來源。
// Pi 的 session id 由 session context 提供；環境變數只作 fallback，因為它
// 在部分啟動方式下只會注入工具子進程，不會出現在 extension host。
function resolveBridgeIdentity(ctx) {
  const piSessionId = ctx?.sessionManager?.getSessionId?.();
  if (typeof piSessionId === "string" && piSessionId.trim()) {
    return { id: piSessionId.trim(), source: "pi:sessionManager" };
  }
  for (const key of ID_ENV_CHAIN) {
    const value = process.env[key];
    if (typeof value === "string" && value.trim()) {
      return { id: value.trim(), source: \`env:\${key}\` };
    }
  }
  return { id: \`pi-\${process.pid}\`, source: "pid:self" };
}

function hostHintPath(id) {
  const dir = path.join(process.env.HAIL_HOME || path.join(os.homedir(), ".hail"), "hosts");
  const safe = String(id).replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(dir, \`\${safe}.json\`);
}

// 公布真實 host pid 與 transcript 路徑，讓之後的 CLI 子進程零延遲取得。
function publishHostHint(id, source, ctx) {
  try {
    const file = hostHintPath(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    } catch {}
    const peekDisabled = process.env.HAIL_PEEK_DISABLE === "1";
    const sessionFile = peekDisabled
      ? ""
      : String(ctx?.sessionManager?.getSessionFile?.() || process.env.PI_SESSION_FILE || existing.transcript_path || "").trim();
    const payload = {
      ...existing,
      session_id: id,
      pid: process.pid,
      harness: "pi",
      id_source: source,
      bridge_version: BRIDGE_VERSION,
      peek_disabled: peekDisabled,
      at: Date.now(),
    };
    if (peekDisabled) {
      delete payload.transcript_path;
    } else if (sessionFile) {
      payload.transcript_path = sessionFile;
    }
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  } catch {}
}

function clearHostHint(id) {
  try { fs.rmSync(hostHintPath(id), { force: true }); } catch {}
}

export default function hailBridge(pi) {
  let sessionId = "";
  let sessionIdSource = "";
  let lastCtx = null;
  const hostPid = String(process.pid);
  let child = null;
  let stopped = false;
  let lastPublish = 0;

  function reportActivity(status, detail = "", tool = "") {
    if (!sessionId || stopped) return;
    try {
      const args = [
        ${binLit},
        "status",
        "--status",
        status,
        "--detail",
        detail,
        "--tool",
        tool,
        "--session",
        sessionId,
        "--id-source",
        sessionIdSource,
        "--pid",
        hostPid,
        "--pid-source",
        "flag:--pid",
        "--harness",
        "pi",
      ];
      const proc = spawn(${nodeLit}, args, {
        stdio: "ignore",
        windowsHide: true,
        detached: false,
      });
      proc.on("error", () => {});
      proc.unref?.();
    } catch {}
  }

  function startWatch() {
    if (child || stopped) return;
    if (Date.now() - lastPublish > 30000) {
      publishHostHint(sessionId, sessionIdSource, lastCtx);
      lastPublish = Date.now();
    }
    // 定期結束並重啟 watcher，讓 watchInbox 的 upsertSession 每 30 秒刷新 presence。
    child = spawn(${nodeLit}, [${binLit}, "watch", "--once", "--timeout", "30000", "--session", sessionId, "--id-source", sessionIdSource, "--pid", hostPid, "--pid-source", "flag:--pid", "--harness", "pi", "--json"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d.toString("utf8"); });
    child.on("close", async (code) => {
      child = null;
      if (stopped) return;
      if (code === 0 && out.trim()) {
        try {
          const messages = JSON.parse(out.trim());
          if (Array.isArray(messages) && messages.length > 0) {
            const normalMessages = [];
            const controlItems = [];
            for (const msg of messages) {
              const ctrl = parseBridgeControlMessage(msg, sessionId);
              if (ctrl) controlItems.push(ctrl);
              else normalMessages.push(msg);
            }
            if (normalMessages.length > 0) {
              pi.sendMessage(
                { customType: "hail", content: JSON.stringify(normalMessages), display: true },
                { triggerTurn: true, deliverAs: "followUp" }
              );
            }
            for (const ctrl of controlItems) {
              const wantsNew = ctrl.action === "new_session_then_prompt" || (ctrl.steps[0] || "").toLowerCase() === "/new";
              const followUps = (ctrl.steps[0] || "").toLowerCase() === "/new" ? ctrl.steps.slice(1) : ctrl.steps;
              if (wantsNew && typeof lastCtx?.newSession === "function") {
                try {
                  await lastCtx.newSession();
                  const nextId = resolveBridgeIdentity(lastCtx);
                  if (nextId.id && nextId.id !== sessionId) {
                    unregister(sessionId, sessionIdSource);
                    sessionId = nextId.id;
                    sessionIdSource = nextId.source;
                  }
                  publishHostHint(sessionId, sessionIdSource, lastCtx);
                  lastPublish = Date.now();
                } catch {}
              }
              for (const step of followUps) {
                if (typeof pi.sendUserMessage === "function") {
                  await pi.sendUserMessage(step);
                } else {
                  pi.sendMessage(
                    { customType: "hail-control", content: step, display: true },
                    { triggerTurn: true, deliverAs: "followUp" }
                  );
                }
              }
            }
          }
        } catch {
          // Ignore malformed watcher output and keep the heartbeat loop alive.
        }
      }
      setTimeout(startWatch, 250);
    });
  }

  function unregister(id, source) {
    if (!id) return;
    clearHostHint(id);
    try {
      execFileSync(${nodeLit}, [${binLit}, "unregister", "--session", id, "--id-source", source], { windowsHide: true, timeout: 2000 });
    } catch {}
  }

  pi.on("session_start", (_ev, ctx) => {
    if (shouldSkip(ctx)) {
      stopped = true;
      return;
    }
    lastCtx = ctx;
    const identity = resolveBridgeIdentity(ctx);
    if (sessionId && sessionId !== identity.id) {
      unregister(sessionId, sessionIdSource);
      if (child) child.kill();
    }
    sessionId = identity.id;
    sessionIdSource = identity.source;
    publishHostHint(sessionId, sessionIdSource, ctx);
    lastPublish = Date.now();
    startWatch();
  });

  pi.on("agent_start", () => {
    if (!stopped && sessionId) reportActivity("working", "", "");
  });

  pi.on("tool_execution_start", (ev) => {
    if (!stopped && sessionId) {
      const tool = String(ev?.toolName || ev?.name || ev?.tool || "").trim();
      reportActivity("tool", tool, tool);
    }
  });

  pi.on("tool_execution_end", () => {
    if (!stopped && sessionId) reportActivity("working", "", "");
  });

  pi.on("agent_end", () => {
    if (!stopped && sessionId) reportActivity("idle", "", "");
  });

  pi.on("session_shutdown", () => {
    stopped = true;
    if (child) child.kill();
    unregister(sessionId, sessionIdSource);
  });
}
`;
}

export const piAdapter = {
  id: "pi",
  capabilities: ["watch", "idle-wake", "steer", "native-session-control"],
  // id 與 host pid 一起解析（穩定的 harness id 優先，否則退回祖先程序 PID）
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
    const isPi =
      explicitHarness === "pi" ||
      env.PI_SESSION_ID ||
      env.PI_SESSION_FILE ||
      env.PI_CODING_AGENT_DIR ||
      env.PI_CODING_AGENT === "true";
    if (!isPi) return { matched: false };

    const identity = resolveHostIdentity({
      env,
      harness: "pi",
      idCandidates: PI_ID_ENV_CHAIN,
      hostPatterns: PI_HOST_PATTERNS,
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
    const extDir = targetDir || path.join(os.homedir(), ".pi", "agent", "extensions");
    const filePath = path.join(extDir, "hail-bridge.ts");
    if (!dryRun) {
      fs.mkdirSync(extDir, { recursive: true });
      fs.writeFileSync(filePath, buildPiExtSource(), "utf8");
    }
    return { id: "pi", installed: true, path: filePath, dryRun };
  },
  async uninstall({ targetDir, dryRun = false } = {}) {
    const extDir = targetDir || path.join(os.homedir(), ".pi", "agent", "extensions");
    const filePath = path.join(extDir, "hail-bridge.ts");
    const exists = fs.existsSync(filePath);
    if (exists && !dryRun) {
      fs.rmSync(filePath, { force: true });
    }
    return { id: "pi", uninstalled: exists, path: filePath, dryRun };
  },
  async deliver() {
    // Pi extension watches SQLite via \`hail watch --once\` and triggers turn natively.
    return { status: "woken", detail: "delivered to Pi extension watcher" };
  },
  async readTranscript(session, { limit = 8, maxBytes = 32768, hostHintDir = "" } = {}) {
    const hint = readHostHintRaw(hostHintDir, session?.session_id);
    if (hint?.peek_disabled) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "peek_disabled_by_target" };
    }
    const transcriptPath = hint?.transcript_path || session?.transcript_path || "";
    if (!transcriptPath) {
      return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "pi transcript_path missing in hosts hint" };
    }
    return readHarnessTranscript("pi", transcriptPath, { limit, maxBytes });
  },
};
