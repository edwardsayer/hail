import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { HailError } from "./errors.mjs";
import { isTrustedPidSource } from "./adapters/harness/host-identity.mjs";
import { PI_CONTROL_PREFIX } from "./adapters/harness/pi.mjs";
import { createHarnessRegistry } from "./adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "./adapters/workspace/registry.mjs";
import { dispatchMessage } from "./router.mjs";
import {
  cancelSchedulesForHost,
  claimDueSchedules,
  completeScheduleRun,
  getNextScheduleTimeForHost,
  getSession,
  isPidAlive,
  openStore,
} from "./store.mjs";

const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/gi;
const DURATION_UNITS_MS = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * Parse a duration string such as `500ms`, `10s`, `15m`, `1h30m`, or `2d`.
 */
export function parseDurationMs(raw) {
  const text = String(raw ?? "").trim();
  if (!text) {
    throw new HailError("Duration cannot be empty (examples: 500ms, 10s, 15m, 1h30m).", {
      code: "invalid_args",
      retryable: false,
    });
  }
  let matched = "";
  let totalMs = 0;
  DURATION_TOKEN_RE.lastIndex = 0;
  for (const m of text.matchAll(DURATION_TOKEN_RE)) {
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val) || val <= 0 || !DURATION_UNITS_MS[unit]) {
      throw new HailError(`Invalid duration token in "${text}".`, {
        code: "invalid_args",
        retryable: false,
      });
    }
    matched += m[0];
    totalMs += val * DURATION_UNITS_MS[unit];
  }
  const rounded = Math.round(totalMs);
  if (!matched || matched.toLowerCase() !== text.toLowerCase() || !Number.isFinite(rounded) || rounded <= 0) {
    throw new HailError(`Invalid duration "${text}". Expected values like 500ms, 10s, 15m, 1h30m.`, {
      code: "invalid_args",
      retryable: false,
    });
  }
  return rounded;
}

/**
 * Retrieve the process start timestamp in Unix epoch milliseconds (0 if unavailable).
 * Used together with `host_pid` to detect OS PID reuse.
 */
export function getProcessBirthMs(pid, { platform = process.platform, exec = execFileSync } = {}) {
  const pidNum = Math.trunc(Number(pid));
  if (!Number.isFinite(pidNum) || pidNum <= 0) return 0;

  if (platform === "win32") {
    try {
      const script = `$p = Get-Process -Id ${pidNum} -ErrorAction SilentlyContinue; if ($p) { [int64]($p.StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds }`;
      const out = exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
      });
      const parsed = Number(String(out || "").trim());
      return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
    } catch {
      return 0;
    }
  }

  if (platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pidNum}/stat`, "utf8");
      const rparen = stat.lastIndexOf(")");
      if (rparen > 0) {
        const rest = stat.slice(rparen + 2).trim().split(/\s+/);
        const startTicks = Number(rest[19]);
        const procStat = fs.readFileSync("/proc/stat", "utf8");
        const btimeMatch = procStat.match(/^btime\s+(\d+)/m);
        if (Number.isFinite(startTicks) && btimeMatch) {
          const btimeSec = Number(btimeMatch[1]);
          // Standard Linux USER_HZ = 100
          return Math.trunc(btimeSec * 1000 + (startTicks * 1000) / 100);
        }
      }
    } catch {
      // fall through to `ps`
    }
  }

  try {
    const out = exec("ps", ["-o", "lstart=", "-p", String(pidNum)], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
    const parsed = Date.parse(String(out || "").trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function isHostAlive(
  hostPid,
  expectedBirthMs = 0,
  { isAlive = isPidAlive, getBirthMs = getProcessBirthMs, toleranceMs = 2000 } = {}
) {
  const pidNum = Math.trunc(Number(hostPid) || 0);
  if (pidNum <= 0) {
    return { alive: true, reason: "no_host_pid" };
  }
  if (!isAlive(pidNum)) {
    return { alive: false, reason: "pid_not_alive" };
  }
  const expected = Number(expectedBirthMs) || 0;
  if (expected > 0) {
    const actual = Number(getBirthMs(pidNum)) || 0;
    if (actual === 0 && !isAlive(pidNum)) {
      return { alive: false, reason: "pid_not_alive" };
    }
    if (actual > 0 && Math.abs(actual - expected) > toleranceMs) {
      return { alive: false, reason: "pid_reused", expectedBirthMs: expected, actualBirthMs: actual };
    }
  }
  return { alive: true, reason: "alive" };
}

export function resolveHostBinding({
  identity = {},
  session = null,
  explicitHostPid,
  explicitHostBirthMs,
  getBirthMs = getProcessBirthMs,
  ppid = process.ppid,
} = {}) {
  const explicitPidNum = Math.trunc(Number(explicitHostPid) || 0);
  let hostPid = 0;
  let hostPidSource = "none";

  if (explicitPidNum > 0) {
    hostPid = explicitPidNum;
    hostPidSource = "flag:--host-pid";
  } else if (Number(identity.pid) > 0 && isTrustedPidSource(identity.pid_source)) {
    hostPid = Math.trunc(Number(identity.pid));
    hostPidSource = identity.pid_source;
  } else if (Number(session?.pid) > 0 && isTrustedPidSource(session?.pid_source)) {
    hostPid = Math.trunc(Number(session.pid));
    hostPidSource = session.pid_source;
  } else if (Number(ppid) > 0) {
    // CLI `hail schedule add` exits immediately; bind to parent shell/agent PID, never `process.pid`.
    hostPid = Math.trunc(Number(ppid));
    hostPidSource = "ppid";
  }

  const explicitBirthNum = Math.trunc(Number(explicitHostBirthMs) || 0);
  const hostBirthMs =
    explicitBirthNum > 0 ? explicitBirthNum : hostPid > 0 ? Math.trunc(Number(getBirthMs(hostPid)) || 0) : 0;

  return { hostPid, hostBirthMs, hostPidSource };
}

export function parseMacroSteps(rawSteps) {
  const rawList = Array.isArray(rawSteps) ? rawSteps : rawSteps != null ? [rawSteps] : [];
  const steps = [];
  for (const item of rawList) {
    if (item == null) continue;
    const str = String(item).trim();
    if (!str) continue;
    if (str.startsWith("[")) {
      let parsed;
      try {
        parsed = JSON.parse(str);
      } catch (err) {
        throw new HailError(`Invalid JSON array for --macro/--steps: ${err.message}`, {
          code: "invalid_args",
          retryable: false,
        });
      }
      if (!Array.isArray(parsed)) {
        throw new HailError("--macro/--steps JSON must be a non-empty array of strings.", {
          code: "invalid_args",
          retryable: false,
        });
      }
      for (const entry of parsed) {
        const clean = String(entry ?? "").trim();
        if (clean) steps.push(clean);
      }
    } else {
      steps.push(str);
    }
  }
  if (steps.length === 0) {
    throw new HailError("At least one non-empty step is required for a macro schedule.", {
      code: "invalid_args",
      retryable: false,
    });
  }
  return steps;
}

export function validateScheduleWorkspace({ mode, identity = {}, session = null, workspaceRegistry } = {}) {
  const effectiveSession = {
    ...identity,
    ...(session || {}),
    workspace_type: session?.workspace_type || identity.workspace_type || "",
    workspace_target: session?.workspace_target || identity.workspace_target || "",
    harness: session?.harness || identity.harness || "",
    id_source: session?.id_source || identity.id_source || "",
  };

  if (mode === "pty-macro") {
    const supported = Boolean(workspaceRegistry?.supportsPtyMacro?.(effectiveSession));
    if (!supported) {
      throw new HailError(
        `workspace does not support PTY macro delivery (workspace=${effectiveSession.workspace_type || "none"})`,
        {
          code: "unsupported_workspace_macro",
          retryable: false,
          details: {
            workspace_type: effectiveSession.workspace_type || "none",
            workspace_target: effectiveSession.workspace_target || "",
          },
        }
      );
    }
  } else if (mode === "pi-native") {
    if (effectiveSession.harness !== "pi") {
      throw new HailError(`pi-native schedule mode requires harness=pi (got ${effectiveSession.harness || "unknown"}).`, {
        code: "unsupported_harness_macro",
        retryable: false,
        details: { harness: effectiveSession.harness || "" },
      });
    }
  } else if (mode !== "message") {
    throw new HailError(`Unsupported schedule mode: ${mode}`, {
      code: "invalid_args",
      retryable: false,
    });
  }

  return effectiveSession;
}

export function buildPiNativeControlText(steps) {
  return `${PI_CONTROL_PREFIX}${JSON.stringify({
    action: "new_session_then_prompt",
    steps: parseMacroSteps(steps),
  })}`;
}

const BUSY_STATUS_RE = /^(working|busy|running|tool|awaiting_human)$/i;
const BUSY_SCREEN_RE = /^(?:starting new session|resetting|thinking|working|loading)\b|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/im;
const NEW_SESSION_READY_RE = /new session|session started|conversation (?:reset|cleared)|context (?:cleared|reset|0%)|started new/i;
const IDLE_PROMPT_LINE_RE = /^(?:>|❯|›|\$|pi>|codex>|claude>)\s*$/i;
const RESET_STEP_RE = /^\/(?:new|clear|reset)\b/i;

export function isStepReady(beforeScreen, afterScreen, stepText = "", { readyPattern = "" } = {}) {
  if (!afterScreen?.ok || afterScreen.connected === false || afterScreen.writable === false) {
    return false;
  }
  if (afterScreen.user_draft_present) return false;
  if (BUSY_STATUS_RE.test(String(afterScreen.status || ""))) return false;

  const beforeLines = Array.isArray(beforeScreen?.lines) ? beforeScreen.lines : [];
  const afterLines = Array.isArray(afterScreen?.lines) ? afterScreen.lines : [];
  const joinedBefore = beforeLines.join("\n");
  const joinedAfter = afterLines.join("\n");
  if (BUSY_SCREEN_RE.test(joinedAfter)) return false;

  if (readyPattern) {
    return new RegExp(readyPattern, "i").test(joinedAfter);
  }

  const nonEmptyAfter = afterLines.map((l) => String(l ?? "").trim()).filter(Boolean);
  const lastLine = nonEmptyAfter.length > 0 ? nonEmptyAfter[nonEmptyAfter.length - 1] : "";
  const changed = joinedAfter !== joinedBefore;

  if (RESET_STEP_RE.test(String(stepText || "").trim())) {
    if (!changed) return false;
    if (NEW_SESSION_READY_RE.test(joinedAfter)) return true;
    const cmdPrefix = String(stepText || "").trim().toLowerCase();
    const stillUnprocessedCommand = lastLine.toLowerCase().includes(cmdPrefix);
    return !stillUnprocessedCommand && IDLE_PROMPT_LINE_RE.test(lastLine);
  }

  if (!changed) return false;
  return String(afterScreen.status || "").toLowerCase() === "idle" || IDLE_PROMPT_LINE_RE.test(lastLine);
}

export async function runPtyMacro(
  schedule,
  workspaceRegistry,
  {
    stepTimeoutMs = 30000,
    readyPollMs = 250,
    sleep = defaultSleep,
    readScreenOpts = {},
    sendPtyOpts = {},
    now = () => Date.now(),
    sessionStatus = "",
  } = {}
) {
  const payload = schedule.payload || {};
  const steps = parseMacroSteps(payload.steps);
  const readyPattern = typeof payload.ready_pattern === "string" ? payload.ready_pattern : "";
  const timeoutMs = Math.max(50, Number(payload.step_timeout_ms) || Number(stepTimeoutMs) || 30000);
  const pollInterval = Math.max(10, Number(readyPollMs) || 250);

  const targetSession = {
    session_id: schedule.owner_session,
    name: schedule.owner_name || schedule.owner_session,
    workspace_type: schedule.workspace_type,
    workspace_target: schedule.workspace_target,
  };

  if (!workspaceRegistry?.supportsPtyMacro?.(targetSession)) {
    return {
      ok: false,
      deferred: false,
      fatal: true,
      error: "unsupported_workspace_macro",
      sentSteps: [],
    };
  }

  if (schedule.if_idle && BUSY_STATUS_RE.test(String(sessionStatus || ""))) {
    return {
      ok: false,
      deferred: true,
      fatal: false,
      error: `target_busy:${sessionStatus}`,
      sentSteps: [],
    };
  }

  const initialScreen = await workspaceRegistry.readScreen(targetSession, { lines: 40, ...readScreenOpts });
  if (!initialScreen?.ok || initialScreen.connected === false || initialScreen.writable === false) {
    return {
      ok: false,
      deferred: false,
      fatal: true,
      error: `macro_workspace_unavailable:${initialScreen?.reason || "not_ready"}`,
      sentSteps: [],
    };
  }
  if (initialScreen.user_draft_present) {
    return {
      ok: false,
      deferred: true,
      fatal: false,
      error: "user_draft_present",
      sentSteps: [],
    };
  }
  if (BUSY_STATUS_RE.test(String(initialScreen.status || ""))) {
    return {
      ok: false,
      deferred: true,
      fatal: false,
      error: `screen_busy:${initialScreen.status}`,
      sentSteps: [],
    };
  }

  let currentScreen = initialScreen;
  const sentSteps = [];

  for (let i = 0; i < steps.length; i += 1) {
    const stepText = steps[i];
    if (i > 0) {
      const preStep = await workspaceRegistry.readScreen(targetSession, { lines: 40, ...readScreenOpts });
      if (!preStep?.ok || preStep.connected === false || preStep.writable === false) {
        return {
          ok: false,
          deferred: false,
          fatal: true,
          error: `macro_workspace_unavailable:step_${i}`,
          sentSteps,
        };
      }
      if (preStep.user_draft_present) {
        return {
          ok: false,
          deferred: false,
          fatal: true,
          error: `macro_user_draft_interrupted:step_${i}`,
          sentSteps,
        };
      }
      currentScreen = preStep;
    }

    const sendRes = await workspaceRegistry.sendPtyInput(targetSession, stepText, {
      submit: true,
      ...sendPtyOpts,
    });
    if (!sendRes?.ok) {
      return {
        ok: false,
        deferred: false,
        fatal: true,
        error: `macro_step_send_failed:step_${i}:${sendRes?.reason || "send_failed"}`,
        sentSteps,
      };
    }
    sentSteps.push(stepText);

    if (i < steps.length - 1) {
      const deadline = now() + timeoutMs;
      let ready = false;
      while (now() < deadline) {
        await sleep(Math.min(pollInterval, Math.max(1, deadline - now())));
        const afterScreen = await workspaceRegistry.readScreen(targetSession, { lines: 40, ...readScreenOpts });
        if (!afterScreen?.ok || afterScreen.connected === false || afterScreen.writable === false) {
          return {
            ok: false,
            deferred: false,
            fatal: true,
            error: `macro_workspace_lost:step_${i}`,
            sentSteps,
          };
        }
        if (isStepReady(currentScreen, afterScreen, stepText, { readyPattern })) {
          currentScreen = afterScreen;
          ready = true;
          break;
        }
      }
      if (!ready) {
        return {
          ok: false,
          deferred: false,
          fatal: true,
          error: `macro_step_ready_timeout:step_${i}`,
          sentSteps,
        };
      }
    }
  }

  return { ok: true, deferred: false, fatal: false, sentSteps };
}

export async function executeSchedule(
  store,
  schedule,
  { registry, workspaceRegistry, readScreenOpts, sendPtyOpts, sleep, stepTimeoutMs, readyPollMs, now = () => Date.now() } = {}
) {
  const effectiveRegistry = registry || createHarnessRegistry();
  const effectiveWs = workspaceRegistry || createWorkspaceRegistry();
  const payload = schedule.payload || {};
  const toTarget = payload.to || schedule.owner_session;
  const targetSession =
    getSession(store.db, toTarget) || getSession(store.db, schedule.owner_session);
  const ownerSession = getSession(store.db, schedule.owner_session);

  if (schedule.mode === "pty-macro") {
    return runPtyMacro(schedule, effectiveWs, {
      stepTimeoutMs,
      readyPollMs,
      sleep,
      readScreenOpts,
      sendPtyOpts,
      now,
      sessionStatus: targetSession?.status || ownerSession?.status || "",
    });
  }

  if (schedule.if_idle && BUSY_STATUS_RE.test(String(targetSession?.status || ""))) {
    return {
      ok: false,
      deferred: true,
      fatal: false,
      error: `target_busy:${targetSession.status}`,
    };
  }

  const ownerIdentity = {
    session_id: schedule.owner_session,
    name: ownerSession?.name || schedule.owner_name || schedule.owner_session,
    harness: ownerSession?.harness || "cli",
    cwd: ownerSession?.cwd || process.cwd(),
    room: schedule.room || ownerSession?.room || "global",
    workspace_type: ownerSession?.workspace_type || schedule.workspace_type || "",
    workspace_target: ownerSession?.workspace_target || schedule.workspace_target || "",
    capabilities: ownerSession?.capabilities || ["watch"],
  };

  if (schedule.mode === "pi-native") {
    const text = buildPiNativeControlText(payload.steps || []);
    const res = await dispatchMessage(store, effectiveRegistry, ownerIdentity, {
      to: schedule.owner_session,
      text,
      expectsReply: false,
      room: schedule.room,
      ifIdle: Boolean(schedule.if_idle),
      deliveryMode: "inline",
    });
    if (res.filtered) {
      return { ok: false, deferred: false, fatal: true, error: `${res.reason}:${res.detail}` };
    }
    return { ok: true, deferred: false, fatal: false, dispatch: res };
  }

  if (schedule.if_idle && targetSession?.workspace_type && effectiveWs) {
    const wsAdapter = effectiveWs.get?.(targetSession.workspace_type);
    if (wsAdapter?.supportsDraftWait) {
      const scr = await effectiveWs.readScreen(targetSession, { lines: 10, ...readScreenOpts });
      if (scr?.ok && scr.user_draft_present) {
        return { ok: false, deferred: true, fatal: false, error: "user_draft_present" };
      }
    }
  }

  const text = String(payload.text || "").trim();
  if (!text) {
    return { ok: false, deferred: false, fatal: true, error: "empty_schedule_message" };
  }

  const res = await dispatchMessage(store, effectiveRegistry, ownerIdentity, {
    to: toTarget,
    text,
    expectsReply: false,
    room: schedule.room,
    ifIdle: Boolean(schedule.if_idle),
    deliveryMode: payload.delivery_mode || "auto",
  });
  if (res.filtered) {
    return { ok: false, deferred: false, fatal: true, error: `${res.reason}:${res.detail}` };
  }
  return { ok: true, deferred: false, fatal: false, dispatch: res };
}

export function workerStatePath(homeDir, hostPid, hostBirthMs = 0) {
  const dir = path.join(homeDir, "workers");
  return path.join(dir, `schedule-${Number(hostPid) || 0}-${Number(hostBirthMs) || 0}.json`);
}

function readWorkerState(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeWorkerState(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
  fs.renameSync(tmp, filePath);
}

export function ensureScheduleWorker({
  homeDir,
  hostPid,
  hostBirthMs = 0,
  cliBinPath,
  spawnFn = spawn,
  staleWorkerMs = 30000,
  now = Date.now(),
} = {}) {
  const pidNum = Math.trunc(Number(hostPid) || 0);
  const birthNum = Math.trunc(Number(hostBirthMs) || 0);
  const stateFile = workerStatePath(homeDir, pidNum, birthNum);
  const existing = readWorkerState(stateFile);
  if (
    existing &&
    Number(existing.worker_pid) > 0 &&
    isPidAlive(Number(existing.worker_pid)) &&
    now - Number(existing.heartbeat_at || 0) <= staleWorkerMs
  ) {
    return { spawned: false, worker_pid: Number(existing.worker_pid), state_file: stateFile };
  }

  const child = spawnFn(
    process.execPath,
    [
      cliBinPath,
      "schedule",
      "worker",
      "--home",
      homeDir,
      "--host-pid",
      String(pidNum),
      "--host-birth-ms",
      String(birthNum),
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }
  );
  child?.unref?.();
  return { spawned: true, worker_pid: Number(child?.pid) || 0, state_file: stateFile };
}

export async function runScheduleWorker({
  homeDir,
  hostPid = 0,
  hostBirthMs = 0,
  once = false,
  pollMs = 1500,
  hostCheckMs = 10000,
  deferMs = 5000,
  isAlive = isPidAlive,
  getBirthMs = getProcessBirthMs,
  registry,
  workspaceRegistry,
  readScreenOpts,
  sendPtyOpts,
  sleep = defaultSleep,
  now = () => Date.now(),
} = {}) {
  const pidNum = Math.trunc(Number(hostPid) || 0);
  const birthNum = Math.trunc(Number(hostBirthMs) || 0);
  const store = openStore(homeDir);
  const workerId = `wrk-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
  const stateFile = workerStatePath(store.homeDir, pidNum, birthNum);
  const filterHostPid = pidNum > 0 ? pidNum : undefined;
  const filterHostBirth = pidNum > 0 ? birthNum : undefined;

  let executed = 0;
  let deferredCount = 0;
  let failed = 0;
  let cancelled = 0;
  let stoppedReason = "completed";
  let lastHostCheckAt = 0;

  try {
    for (;;) {
      const currentNow = now();
      writeWorkerState(stateFile, {
        worker_id: workerId,
        worker_pid: process.pid,
        host_pid: pidNum,
        host_birth_ms: birthNum,
        heartbeat_at: currentNow,
      });

      if (pidNum > 0 && currentNow - lastHostCheckAt >= hostCheckMs) {
        lastHostCheckAt = currentNow;
        const hostCheck = isHostAlive(pidNum, birthNum, { isAlive, getBirthMs });
        if (!hostCheck.alive) {
          cancelled += cancelSchedulesForHost(store.db, pidNum, birthNum, hostCheck.reason);
          stoppedReason = hostCheck.reason;
          break;
        }
      }

      const nextBefore = getNextScheduleTimeForHost(store.db, filterHostPid, filterHostBirth);
      if (nextBefore === null) {
        stoppedReason = "no_active_schedules";
        break;
      }

      const claimed = claimDueSchedules(store.db, {
        workerId,
        hostPid: filterHostPid,
        hostBirthMs: filterHostBirth,
        now: currentNow,
      });

      for (const item of claimed) {
        try {
          const outcome = await executeSchedule(store, item, {
            registry,
            workspaceRegistry,
            readScreenOpts,
            sendPtyOpts,
            sleep,
            now,
          });
          if (outcome.deferred) {
            deferredCount += 1;
            completeScheduleRun(store.db, item.schedule_id, {
              now: now(),
              deferred: true,
              deferMs,
              error: outcome.error || "deferred",
            });
          } else if (outcome.ok) {
            executed += 1;
            completeScheduleRun(store.db, item.schedule_id, { now: now() });
          } else {
            failed += 1;
            completeScheduleRun(store.db, item.schedule_id, {
              now: now(),
              fatal: true,
              error: outcome.error || "schedule_failed",
            });
          }
        } catch (err) {
          failed += 1;
          completeScheduleRun(store.db, item.schedule_id, {
            now: now(),
            fatal: true,
            error: err?.message || "schedule_exception",
          });
        }
      }

      const nextAfter = getNextScheduleTimeForHost(store.db, filterHostPid, filterHostBirth);
      if (nextAfter === null) {
        stoppedReason = "no_active_schedules";
        break;
      }
      if (once) {
        stoppedReason = "once";
        break;
      }

      const untilNext = Math.max(50, nextAfter - now());
      const sleepDuration = Math.min(pollMs, hostCheckMs, untilNext);
      await sleep(sleepDuration);
    }

    return {
      worker_id: workerId,
      host_pid: pidNum,
      host_birth_ms: birthNum,
      stopped_reason: stoppedReason,
      executed,
      deferred: deferredCount,
      failed,
      cancelled,
    };
  } finally {
    try {
      const current = readWorkerState(stateFile);
      if (!current || current.worker_id === workerId) {
        fs.rmSync(stateFile, { force: true });
      }
    } catch {
      // ignore cleanup errors
    }
    store.close();
  }
}
