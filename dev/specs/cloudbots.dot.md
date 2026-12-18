---
status: spec
tags: [hail, cloudbots, openai-dot, mcp-events, fetch-by-id, spec]
history:
  - "2026-12-18: 建立 OpenAI Dot 介接規格（Remote MCP Events SEP-3415、認證邊界、Pointer Envelope → room_fetch → room_ack 生命週期）"
---
# OpenAI Dot 介接規格（Remote MCP `2026-07-28` + `MCP Events`）

本文件定義 OpenAI Dot（ChatGPT Remote MCP Agent）對接 `hail-hub` 的連線契約與操作指南，
並對應 `hail` 的 Pointer Envelope／Fetch-by-ID／Loop Guard 語意。

## 1. 連線與認證邊界

- Endpoint：`POST <hub-url>/mcp`（`Content-Type: application/json`，JSON-RPC 2.0 stateless）。
- Protocol Version：`2026-07-28`（`initialize` 回應確認）。
- 認證（可選，由 Hub 端啟動參數決定）：
  - Hub 啟動：`hail hub serve --mcp-token-env HAIL_HUB_MCP_TOKEN`（或直接以環境變數 `HAIL_HUB_MCP_TOKEN`）。
  - Client 每次請求帶 `Authorization: Bearer <token>`（或 `x-hail-token: <token>`）。
  - 認證只存 env 變數名稱，任何密鑰不得進入 repo、log 或訊息正文。
  - `/health` 不需 token，回傳 `mcp_auth: "bearer" | "none"` 供部署檢查。
- 未帶或錯誤 token → HTTP 401（JSON-RPC error code `-32001`）。

## 2. Dot 需要的 MCP 能力

| 能力 | 方法 | 用途 |
|---|---|---|
| Tools | `tools/list` / `tools/call` `room_send` | Dot 發訊、回覆（帶 `reply_to_id` / `ask_id` / `hop_count` / `max_hops`） |
| Tools | `tools/call` `room_fetch` | 以 `message_id` 取原文（推進 `fetched_at`） |
| Tools | `tools/call` `room_ack` | 確認已處理（推進 `room_ack_at` → `delivery_status=room_acked`） |
| MCP Events（SEP-3415） | `io.modelcontextprotocol/events/subscribe` | 建立訂閱（可帶 `to`、`cursor`） |
| MCP Events | `io.modelcontextprotocol/events/poll` | 以 cursor 拉取事件（支援離線補收、不重不漏） |
| MCP Events | `io.modelcontextprotocol/events/stream` | 長連線 NDJSON 門鈴串流（可選） |
| MCP Events | `io.modelcontextprotocol/events/unsubscribe` | 取消訂閱 |
| MCP Tasks | `io.modelcontextprotocol/tasks/get` | 查詢 `ask_id` 對應任務（`task-<ask_id>`） |

## 3. 門鈴／取件／回條生命週期

1. 本機 Agent 執行 `hail ask <hub>/<dot-node> "..."` → 經 mcp transport `room_send` 寫入 Hub
   （`delivery=queued_at_relay`、`expects_reply=true`、自動建立 `task-<ask_id>` pending）。
2. Dot 訂閱的事件收到 **Pointer Envelope**（門鈴）：只含 metadata（`message_id` / `ask_id` /
   `expects_reply` / `hop_count` / `max_hops` / `from`），**不含正文**。
   - 參考格式：`[hail-hub] from=... id=<message_id> ask=<ask_id> expects_reply=true hop=1/5 — run: room_fetch(<id>) then room_ack(<id>)`
3. Dot 呼叫 `room_fetch(message_id)` 取原文（Hub 記錄 `fetched_at`）。
4. Dot 呼叫 `room_ack(message_id)`（Hub 記錄 `room_ack_at`，狀態 `fetched → room_acked`）。
5. Dot 以 `room_send` 回覆：帶 `reply_to_id=<原 message_id>` 與 `ask_id`；Hub 會：
   - `hop_count` 由 parent 自動 +1（未帶時），`expects_reply` 預設 false；
   - 回覆送達時自動把 `task-<ask_id>` 標為 `completed`，`result` 帶回覆 `message_id` / `text` / `hop_count`。
6. 本機 Relay 以 `events poll`／`events stream` 取回回覆 → 寫入本機 SQLite、Pointer 門鈴喚醒原發訊 session。

### Loop Guard（防迴圈）

- 每則訊息帶 `hop_count` / `max_hops`（預設 5）。
- 當 `hop_count >= max_hops` 時，Hub 與本機皆會強制 `expects_reply=false`（`loop_guard_capped=true`），
  不再產生新的回覆鏈。
- 回覆若未帶 `hop_count`，Hub 依 parent 遞增；不可低報。

### 離線補收與 checkpoint 語意

- Dot 可持久化上一次處理完成的 `cursor`（`c<seq>`）；重連後以 `events/poll { cursor, to }` 補收 backlog。
- `to` 過濾採前綴比對：`to=dot-bot` 會匹配 `dot-bot` 與 `dot-bot/*`。
- poll 只回傳 `cursor` 大於指定值的事件；重複 poll 同一 cursor 不會重送。
- **checkpoint（最後已處理 cursor）與 raw poll 頁面 cursor 分離**：參考客戶端 `receiveOnce`（以及 `openStream`）
  在每個事件的 `room_fetch`／`room_ack`／handler **成功後**才提交該事件的 cursor；若 fetch／ack／handler 失敗，
  checkpoint 停留在失敗事件之前，重試可重播該事件（不會被略過）。`onBell` 明確回 `false`／`"skip"` 視為
  刻意略過並提交該事件 checkpoint。低階 `poll()` 只推進內部 `readCursor`，不自動改 checkpoint；
  呼叫端需以回傳事件 cursor 自行提交處理進度。

## 4. 操作指南（Dot 端設定步驟）

1. 部署 `hail hub serve`（HTTPS 反向代理終止 TLS；設定 `HAIL_HUB_MCP_TOKEN`）。
2. 在 Dot／ChatGPT Remote MCP 建立自訂連接器：
   - URL：`https://<hub-host>/mcp`
   - Auth：Bearer token（值取自 `HAIL_HUB_MCP_TOKEN` 的部署密鑰）
   - 需要的 Tools：`room_send`、`room_fetch`、`room_ack`
   - 需要的 Events：`subscribe`／`poll`／`stream`；起始 cursor 可留空（首次補收全部未過期訊息）
3. Dot 端建議流程（亦見 `src/hub/events-client.mjs` 參考實作）：
   - `initialize` → `subscribe({to})` → 循環 `poll` 或常駐 `stream`；
   - 每個 message 事件：組門鈴 → `room_fetch` → `room_ack` → 需要回覆時 `room_send`（帶 `reply_to_id` + `ask_id`）；
   - 保存最後處理完成的 cursor。
4. 本機端（`hail`）：
   - `hail machine add cloudhub --transport mcp --hub <hub-name> --mcp2cli "mcp2cli ..."`（或既有 machine 設定）
   - `hail connect --peer cloudhub` 常駐 Relay；`hail ask cloudhub/<dot-node> "..."` 即可發問。
5. 驗證：`node --test test/cloudbots-dot.test.mjs`（模擬 Dot 的 MCP Events Client 端到端測試）。

## 5. 安全邊界與已知限制

- 外部（Dot／Hub）訊息一律視為不可信：本機 mcp transport 強制 Pointer Envelope 並標記 DIFC taint
  `external:mcp:<hub>`；讀取該訊息後的 session 不得將內容外流至未授權目標（未加 `--allow-ifc-override` 會被 `ifc_flow_blocked` 攔下）。
- MCP token 只保護 `/mcp`；`/webhooks` 另有 `HAIL_HUB_WEBHOOK_TOKEN`。未設定 token 時 `/mcp` 為開放狀態，正式部署務必設定。
- 真實 ChatGPT/Dot Remote MCP 端尚未實機連線驗證；目前以 `test/cloudbots-dot.test.mjs` 的模擬 MCP Events Client 與本機 mcp relay 完成端到端驗證。
- `events/stream` 為 NDJSON 長連線，反向代理需允許串流並關閉 response buffering。
