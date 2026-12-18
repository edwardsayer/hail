import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { normalizeLabels, resolveHomeDir } from "../../store.mjs";
import { applyLoopGuard } from "./loop-guard.mjs";
import {
  getLocalMachineName,
  getMachine,
  parseRemoteTarget,
  splitCommandArgs,
} from "./machines.mjs";

/**
 * `mcp` Transport Adapter — 透過外部 `mcp2cli` 二進位接上 MCP `2026-07-28` Server
 * （`io.modelcontextprotocol/events` SEP-3415：`events poll` / `events stream`）。
 *
 * 限制（TRACK-remote 有效禁令）：
 *   - `mcp2cli` 是**選配**外部 CLI Transport；未安裝時僅停用 `mcp`，不影響本機 SQLite 與 `ssh`/`via`。
 *   - **禁止**走 `mcp2cli daemon` 代理 `events stream`；一律直接 spawn 子行程並消費 stdout NDJSON（Windows 相容）。
 *   - 本機內部協作不常駐 Daemon；對外連線池與 `~/.hail/relays/<hub>.json` 游標續傳由單一選配 Relay Gateway
 *     （`hail connect --peer <machine>`）持有，本機其他 CLI 仍直連 SQLite WAL。
 *
 * 假定的 `mcp2cli` CLI 契約（`mcp2cli` 指令串可由 machine.mcp2cli／`HAIL_MCP2CLI` 覆寫，支援引號參數）：
 *   mcp2cli <hub> events poll --cursor <cursor> --limit <n>
 *       → stdout NDJSON：{"event":"message","cursor":"cN","message":{...}} … {"event":"poll_end","cursor":"cN","hasMore":bool}
 *   mcp2cli <hub> events stream --cursor <cursor>
 *       → 長連線 stdout NDJSON：{"event":"message","cursor":"cN","message":{...}}（子行程退出＝斷線）
 *   mcp2cli <hub> room_send            （stdin JSON：{ to, from, fromSession, text, expectsReply, askId, replyToId, room, hopCount, maxHops }）
 *       → stdout 單行 JSON：{ "ok": true, "message_id": "...", "cursor": "cN", "delivery": "queued_at_relay" }
 *   mcp2cli <hub> room_ack <message_id>
 *       → stdout 單行 JSON：{ "ok": true }
 *   mcp2cli <hub> events heartbeat     （stdin JSON：{ node, machine, hub, local_sessions }）
 *       → stdout 單行 JSON：{ "ok": true }（輕量 Hub 成員心跳／邏輯在線名單同步）
 */

export const DEFAULT_MCP_CMD_TIMEOUT_MS = 8000;
const DEFAULT_POLL_LIMIT = 50;

export function sanitizeHubFileName(hub) {
  return String(hub || "hub").replace(/[^A-Za-z0-9._-]+/g, "_") || "hub";
}

export function getRelayStatePath(hub, explicitHome) {
  return path.join(resolveHomeDir(explicitHome), "relays", `${sanitizeHubFileName(hub)}.json`);
}

/**
 * `~/.hail/relays/<hub>.json`：`last_cursor`（已落盤游標）＋ `pending_acks`（已入站、待 `room_ack` 的 message_id）。
 * 以 tmp 檔 + rename 原子寫入（單一 Relay Gateway 行程持有該檔）。
 */
export function readRelayState(hub, explicitHome) {
  const file = getRelayStatePath(hub, explicitHome);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      hub: parsed?.hub || hub,
      machine: parsed?.machine || "",
      last_cursor:
        parsed?.last_cursor === undefined || parsed?.last_cursor === null ? "" : String(parsed.last_cursor),
      pending_acks: Array.isArray(parsed?.pending_acks)
        ? parsed.pending_acks.filter((x) => typeof x === "string" && x)
        : [],
      updated_at: parsed?.updated_at ?? null,
    };
  } catch {
    return { hub, machine: "", last_cursor: "", pending_acks: [], updated_at: null };
  }
}

export function writeRelayState(hub, state, explicitHome) {
  const file = getRelayStatePath(hub, explicitHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    hub: state.hub || hub,
    machine: state.machine || "",
    last_cursor: state.last_cursor === undefined || state.last_cursor === null ? "" : String(state.last_cursor),
    pending_acks: Array.isArray(state.pending_acks) ? state.pending_acks : [],
    updated_at: Date.now(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return file;
}

/** 解析 mcp2cli 指令字串（machine.mcp2cli > env.HAIL_MCP2CLI > "mcp2cli"）。 */
export function resolveMcp2cliCommand(machine = null, env = process.env) {
  const raw =
    (machine?.mcp2cli && String(machine.mcp2cli).trim()) ||
    (env?.HAIL_MCP2CLI && String(env.HAIL_MCP2CLI).trim()) ||
    "mcp2cli";
  const tokens = splitCommandArgs(raw);
  if (tokens.length === 0) return null;
  return { command: tokens[0], baseArgs: tokens.slice(1), label: raw };
}

/** 檢查命令是否可執行（絕對／相對路徑直接檢查檔存在；裸命令掃 PATH，不 spawn 外部程序）。 */
export function commandOnPath(command, env = process.env) {
  if (!command) return false;
  if (path.isAbsolute(command) || command.includes(path.sep) || command.includes("/")) {
    try {
      return fs.existsSync(command) && fs.statSync(command).isFile();
    } catch {
      return false;
    }
  }
  const pathVar = env?.PATH || env?.Path || "";
  const dirs = String(pathVar).split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [""].concat((env?.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)) : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, process.platform === "win32" && ext && !path.extname(command) ? command + ext : command);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return true;
      } catch {
        // ignore unreadable PATH entry
      }
    }
  }
  return false;
}

export function inspectMcp2cli({ machine = null, env = process.env } = {}) {
  const resolved = resolveMcp2cliCommand(machine, env);
  if (!resolved) {
    return { available: false, command: null, binary: null, reason: "mcp2cli command is empty" };
  }
  const available = commandOnPath(resolved.command, env);
  return {
    available,
    command: resolved.label,
    binary: resolved.command,
    reason: available ? null : `mcp2cli not found: ${resolved.command}`,
  };
}

function parseLineObjects(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const events = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") events.push(parsed);
    } catch {
      // 非 JSON 行（banner／進度訊息）忽略
    }
  }
  return { lines, events };
}

function pickResponse(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e && typeof e === "object" && ("ok" in e || "message_id" in e)) return e;
  }
  return events.length > 0 ? events[events.length - 1] : null;
}

/**
 * 執行一次 `mcp2cli <hub> <subArgs...>` 並收集 stdout（短命命令：room_send／room_ack／events poll／heartbeat）。
 */
export function runMcp2cli(machine, subArgs, { input = null, timeoutMs = DEFAULT_MCP_CMD_TIMEOUT_MS, env = process.env } = {}) {
  const resolved = resolveMcp2cliCommand(machine, env);
  if (!resolved) {
    return Promise.resolve({ ok: false, status: "unavailable", error: "mcp2cli command is empty", lines: [], events: [] });
  }
  if (!commandOnPath(resolved.command, env)) {
    return Promise.resolve({
      ok: false,
      status: "unavailable",
      error: `mcp2cli not found: ${resolved.command}`,
      lines: [],
      events: [],
    });
  }
  const hub = machine?.hub || machine?.name || "hub";
  const args = [...resolved.baseArgs, hub, ...subArgs];

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(resolved.command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env });
    } catch (error) {
      resolve({ ok: false, status: "unavailable", error: error?.message || String(error), lines: [], events: [] });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      const { lines, events } = parseLineObjects(stdout);
      finish({
        ok: false,
        status: "timeout",
        error: `mcp2cli ${subArgs.join(" ")} timed out after ${timeoutMs}ms`,
        lines,
        events,
      });
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (error) => {
      finish({ ok: false, status: "unavailable", error: error.message, lines: [], events: [] });
    });
    child.on("close", (code) => {
      const { lines, events } = parseLineObjects(stdout);
      if (code === 0) {
        finish({ ok: true, code: 0, status: "ok", lines, events, stdout, stderr });
      } else {
        finish({
          ok: false,
          code,
          status: "error",
          error: stderr.trim() || `mcp2cli exited with code ${code}`,
          lines,
          events,
          stdout,
          stderr,
        });
      }
    });
    try {
      if (input !== null && input !== undefined) {
        child.stdin.write(typeof input === "string" ? input : JSON.stringify(input));
      }
      child.stdin.end();
    } catch {
      // stdin 可能已關閉
    }
  });
}

/**
 * `mcp2cli <hub> watch --task <task_id> --limit 1` —— MCP Tasks 完成回呼橋接的傳輸層。
 *
 * 契約：mcp2cli 監看指定 Hub task 直到 terminal（completed/failed/canceled/timeout）後行程結束，
 * stdout 輸出 NDJSON，其中含 `{ event: "task", task: {...} }` 或單行 task JSON；逾時則回
 * `{ ok: false, status: "timeout" }`。此函式只負責回傳最後一個 task 物件，不直接喚醒本機 session
 * （喚醒由 `src/hub/task-bridge.mjs` 以 dispatchMessage 冪等寫入完成）。
 */
export async function watchTaskViaMcp2cli(machineName, taskId, { explicitHome, timeoutMs = 35000, env = process.env } = {}) {
  if (!taskId) return { ok: false, status: "invalid", error: "taskId is required", task: null, events: [] };
  const machine = getMachine(machineName, explicitHome);
  if (!machine) return { ok: false, status: "unreachable", error: `Unknown machine: ${machineName}`, task: null, events: [] };
  const res = await runMcp2cli(machine, ["watch", "--task", String(taskId), "--limit", "1"], { timeoutMs, env });
  if (!res.ok) {
    return { ok: false, status: res.status, error: res.error, task: null, events: res.events || [] };
  }
  let task = null;
  for (const evt of res.events || []) {
    if (!evt || typeof evt !== "object") continue;
    if (evt.task && typeof evt.task === "object") task = evt.task;
    else if (evt.task_id && evt.status) task = evt;
  }
  if (!task) {
    return {
      ok: false,
      status: "error",
      error: "mcp2cli watch --task returned no task payload",
      task: null,
      events: res.events || [],
    };
  }
  return { ok: true, status: "ok", task, events: res.events || [], hub: machine.hub || machine.name };
}

function resolveMachineFromTarget(target, opts = {}) {
  if (opts.machine) return opts.machine;
  if (target && typeof target === "object" && target.machine) {
    return typeof target.machine === "string" ? getMachine(target.machine, opts.explicitHome) : target.machine;
  }
  if (typeof target === "string") {
    if (target.includes("/")) return getMachine(parseRemoteTarget(target).machine, opts.explicitHome);
    return getMachine(target, opts.explicitHome);
  }
  return null;
}

export const mcpTransport = {
  id: "mcp",
  description: "mcp2cli over MCP 2026-07-28 events stream/poll (SEP-3415)",
  reserved: false,
  capabilities: ["send", "relay", "sync", "health"],
  matches: (machine) => machine?.transport === "mcp",

  available({ machine = null, env = process.env } = {}) {
    const info = inspectMcp2cli({ machine, env });
    return { available: info.available, reason: info.reason };
  },

  async send(target, envelopeMeta = {}, opts = {}) {
    const machine = resolveMachineFromTarget(target, opts);
    const fallbackName =
      typeof target === "string" ? target : target?.machine?.name || target?.machine || opts.machine?.name;
    if (!machine) {
      return {
        ok: false,
        status: "unreachable",
        error: `Unknown machine: ${fallbackName || "(unspecified)"}`,
        transport: "mcp",
        loop_guard_capped: false,
      };
    }
    const guard = applyLoopGuard({
      hopCount: envelopeMeta.hopCount,
      maxHops: envelopeMeta.maxHops,
      expectsReply: envelopeMeta.expectsReply,
    });
    const parsed = typeof target === "string" && target.includes("/") ? parseRemoteTarget(target) : null;
    const to = envelopeMeta.to ?? parsed?.target ?? target?.target ?? target?.agent ?? machine.name;
    const payload = {
      from: envelopeMeta.from ?? "",
      fromSession: envelopeMeta.fromSession ?? "",
      fromHarness: envelopeMeta.fromHarness ?? "",
      fromMachine: envelopeMeta.fromMachine || getLocalMachineName(),
      to,
      text: envelopeMeta.text ?? "",
      expectsReply: guard.expectsReply,
      askId: envelopeMeta.askId ?? null,
      replyToId: envelopeMeta.replyToId ?? null,
      allowBroadcastReplyId: envelopeMeta.allowBroadcastReplyId ?? null,
      room: envelopeMeta.room || "global",
      hopCount: guard.hopCount,
      maxHops: guard.maxHops,
    };
    const res = await runMcp2cli(machine, ["room_send"], {
      input: JSON.stringify(payload),
      timeoutMs: opts.timeoutMs ?? DEFAULT_MCP_CMD_TIMEOUT_MS,
      env: opts.env,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status === "unavailable" ? "unavailable" : "unreachable",
        error: res.error || "mcp2cli room_send failed",
        transport: "mcp",
        loop_guard_capped: guard.loop_guard_capped,
      };
    }
    const response = pickResponse(res.events) || {};
    if (response.ok === false) {
      return {
        ok: false,
        status: "rejected",
        error: response.error || "mcp2cli room_send rejected the message",
        transport: "mcp",
        loop_guard_capped: guard.loop_guard_capped,
      };
    }
    return {
      ok: true,
      transport: "mcp",
      loop_guard_capped: guard.loop_guard_capped || Boolean(response.loop_guard_capped),
      result: {
        ok: true,
        message_id: response.message_id ?? null,
        ask_id: response.ask_id ?? payload.askId ?? null,
        to,
        envelope_mode: "pointer",
        delivery: response.delivery || "queued_at_relay",
        delivery_detail: `room_send via mcp2cli hub ${machine.hub || machine.name}`,
        queued_at_relay: response.queued_at_relay ?? Date.now(),
        cursor: response.cursor ?? null,
        hop_count: guard.hopCount,
        max_hops: guard.maxHops,
        expects_reply: guard.expectsReply,
        loop_guard_capped: guard.loop_guard_capped,
      },
    };
  },

  /**
   * 兩段式 Relay Gateway：
   *   1) 先以 `events poll --cursor <last_cursor>` 排空 backlog（`hasMore` 續拉），每則訊息以 hub `message_id`
   *      冪等寫入本地 SQLite（重複＝只推進游標），游標原子落盤到 `~/.hail/relays/<hub>.json`。
   *   2) 再開 `events stream --cursor <last_cursor>` 常駐消費 NDJSON；子行程退出＝斷線 → 指數退避重連回到 (1)。
   *   3) 背景 tick：`pending_acks` 中已 `fetched_by_agent`（`fetched_at` 非空）的訊息呼叫 `room_ack`；
   *      定期 `events heartbeat` 同步輕量 Hub 成員名單。
   */
  startRelay(
    machineName,
    onInbound,
    {
      localMachine = getLocalMachineName(),
      explicitHome,
      onEvent = null,
      backoffBaseMs = 250,
      backoffFactor = 2,
      backoffMaxMs = 30000,
      stableAfterMs = 10000,
      pollTimeoutMs = 10000,
      ackIntervalMs = 150,
      ackTimeoutMs = 5000,
      heartbeatIntervalMs = 30000,
      heartbeatTimeoutMs = 5000,
      lookupMessage = null,
      presence = null,
      env = process.env,
    } = {}
  ) {
    const machine = getMachine(machineName, explicitHome);
    if (!machine) throw new Error(`Unknown machine: ${machineName}`);
    const hub = machine.hub || machine.name;
    // mcp2cli 契約不變；以 HAIL_NODE 環境變數告知 Gateway 的本機節點身分（供 Hub 端 to 過濾）
    const relayEnv = { ...env, HAIL_NODE: localMachine };
    const state = readRelayState(hub, explicitHome);
    state.machine = machineName;
    if (!Array.isArray(state.pending_acks)) state.pending_acks = [];

    let stopped = false;
    let attempt = 0;
    let connectedAt = null;
    let streamChild = null;
    let streamRl = null;
    let reconnectTimer = null;
    let ackTimer = null;
    let heartbeatTimer = null;
    let acking = false;
    let heartbeatBusy = false;
    let lineChain = Promise.resolve();
    const activeChildren = new Set();
    const healthState = {
      status: "connecting",
      connected: false,
      attempts: 0,
      lastError: null,
      lastConnectedAt: null,
      lastCursor: state.last_cursor || null,
    };

    const emit = (evt) => {
      if (typeof onEvent !== "function") return;
      try {
        onEvent({ ...evt, transport: "mcp", machine: machineName, hub });
      } catch {
        // 事件回呼不得影響 relay 本体
      }
    };
    const persist = () => {
      try {
        writeRelayState(hub, state, explicitHome);
      } catch (error) {
        emit({ type: "state_error", error: error?.message || String(error) });
      }
    };
    const updateCursor = (cursor) => {
      if (cursor === undefined || cursor === null) return;
      const next = String(cursor);
      if (!next || next === state.last_cursor) return;
      state.last_cursor = next;
      healthState.lastCursor = next;
    };

    const handleInbound = async (evt) => {
      const m = evt.message;
      const msgId = m?.message_id;
      if (!msgId) return;
      // 冪等去重：本地已有同 message_id → 只推進 cursor（重連補收不重複）
      const existing = typeof lookupMessage === "function" ? lookupMessage(msgId) : null;
      if (existing) {
        updateCursor(evt.cursor);
        persist();
        emit({ type: "duplicate", message_id: msgId, cursor: state.last_cursor });
        return;
      }
      const guard = applyLoopGuard({
        hopCount: m.hop_count,
        maxHops: m.max_hops,
        expectsReply: m.expects_reply,
      });
      const envelope = {
        ...m,
        expects_reply: guard.expectsReply,
        hop_count: guard.hopCount,
        max_hops: guard.maxHops,
        loop_guard_capped: guard.loop_guard_capped,
        queued_at_relay: m.queued_at_relay ?? m.created_at ?? null,
        relayed_at: m.relayed_at ?? Date.now(),
        // 遠端／不可信 Hub 入站：強制 Pointer Envelope 門鈴並標記來源 DIFC taint
        force_pointer: true,
        source_transport: "mcp",
        source_hub: hub,
        taint_labels: normalizeLabels([
          ...(Array.isArray(m.sensitivity_labels) ? m.sensitivity_labels : []),
          ...(Array.isArray(m.taint_labels) ? m.taint_labels : []),
          `external:mcp:${hub}`,
        ]),
      };
      let res = null;
      if (typeof onInbound === "function") res = await onInbound(envelope);
      if (res?.duplicate !== true && res?.ok !== false && !state.pending_acks.includes(msgId)) {
        state.pending_acks.push(msgId);
      }
      updateCursor(evt.cursor);
      persist();
      emit({ type: "message", message_id: msgId, cursor: state.last_cursor });
    };

    const runPoll = async () => {
      let more = true;
      let rounds = 0;
      while (more && !stopped) {
        if (rounds++ > 2000) break;
        const res = await runMcp2cli(
          machine,
          ["events", "poll", "--cursor", String(state.last_cursor || ""), "--limit", String(DEFAULT_POLL_LIMIT)],
          { timeoutMs: pollTimeoutMs, env: relayEnv }
        );
        if (!res.ok) throw new Error(res.error || `mcp2cli events poll failed (${res.status || "error"})`);
        let sawEnd = false;
        more = false;
        for (const evt of res.events) {
          if (stopped) break;
          if (!evt || typeof evt !== "object") continue;
          if (evt.event === "error") throw new Error(evt.error || "mcp2cli events poll error");
          if (evt.event === "poll_end") {
            sawEnd = true;
            if (evt.cursor !== undefined && evt.cursor !== null && String(evt.cursor) !== "") updateCursor(evt.cursor);
            more = Boolean(evt.hasMore);
            continue;
          }
          if (evt.event === "message" && evt.message) await handleInbound(evt);
        }
        if (!sawEnd) more = false;
      }
      persist();
    };

    const scheduleReconnect = (err) => {
      if (stopped) return;
      attempt += 1;
      const delayMs = Math.min(backoffMaxMs, backoffBaseMs * Math.pow(backoffFactor, attempt - 1));
      healthState.status = "reconnecting";
      healthState.connected = false;
      healthState.attempts = attempt;
      healthState.lastError = err?.message || String(err);
      emit({ type: "reconnecting", attempt, delayMs, error: healthState.lastError });
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectOnce();
      }, delayMs);
    };

    const spawnStream = () => {
      if (stopped) return;
      const resolved = resolveMcp2cliCommand(machine, env);
      if (!resolved || !commandOnPath(resolved.command, env)) {
        scheduleReconnect(new Error(`mcp2cli not found: ${resolved?.command || "(empty)"}`));
        return;
      }
      const args = [...resolved.baseArgs, hub, "events", "stream", "--cursor", String(state.last_cursor || "")];
      let proc;
      try {
        proc = spawn(resolved.command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: relayEnv });
      } catch (error) {
        scheduleReconnect(error);
        return;
      }
      streamChild = proc;
      activeChildren.add(proc);
      let stderr = "";
      streamRl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
      proc.stderr?.on("data", (d) => {
        stderr += d.toString("utf8");
        if (stderr.length > 4000) stderr = stderr.slice(-2000);
      });
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }

      const processLine = async (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let evt;
        try {
          evt = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (!evt || typeof evt !== "object") return;
        if (evt.event === "message" && evt.message) {
          try {
            await handleInbound(evt);
          } catch (error) {
            emit({ type: "inbound_error", error: error?.message || String(error) });
          }
        } else if (evt.event === "error") {
          emit({ type: "stream_error", error: evt.error || "mcp stream error" });
        }
      };
      streamRl.on("line", (line) => {
        lineChain = lineChain.then(() => processLine(line)).catch(() => {});
      });

      const handleExit = (code, signal, err) => {
        if (streamChild !== proc) return;
        activeChildren.delete(proc);
        try {
          streamRl?.close();
        } catch {
          // ignore
        }
        streamRl = null;
        streamChild = null;
        if (stopped) return;
        const uptime = connectedAt ? Date.now() - connectedAt : 0;
        if (connectedAt && uptime >= stableAfterMs) attempt = 0;
        scheduleReconnect(
          err ||
            new Error(
              stderr.trim() ||
                `events stream exited with code ${code}${signal ? ` (signal ${signal})` : ""}`
            )
        );
      };
      proc.once("error", (err) => handleExit(null, null, err));
      proc.once("close", (code, signal) => handleExit(code, signal, null));
      proc.once("spawn", () => {
        if (stopped || streamChild !== proc) return;
        connectedAt = Date.now();
        healthState.status = "connected";
        healthState.connected = true;
        healthState.lastConnectedAt = connectedAt;
        healthState.lastError = null;
        emit({ type: "connected", attempt, at: connectedAt });
      });
    };

    const connectOnce = async () => {
      if (stopped) return;
      try {
        await runPoll();
      } catch (error) {
        if (!stopped) scheduleReconnect(error);
        return;
      }
      if (stopped) return;
      spawnStream();
    };

    const ackTick = async () => {
      if (stopped || acking) return;
      acking = true;
      try {
        for (const id of [...state.pending_acks]) {
          if (stopped) break;
          if (!state.pending_acks.includes(id)) continue;
          const info = typeof lookupMessage === "function" ? lookupMessage(id) : null;
          if (!info?.fetched) continue;
          const res = await runMcp2cli(machine, ["room_ack", id], { timeoutMs: ackTimeoutMs, env });
          if (!res.ok) {
            emit({ type: "ack_failed", message_id: id, error: res.error });
            continue;
          }
          state.pending_acks = state.pending_acks.filter((x) => x !== id);
          persist();
          emit({ type: "acked", message_id: id });
        }
      } finally {
        acking = false;
      }
    };

    const heartbeatTick = async () => {
      if (stopped || heartbeatBusy) return;
      heartbeatBusy = true;
      try {
        let localSessions = [];
        if (typeof presence === "function") {
          try {
            localSessions = presence() || [];
          } catch {
            localSessions = [];
          }
        }
        const res = await runMcp2cli(machine, ["events", "heartbeat"], {
          input: JSON.stringify({
            node: localMachine,
            machine: machineName,
            hub,
            local_sessions: localSessions,
          }),
          timeoutMs: heartbeatTimeoutMs,
          env: relayEnv,
        });
        emit({ type: "heartbeat", ok: Boolean(res.ok), error: res.ok ? null : res.error });
      } finally {
        heartbeatBusy = false;
      }
    };

    ackTimer = setInterval(() => {
      ackTick().catch(() => {});
    }, ackIntervalMs);
    heartbeatTimer = setInterval(() => {
      heartbeatTick().catch(() => {});
    }, heartbeatIntervalMs);
    // 延後到下一個 macrotask：讓呼叫端（connect.mjs）完成 store 初始化後再跑首次 poll／心跳。
    setImmediate(() => {
      if (stopped) return;
      connectOnce();
      heartbeatTick().catch(() => {});
    });

    return {
      transport: "mcp",
      machine: machineName,
      localMachine,
      hub,
      health() {
        return {
          ...healthState,
          transport: "mcp",
          machine: machineName,
          hub,
          attempt,
          pid: streamChild?.pid ?? null,
          connected: Boolean(streamChild && connectedAt),
          lastCursor: state.last_cursor || null,
          pending_acks: state.pending_acks.length,
        };
      },
      stop() {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (ackTimer) {
          clearInterval(ackTimer);
          ackTimer = null;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        try {
          streamRl?.close();
        } catch {
          // ignore
        }
        const procs = [...activeChildren];
        activeChildren.clear();
        streamChild = null;
        healthState.status = "stopped";
        healthState.connected = false;
        persist();
        return Promise.all(
          procs.map(
            (proc) =>
              new Promise((resolve) => {
                if (!proc || proc.exitCode !== null || proc.killed) {
                  resolve();
                  return;
                }
                const t = setTimeout(() => {
                  try {
                    proc.kill("SIGKILL");
                  } catch {
                    // ignore
                  }
                  resolve();
                }, 500);
                proc.once("close", () => {
                  clearTimeout(t);
                  resolve();
                });
                try {
                  proc.kill();
                } catch {
                  clearTimeout(t);
                  resolve();
                }
              })
          )
        ).then(() => undefined);
      },
    };
  },

  /** `events poll` 單輪（cursor 由呼叫端帶入／帶回，不寫 relay 狀態檔）。 */
  async syncSince(
    cursor,
    {
      machine: passedMachine,
      explicitHome,
      machineName,
      localMachine = getLocalMachineName(),
      limit = DEFAULT_POLL_LIMIT,
      env = process.env,
    } = {}
  ) {
    const machine = passedMachine || (machineName ? getMachine(machineName, explicitHome) : null);
    const cursorStr = cursor === undefined || cursor === null ? "" : String(cursor);
    if (!machine) {
      return {
        ok: false,
        supported: true,
        transport: "mcp",
        cursor: cursorStr || null,
        messages: [],
        detail: `Unknown machine: ${machineName}`,
      };
    }
    const res = await runMcp2cli(
      machine,
      ["events", "poll", "--cursor", cursorStr, "--limit", String(limit)],
      { env: { ...env, HAIL_NODE: localMachine } }
    );
    if (!res.ok) {
      return {
        ok: false,
        supported: true,
        transport: "mcp",
        cursor: cursorStr || null,
        messages: [],
        detail: res.error || "mcp2cli events poll failed",
      };
    }
    let lastCursor = cursorStr;
    let hasMore = false;
    const messages = [];
    for (const evt of res.events) {
      if (!evt || typeof evt !== "object") continue;
      if (evt.event === "poll_end") {
        if (evt.cursor !== undefined && evt.cursor !== null && String(evt.cursor) !== "") lastCursor = String(evt.cursor);
        hasMore = Boolean(evt.hasMore);
      } else if (evt.event === "message" && evt.message) {
        messages.push(evt.message);
        if (evt.cursor !== undefined && evt.cursor !== null && String(evt.cursor) !== "") lastCursor = String(evt.cursor);
      }
    }
    return {
      ok: true,
      supported: true,
      transport: "mcp",
      cursor: lastCursor,
      has_more: hasMore,
      messages,
    };
  },

  async healthCheck(machineName, { explicitHome, timeoutMs = 5000, env = process.env } = {}) {
    const started = Date.now();
    const machine = getMachine(machineName, explicitHome);
    if (!machine) {
      return {
        ok: false,
        reachable: false,
        transport: "mcp",
        machine: machineName,
        status: "unknown_machine",
        error: `Unknown machine: ${machineName}`,
        latency_ms: 0,
        pong: null,
      };
    }
    const avail = inspectMcp2cli({ machine, env });
    if (!avail.available) {
      return {
        ok: false,
        reachable: false,
        transport: "mcp",
        machine: machineName,
        status: "unavailable",
        error: avail.reason,
        latency_ms: Date.now() - started,
        pong: null,
      };
    }
    const hub = machine.hub || machine.name;
    const state = readRelayState(hub, explicitHome);
    const res = await runMcp2cli(machine, ["events", "poll", "--cursor", String(state.last_cursor || ""), "--limit", "1"], {
      timeoutMs,
      env,
    });
    if (!res.ok) {
      return {
        ok: false,
        reachable: false,
        transport: "mcp",
        machine: machineName,
        status: "unreachable",
        error: res.error || "mcp2cli events poll failed",
        latency_ms: Date.now() - started,
        pong: null,
      };
    }
    return {
      ok: true,
      reachable: true,
      transport: "mcp",
      machine: machineName,
      status: "reachable",
      latency_ms: Date.now() - started,
      pong: { hub, cursor: state.last_cursor || null, ts: Date.now() },
      error: null,
    };
  },
};
