import { spawn } from "node:child_process";
import readline from "node:readline";
import { openStore } from "../store.mjs";
import { dispatchMessage, drainInbox, whoAgents } from "../router.mjs";
import { buildTransportCommand, getLocalMachineName, getMachine } from "./machines.mjs";

/**
 * Server side of `hail connect` (runs on the target/remote host over stdio NDJSON).
 * Reads JSON lines from stdin and writes responses + optional relay events to stdout.
 */
export function runConnectServer({
  home,
  registry,
  subscribeMachine = "",
  input = process.stdin,
  output = process.stdout,
  pollMs = 150,
} = {}) {
  const store = openStore(home);
  let closed = false;
  let timer = null;

  function writeLine(obj) {
    if (!closed) {
      output.write(JSON.stringify(obj) + "\n");
    }
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      writeLine({ id: null, ok: false, error: "invalid JSON" });
      return;
    }

    const { id, op } = req;
    try {
      if (op === "who") {
        const sessions = whoAgents(store, { room: req.room });
        writeLine({ id, ok: true, sessions });
      } else if (op === "send" || op === "ask" || op === "reply") {
        const fromMachine = req.fromMachine || "remote";
        const fromName = req.from?.includes("/") ? req.from : `${fromMachine}/${req.from || "agent"}`;
        const senderIdentity = {
          session_id: `${fromMachine}/${req.fromSession || req.from || "agent"}`,
          name: fromName,
          harness: req.fromHarness || "remote",
          cwd: req.cwd || "remote",
          capabilities: ["remote"],
        };
        const res = await dispatchMessage(store, registry, senderIdentity, {
          to: req.to,
          text: req.text,
          expectsReply: op === "ask" ? true : Boolean(req.expectsReply),
          askId: req.askId || null,
          replyToId: req.replyToId || null,
          allowBroadcastReplyId: req.allowBroadcastReplyId || null,
          room: req.room || "global",
          maxHops: req.maxHops || 5,
        });
        writeLine({ id, ok: true, result: res });
      } else {
        writeLine({ id, ok: false, error: `unknown op: ${op}` });
      }
    } catch (err) {
      writeLine({ id, ok: false, error: err?.message || String(err) });
    }
  });

  if (subscribeMachine) {
    const poll = () => {
      if (closed) return;
      try {
        const rows = store.db
          .prepare("SELECT * FROM messages WHERE read_at IS NULL AND to_name LIKE ? ORDER BY created_at ASC")
          .all(`${subscribeMachine}/%`);
        if (rows.length > 0) {
          const now = Date.now();
          const upd = store.db.prepare(
            "UPDATE messages SET read_at = ?, delivery_status = 'woken' WHERE message_id = ?"
          );
          for (const row of rows) {
            upd.run(now, row.message_id);
            writeLine({
              event: "relay",
              message: {
                message_id: row.message_id,
                ask_id: row.ask_id,
                reply_to_id: row.reply_to_id,
                from_session: row.from_session,
                from_name: row.from_name,
                to_name: row.to_name,
                room: row.room,
                text: row.text,
                expects_reply: Boolean(row.expects_reply),
                hop_count: row.hop_count,
                max_hops: row.max_hops,
              },
            });
          }
        }
      } finally {
        if (!closed) timer = setTimeout(poll, pollMs);
      }
    };
    timer = setTimeout(poll, pollMs);
  }

  const closePromise = new Promise((resolve) => {
    rl.on("close", () => {
      closed = true;
      if (timer) clearTimeout(timer);
      store.close();
      resolve();
    });
  });

  return {
    close() {
      rl.close();
    },
    closed: closePromise,
  };
}

/**
 * One-shot RPC client over `--via` / SSH `hail connect`.
 */
export async function callRemoteConnect(machineName, request, { explicitHome, timeoutMs = 8000 } = {}) {
  const machine = getMachine(machineName, explicitHome);
  if (!machine) {
    return { ok: false, status: "unreachable", error: `Unknown machine: ${machineName}` };
  }
  const { command, args } = buildTransportCommand(machine);

  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stderr = "";
    let settled = false;
    const reqId = `req-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ ok: false, status: "unreachable", error: `Timeout connecting to ${machineName}` });
      }
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id === reqId && !settled) {
          settled = true;
          clearTimeout(timer);
          rl.close();
          child.stdin.end();
          child.kill();
          resolve(msg);
        }
      } catch {
        // ignore non-json banner lines
      }
    });

    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, status: "unreachable", error: err.message });
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const needsLogin = /permission denied|host key|authentication/i.test(stderr);
        resolve({
          ok: false,
          status: needsLogin ? "needs_login" : "unreachable",
          error: stderr.trim() || `Transport exited with code ${code}`,
        });
      }
    });

    child.stdin.write(JSON.stringify({ id: reqId, ...request }) + "\n");
  });
}

/**
 * Persistent bidirectional relay client (NAT traversal):
 * Subscribes to `<localMachine>/*` on the remote host and writes incoming relayed messages
 * into the local SQLite WAL store, triggering local Harness/Workspace delivery.
 */
export function startRemoteRelay({
  machineName,
  localMachine = getLocalMachineName(),
  explicitHome,
  registry,
  onRelay,
} = {}) {
  const machine = getMachine(machineName, explicitHome);
  if (!machine) throw new Error(`Unknown machine: ${machineName}`);
  const { command, args } = buildTransportCommand(machine, ["--subscribe", localMachine]);
  const store = openStore(explicitHome);

  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    try {
      const evt = JSON.parse(line);
      if (evt.event === "relay" && evt.message) {
        const m = evt.message;
        const target = m.to_name.startsWith(`${localMachine}/`)
          ? m.to_name.slice(localMachine.length + 1)
          : m.to_name;
        const fromName = m.from_name.includes("/") ? m.from_name : `${machineName}/${m.from_name}`;
        const sender = {
          session_id: `${machineName}/${m.from_session || fromName}`,
          name: fromName,
          harness: "remote",
          cwd: machineName,
          capabilities: ["remote"],
        };
        const res = await dispatchMessage(store, registry, sender, {
          to: target,
          text: m.text,
          expectsReply: m.expects_reply,
          askId: m.ask_id,
          replyToId: m.reply_to_id,
          hopCount: m.hop_count,
          room: m.room || "global",
          maxHops: m.max_hops || 5,
        });
        if (typeof onRelay === "function") onRelay({ inbound: m, dispatched: res });
      }
    } catch {
      // ignore non-json lines
    }
  });

  return {
    stop() {
      rl.close();
      store.close();
      return new Promise((resolve) => {
        if (child.exitCode !== null || child.killed) return resolve();
        const t = setTimeout(() => resolve(), 500);
        child.once("close", () => {
          clearTimeout(t);
          resolve();
        });
        child.kill();
      });
    },
  };
}
