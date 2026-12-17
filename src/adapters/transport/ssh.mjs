import { spawn } from "node:child_process";
import readline from "node:readline";
import { applyLoopGuard } from "./loop-guard.mjs";
import {
  buildTransportCommand,
  getLocalMachineName,
  getMachine,
  parseRemoteTarget,
} from "./machines.mjs";

/**
 * Transport Adapter：`ssh` 與 `via`（stdio NDJSON 管道）。
 *
 * 契約（與 `src/adapters/transport/registry.mjs` 一致）：
 *   - `send(target, envelopeMeta, opts)`：一次性 RPC（對應遠端 `hail connect` 的 connect server）
 *   - `startRelay(machineName, onInbound, opts)`：長連線訂閱（`--subscribe <localMachine>`），
 *     斷線指數退避重連，回傳 handle `{ stop(), health() }`
 *   - `syncSince(cursor, opts)`：ssh/via 為即時串流，無 cursor backlog（由 mcp transport 提供）
 *   - `healthCheck(machineName, opts)`：以 `{ op: "ping" }` 量測可達性與延遲
 */

const DEFAULT_RPC_TIMEOUT_MS = 8000;

function buildRpcRequest(envelopeMeta = {}) {
  const guard = applyLoopGuard({
    hopCount: envelopeMeta.hopCount,
    maxHops: envelopeMeta.maxHops,
    expectsReply: envelopeMeta.expectsReply,
  });
  const hasReplyRefs = Boolean(
    envelopeMeta.replyToId || envelopeMeta.askId || envelopeMeta.allowBroadcastReplyId
  );
  let op = envelopeMeta.op;
  if (!op) op = guard.expectsReply ? "ask" : hasReplyRefs ? "reply" : "send";
  if (guard.loop_guard_capped && op === "ask") {
    // Loop Guard 降級後不可再以 ask 送出（connect server 會把 ask 視為 expectsReply=true）。
    op = hasReplyRefs ? "reply" : "send";
  }
  return {
    guard,
    request: {
      ...(envelopeMeta.extra && typeof envelopeMeta.extra === "object" ? envelopeMeta.extra : {}),
      op,
      from: envelopeMeta.from,
      fromSession: envelopeMeta.fromSession,
      fromHarness: envelopeMeta.fromHarness,
      fromMachine: envelopeMeta.fromMachine || getLocalMachineName(),
      to: envelopeMeta.to,
      text: envelopeMeta.text,
      expectsReply: guard.expectsReply,
      askId: envelopeMeta.askId ?? null,
      replyToId: envelopeMeta.replyToId ?? null,
      allowBroadcastReplyId: envelopeMeta.allowBroadcastReplyId ?? null,
      room: envelopeMeta.room || "global",
      hopCount: guard.hopCount,
      maxHops: guard.maxHops,
    },
  };
}

/**
 * 一次性 RPC：spawn transport 命令 → 寫一行 NDJSON request → 等相符 id 的回應。
 * 回傳 `{ ok: true, result }` 或 `{ ok: false, status, error }`（status: unreachable | needs_login）。
 */
export function rpcOverStdio(machine, request, { timeoutMs = DEFAULT_RPC_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let command;
    let args;
    try {
      ({ command, args } = buildTransportCommand(machine));
    } catch (error) {
      resolve({ ok: false, status: "unreachable", error: error?.message || String(error) });
      return;
    }

    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stderr = "";
    let settled = false;
    const reqId = `req-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      child.kill();
      finish({ ok: false, status: "unreachable", error: `Timeout connecting to ${machine.name}` });
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id === reqId && !settled) {
          rl.close();
          try {
            child.stdin.end();
          } catch {
            // stdin may already be closed
          }
          child.kill();
          finish(msg);
        }
      } catch {
        // ignore non-json banner lines
      }
    });

    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    child.on("error", (err) => {
      finish({ ok: false, status: "unreachable", error: err.message });
    });

    child.on("close", (code) => {
      if (settled) return;
      const needsLogin = /permission denied|host key|authentication/i.test(stderr);
      finish({
        ok: false,
        status: needsLogin ? "needs_login" : "unreachable",
        error: stderr.trim() || `Transport exited with code ${code}`,
      });
    });

    try {
      child.stdin.write(JSON.stringify({ id: reqId, ...request }) + "\n");
    } catch (error) {
      finish({ ok: false, status: "unreachable", error: error?.message || String(error) });
    }
  });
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

export function createStdioTransport({ id, description, matches }) {
  return {
    id,
    description,
    capabilities: ["send", "relay", "health"],
    reserved: false,
    matches,
    available: () => ({ available: true, reason: null }),

    async send(target, envelopeMeta = {}, opts = {}) {
      const machine = resolveMachineFromTarget(target, opts);
      const fallbackName =
        typeof target === "string" ? target : target?.machine?.name || target?.machine || opts.machine?.name;
      if (!machine) {
        return {
          ok: false,
          status: "unreachable",
          transport: id,
          error: `Unknown machine: ${fallbackName || "(unspecified)"}`,
        };
      }
      const parsed = typeof target === "string" && target.includes("/") ? parseRemoteTarget(target) : null;
      const to = envelopeMeta.to ?? parsed?.target ?? target?.target ?? target?.agent;
      const { request, guard } = buildRpcRequest({ ...envelopeMeta, to });
      const res = await rpcOverStdio(machine, request, { timeoutMs: opts.timeoutMs });
      if (!res.ok) {
        return {
          ok: false,
          status: res.status || "unreachable",
          error: res.error || "remote transport failed",
          transport: id,
          code: res.code ?? null,
          loop_guard_capped: guard.loop_guard_capped,
        };
      }
      return {
        ...res,
        transport: id,
        loop_guard_capped: guard.loop_guard_capped || Boolean(res.result?.loop_guard_capped),
      };
    },

    /**
     * 長連線 Relay：spawn `hail connect --subscribe <localMachine>`，解析 relay 事件並在
     * 非預期結束時以指數退避重連（base * factor^(attempt-1)，上限 max）。
     * 若連線曾穩定維持 >= stableAfterMs，退避次數歸零。
     */
    startRelay(
      machineName,
      onInbound,
      {
        localMachine = getLocalMachineName(),
        explicitHome,
        backoffBaseMs = 250,
        backoffFactor = 2,
        backoffMaxMs = 30000,
        stableAfterMs = 10000,
        helloTimeoutMs = 10000,
        onEvent = null,
      } = {}
    ) {
      const machine = getMachine(machineName, explicitHome);
      if (!machine) throw new Error(`Unknown machine: ${machineName}`);
      const { command, args } = buildTransportCommand(machine, ["--subscribe", localMachine]);

      let stopped = false;
      let child = null;
      let rl = null;
      let timer = null;
      let helloTimer = null;
      let attempt = 0;
      let connectedAt = null;
      const state = {
        status: "connecting",
        connected: false,
        attempts: 0,
        lastError: null,
        lastConnectedAt: null,
      };

      const emit = (evt) => {
        if (typeof onEvent !== "function") return;
        try {
          onEvent({ ...evt, transport: id, machine: machineName });
        } catch {
          // 事件回呼不得影響 relay 本体
        }
      };

      const scheduleReconnect = (code, err) => {
        if (stopped) return;
        attempt += 1;
        const delayMs = Math.min(backoffMaxMs, backoffBaseMs * Math.pow(backoffFactor, attempt - 1));
        state.status = "reconnecting";
        state.connected = false;
        state.attempts = attempt;
        state.lastError = err?.message || `transport exited with code ${code}`;
        emit({ type: "reconnecting", attempt, delayMs, code: code ?? null, error: state.lastError });
        timer = setTimeout(() => {
          timer = null;
          spawnOnce();
        }, delayMs);
      };

      const spawnOnce = () => {
        if (stopped) return;
        state.status = "connecting";
        state.connected = false;
        connectedAt = null;

        let proc;
        try {
          proc = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        } catch (error) {
          scheduleReconnect(null, error);
          return;
        }
        child = proc;
        let stderr = "";
        let helloAnswered = false;
        // 連線確認：以 {"op":"ping"} 握手，收到回應才算 connected（spawn 成功不等於遠端可達）。
        const helloId = `hello-${Date.now()}-${attempt}-${Math.random().toString(16).slice(2, 6)}`;
        helloTimer = setTimeout(() => {
          if (stopped || child !== proc || helloAnswered) return;
          try {
            proc.kill();
          } catch {
            // ignore
          }
        }, helloTimeoutMs);

        rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
        proc.stderr?.on("data", (d) => {
          stderr += d.toString("utf8");
          if (stderr.length > 4000) stderr = stderr.slice(-2000);
        });

        const markConnected = () => {
          if (stopped || child !== proc || connectedAt) return;
          connectedAt = Date.now();
          state.status = "connected";
          state.connected = true;
          state.lastConnectedAt = connectedAt;
          state.lastError = null;
          emit({ type: "connected", attempt, at: connectedAt });
        };

        proc.once("spawn", () => {
          if (stopped || child !== proc) return;
          try {
            proc.stdin.write(JSON.stringify({ id: helloId, op: "ping" }) + "\n");
          } catch {
            // stdin 可能已關閉（對端立即退出）
          }
        });

        rl.on("line", (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let evt;
          try {
            evt = JSON.parse(trimmed);
          } catch {
            return;
          }
          if (!helloAnswered && evt.id === helloId) {
            helloAnswered = true;
            clearTimeout(helloTimer);
            helloTimer = null;
            markConnected();
            return;
          }
          if (evt.event !== "relay" || !evt.message) return;
          const m = evt.message;
          // Transport 端 Loop Guard：達 max_hops 強制禁止自動回覆。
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
          };
          emit({ type: "relay", message: envelope });
          if (typeof onInbound !== "function") return;
          try {
            onInbound(envelope);
          } catch (error) {
            emit({ type: "relay_error", error: error?.message || String(error) });
          }
        });

        const handleExit = (code, signal, err) => {
          if (stopped || child !== proc) return;
          clearTimeout(helloTimer);
          helloTimer = null;
          try {
            rl?.close();
          } catch {
            // ignore
          }
          rl = null;
          child = null;
          const uptime = connectedAt ? Date.now() - connectedAt : 0;
          if (connectedAt && uptime >= stableAfterMs) attempt = 0;
          const message =
            err?.message ||
            stderr.trim() ||
            `transport exited with code ${code}${signal ? ` (signal ${signal})` : ""}`;
          scheduleReconnect(code, new Error(message));
        };

        proc.once("error", (err) => handleExit(null, null, err));
        proc.once("close", (code, signal) => handleExit(code, signal, null));
      };

      spawnOnce();

      return {
        transport: id,
        machine: machineName,
        localMachine,
        health() {
          return {
            ...state,
            transport: id,
            machine: machineName,
            attempt,
            pid: child?.pid ?? null,
            connected: Boolean(child && connectedAt),
          };
        },
        stop() {
          stopped = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          if (helloTimer) {
            clearTimeout(helloTimer);
            helloTimer = null;
          }
          try {
            rl?.close();
          } catch {
            // ignore
          }
          const proc = child;
          child = null;
          state.status = "stopped";
          state.connected = false;
          return new Promise((resolve) => {
            if (!proc || proc.exitCode !== null || proc.killed) {
              resolve();
              return;
            }
            const t = setTimeout(() => resolve(), 500);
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
          });
        },
      };
    },

    /**
     * ssh/via 只有即時串流，沒有遠端 cursor backlog；離線補收由 mcp transport（後續 stage）提供。
     */
    async syncSince(cursor, opts = {}) {
      return {
        ok: true,
        supported: false,
        transport: id,
        cursor: cursor ?? null,
        messages: [],
        detail:
          "ssh/via transports are live-stream only; cursor backlog is provided by the mcp transport (remote.mcp2cli-transport)",
        ...(opts.machineName ? { machine: opts.machineName } : {}),
      };
    },

    async healthCheck(machineName, { explicitHome, timeoutMs = 5000 } = {}) {
      const started = Date.now();
      const machine = getMachine(machineName, explicitHome);
      if (!machine) {
        return {
          ok: false,
          reachable: false,
          transport: id,
          machine: machineName,
          status: "unknown_machine",
          error: `Unknown machine: ${machineName}`,
          latency_ms: 0,
        };
      }
      const res = await rpcOverStdio(machine, { op: "ping" }, { timeoutMs });
      return {
        ok: Boolean(res.ok),
        reachable: Boolean(res.ok),
        transport: id,
        machine: machineName,
        status: res.ok ? "reachable" : res.status || "unreachable",
        latency_ms: Date.now() - started,
        pong: res.ok ? { machine: res.machine ?? null, ts: res.ts ?? null } : null,
        error: res.ok ? null : res.error || null,
      };
    },
  };
}

export const viaTransport = createStdioTransport({
  id: "via",
  description: "stdio NDJSON over an arbitrary --via command",
  matches: (machine) => Boolean(machine?.via),
});

export const sshTransport = createStdioTransport({
  id: "ssh",
  description: "stdio NDJSON over ssh <host> <remoteCmd>",
  matches: (machine) => Boolean(machine?.ssh),
});
