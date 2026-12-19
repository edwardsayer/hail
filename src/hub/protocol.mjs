import { RpcError } from "./http.mjs";
import {
  DEFAULT_HUB_TTL_MS,
  ackHubMessage,
  claimHubTask,
  createHubSubscription,
  deleteHubSubscription,
  fetchHubMessage,
  getHubMessage,
  getHubSubscription,
  getHubTask,
  insertHubMessage,
  listHubMembers,
  listHubMessages,
  listHubTasks,
  pollHubMessages,
  pruneHub,
  recordHubHeartbeat,
  updateHubTask,
} from "./store.mjs";

/**
 * `hail-hub` MCP `2026-07-28` stateless JSON-RPC 協定面（Route 3A Node VPS）。
 *
 * 提供：
 *   - Tools：`room_send` / `room_fetch` / `room_ack`（`tools/list` + `tools/call`）
 *   - `io.modelcontextprotocol/events`（SEP-3415）：`list` / `poll` / `stream` / `subscribe` / `unsubscribe`
 *     + `heartbeat`（輕量 Hub 成員心跳）
 *   - `io.modelcontextprotocol/tasks`：`get` / `claim` / `update` / `list` / `wait`
 *     （ask 建立 pending task、`claim` 原子認領 pending→in_progress、回覆送達 completed；
 *      `wait` 為長等待，直到 terminal 或 timeout；status 轉換受白名單限制，terminal 不可重新開啟）
 */

export const MCP_PROTOCOL_VERSION = "2026-07-28";
export const HUB_TASK_TERMINAL_STATUSES = new Set(["completed", "failed", "canceled", "timeout"]);
export const HUB_TASK_STATUSES = new Set(["pending", "in_progress", "completed", "failed", "canceled", "timeout"]);

/** 合法 task 狀態轉換：terminal 僅允許冪等同狀態更新（不得重新開啟）。 */
const HUB_TASK_TRANSITIONS = {
  pending: new Set(["pending", "in_progress", "completed", "failed", "canceled", "timeout"]),
  in_progress: new Set(["in_progress", "completed", "failed", "canceled", "timeout"]),
  completed: new Set(["completed"]),
  failed: new Set(["failed"]),
  canceled: new Set(["canceled"]),
  timeout: new Set(["timeout"]),
};

export function isHubTaskTransitionAllowed(from, to) {
  const allowed = HUB_TASK_TRANSITIONS[String(from || "")];
  if (!allowed) return false;
  return allowed.has(String(to || ""));
}

export const HUB_TOOL_DEFINITIONS = [
  {
    name: "room_send",
    description: "Queue a message in a hail-hub room (idempotent by message_id; Loop Guard enforced).",
    inputSchema: {
      type: "object",
      required: ["to", "text"],
      properties: {
        to: { type: "string", description: "Recipient node/agent (e.g. laptop/agy-lead or cloudbot)" },
        text: { type: "string" },
        from: { type: "string" },
        from_session: { type: "string" },
        from_machine: { type: "string" },
        room: { type: "string", default: "global" },
        expects_reply: { type: "boolean", default: false },
        ask_id: { type: "string" },
        reply_to_id: { type: "string" },
        hop_count: { type: "integer" },
        max_hops: { type: "integer", default: 5 },
        message_id: { type: "string" },
        attachments: { type: "array" },
      },
    },
  },
  {
    name: "room_fetch",
    description: "Fetch the stored message body by message_id (records fetched_at).",
    inputSchema: {
      type: "object",
      required: ["message_id"],
      properties: { message_id: { type: "string" } },
    },
  },
  {
    name: "room_ack",
    description: "Acknowledge that the target agent fetched a message (records room_ack_at).",
    inputSchema: {
      type: "object",
      required: ["message_id"],
      properties: { message_id: { type: "string" } },
    },
  },
];

function toolResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: false,
  };
}

function notFound(id) {
  return new RpcError(-32004, `message_not_found: ${id}`, { code: "message_not_found", message_id: id });
}

export function createHubProtocol({
  db,
  ttlMs = DEFAULT_HUB_TTL_MS,
  hubName = "hail-hub",
  hubVersion = "0.1.0",
  now = () => Date.now(),
} = {}) {
  const toolNames = new Set(HUB_TOOL_DEFINITIONS.map((t) => t.name));

  async function dispatch(method, params = {}) {
    pruneHub(db, { now: now() });
    switch (method) {
      case "initialize":
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: { name: hubName, version: hubVersion },
          capabilities: {
            tools: {},
            "io.modelcontextprotocol/events": {},
            "io.modelcontextprotocol/tasks": {},
          },
        };
      case "ping":
        return { ok: true, pong: true, ts: now() };
      case "tools/list":
        return { tools: HUB_TOOL_DEFINITIONS };

      case "tools/call": {
        const name = params.name || params.tool;
        const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
        if (!name || typeof name !== "string") throw new RpcError(-32602, "tools/call requires 'name'");
        if (name === "room_send") {
          if (!args.to || typeof args.to !== "string") throw new RpcError(-32602, "room_send requires 'to'");
          if (args.text === undefined || args.text === null) throw new RpcError(-32602, "room_send requires 'text'");
          const record = insertHubMessage(
            db,
            {
              message_id: args.message_id,
              to: args.to,
              text: args.text,
              from_name: args.from ?? args.from_name ?? "hub-client",
              from_session: args.from_session ?? args.fromSession ?? "",
              from_machine: args.from_machine ?? args.fromMachine ?? "",
              expects_reply: Boolean(args.expects_reply ?? args.expectsReply),
              ask_id: args.ask_id ?? args.askId ?? null,
              reply_to_id: args.reply_to_id ?? args.replyToId ?? null,
              room: args.room || "global",
              attachments: args.attachments || [],
              sensitivity_labels: args.sensitivity_labels || [],
              hop_count: args.hop_count ?? args.hopCount ?? null,
              max_hops: args.max_hops ?? args.maxHops ?? null,
            },
            { ttlMs, now: now() }
          );
          return toolResult({
            ok: true,
            duplicate: Boolean(record.duplicate),
            message_id: record.message_id,
            cursor: record.cursor,
            delivery: "queued_at_relay",
            queued_at_relay: record.queued_at_relay,
            ask_id: record.ask_id,
            expects_reply: record.expects_reply,
            hop_count: record.hop_count,
            max_hops: record.max_hops,
            loop_guard_capped: record.loop_guard_capped,
          });
        }
        if (name === "room_fetch") {
          const id = args.message_id || args.id;
          if (!id) throw new RpcError(-32602, "room_fetch requires 'message_id'");
          const record = fetchHubMessage(db, id, { now: now() });
          if (!record) throw notFound(id);
          return toolResult({ ok: true, message: record });
        }
        if (name === "room_ack") {
          const id = args.message_id || args.id;
          if (!id) throw new RpcError(-32602, "room_ack requires 'message_id'");
          const record = ackHubMessage(db, id, { now: now() });
          if (!record) throw notFound(id);
          return toolResult({
            ok: true,
            message_id: record.message_id,
            room_ack_at: record.room_ack_at,
            delivery_status: record.delivery_status,
          });
        }
        throw new RpcError(-32601, `unknown tool: ${name}`);
      }

      case "io.modelcontextprotocol/events/list": {
        const res = listHubMessages(db, {
          cursor: params.cursor,
          to: params.to,
          limit: params.limit,
          status: params.status,
        });
        return { cursor: res.cursor, hasMore: res.hasMore, items: res.items };
      }
      case "io.modelcontextprotocol/events/poll": {
        let to = params.to;
        let cursor = params.cursor;
        if (params.subscription_id) {
          const sub = getHubSubscription(db, params.subscription_id);
          if (!sub) throw new RpcError(-32004, `subscription_not_found: ${params.subscription_id}`);
          to = to || sub.to;
          cursor = cursor || sub.cursor;
        }
        return pollHubMessages(db, { cursor, to, limit: params.limit, now: now() });
      }
      case "io.modelcontextprotocol/events/subscribe": {
        const sub = createHubSubscription(db, {
          to: params.to || "",
          cursor: params.cursor || "",
          ttlMs,
          now: now(),
        });
        return sub;
      }
      case "io.modelcontextprotocol/events/unsubscribe": {
        const removed = deleteHubSubscription(db, params.subscription_id);
        return { ok: true, subscription_id: params.subscription_id, removed };
      }
      case "io.modelcontextprotocol/events/heartbeat": {
        const member = recordHubHeartbeat(db, params, { now: now() });
        const members = listHubMembers(db, { now: now() });
        return { ok: true, ...member, members: members.length };
      }
      case "io.modelcontextprotocol/events/members": {
        const members = listHubMembers(db, { now: now() });
        return { ok: true, members };
      }

      case "io.modelcontextprotocol/tasks/get": {
        const taskId = params.task_id || params.taskId;
        if (!taskId) throw new RpcError(-32602, "tasks/get requires 'task_id'");
        const task = getHubTask(db, taskId);
        if (!task) throw new RpcError(-32004, `task_not_found: ${taskId}`, { code: "task_not_found" });
        return { ok: true, task };
      }
      case "io.modelcontextprotocol/tasks/update": {
        const taskId = params.task_id || params.taskId;
        if (!taskId) throw new RpcError(-32602, "tasks/update requires 'task_id'");
        const existing = getHubTask(db, taskId);
        if (!existing) throw new RpcError(-32004, `task_not_found: ${taskId}`, { code: "task_not_found" });
        const requestedStatus =
          params.status !== undefined && params.status !== null ? String(params.status) : existing.status;
        if (!HUB_TASK_STATUSES.has(requestedStatus)) {
          throw new RpcError(-32602, `tasks/update invalid status: ${params.status}`);
        }
        if (!isHubTaskTransitionAllowed(existing.status, requestedStatus)) {
          throw new RpcError(-32602, `invalid_status_transition: ${existing.status} -> ${requestedStatus}`, {
            code: "invalid_status_transition",
            from: existing.status,
            to: requestedStatus,
          });
        }
        const task = updateHubTask(db, taskId, {
          status: requestedStatus,
          result: params.result,
          now: now(),
        });
        return { ok: true, task };
      }
      case "io.modelcontextprotocol/tasks/claim": {
        // 原子認領：指定 task_id 或依 to 前綴認領下一個 pending task（pending → in_progress）
        const taskId = params.task_id || params.taskId || "";
        const to = params.to || params.to_name || "";
        const result = claimHubTask(db, { taskId, to, now: now() });
        if (result.notFound) throw new RpcError(-32004, `task_not_found: ${taskId}`, { code: "task_not_found" });
        return { ok: true, claimed: Boolean(result.claimed), task: result.task ?? null };
      }
      case "io.modelcontextprotocol/tasks/list": {
        const tasks = listHubTasks(db, { status: params.status || "" });
        return { ok: true, tasks };
      }
      case "io.modelcontextprotocol/tasks/wait": {
        const taskId = params.task_id || params.taskId;
        if (!taskId) throw new RpcError(-32602, "tasks/wait requires 'task_id'");
        const timeoutMs = Math.max(0, Math.min(60000, Number(params.timeout_ms ?? params.timeoutMs ?? 25000) || 0));
        const pollMs = Math.max(10, Math.min(1000, Number(params.poll_ms ?? params.pollMs ?? 50) || 50));
        const startedAt = Date.now();
        const deadline = startedAt + timeoutMs;
        for (;;) {
          const task = getHubTask(db, taskId);
          if (!task) throw new RpcError(-32004, `task_not_found: ${taskId}`, { code: "task_not_found" });
          if (HUB_TASK_TERMINAL_STATUSES.has(task.status)) {
            return { ok: true, task, timed_out: false, waited_ms: Date.now() - startedAt };
          }
          if (timeoutMs === 0 || Date.now() >= deadline) {
            return { ok: true, task, timed_out: true, waited_ms: Date.now() - startedAt };
          }
          await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
        }
      }

      case "io.modelcontextprotocol/rooms/peek": {
        // 遠端唯讀觀測 Hub 上的訊息（不含正文；正文需 room_fetch）
        const id = params.message_id || params.id;
        if (!id) throw new RpcError(-32602, "rooms/peek requires 'message_id'");
        const record = getHubMessage(db, id);
        if (!record) throw notFound(id);
        const { text: _omit, ...meta } = record;
        return { ok: true, message: meta };
      }

      default:
        throw new RpcError(-32601, `method not found: ${method}`);
    }
  }

  return {
    dispatch,
    toolNames,
    tools: HUB_TOOL_DEFINITIONS,
    protocolVersion: MCP_PROTOCOL_VERSION,
  };
}
