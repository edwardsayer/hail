# 盲審 cloudbots.muse-bot-bridge（產品 commit 5945461，相對 ba13e04）

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 5945461d67d321073e1a071d4ad309fb034f4dd5

## 範圍

- 受審產品差異：`git diff ba13e04..5945461`（5 檔）：`src/hub/muse-bridge.mjs`（+374）、`bin/hail.mjs`（`hail muse check|pull` 與 `--state-file/--cursor/--max-wakes/--window-ms/--no-ack`）、`dev/specs/cloudbots.muse.md`、`test/cloudbots-muse.test.mjs`、`dev/planning/STAGE-cloudbots.muse-bot-bridge.md`。
- 目前 HEAD：`560d70f`（`git status --porcelain` 乾淨）。`git diff 5945461..560d70f --name-only` 只有 docs／STAGE／review.md（`dev/origin-journey.md`、3 個 STAGE、`TRACK-cloudbots.md`、`hail.architecture.md`、3 份 R1 review）；**產品碼、測試、`dev/specs/cloudbots.muse.md` 無落差**，本審查內容與 HEAD 一致。
- 審查方式：唯讀 diff + 上下游原始碼追蹤（`src/hub/{protocol,store,events-client,task-bridge}.mjs`、`src/router.mjs`、`src/policy.mjs`、`src/store.mjs`、`src/adapters/webhook/*`、`src/remote/connect.mjs`）+ 獨立執行 `node --test test/cloudbots-muse.test.mjs`。
- 本次為獨立盲審：不採信 R1 自寫報告敘述，所有結論均自行從 commit 與原始碼驗證。
- 不在範圍：真實 Muse Bot 端點（無公網 endpoint／憑證）；全量 `node --test test/*.test.mjs`（須由主控執行）；`D:\GitDev\hail` master 未觸碰。

## Review（逐項）

### Correct（正確性）

| 項目 | 結論 | 證據 |
|---|---|---|
| `peekMuseInbox` 唯讀 | OK | `muse-bridge.mjs:68-102` 只打 `io.modelcontextprotocol/events/list`；Hub `protocol.mjs:182-190` → `listHubMessages`（`hub/store.mjs:326-365`）只 SELECT、不改 `relayed_at`／`fetched_at`／`room_ack_at`；items 為白名單欄位，不含 `text`（`hub/store.mjs:342-360`）。測試 `test:104-126`：空匣 `has_new=false`／`woke=false`／`wakeCalls=0`，有訊後 `peek.items[0]` 無 `text`（`test:123`）、`beforePull.delivery_status="queued_at_relay"`／`fetched_at=null`／`room_ack_at=null`。 |
| `pullMuseInbox` room_fetch + room_ack | OK | `muse-bridge.mjs:104-141` 逐則 `fetchMessage` → `ackMessage`；`test:147-152` 驗 `delivery_status="room_acked"` 且 `fetched_at`／`room_ack_at` 非空。 |
| cursor 狀態檔原子寫入與續傳 | OK | `writeMuseState`（`muse-bridge.mjs:50-62`）tmp `${file}.${pid}.${Date.now()}.tmp` + `fs.renameSync`；`createMuseBridge:157` 自狀態檔續傳；`test:160-172` 新實例 `cursor="c1"`、第二輪 `has_new=false`、`wakeCalls` 不增。狀態檔只含 `alias`／`cursor`／`updated_at`，無密鑰。 |
| `pollOnce` 無新訊息零喚醒 | OK | `muse-bridge.mjs:221-230`：`peek.has_new=false` 即 return，未消耗限流 slot、未呼叫 `onWake`。 |
| `reply` 走 `room_send`（Hub 推導） | OK | `muse-bridge.mjs:261-275` 帶 `reply_to_id`／`ask_id`，`hop_count`／`max_hops` 預設 `null` → Hub `insertHubMessage`（`hub/store.mjs:203-212`）以 `explicit ?? parent+1` 與 `parent.max_hops` 推導；`test:254-266` 驗 `hop_count=2`、`reply_to_id`／`ask_id` 落列、`task-ask-muse-1` 轉 `completed`。 |
| `bridgeMuseMessagesToLocal` 冪等與喚醒 | OK | `muse-bridge.mjs:298-303` 先 `getMessage` 去重（`dispatchMessage` `router.mjs:266-284` 再以 `messageId` 二次去重），`deliveryMode:"pointer"`；`test:268-284` 驗 `woke=true`、`envelope_mode="pointer"`、`ask_id="ask-muse-1"`、`hop_count=1`、`sensitivity_labels` 含 `external:mcp:hail-hub-muse`。 |
| `registerMuseWebhook` 與 adapter 整合 | OK | `muse-bridge.mjs:336-374` 走 `buildWebhookAuth`／`addWebhook`／`registerWebhookNode`，`openStore` + `finally{store.close()}`；`test:306-330` 驗 `session_id="webhook:muse-bot"`、`auth.secret_env="MUSE_WEBHOOK_SECRET"`、`readWebhooks(home)` 落盤、序列化輸出不含密鑰明文。 |

### Security（安全邊界）

| 項目 | 結論 | 證據 |
|---|---|---|
| 限流在取件/ack/推進 cursor 之前 | OK | `muse-bridge.mjs:231-247`：`consumeWebhookCallbackSlot` 在 `bridge.pull`（fetch/ack/`setCursor`）之前；其前僅唯讀 `bridge.check`。超限即 return，不 fetch、不 ack、不 `setCursor`。 |
| 超限是否真的不取件不推進 | OK | `test:191-209`：`limited.woke=false`／`rate_limited=true`／`retry_after_ms>0`／`wakeCalls` 不增／`resumed.cursor` 仍 `c3`；Hub 端 `m4` `fetched_at=null`、`room_ack_at=null`、`delivery_status="queued_at_relay"`。注入時鐘 `+120000ms` 後放行（`test:211-224`）。 |
| 滑動窗實作與 bucket 隔離 | OK | `store.mjs:816-881` 以 `hit_times_json` 做真滑動窗；bucket 由 `muse-bridge.mjs:232` 指定 `muse:${alias}`，與 webhook callback 的 `targetSession` key 不重疊。 |
| CLI pull 的 store 使用與錯誤處理 | OK | `bin/hail.mjs:651-670`：`openStore(values.home)` + `finally{store.close()}`；例外冒泡到 `main().catch`（`bin:1512-1521`）→ stderr + exit 1；`muse check` 不開 store、不寫狀態檔（`bin:648-655`）。 |
| webhook 憑證不外洩 | OK | 只收 env 變數名稱，經 `buildWebhookAuth`→`validateEnvName`（`config.mjs:98-120`）；`publicWebhookView`（`config.mjs:220-239`）僅回 `secret_env`／`token_env` 名稱。 |
| Pointer Envelope + `external:mcp:<hub>` DIFC taint | OK | `muse-bridge.mjs:305-324`：`taint_labels=['external:mcp:${hub}']`、`deliveryMode:"pointer"`、`allowIfcOverride:true`（與 `connect.mjs:79`、`task-bridge.mjs:81`、`callback-server.mjs:125` 同型）；`evaluateIfcFlow`（`policy.mjs:150-200`）把 taint 併入 `outboundLabels` 寫入本地訊息標籤。 |
| Loop Guard 不可繞／超限訊息寫本地 | OK | Hub `insertHubMessage:210-214` 套 `applyLoopGuard`；`bridgeMuseMessagesToLocal` 原樣帶 `hop_count`／`max_hops`（`muse-bridge.mjs:318-319`），本地 `dispatchMessage` 再經 `resolveHopGuard`（`router.mjs:54-72`）套一次 `applyLoopGuard`——即使 Hub 訊息 `hop_count>=max_hops` 且 `expects_reply=true`，本地仍強制降級。`test:227-252` 驗 capped 訊息回覆仍 `loop_guard_capped=true`、`expects_reply=false`、`hop_count=5`／`max_hops=4`。 |
| 殘餘（非阻斷） | 見 P2-3／P2-8／P2-9 | |

### Tests（測試充分性）

- 2 個 test case、90 個 assert（80 `assert.equal` + 10 `assert.ok`）；真實 `startHubServer({port:0})` + 真實 `openStore` + 真實 CLI 子行程（`execFileAsync = promisify(execFile)`，非同步，`test:72-83`），非 stub/mock。
- 覆蓋：零喚醒、metadata-only 無副作用、fetch+ack 回條、cursor 續傳、限流超限（不取件不 ack 不推進）與注入時鐘放行、Loop Guard 上限與 Muse 回覆 task completed、本地 pointer/taint 喚醒、CLI `check`/`pull`、webhook env-only 註冊。
- 獨立執行結果：`node --test test/cloudbots-muse.test.mjs` → `tests 2 / pass 2 / 未通過 0`（約 1.56s）。
- 缺口（P2，不阻斷合併）：`--no-ack`、缺 `--url` 或 Hub 不可達的錯誤路徑、狀態檔毀損重播、併發 `pull` 冪等、`registerMuseWebhook` 的 `tokenEnv`／`noAuth` 分支未覆蓋。

### Contract（與 spec／DoD 一致）

- `dev/specs/cloudbots.muse.md` §2 CLI 契約（`check`/`pull`、`--token-env`／`--cursor`／`--state-file`／`--max-wakes`／`--window-ms`／`--no-ack`／`--json`）與 `bin/hail.mjs:174-178`、`304-308`、`632-671` 對應成立。
- §3 限流參數（bucket `muse:<alias>`、`maxWakes=5`、`windowMs=60000`）與 `muse-bridge.mjs:28-29` 一致。
- §4 `hop_count`／`bridge.reply`／`bridgeMuseMessagesToLocal` 敘述與實作一致（唯一補充：`hopCount`／`maxHops` 覆寫，見 P2-3）。
- §5 webhook 模式（`~/.hail/webhooks.json` + `webhook:<alias>` session、env-only）與 `registerMuseWebhook` 一致。
- DoD（無新訊零喚醒、取件／回信／回條／`hop_count` 正確、無迴圈喚醒風險）由測試覆蓋；R1 自寫報告的量化陳述（全量 135/135、19 檔）與 repo 實況不符（見 P2-7）。

## Findings

無 P0／P1；以下 P2 為報告級筆記。

### P2-1 cursor 先落盤再喚醒（at-most-once 喚醒）
- 位置：`src/hub/muse-bridge.mjs:201-205`（`bridge.pull` 內 `setCursor` 立即落盤）、`:248-251`（`bridge.pull` 之後才 `await onWake`）；契約 `dev/specs/cloudbots.muse.md` §2「處理完成後 cursor 原子落盤」。
- 影響：`pull` 已 `room_ack` 且 cursor 落盤後才呼叫 `onWake`。若 `onWake` 拋錯（或 CLI 外層喚醒失敗——CLI 不傳 `onWake`，喚醒由外層腳本在 `hail muse pull` 回傳後執行），該批訊息不會再被 `events/list` 列出 → 喚醒永久遺失，且 Hub 端已 `room_acked`。
- 建議（最小）：(a) 讓 `bridge.pull` 支援 `persist:false`，在 `pollOnce` 中於 `onWake` 成功後才 `setCursor`；或 (b) 在 spec §2 明載「at-most-once 喚醒」語意，並建議外層先經 `bridgeMuseMessagesToLocal`（`messageId` 冪等）落本地再喚醒。補一條「`onWake` 拋錯時 cursor 不前進」測例。

### P2-2 狀態檔遺失／毀損 → 重播歷史並重複喚醒
- 位置：`readMuseState`（`muse-bridge.mjs:36-48`，讀不到即 `cursor=""`）＋ `peekMuseInbox`／`pullMuseInbox` 無 `delivery_status` 過濾 ＋ Hub `listHubMessages`（`hub/store.mjs:326-365` 無 status 條件）。
- 影響：狀態檔被刪／毀損或誤用 `--cursor` 時，`events/list` 會把已 `room_acked` 的歷史全部列出，再 fetch／ack／喚醒一次（本地寫入有 `messageId` 冪等，但外層喚醒端沒有）。
- 建議：`pullMuseInbox`／`peekMuseInbox` 略過 `delivery_status === "room_acked"` 的 item（或狀態檔加 `last_message_id` 高水位）；補一條「刪除狀態檔後不重播」測例。

### P2-3 `bridge.reply` 的 `hopCount`／`maxHops` 覆寫可繞過 parent 遞增
- 位置：`muse-bridge.mjs:261-275`；Hub `insertHubMessage`（`hub/store.mjs:203-212`）採 `explicitHop ?? parent+1`、`explicitMax ?? parent.max_hops`。
- 影響：呼叫端傳 `hopCount:1, maxHops:999` 可重設迴圈計數，覆蓋 parent 的 `hop_count`／`max_hops`。與原始 `room_send` 同權（非本 diff 新開的跨信任邊界），但包裝層提供了多餘旋鈕。
- 建議：spec §4 註明呼叫端須留 `null`，或 `reply` 忽略顯式 hop/max（只帶 parent 值）。

### P2-4 CLI 幫助文字錯位與 `--token-env` 說明缺口
- 位置：`bin/hail.mjs:116-119`：`muse` 插在 `webhook` 與其兩行續行（`add: --url <endpoint> --hmac-secret-env <ENV>`、`serve: loopback callback endpoint ...`）之間，使該兩行看起來屬於 `muse`；`--token-env` 說明（`bin:164`）只寫 webhook add，而 spec §2 列 `muse ... [--token-env ENV]`。
- 建議：把 `muse` 那行移到 webhook 的 `serve:` 續行之後，並把 `--token-env` 說明改為「With webhook add / muse check|pull」。

### P2-5 `--no-ack` 非 JSON 輸出敘述不符
- 位置：`bin/hail.mjs:665` 固定輸出 `message(s) fetched & acked`，即使帶 `--no-ack`。
- 建議：依 `values["no-ack"]` 切換措辭（例如 `fetched (not acked)`）。

### P2-6 `bridgeMuseMessagesToLocal` 無逐則錯誤隔離
- 位置：`muse-bridge.mjs:296-331`（for 迴圈直接 `await dispatchMessage`，無 try/catch）。
- 影響：Hub `room_send` 只擋 `text` 為 `null`／`undefined`（`protocol.mjs:125`），空字串可入庫；若批次含一則 `text=""` 訊息，`dispatchMessage` 於 `router.mjs:246` 拋錯 → 整批中斷，前段已入庫、後段在 Hub 端已 acked 且 cursor 已前進，不再補收。
- 建議：迴圈內 try/catch，逐則回 `{ok:false, error}`；補一條空 `text` 測例。

### P2-7 證據數字與 repo 實況不符（文件面）
- 位置：`dev/origin-journey.md` 新增段「19 支測試檔 135/135 通過」，R1 review 亦沿用「19 檔」；實測 `git ls-tree 5945461 test/` = **20** 檔（`ba13e04`=19，本 commit 新增 `cloudbots-muse.test.mjs` → 20）。
- 影響：僅證據數字不精確，不涉產品行為；135 這個測試總數本審查不代跑，須由主控以全量 `node --test test/*.test.mjs` 覆核。
- 建議：更正為 20 檔（或於下一輪同步時一併修正通過數）。

### P2-8 限流 bucket 與 webhook callback 共用列清理
- 位置：`src/store.mjs:826` `DELETE FROM webhook_callback_limits WHERE updated_at < ?`（`now - window`，不分 bucket）；muse-bridge 的 `windowMs` 為可調參數（預設與 `callback-server.mjs:37` 同為 60000）。
- 影響：僅在使用者以 `--window-ms` 設成大於 60000 且同 DB 有 webhook callback 流量時，`muse:<alias>` 命中列可能被其他 bucket 的清理提早刪除 → 滑動窗提早重置（放寬而非收緊）。
- 建議：日後把清理條件加上同 bucket 限制，或分表；現況預設值一致，列為殘餘即可。

### P2-9 限流只在呼叫端傳入 `store` 時生效
- 位置：`muse-bridge.mjs:231` `if (store?.db)`。
- 影響：模組呼叫端省略 `store` 時 `pollOnce` 完全不限流（CLI 與測試皆有傳，spec §3 已寫「store 提供時」）。提醒未來整合者務必傳 `store`。

## 風險與殘餘

1. **無真實 Muse Bot 端點**：以真實 `startHubServer`（模擬 Hub）+ 真實 CLI 子行程做閉環驗證，未對真實 Muse endpoint／公網 webhook 回呼實測；端點形式未實機確認（spec §5 已記錄）。
2. **at-most-once 喚醒**（P2-1）：ack／cursor 先於喚醒，喚醒端失敗不會重播。
3. **狀態檔毀損會重播歷史**（P2-2）。
4. **全量測試未由本審查執行**：`node --test test/*.test.mjs`（20 檔）須由主控覆核；R1 自述 135/135 與「19 檔」檔數不符實況。
5. **已知取捨**：共用 `webhook_callback_limits` 的窗口清理（P2-8）、`hopCount`／`maxHops` 覆寫（P2-3）、限流需顯式傳 `store`（P2-9）。

## 建議動作

- 合併判定：OK（`PASS-with-risk`）。無 P0／P1，P2 均為局部小修或殘餘標註，不需為此重開 stage。
- 主控待辦：執行全量 `node --test test/*.test.mjs`（20 檔）覆核，並在 STAGE 證據把「19 檔」更正為「20 檔」與實際通過數。
- 若順手收斂，可一次處理 P2-1／P2-2／P2-4／P2-6（皆為 `muse-bridge.mjs`／`bin/hail.mjs` 的局部調整；P2-2 需補一測例）。
