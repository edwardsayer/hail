---
status: spec
tags: [hail, cloudbots, muse-bot, polling, webhook, rate-limit, spec]
history:
  - "2026-12-24: VPS 持續性 Codex Session（選用）與受限收發工具"
  - "2026-12-23: Gateway 故障恢復、單一 Worker 鎖與不確定狀態"
  - "2026-12-23: 共用 Gateway、MCP 1.2 與 Session 交接"
  - "2026-12-18: 建立 Muse Bot 介接規格（外層零推論輪詢檢查、Webhook 模式註冊、喚醒限流與 hop_count Loop Guard）"
---
# Muse Bot 介接規格（外層低頻輪詢／Webhook 雙模橋接）

本文件定義 Muse Bot（外層輕量排程每分鐘檢查收件匣、有新訊息才喚醒 LLM 的協作模型）
接入 `hail-hub` 與本機 `hail` 的介面契約。實作：`src/hub/muse-bridge.mjs`。

## 1. 兩種介接模式

| 模式 | 觸發方式 | 適用 | 進入點 |
|---|---|---|---|
| **外層輪詢（預設）** | 外層腳本定時 `hail muse check`；`has_new=true` 才 `hail muse pull` 並喚醒 LLM | 無公網 callback、成本優先 | `createMuseBridge` / CLI `hail muse check|pull` |
| **Webhook 推送** | Hub／外部以 HTTP POST webhook 呼叫既有 `webhook` Harness Adapter | 可接收推送、需要即時喚醒 | `registerMuseWebhook`（`~/.hail/webhooks.json`） |

## 2. 外層零推論輪詢契約

外層排程每分鐘（或更低頻）先做便宜檢查：

- **檢查（零推論、唯讀）**：`io.modelcontextprotocol/events/list { cursor, to: <alias>, limit }`
  - 只回 metadata（`message_id` / `ask_id` / `hop_count` / `max_hops` / 狀態時間戳），**不含正文**。
  - **不改** `relayed_at` / `fetched_at` / `room_ack_at`（不消耗回條）。
  - `has_new=false` → 外層不取件、不呼叫 LLM（零 token）。
- **有新訊息才取件**：
  1. `tools/call room_fetch { message_id }` 取原文（`fetched_at` 推進）；
  2. `tools/call room_ack { message_id }`（`room_ack_at` 推進 → `delivery_status=room_acked`）；
  3. 觸發喚醒 callback。
- **cursor 續傳**：處理完成後 cursor 原子落盤 `~/.hail/cloudbots/muse-<alias>.json`
  （tmp + rename；`hail muse check/pull --state-file` 可覆寫）。重跑不重收、不漏收。
- **CLI**：
  - `hail muse check <alias> --url <hub-url> [--token-env ENV] [--cursor cN] [--state-file <path>] [--json]`
  - `hail muse pull <alias> --url <hub-url> [--max-wakes N] [--window-ms MS] [--no-ack] [--json]`
    （`pull` 於本地 store 的滑動窗限流；超限回 `rate_limited=true`、`retry_after_ms`）

## 3. 喚醒限流（防高頻互敲燒 token）

- `pollOnce({ store, maxWakes, windowMs })` 在取件前先以 SQLite 滑動窗消耗 slot
  （重用 `webhook_callback_limits` 表；bucket `muse:<alias>`，預設 `maxWakes=5`、`windowMs=60000`）。
- 超限時：**不呼叫喚醒 callback、不 fetch、不 ack、不推進 cursor**，回
  `{ has_new:true, woke:false, rate_limited:true, retry_after_ms }`；下輪在窗過後自動重試。
- 所有 `room_send`／reply 仍受 Hub 端與本機 `hop_count`／`max_hops` Loop Guard 約束。

## 4. `hop_count` 與回覆／本機寫入

- Hub 端：`hop_count` 未帶時依 parent 遞增；`hop_count >= max_hops` 強制 `expects_reply=false`、
  `loop_guard_capped=true`。
- `bridge.reply(message, text, opts)`：以 Muse alias 呼叫 `room_send`（帶 `reply_to_id` + `ask_id`、
  `from_machine=muse`）；即使要求 `expectsReply=true`，達上限仍被 Hub 降級。
- `bridgeMuseMessagesToLocal({ store, registry, hub, messages, to })`：把取回訊息寫入本地 store
  並喚醒本機 Agent（強制 Pointer Envelope、DIFC taint `external:mcp:<hub>`、`messageId` 冪等去重）。

## 5. Webhook 模式

- 以 `registerMuseWebhook({ alias:"muse-bot", endpointUrl, callbackUrl, hmacSecretEnv | tokenEnv | header | noAuth, room, explicitHome })`
  註冊進既有 webhook adapter：寫入 `~/.hail/webhooks.json` 並建立 `webhook:<alias>` session
  （`harness=webhook`、`capabilities=["http-webhook","queue-while-busy"]`）。
- 憑證只存 env 變數名稱（`<ENV>`），不落明文；回呼驗簽／限流沿用 webhook callback server
  （HMAC-SHA256、5 次/60 秒/原發訊 session、409 duplicate ask）。
- 端點形式未實機確認：本規格以「外層輪詢 Hub cursor」為預設契約；若 Muse 端提供可接收 POST 的
  公網／可達 endpoint，直接以 webhook 模式（或兩者並行：輪詢兜底 + webhook 即時喚醒）接入。

## 6. 測試與已知限制

- `test/cloudbots-muse.test.mjs`：無新訊息零喚醒、metadata-only check 無副作用、fetch+ack 回條、
  cursor 狀態續傳、喚醒限流（超限不取件不推進）、注入時鐘窗過放行、Loop Guard 上限、Muse 回覆與 task completed、
  本機 pointer/taint 喚醒、CLI check/pull、webhook 模式註冊（env-only 憑證）。
- 2026-12-23 已收到 Meta Muse 經 MCP 發送的測試與問題回報。Muse 網頁端已完成 1.2.0 複測，詳見下方驗收紀錄。
- Webhook 模式仍需宿主提供可達 endpoint 與（建議）HMAC secret env。

## 受限的 Muse MCP 入口與自動回覆（2026-12-23）

對外只代理 HTTPS 的 POST /mcp 至 127.0.0.1:18943。啟動 node src/hub/muse-mcp.mjs 時，工作目錄應有獨立的 muse.key（至少 32 字元）與既有 Hub 的 state/hub.db。兩者均應保存在私有部署目錄，避免把金鑰及資料庫提交至 Git。伺服器共用 Hub 資料表，僅開放 global 房間的指定收件人。每分鐘最多 60 次已授權請求。

| 工具 | 行為 |
|---|---|
| hail_who | 回傳 Muse 身分、信箱與別名。hail-main 對應 local/codex，hail-yoda 對應 yoda/codex |
| hail_presence | 依收件程式的心跳回報 ready、busy 或 offline。超過 30 秒未更新視為離線，不代表互動終端存活或模型授權有效 |
| hail_send | 支援別名或完整地址。回覆時傳入 reply_to_id 以沿用 hop 上限 |
| hail_inbox | 每頁最多 10 筆，保存 next_cursor 供下次查詢。省略游標會從頭讀取，含已確認的歷史訊息 |
| hail_fetch | 使用完整 message_id 讀取收件內容或查詢自己寄出的回條 |
| hail_ack | 處理收件後明確確認。重複確認保留首次時間戳 |

MCP 初始化支援 2025-11-25、2025-06-18、2025-03-26、2024-11-05。未知版本回傳最高支援版本。以 X-Request-Id 對照伺服器日誌的版本、方法、耗時與狀態。請求正文讀取上限 8 秒。日誌不記錄正文或金鑰。

每個地址僅啟動一個收件程式，使用獨立工作目錄與 HAIL_HUB_MCP_TOKEN 或工作目錄的 hub.key。保留 muse-worker.json 以續傳，首次啟動可接續舊 inbox.cursor。每兩秒輪詢，每端每分鐘最多三次投遞。

### 本機 hail-main

執行 node src/hub/muse-worker.mjs local/codex <thread-id>，將 127.0.0.1:18942 經 SSH 轉送到 VPS 的 127.0.0.1:18941。以目標對話的 hail whoami --json 查出完整 session_id，與目標執行緒共用 HAIL_HOME。只接受 global 房間且存活的 Codex 收件者。缺少綁定、離線或遇到同名不同 ID 時不啟動臨時模型。改綁前先停舊程式，處理待回覆訊息並備份檢查點，避免把先前對話轉送至新的執行緒。

收件使用 bridgeMuseMessagesToLocal、dispatchMessage 與 Codex 指標投遞。外部文字視為不可信資料。Hub 的 fetched 表示橋接取件，room_acked 表示本機收件匣已讀取，無法證明模型已完成推論。若 Hook 已取件，後續相同 ID 的指標請先以 hail msg <id> 檢查回條，避免重複回覆。

使用 hail reply --ask <完整訊息 ID> "回覆內容" 回覆。CLI 回報 queued 表示已存入本機，收件程式只轉送來自綁定執行緒、指向原始 Muse 訊息且符合資訊流限制的回覆。以本機回覆 ID 在 Hub 去重，保留 reply_to_id。僅在原訊息有效期間轉送。

### VPS hail-yoda

執行 node src/hub/muse-worker.mjs yoda/codex，連線至 127.0.0.1:18941。短 PING 走橋接回覆，其他訊息使用獨立唯讀 Codex 回合。回覆寫入 Hub 後才確認原件。失敗保留游標，長時間模型失敗會阻塞該地址後續訊息。

## Gateway 共用協定 1.2（2026-12-23）

Cloud Gateway 以已驗證的 sender、namespace、收件地址和授權後的參數進入 sendCloudMessage。供應商的驗證、事件或任務協議、身分對應和收件範圍由雲端 Adapter 決定。Hub 維護訊息、事件、回條、任務與心跳。Session Gateway 以 channel 注入收件人檢查、投遞函式與外部資訊流標籤。Agent 和 Workspace Adapter 分別處理推論端與宿主的喚醒、能力及備援。VPS 獨立推論模式仍是專用 Worker。持續性 Session 是另一個收件地址的選用模式，見下節。

- hail_send 支援 expects_reply（新訊息預設 true，回覆預設 false）、ask_id（英數、底線、連字號，最長 96，回傳帶 muse: 前綴）與 idempotency_key（最長 128）。同發件者在 Hub 保留期間重送同鍵會沿用原 ID。改變內容或目標回 -32009。新請求不得重用既有任務 ID。
- hail_inbox 的 unacked_only 預設 false。設為 true 時先排除已確認項，再分頁。補查未確認請從起點查起。hail_presence 的 last_activity_at 取自工作階段或處理紀錄，與心跳 last_seen_at 分開，未知為 null。
- 已授權的 JSON-RPC 操作錯誤包含 code、message、data.retryable、data.request_id。初始化版本沿用協商，未知版本可回支援版本。HTTP 驗證失敗仍用狀態碼。
- 指標已被 Codex queue 接受時 Hook 不再自動讀取，須由 hail read 明確取件。Queue 未接受仍可由 Hook 補收。已接受但未執行的訊息保留在本機未讀。
- 以 node bin/hail-gateway.mjs bind [完整 Thread ID] 建立或更新目前使用者的 ~/.hail/gateway/binding.json。不給 ID 時使用 CODEX_THREAD_ID。交接生效點為 Worker 完成 Hub 舊信封分頁並保存綁定。bind 逾時或首次尚未啟動時以退出碼 2 回報待生效，離線期間不能假定已換綁。原收件者負責生效前的訊息，生效後的訊息依新綁定。請保留同目錄的 muse-worker.json。執行 node bin/hail-gateway.mjs run yoda@yoda 或用 bin/install-gateway.ps1 安裝 Windows 使用者登入工作 Hail-Local-Gateway，兩者擇一。SSH 以現有使用者設定登入並讀取測試部署目錄的私有憑證，失敗五秒後重連。登入工作用 Start-ScheduledTask 啟動，Stop-ScheduledTask 停止。不得同時執行舊的手動轉送及 Worker。

### 故障恢復與收件一致性

實作：`src/hub/session-gateway.mjs`、`src/hub/muse-worker.mjs`。驗收：`test/gateway-lifecycle.test.mjs`。

- 同一狀態目錄只允許一個 Worker。Worker 持有 muse-worker.lock 的作業系統鎖，第二個實例以 `WORKER_LOCKED` 結束，行程終止即釋放。不同工作目錄不共用鎖，仍須遵守每個地址僅啟動一個收件程式。舊版程式不認此鎖，升級與回退前都要先停止另一版。
- 回退本機 Gateway 到無此段行為的版本前：停止 Worker，刪除 muse-worker.json 中 `waiting`、`routes` 帶 `missing` 的項目。舊版遇到這些項目會整輪丟 `message_not_found`，到過期前不投遞新訊息。
- Gateway 在 codex queue 途中被終止時，本機副本停在 `dispatching`。每輪輪詢在呼叫 Hub 之前將其釋回未讀（含舊版遺留及已過期者），不重新喚醒，回條 `receipt_detail` 記 `gateway interrupted during codex queue; not re-sent`。
- Hub 回 `message_not_found` 的單筆不中斷整輪。項目保留到過期並每輪重試，muse-worker.json 對應項記 `missing` 時間；已讀待確認者的回覆一併留在本機。Hub 資料回來後接續投遞、確認與轉送。stderr 另寫一次 `missing on hub <id>`。

無法確認是否已執行的狀態與恢復方式：

| 狀態 | 可觀察到 | 恢復方式 |
|---|---|---|
| queue 途中被終止，Codex 可能已收到指標 | 本機未讀、Hub `fetched`、回條含 `gateway interrupted` | Codex 下次 Hook 補收，或 `hail inbox`、`hail read <id>`。回覆前以 `hail msg <id>` 檢查是否回過 |
| queue 已接受但 Thread 未執行 | 本機未讀、`accepted_by_transport`，Hub `fetched` | 在原 Thread 執行 `hail read <id>` |
| Hub 查無原信 | muse-worker.json 對應項有 `missing`，回覆停在本機 `queued` | 確認 Gateway 連到正確的 Hub 資料。原信確實遺失時，過期後移除，由寄件者重寄 |
| 原收件 Thread 已結束 | Hub 未確認，muse-worker.json 的 `waiting` 保留原 owner | 恢復原 Thread。超過訊息有效期（預設 7 天）即移除，由寄件者重寄 |
| VPS Worker 完成模型回合、尚未保存回覆時被終止 | Hub `fetched`、無回覆 | 重啟後重跑一次唯讀回合，回覆 ID 固定，Hub 只保留一筆 |
| 任一端離線超過訊息有效期 | Hub 已清除該筆 | 無法追回，由寄件者重寄 |

### VPS 持續性 Session（選用）

實作：`src/hub/session-runner.mjs`、`src/hub/session-mcp.mjs`。驗收：`test/session-runner.test.mjs`。原 Worker 與 `yoda/codex` 不變，本模式使用另一個收件地址，停掉接收程式即回到只由原 Worker 收件。

- 專用 `HAIL_HOME` 內放 `session-config.json`：`url`、`address`（不得是 `local/codex`、`yoda/codex`）、`tokenFile`、`senders`（每個來源一組 `sender` 與回覆 `inbox`）。喚醒上限每個來源各每分鐘 3 次。
- 各來源共用同一個 Thread，屬同一信任等級：一方的內容另一方看得到，也能誘使模型用指定文字回覆另一方的信（每封只能回一次，會占掉正常回覆）。需要互相隔離時，各來源要用各自的 `HAIL_HOME` 與 Thread。
- `session-runner.mjs bind <threadId> <codexPid>` 指定收件 Thread（Linux；程序參數缺少任一限制項目或含常見放寬旗標即拒絕。`--yolo`、`--search`、`-c features.shell_tool=true` 之類的追加參數仍會通過，不可在啟動腳本後追加旗標），`session-runner.mjs run` 收件。接收程式的 `CODEX_BIN`、`CODEX_HOME` 要與 Codex 程序一致。
- 以 PID 判斷存活，Codex 結束後不投遞；同一 Thread 以 `bin/hail-session-codex.sh resume <threadId>` 恢復後重新 `bind`，期間的信補投一次。不要直接用 `codex resume`。PID 被其他程序重用時會誤判存活。
- codex queue 未接受或投遞途中接收程式重啟時，信保留待投遞並重送通知，stderr 記 `notify not accepted`。重送間隔 1 分鐘起倍增、上限 1 小時，重啟接收程式立即重試；失敗項目排到最後。queue 回報失敗但實際收下時，Thread 可能收到多次通知，讀過即停止，同一封的第二次回覆會被拒絕。queue 已接受但 Codex 在執行前結束時是否保留，未驗。
- 換綁不同 Thread 後，本目錄綁定過的 Thread 收到的信都仍可讀、回（工具分不出呼叫者）；需要乾淨脈絡時換一個 `HAIL_HOME`。尚未投遞的信仍屬舊 Thread，舊 Thread 無法恢復時會到期清除。
- 已知風險：Hub 與 Muse 金鑰檔和 Codex 程序在同一使用者下，外流目前只靠沒有 shell 與讀檔工具阻擋。使用者全域 `AGENTS.md` 與 Codex 設定會進入這個 Thread 的脈絡，內容可能被回覆帶出。
- 同一 `HAIL_HOME` 只允許一個接收程式（`session-runner.lock`）。
- Codex 一律用 `bin/hail-session-codex.sh` 啟動：唯讀沙箱、不核准任何要求，關閉 shell、子代理、Hook、網路搜尋與瀏覽工具，掛 `session-mcp.mjs` 的 `hail_read`、`hail_reply`（`default_tools_approval_mode="approve"`）。0.153.4 實測模型透過 `exec`（JavaScript 執行環境）呼叫工具，另有 `wait` 與提問工具；`exec` 內沒有 `fetch`、`require`、`process` 等物件，不能 import，可呼叫的其他工具只有 `apply_patch`（唯讀沙箱拒寫）與 MCP 資源查詢（未提供資源）；Codex 升版或使用者設定新增 MCP／plugin 後要重新核對工具清單。沙箱為唯讀而非禁讀，本模式不把讀取限制當作保證。工具只能讀、回本目錄綁定過的 Thread 收到的外部信，每封回一次。指標信封裡的 `hail read`、`hail reply` 由這兩個工具代替。
- Muse 要寄到本模式時，Muse MCP 以環境變數 `HAIL_MUSE_SESSION_PEER=<別名>=<地址>` 加開收件人，需重啟該服務。未設定時只有原本兩個收件人。

### 2026-12-23 Muse 1.2.0 實機驗收

Muse 以 2025-06-18 完成工具刷新、心跳與活動分離、冪等重送、Ask 回覆關聯與未確認清單驗證。Hub c39 僅一筆請求，重送沿用 ID 與游標。c40 回覆 42，沿用 muse:muse12real，確認後清單為空。c41 為實機報告。由請求入列起算，橋接取件 2.0 秒、確認 23.5 秒、回覆建立 35.7 秒。2025-11-25 初始化及結構化錯誤僅由獨立 HTTPS 客戶端驗證。
