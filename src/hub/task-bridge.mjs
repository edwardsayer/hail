import { getMessage } from "../store.mjs";
import { dispatchMessage } from "../router.mjs";
import { watchTaskViaMcp2cli } from "../adapters/transport/mcp.mjs";

/**
 * 本機 `mcp2cli watch --task` 完成回呼橋接：
 *   當本機把非同步長任務交給 Claude Duet（MCP Tasks）處理時，於 Task 完成瞬間把結果
 *   以 Pointer Envelope 寫入本地 store 並喚醒原發訊 session（沿用 dispatchMessage 的
 *   `messageId` 冪等去重與 DIFC taint `external:mcp:<hub>`）。
 *
 * 兩種入口：
 *   - `bridgeDuetTaskCompletion({ store, registry, task, ... })`：已拿到已完成 task 物件。
 *   - `watchTaskAndWakeLocal({ machineName, taskId, ... })`：透過 mcp2cli `watch --task`
 *     等待 Task terminal，再執行上述回呼。
 */

export const DUET_BRIDGE_TERMINAL_STATUSES = new Set(["completed", "failed", "canceled", "timeout"]);

export async function bridgeDuetTaskCompletion({
  store,
  registry,
  task,
  hub = "hail-hub",
  to,
  room = "global",
  maxHops = 5,
  text = null,
  taintLabel = null,
} = {}) {
  if (!task || !task.task_id) {
    return { ok: false, skipped: true, reason: "missing_task" };
  }
  if (task.status !== "completed") {
    return { ok: false, skipped: true, reason: "task_not_completed", task_id: task.task_id, status: task.status };
  }
  if (!to) {
    return { ok: false, skipped: true, reason: "missing_local_target", task_id: task.task_id };
  }
  const rawResult = task.result;
  const result =
    rawResult && typeof rawResult === "object"
      ? rawResult
      : rawResult !== null && rawResult !== undefined
        ? { text: String(rawResult) }
        : {};
  const messageId = result.message_id || `duet-${task.task_id}`;
  const existing = getMessage(store.db, messageId);
  if (existing) {
    return {
      ok: true,
      duplicate: true,
      message_id: existing.message_id,
      task_id: task.task_id,
      delivery: "duplicate",
      woke: false,
    };
  }
  const fromName = `${hub}/duet`;
  const taint = taintLabel || `external:mcp:${hub}`;
  const sender = {
    session_id: fromName,
    name: fromName,
    harness: "remote",
    cwd: String(hub),
    capabilities: ["remote"],
    taint_labels: [taint],
  };
  const bodyText = text || result.text || `[duet task ${task.task_id}] completed`;
  const replyToId = result.reply_to_id ?? task.message_id ?? null;
  // 本機 parent 可能以本地 message_id 或 ask_id 入庫（Hub message_id 與本地 id 不同）；
  // 依序以 reply_to_id / task.message_id / task.ask_id 解析本地 parent，作為 hop 下限依據。
  let parent = null;
  for (const ref of [result.reply_to_id, task.message_id, task.ask_id]) {
    if (!ref) continue;
    parent = getMessage(store.db, ref);
    if (parent) break;
  }
  const externalHop =
    Number.isFinite(Number(result.hop_count)) && Number(result.hop_count) > 0 ? Number(result.hop_count) : null;
  // 外部 task result 不得降低 parent 的 hop：以本機 parent.hop_count+1 作為下限（防 Loop Guard 被重置）
  let hopCount = externalHop ?? 1;
  if (parent) hopCount = Math.max(hopCount, (Number(parent.hop_count) || 1) + 1);
  const res = await dispatchMessage(store, registry, sender, {
    to,
    text: bodyText,
    expectsReply: false,
    askId: task.ask_id ?? null,
    replyToId,
    hopCount,
    maxHops,
    room,
    messageId,
    deliveryMode: "pointer",
    allowIfcOverride: true,
  });
  return {
    ...res,
    task_id: task.task_id,
    duplicate: Boolean(res?.duplicate),
    woke: Boolean(res?.ok && !res?.duplicate),
  };
}

export async function watchTaskAndWakeLocal({
  machineName,
  taskId,
  store,
  registry,
  explicitHome,
  env = process.env,
  timeoutMs = 35000,
  to,
  hub = "",
  room = "global",
  maxHops = 5,
  text = null,
} = {}) {
  const watched = await watchTaskViaMcp2cli(machineName, taskId, { explicitHome, env, timeoutMs });
  if (!watched.ok) {
    return { ...watched, task_id: taskId, woke: false, message_id: null };
  }
  const bridged = await bridgeDuetTaskCompletion({
    store,
    registry,
    task: watched.task,
    hub: hub || watched.hub || machineName,
    to,
    room,
    maxHops,
    text,
  });
  return {
    ...watched,
    ...bridged,
    task_id: taskId,
    hub: hub || watched.hub || machineName,
    woke: Boolean(bridged.ok && !bridged.duplicate),
  };
}
