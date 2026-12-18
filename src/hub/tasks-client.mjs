import { resolveHubAuthHeaders } from "./events-client.mjs";

/**
 * Claude Duet 介接：`io.modelcontextprotocol/tasks` 長等待與非同步續接迴圈參考客戶端。
 *
 * Duet（雲端長等待型代理）的狀態機契約：
 *   1. 本機 `hail ask <hub>/duet "..."` 經 Hub 建立訊息（expects_reply=true）與 `task-<ask_id>`（pending）。
 *   2. Duet 以 `tasks/list` 找 pending task，或 `tasks/wait` 對已知 task 長等待 terminal 狀態。
 *   3. Duet `room_fetch(message_id)` 取原文、處理、`room_ack(message_id)`，再以 `tasks/update`
 *      標記 `completed`（附 result）或 `failed`／`canceled`／`timeout`；回覆本身仍走 `room_send`
 *      （帶 `reply_to_id` + `ask_id`，Hub 會自動把 task 標 completed 並保留回覆內容）。
 *   4. 完成後立即「續掛」下一輪：回到 (2) 等待下一個 pending task 或長等待事件。
 *   5. 較長工作可先 `tasks/update` 成 `in_progress`，避免被當成尚未認領。
 *
 * 本檔案只依賴 HTTP JSON-RPC（零第三方依賴），與 `src/hub/events-client.mjs` 共用 Hub MCP endpoint。
 */

export const DUET_TASK_STATUSES = new Set(["pending", "in_progress", "completed", "failed", "canceled", "timeout"]);
export const DUET_TERMINAL_STATUSES = new Set(["completed", "failed", "canceled", "timeout"]);

export function matchesTaskTarget(task, to = "") {
  const target = String(task?.to_name || "");
  if (!to) return true;
  return target === to || target.startsWith(`${to}/`);
}

export class HubTasksError extends Error {
  constructor(message, { code = 0, status = 0, data = undefined, detail = "" } = {}) {
    super(message);
    this.name = "HubTasksError";
    this.code = code;
    this.status = status;
    this.data = data;
    this.detail = detail;
  }
}

export function createHubTasksClient({
  url,
  token = "",
  to = "",
  from = "duet",
  fromSession = "",
  fromMachine = "claude-duet",
  room = "global",
  fetchImpl = globalThis.fetch,
  timeoutMs = 40000,
  headers = {},
  profile = "claude-duet",
} = {}) {
  const baseUrl = String(url || "").replace(/\/+$/, "");
  if (!baseUrl) throw new Error("createHubTasksClient requires url");
  let rpcId = 1;
  const authHeaders = resolveHubAuthHeaders(token);

  async function call(method, params = {}, { timeout = timeoutMs } = {}) {
    const id = rpcId++;
    const res = await fetchImpl(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new HubTasksError(`hub HTTP ${res.status}`, { status: res.status, detail: detail.slice(0, 200) });
    }
    const json = await res.json();
    if (json?.error) {
      throw new HubTasksError(json.error.message || "hub rpc error", {
        code: json.error.code,
        data: json.error.data,
      });
    }
    return json.result;
  }

  async function toolCall(name, args = {}) {
    const result = await call("tools/call", { name, arguments: args });
    return result?.structuredContent ?? result;
  }

  const client = {
    url: baseUrl,
    to,
    profile,
    call,
    async initialize() {
      return call("initialize", {});
    },
    async get(taskId) {
      const res = await call("io.modelcontextprotocol/tasks/get", { task_id: taskId });
      return res?.task ?? null;
    },
    async list({ status = "", to: listTo = to } = {}) {
      const params = {};
      if (status) params.status = status;
      const res = await call("io.modelcontextprotocol/tasks/list", params);
      const tasks = Array.isArray(res?.tasks) ? res.tasks : [];
      return listTo ? tasks.filter((t) => matchesTaskTarget(t, listTo)) : tasks;
    },
    async update(taskId, { status, result } = {}) {
      if (status !== undefined && status !== null && !DUET_TASK_STATUSES.has(String(status))) {
        throw new HubTasksError(`invalid task status: ${status}`);
      }
      const params = { task_id: taskId };
      if (status !== undefined) params.status = status;
      if (result !== undefined) params.result = result;
      const res = await call("io.modelcontextprotocol/tasks/update", params);
      return res?.task ?? null;
    },
    async complete(taskId, result = null) {
      return client.update(taskId, { status: "completed", result });
    },
    async fail(taskId, result = null) {
      return client.update(taskId, { status: "failed", result });
    },
    async cancel(taskId, result = null) {
      return client.update(taskId, { status: "canceled", result });
    },
    async timeout(taskId, result = null) {
      return client.update(taskId, { status: "timeout", result });
    },
    /** 長等待：`io.modelcontextprotocol/tasks/wait` 直到 terminal 或 timeout（client 端等待，不占 Hub 執行緒）。 */
    async wait(taskId, { timeoutMs: waitMs = 25000, pollMs = 50 } = {}) {
      const res = await call(
        "io.modelcontextprotocol/tasks/wait",
        { task_id: taskId, timeout_ms: waitMs, poll_ms: pollMs },
        { timeout: Math.max(timeoutMs, waitMs + 5000) }
      );
      return {
        ok: Boolean(res?.ok),
        task: res?.task ?? null,
        timed_out: Boolean(res?.timed_out),
        waited_ms: Number(res?.waited_ms) || 0,
      };
    },
    async fetchMessage(messageId) {
      const res = await toolCall("room_fetch", { message_id: messageId });
      return res?.message ?? null;
    },
    async ackMessage(messageId) {
      return toolCall("room_ack", { message_id: messageId });
    },
    async reply({ task, to: toTarget = null, text, expectsReply = false, hopCount = null, maxHops = null, messageId } = {}) {
      const payload = {
        to: toTarget || task?.from_name || null,
        text,
        from,
        from_session: fromSession,
        from_machine: fromMachine,
        expects_reply: Boolean(expectsReply),
        ask_id: task?.ask_id ?? null,
        reply_to_id: task?.message_id ?? null,
        room,
        message_id: messageId,
      };
      if (hopCount !== null && hopCount !== undefined) payload.hop_count = hopCount;
      if (maxHops !== null && maxHops !== undefined) payload.max_hops = maxHops;
      if (!payload.to) throw new HubTasksError("reply requires task.from_name (target) or explicit to");
      return toolCall("room_send", payload);
    },
    /** 找出下一個可認領的 task（pending > in_progress），依建立時間排序。 */
    async claimNext({ includeInProgress = true } = {}) {
      const pending = await client.list({ status: "pending" });
      if (pending.length > 0) return pending[0];
      if (includeInProgress) {
        const running = await client.list({ status: "in_progress" });
        if (running.length > 0) return running[0];
      }
      return null;
    },
    /**
     * Duet 續接迴圈：反覆認領 task → 取件 → onTask → 標記完成 → 續掛下一輪。
     * onTask({ task, message, client }) 可回傳：
     *   - `{ text?, result?, status? }`：預設把 task 標 completed，result 為 result ?? { text, ... }；
     *   - status 可指定 failed/canceled/timeout。
     * 若回傳 `{ defer: true }` 則保留 pending/in_progress，不自動完成。
     */
    async runLoop({
      onTask,
      maxIterations = Infinity,
      waitTimeoutMs = 25000,
      idleDelayMs = 250,
      ack = true,
      signal = null,
    } = {}) {
      const processed = [];
      let iterations = 0;
      while (iterations < maxIterations) {
        if (signal?.aborted) break;
        const task = await client.claimNext();
        if (!task) {
          if (processed.length > 0 && maxIterations !== Infinity) break;
          if (Number.isFinite(maxIterations) && processed.length >= maxIterations) break;
          await new Promise((resolve) => setTimeout(resolve, idleDelayMs));
          iterations += 1;
          continue;
        }
        const taskId = task.task_id;
        let message = null;
        if (task.message_id) message = await client.fetchMessage(task.message_id);
        // 認領後標 in_progress（避免重複消費；失敗時還原為 pending 由外層重試）
        await client.update(taskId, { status: "in_progress", result: task.result ?? null });
        let outcome;
        try {
          outcome = typeof onTask === "function" ? await onTask({ task, message, client }) : {};
        } catch (error) {
          outcome = { status: "failed", result: { error: error?.message || String(error) } };
        }
        if (outcome?.defer === true) {
          processed.push({ task_id: taskId, status: "in_progress", deferred: true });
          iterations += 1;
          continue;
        }
        const status = outcome?.status ? String(outcome.status) : "completed";
        const result = outcome?.result !== undefined ? outcome.result : { text: outcome?.text ?? null };
        const updated = await client.update(taskId, { status, result });
        if (ack && task.message_id) await client.ackMessage(task.message_id);
        processed.push({ task_id: taskId, status: updated?.status || status, result: updated?.result ?? result });
        iterations += 1;
        if (Number.isFinite(maxIterations) && processed.length >= maxIterations) break;
      }
      return { processed, remaining: null };
    },
    waitForTask: (taskId, opts = {}) => client.wait(taskId, opts),
  };

  return client;
}
