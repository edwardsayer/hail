import path from "node:path";
import readline from "node:readline";
import { getSession, openStore } from "../../store.mjs";
import { dispatchMessage, whoAgents } from "../../router.mjs";
import { peekSession } from "../../peek.mjs";
import { applyLoopGuard } from "./loop-guard.mjs";
import { getLocalMachineName } from "./machines.mjs";

/**
 * Server side of `hail connect` (runs on the target/remote host over stdio NDJSON).
 * Reads JSON lines from stdin and writes responses + optional relay events to stdout.
 *
 * Wave 4 延伸：
 *   - `{ op: "ping" }`：Transport `healthCheck()` 的輕量可達性探測。
 *   - `hopCount`／`maxHops` 由 RPC 請求帶入，於遠端 Router 再次套用 Loop Guard。
 *   - relay 推送時記錄 `queued_at_relay`／`relayed_at`，並在達 `max_hops` 時將
 *     `expects_reply` 強制降為 false（Transport 端 Loop Guard）。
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
      if (op === "ping") {
        writeLine({ id, ok: true, pong: true, machine: getLocalMachineName(), ts: Date.now() });
      } else if (op === "who") {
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
          hopCount: req.hopCount ?? null,
          room: req.room || "global",
          maxHops: req.maxHops || 5,
        });
        writeLine({ id, ok: true, result: res });
      } else if (op === "peek") {
        // 跨機唯讀觀測：由呼叫端在本地先過 assertCanPeek（writer／--no-peek），
        // 遠端再以本機 env（HAIL_PEEK_DISABLE）與 target host hint 約束內容。
        if (!req.target) {
          writeLine({ id, ok: false, error: "target is required for peek", code: "invalid_args" });
          return;
        }
        const callerSession = req.callerSession
          ? getSession(store.db, req.callerSession)
          : req.from
            ? getSession(store.db, req.from)
            : null;
        const env = { ...process.env };
        if (req.redact) env.HAIL_PEEK_DISABLE = "1";
        const result = await peekSession(store.db, req.target, {
          screen: Boolean(req.screen),
          lines: Number(req.lines) || 40,
          limit: Number(req.limit) || 8,
          hostHintDir: path.join(store.homeDir, "hosts"),
          harnessRegistry: registry,
          workspaceRegistry: registry?._workspaceRegistry || null,
          callerSession,
          env,
        });
        writeLine({ id, ok: true, result });
      } else {
        writeLine({ id, ok: false, error: `unknown op: ${op}` });
      }
    } catch (err) {
      writeLine({ id, ok: false, error: err?.message || String(err), code: err?.code || null });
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
            `UPDATE messages
             SET read_at = ?,
                 queued_at_relay = COALESCE(queued_at_relay, created_at),
                 relayed_at = COALESCE(relayed_at, ?),
                 delivery_status = 'woken'
             WHERE message_id = ?`
          );
          for (const row of rows) {
            upd.run(now, now, row.message_id);
            const guard = applyLoopGuard({
              hopCount: row.hop_count,
              maxHops: row.max_hops,
              expectsReply: row.expects_reply,
            });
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
                expects_reply: guard.expectsReply,
                hop_count: guard.hopCount,
                max_hops: guard.maxHops,
                loop_guard_capped: guard.loop_guard_capped,
                queued_at_relay: row.queued_at_relay ?? row.created_at,
                relayed_at: now,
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
