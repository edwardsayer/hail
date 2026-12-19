---
status: spec
tags: [hail, cloudbots, claude-duet, mcp-tasks, async, spec]
history:
  - "2026-12-18: 建立 Claude Duet 介接規格（MCP Tasks 長等待／續掛狀態機、ask_id 對應、mcp2cli watch --task 完成回呼橋接）"
---
# Claude Duet 介接規格（`io.modelcontextprotocol/tasks` 長等待與非同步續接）

本文件定義 Claude Duet（雲端長等待型代理）透過 `hail-hub` MCP Tasks 與本機 `hail`
雙向協作的協定與狀態機，並說明本機 `mcp2cli watch --task` 完成回呼橋接。

## 1. Task 與 `ask_id` 對應規則

- 每則 `expects_reply=true` 的 ask 在 Hub 自動建立 `task_id = task-<ask_id>`（初始 `pending`）。
  - `ask_id` 未帶時由 Hub 產生（`ask-<message_id 前 8 碼>`），與 `hail` 本機規則一致。
- `task` 欄位：`task_id`、`ask_id`、`message_id`、`to_name`、`status`、`result`、`created_at`、`updated_at`、`expires_at`。
- 合法 `status`：`pending` → `in_progress` → `completed` ／ `failed` ／ `canceled` ／ `timeout`（terminal 為後四者）。
  - 其他值由 `tasks/update` 以 JSON-RPC `-32602` 拒絕。
  - **狀態轉換限制**：`pending` 可轉 `in_progress` 或任一 terminal；`in_progress` 可轉任一 terminal（不可回到 `pending`）；
    terminal 僅允許冪等的同狀態更新（可更新 `result`），**不得重新開啟**為 `pending`／`in_progress`
    （違反回 `-32602` `invalid_status_transition`）。
- 回覆訊息（`room_send` 帶 `reply_to_id` / `ask_id`）送達時，Hub 自動把對應 task 標為 `completed`，
  `result` 記錄回覆的 `message_id`、`text`、`hop_count`、`reply_to_id` 等。
  - 自動完成**僅限 `pending`／`in_progress`**；若 task 已為 terminal（`completed`/`failed`/`canceled`/`timeout`），
    晚到的回覆不會改寫其狀態與 `result`（terminal 不變式）。
- `tasks/claim` 的 `to` 前綴比對採字面前綴（`LIKE ... ESCAPE '!'`，跳脫 `!`/`%`/`_`），不會把 `_`／`%` 當萬用字元。

## 2. MCP 方法

| 方法 | 用途 |
|---|---|
| `io.modelcontextprotocol/tasks/get` | 取得單一 task（`task_id`） |
| `io.modelcontextprotocol/tasks/list` | 列出 tasks（可帶 `status`） |
| `io.modelcontextprotocol/tasks/claim` | 原子認領：指定 `task_id` 或帶 `to`（前綴）認領下一個 `pending` task → `in_progress`；回 `{ok, claimed, task}`。以 `BEGIN IMMEDIATE` + 條件式 UPDATE 確保同一 task 只被一個 runner 認領（`in_progress` 不會被重認領） |
| `io.modelcontextprotocol/tasks/update` | 更新 `status` / `result`（status 與轉換需合法；terminal 不可重開） |
| `io.modelcontextprotocol/tasks/wait` | 長等待直到 terminal 或 `timeout_ms`（上限 60000ms，預設 25000ms；`poll_ms` 預設 50ms），回 `{ok, task, timed_out, waited_ms}` |

## 3. Duet 狀態機與續掛迴圈

1. 本機 `hail ask <hub>/duet "..."` → Hub 寫入訊息（`queued_at_relay`）並建 `task-<ask_id>` pending。
2. Duet 端：
   - 以 `tasks/claim {to}` **原子認領**下一個 pending task（回傳即為 `in_progress`；多 runner 併發只有一個成功），
     或對已知 task 呼叫 `tasks/wait`（長等待）；
   - `room_fetch(message_id)` 取原文 → 處理 → `room_ack(message_id)`；
   - `tasks/update {status:"completed", result:{...}}`（或 `failed`/`canceled`/`timeout`）；
   - 回覆以 `room_send`（帶 `reply_to_id` + `ask_id`）送出，Hub 會自動補完 task 結果；
   - **續掛**：完成後立即回到等待下一輪（再次 `tasks/claim` 或 `tasks/wait`）。
3. `runLoop` 的 `defer`：`onTask` 回 `{defer:true}` 時 task 保留 `in_progress`；因 `claim` 只取 `pending`，
   同一 loop／其他 runner 都不會立刻重吃該 task。
4. 同一 task 完成後為 terminal，不會再次被認領（`claim` 僅取 `pending`；`tasks/update` 不得重開 terminal）。
5. 冪等：以 `message_id` 去重；`tasks/update` 對 terminal task 可重複寫入同狀態結果，但不會重新觸發喚醒。

## 4. 本機 `mcp2cli watch --task` 完成回呼橋接

當本機將非同步長任務交給 Duet 時，本機可用兩種路徑等待完成並喚醒原發訊視窗：

- HTTP 路徑：`createHubTasksClient(...).wait(task_id)`（`src/hub/tasks-client.mjs`，直接 `tasks/wait`）。
- CLI 路徑：`mcp2cli <hub> watch --task <task_id> --limit 1`（`watchTaskViaMcp2cli`，
  `src/adapters/transport/mcp.mjs`）→ 完成時輸出 `{"event":"task","task":{...}}`。
- 喚醒橋接：`src/hub/task-bridge.mjs`
  - `bridgeDuetTaskCompletion({ store, registry, task, hub, to, ... })`：對 `completed` task 以
    `dispatchMessage` 寫入 Pointer Envelope 訊息（`messageId = result.message_id || duet-<task_id>`）
    並喚醒本地目標；重複呼叫回 `duplicate: true` 不重複喚醒。
  - `watchTaskAndWakeLocal({ machineName, taskId, ... })`：watch + bridge 一體入口。
  - 安全：訊息來自外部（sender `harness=remote`、taint `external:mcp:<hub>`；內容標記
    `external:mcp:<hub>`，非本機未 taint 目標不得外流）；`hop_count` 取 task result 值但**不得低於本機 parent 的
    `hop_count + 1`**（parent 依 `result.reply_to_id`／`task.message_id`／`task.ask_id` 解析本地紀錄；
    外部較小的值被忽略，防 Loop Guard 計數被重置），達 `max_hops` 時由 `applyLoopGuard` 強制 `expects_reply=false`。

## 5. 逾時、重試與 Loop Guard

- `tasks/wait` 逾時只回 `timed_out=true`（不改狀態）；Duet 可延長等待或標 `timeout`。
- Hub TTL：task 過期由 `pruneHub()` 清除（預設 7 天，與訊息相同 `ttlMs`）。
- 監看端（本機 bridge）逾時回 `{ok:false,status:"timeout"}`，不喚醒；可重試呼叫（同一 task 結果冪等）。
- Loop Guard：
  - Hub 端：`hop_count` 未帶時依 parent 遞增；`hop_count >= max_hops` 強制 `expects_reply=false`、
    `loop_guard_capped=true`。
  - 本機 bridge：`dispatchMessage` 套用同樣的 `applyLoopGuard`，不因 Task 結果繞過斷路器。

## 6. 參考實作與測試

- `src/hub/tasks-client.mjs`：Duet 端參考客戶端（`get/list/update/complete/fail/cancel/timeout/wait/reply/claimNext/runLoop`）。
- `src/hub/task-bridge.mjs`：本機完成回呼橋接。
- `test/cloudbots-duet.test.mjs`：長等待、逾時、續接迴圈、重複消費防護、reply 自動 completed、Loop Guard、
  以及 `mcp2cli watch --task` mock 閉環（喚醒、DIFC taint、重複通知去重）。
- 真實 Claude Duet 服務端尚未實機連線驗證；目前以參考客戶端與 mock `mcp2cli watch --task` shim 完成模擬閉環。
