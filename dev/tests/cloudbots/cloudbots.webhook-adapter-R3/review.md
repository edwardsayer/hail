# 盲審 cloudbots.webhook-adapter（commit 8a4e262）

- gate-verdict: PASS
- gate-reviewed-rev: 8a4e262

## 範圍

以受審 revision `8a4e26285a1f44e6e8531d25e2b785c591239579`（`feat/cloudbots`，worktree `D:\GitDev\hail-wt-cloudbots`）為準，唯讀審查。核對項：TRACK-cloudbots §限制（`dev/planning/TRACK-cloudbots.md:33-35`）、Stage DoD（`dev/planning/STAGE-cloudbots.webhook-adapter.md` §4）、proposal §5.3（`dev/specs/proposals/cloud-relay-and-mcp-federation-proposal.md:175-184`）、architecture 設計決策 #8 與 Wave 4 實作現況段（`dev/specs/hail.architecture.md:307`）。

實際檢查的 diff：

- 完整功能差異 `c4e1f5d..8a4e262`：15 files, +2216/-16（統計核對，含 `9466439` R1 產品差異）。
- 最新增量 `7d40e37..8a4e262`：8 files, +221/-18，逐行閱讀 `src/store.mjs`、`src/adapters/webhook/callback-server.mjs`、`test/webhook-adapter.test.mjs` 與文件列。
- 為判斷修正正確性，亦讀取 HEAD 上的相鄰接縫：`src/router.mjs`（`resolveHopGuard` / `dispatchMessage` / `markMessageReplied` 呼叫點）、`src/store.mjs`（`migrateSchema`、`getMessage`、`markMessageReplied`）、`src/adapters/webhook/signature.mjs`、`src/adapters/harness/webhook.mjs`、`bin/hail.mjs`（`webhook serve`）。

Git 事實自行驗證：`git rev-parse HEAD` = `8a4e262...`（與受審 rev 一致）；`git merge-base --is-ancestor b7a15cc HEAD` 為假、`7d40e37` 為真（符合任務描述：本分支未含 master merge commit `b7a15cc`）。`git status --porcelain` 為 ` M dev/planning/STAGE-cloudbots.webhook-adapter.md` 與 `?? dev/tests/`，屬未提交的工作樹變更，**不在**受審 rev 內；本報告僅以已提交內容為評價對象（該未提交 Stage 檔自述 R3 已 82/82 通過，屬作者主張，非本次獨立驗證）。

獨立驗證：`HAIL_HOME=<temp> node --test test/webhook-adapter.test.mjs` → PASS 8/8（Node v24.15.0）；測試本身只用 `fs.mkdtempSync(os.tmpdir())` 與 CLI `--home <temp>`，不觸碰真實 `~/.hail`。全量 `node --test test/*.test.mjs` 未由審查者執行，**須由 supervisor 跑**。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | `consumeWebhookCallbackSlot()` 以 `BEGIN IMMEDIATE` 在同一交易內 SELECT→判斷→UPDATE/INSERT，key 為 `parent.from_session`，預設 5 次／60 秒（`src/store.mjs:662-701`、`src/adapters/webhook/callback-server.mjs:36-37, 82-93`）。超限分支只 `COMMIT` 不延長視窗（`store.mjs:676-680`），`retryAfterMs = window - elapsed`（677），不會愈拒絕愈鎖死。 | `src/store.mjs:662-701`；`src/adapters/webhook/callback-server.mjs:80-93` |
| Correct | 429／409 映射與 `Retry-After`：`ERROR_STATUS` 新增 `ask_not_replyable: 409`、`ask_already_replied: 409`、`wake_rate_limited: 429`（`callback-server.mjs:178-180`）；catch 在 `writeHead` 前 `setHeader("retry-after", ceil(ms/1000))`，Node 會合併，body 另含 `details.retry_after_ms`（291-298）。 | `callback-server.mjs:178-180, 291-298` |
| Correct | 交易邊界：`BEGIN IMMEDIATE` 在 try 之外（`store.mjs:671`），僅在交易已開啟後才可能進 catch 執行 `ROLLBACK`（697-700）；與 `migrateSchema`（`store.mjs:69-70`）等既有模式一致。slot 判斷與寫入之間無 `await`，同一行程內不會交錯。 | `src/store.mjs:671-700` |
| Correct | 驗證順序：HMAC 驗簽＋時間戳窗（`callback-server.mjs:258-269`）→ JSON → alias/secret → `ask_id` 對帳 → `expects_reply`（74）／`replied_at`（76-78）→ 才消耗 slot（82）。未驗簽、格式錯誤或重播請求**不**燒 slot；測試以 maxWakes=2 的順序（duplicate 409 之後 `byPath` 仍 200）實證。 | `callback-server.mjs:73-93`；`test/webhook-adapter.test.mjs:803-828` |
| Correct | 重播機制真有效：`dispatchMessage()` → `resolveHopGuard()` 會 `markMessageReplied()`（`src/router.mjs:43-52`），使 parent `replied_at` 落盤，因此第二次 callback 進 76-78 回 409。測試在成功回覆後送同一 `ask_id`，得到 409 且 `fake.wakes.length` 不變。 | `src/router.mjs:43-52`；`test/webhook-adapter.test.mjs:803-811` |
| Correct | 持久性：`webhook_callback_limits` 建表（`store.mjs:142-147`）位於 `migrateSchema()` 無條件執行的 `BEGIN IMMEDIATE` 區塊內（`store.mjs:69-72`），非 schema version gate，故既有 DB 重開即補表。測試 close→`openStore(home)`→重起 server 後仍 429。 | `src/store.mjs:69-72, 142-147`；`test/webhook-adapter.test.mjs:830-861` |
| Security | 限流計數鍵取自本機已落盤 parent 訊息的 `from_session`，非外部 payload 可指定；`consumeWebhookCallbackSlot` 對空 target 回 `allowed:false`（fail-closed，`store.mjs:667`）。429／409 訊息沿用 `redactWebhookText` 遮罩。未簽章洪水無法消耗他人 slot。 | `store.mjs:667`；`callback-server.mjs:82-86, 290` |
| Security | 未新增 secret 落盤或外洩路徑；`details` 僅帶 `retry_after_ms`。`hail webhook serve` 仍僅綁 loopback 預設 127.0.0.1（`bin/hail.mjs` serve 分支）。 | `callback-server.mjs:294-299`；`bin/hail.mjs` `createdWebhookCallbackServer` 呼叫處 |
| Tests | 8/8 PASS（隔離 temp home）。新增斷言涵蓋：duplicate ask → 409、SQLite reopen 後仍 429、`Retry-After` = `ceil(retry_after_ms/1000)`、`details.retry_after_ms > 0`、超限時不新增 wake/message（`replied_at` 仍為 null）、`Promise.all` 並行兩筆只 1 筆 200、1 筆 429。 | `test/webhook-adapter.test.mjs:803-905`；本次執行結果 |
| Contract | TRACK 限制（`TRACK-cloudbots.md:34`「強制執行 hop_count/max_hops 與喚醒速率上限」）在入站 callback 方向已落實：hop/max_hops 沿用既有，喚醒速率上限由新 cap 提供。proposal §5.3 出站 adapter／HMAC callback 契約未回歸（PoC-1 測試仍綠）。 | `TRACK-cloudbots.md:34`；`proposal.md:175-184`；`test/webhook-adapter.test.mjs:516-640` |
| Contract | 決策 #8 相容：仍是「可嵌入的 handler／loopback 載體」，`maxWakes`／`wakeWindowMs` 由 `createWebhookCallbackHandler`（200-201）與 `startWebhookCallbackServer`（318-319）注入，Gateway 可覆寫；未引入常駐 Daemon。 | `callback-server.mjs:197-201, 278-286, 313-323` |
| Contract | 文件同步：`dev/adapters-status.md`（§1.4 wake-rate cap 列、§4 缺口 #8、§7 測試涵蓋）、`dev/specs/hail.architecture.md:307`、`dev/origin-journey.md`、`src/skill.mjs`、`skills/hail/SKILL.md` 敘述（5 次／60 秒／原發訊 session、429 + `Retry-After`、duplicate 409、仍無 nonce cache）與實作一致。 | `7d40e37..8a4e262` 文件 diff |

## Findings

### P1-1（沿用 R2，已修）

原 finding（R2 報告）：`dev/planning/TRACK-cloudbots.md:34` 要求雙向 Bot 強制執行喚醒速率上限，但 `b7a15cc` 的 `ingestWebhookCallback()` 驗證後直接 `dispatchMessage()`，無任何計數或持久化限流，重送已簽章 callback 可再次喚醒本機 Agent。

- 位置：`src/store.mjs:662-701`、`src/adapters/webhook/callback-server.mjs:73-93, 178-180, 291-293`。
- 已修證據：per-target-session（`parent.from_session`）SQLite `BEGIN IMMEDIATE` 原子計數，預設 5 次／60 秒；超額 429 + `Retry-After` + `details.retry_after_ms`；同一 `ask_id` 重播與不可回覆 ask 以 409 拒絕（`ask_already_replied`／`ask_not_replyable`）；跨 store reopen 持久與並行請求不超額均有自動化測試（`test/webhook-adapter.test.mjs:830-905`）。審查者於隔離 temp home 執行 `node --test test/webhook-adapter.test.mjs` → 8/8 PASS。
- 狀態：關閉（原缺口已補）；殘餘見下方 P2-1～P2-4。

### 新增 finding

#### P2-1 — duplicate-ask 防護在跨 process 情境下是 check-then-act，非與 dispatch 同一交易

- 位置：`src/adapters/webhook/callback-server.mjs:76-78`（讀 `parent.replied_at`）vs `src/router.mjs:51`（`markMessageReplied`）與 `src/router.mjs:455`（本機路徑 `BEGIN IMMEDIATE` 插入）。
- 證據：`replied_at` 的讀取在 callback 端獨立進行；`markMessageReplied()` 在 `resolveHopGuard()` 內、且在本機路徑的插入交易**之前**執行（autocommit 單一 UPDATE）。同一 Node 行程內安全（`ingestWebhookCallback` 從讀 `replied_at` 到 `resolveHopGuard` 執行標記之間沒有 `await`，第一個 `await` 在 `deliverStoredMessage`），但本模組被明確定義為「可嵌入 Local Gateway 的模組」（`architecture.md` 決策 #8），若 Gateway 與 `hail webhook serve` 兩個 process 共用同一 `~/.hail` 且同一 ask 的重送幾乎同時到達，兩邊都可能通過 76 行的檢查而各寫一筆回覆。文件敘述（`dev/adapters-status.md` §1.4「同一 `ask_id` 只接受一次 callback」）在跨 process 下略強於實作保證；不過兩筆仍會各自扣 wake-rate slot，超額上限不失效。
- 最小修正：把 replay 檢查與回覆寫入放到同一個 SQLite 交易（例如先 `UPDATE messages SET replied_at = ? WHERE message_id = ? AND replied_at IS NULL` 取得 `changes === 1` 才繼續），或在 callback 端用單一語句 claim。

#### P2-2 — 限流窗為固定窗，邊界可出現約 2 倍突發

- 位置：`src/store.mjs:675-696`（`window_started_at` 固定視窗，無滑動/令牌桶）。
- 證據：視窗到期後 `INSERT ... ON CONFLICT DO UPDATE SET hit_count = 1` 會直接把計數歸零重開新窗，故 t≈59.9s 用滿 5 次、t≈60.1s 再用滿 5 次，10 秒內可達 10 次喚醒。文件僅寫「5 次／60 秒」，嚴格讀法與實作有落差。
- 最小修正：接受為 tradeoff 並在文件明確標為固定窗；或改為記錄命中時間戳做滑動窗（本 stage 可不做）。

#### P2-3 — slot 於 dispatch 成功前消耗（fail-closed 過度計數）＋ 限流 row 不回收

- 位置：`callback-server.mjs:82-93` 先消耗 slot，之後才 `await dispatchMessage()`（109 行起）；`store.mjs:688-694` 只 insert/update，無清除。
- 證據：若 `dispatchMessage()` 回 `ok:false`（delivery failed）或拋出，slot 已計入該 60 秒視窗（保守方向，不會超額，但 5 次額度會被失敗嘗試吃掉）；`webhook_callback_limits` 每個 target_session 永久保留一列（上限受本機曾發訊 session 數限制，量級很小）。另外 `if (!targetSession)` 回 `allowed:false`（`store.mjs:667`）會落在 `wake_rate_limited` 而非獨立錯誤碼，語意上略混淆，但方向安全。
- 最小修正：可選；建議至少在 `store.mjs:667` 用不同 reason／code，或在文件中註明「失敗嘗試亦計入」。

#### P2-4 — 限流參數未從 CLI／節點設定暴露，且測試未覆蓋視窗重置

- 位置：`bin/hail.mjs` `webhook serve` 分支（只傳 `home`／`host`／`port`）；`src/adapters/webhook/callback-server.mjs:36-37`（常數）。
- 證據：`--max-wakes`／`--wake-window-ms` 未出現在 CLI help（`bin/hail.mjs:90-125`），`webhooks.json` 亦無對應欄位；實務上只能改程式或用模組 API。測試面：`now()`／`wakeWindowMs` 注入點存在（`callback-server.mjs:199-201`）但測試未使用，沒有「視窗到期後重新放行」的案例；且 `test/webhook-adapter.test.mjs:813-861` 的 429 斷言依賴 wall-clock 60 秒窗（同一次測試內步驟僅數十毫秒，實際上穩定，但在極慢機器上理論上可 flake）。
- 最小修正：補一個用注入 `now` 的視窗重置測試即可（CLI 旗標非本 stage 必要）。

## 風險與殘餘

- 全量 `node --test test/*.test.mjs`（Stage DoD 要求 82/82）未由審查者執行，**須由 supervisor 跑**；本次僅獨立執行 `test/webhook-adapter.test.mjs`（8/8 PASS，temp home 隔離）。
- 殘餘風險 1（P2-1）：跨 process（Local Gateway ＋ `hail webhook serve` 共用 DB）下 duplicate-ask 檢查非原子，理論上可產生兩筆回覆；單行程預設部署安全。
- 殘餘風險 2（P2-2）：固定窗可於邊界產生約 2× 突發（10 次／約 60 秒），Loop Guard（`max_hops`）仍是最終封頂。
- 殘餘風險 3：無簽章 nonce cache，同一**未回覆** ask 的 callback 在 5 分鐘時間戳窗內仍可重送，但受 wake cap 限制；`dev/adapters-status.md` 缺口 #8 已如實載明。
- 殘餘風險 4：錯誤回應現在會回寫 `error.details`（`callback-server.mjs:298`）；目前 callback 路徑可達的錯誤中只有 `wake_rate_limited` 帶 details（`getMessage` 為精確查詢，不會拋 `ambiguous_id`），但未來若新增帶內部 id 的 `HailError` 會外洩給外部 Bot。
- 殘餘風險 5：真實外部雲端 Bot 仍未實機驗證（`dev/adapters-status.md` 缺口 #8），`hail webhook serve` 無常駐 Supervisor。
- 工作樹狀態備註：`dev/planning/STAGE-cloudbots.webhook-adapter.md` 有未提交修改、`dev/tests/` 為未追蹤（本 worktree 無 `.gitignore`）；兩者皆不在受審 rev 內，不影響本判定。
- Merge verdict：OK（P1-1 已修且有測試；新增僅 P2 報告型建議）→ `- gate-verdict: PASS`、`- gate-reviewed-rev: 8a4e262`。
