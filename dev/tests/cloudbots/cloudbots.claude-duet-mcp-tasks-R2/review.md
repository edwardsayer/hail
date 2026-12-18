- gate-verdict: FAIL
- gate-reviewed-rev: ba13e047d9d024685573e4af3246175b3affc1c0

## 範圍

- 審查產品 commit `ba13e047d9d024685573e4af3246175b3affc1c0`，相對前一產品 commit `72563acaa59ed4f5f07aee8539597ba4c27263ab`。
- 確認目前 HEAD 為 `560d70f71bc376a339388d79c2834d9f23dbbe37`，工作樹乾淨。後續 `5945461`、`560d70f` 沒有改動本次相關產品碼、測試或 spec。
- 檢視 tasks/wait 協定實作、tasks client、task bridge、MCP watch 傳輸層、Duet spec 及測試。
- 執行 `node --test test/cloudbots-duet.test.mjs`：2 項通過，0 項失敗。
- 真實 Claude Duet 服務端未連線；以 mock `mcp2cli watch --task` 閉環代替，屬已知環境限制。

## Review（逐項）

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | `tasks/wait` 先檢查 task 是否存在，再對 terminal 狀態立即返回；timeout 夾在 0–60000ms，deadline 以開始時間加 timeout 計算，逾時不改 task 狀態。 | `src/hub/protocol.mjs:250-267` |
| Correct | `tasks/update` 驗證狀態白名單；不存在的 task 以 `-32004` 回報。 | `src/hub/protocol.mjs:232-244` |
| Correct | client 提供 get/list/update/complete/fail/cancel/timeout/wait/reply/claimNext/runLoop；reply 會帶 `ask_id`、`reply_to_id`；runLoop 的正常完成路徑會 ack。測試覆蓋長等待、逾時、正常續接、room_ack、回覆自動完成、重複完成通知去重。 | `src/hub/tasks-client.mjs:91-226`；`test/cloudbots-duet.test.mjs:75-235` |
| Correct | `watchTaskViaMcp2cli` 以 `watch --task <task_id> --limit 1` 呼叫，會從 NDJSON event 解析 task；bridge 只對 `completed` 喚醒，使用 Pointer Envelope，並以 message ID 去重。 | `src/adapters/transport/mcp.mjs:253-285`；`src/hub/task-bridge.mjs:30-88` |
| Security | bridge 將 `external:mcp:<hub>` taint 放入 sender 身分；router 的 IFC outbound labels 會保留 taint，收件者讀取後會被 taint，未 override 的後續外流會被拒。bridge 的 `allowIfcOverride: true` 允許 tainted 外部結果先送入本機，訊息本身仍帶 taint。 | `src/hub/task-bridge.mjs:58-82`；`src/policy.mjs:150-169`；`src/router.mjs:631-632, 935-941`；測試 `test/cloudbots-duet.test.mjs:275-337` |
| Security | Loop Guard 有可由遠端 task result 控制 hop 值的缺口：bridge 將 result 的 hop_count 作為 explicitHopCount 傳入，而 router 在 parent 存在時仍優先採用 explicit 值，沒有以 parent hop 作下限。外部 task result 可將原有較高 hop 降低。 | `src/hub/task-bridge.mjs:68-79`；`src/router.mjs:54-65` |
| Tests | 指定測試通過，但沒有覆蓋 defer 後的重複消費、多 consumer 同時認領、terminal task 被重新打開，或 bridge hop_count 被外部結果降低。現有 loop guard 測試只驗證 hop_count 已達 max_hops 的情況。 | `test/cloudbots-duet.test.mjs:151-235, 275-337` |
| Contract | spec 將 task 描述為 pending → in_progress → terminal，並稱 terminal task 不會再被認領；目前 update 接受任意合法狀態轉換。spec 也稱 bridge 不會繞過 Loop Guard，但 bridge 允許外部結果提供比 parent 更低的 hop_count。 | `dev/specs/cloudbots.duet.md:17, 41-42, 56-68`；`src/hub/store.mjs:476-487` |

## Findings

1. **P1-1 — `runLoop` defer 會在同一次 loop 重新消費同一 task。**  
   位置：`src/hub/tasks-client.mjs:164-169, 211-214`。`defer` 分支將 task 留在 `in_progress`；下一輪 `claimNext()` 預設會取 `in_progress`，因此同一 task 會立刻再次交給 `onTask`。`maxIterations` 有限時也可能在同一次呼叫中重複執行 callback；無限模式可能不停重試同一 task。  
   建議修法：本次 runLoop 對已 defer 的 task 暫時排除，或令 defer 有明確的退回/延後策略，避免立刻重新認領。

2. **P1-2 — `claimNext` 不是原子認領，多個 runner 可同時消費同一 task。**  
   位置：`src/hub/tasks-client.mjs:164-169, 192-207`；`src/hub/protocol.mjs:232-244`；`src/hub/store.mjs:476-487`。認領流程是分開的 list、fetch、update 請求；status update 不檢查舊狀態。兩個 runner 可同時讀到 pending，再各自設為 in_progress 並執行 callback，導致重複消費。程式註解所稱的「避免重複消費」因此不成立於並行 runner。  
   建議修法：提供原子 claim 操作（例如僅在 pending 時條件更新並回報是否成功），讓 runner 只有 claim 成功者處理 task。

3. **P1-3 — `tasks/update` 可把 terminal task 改回 pending/in_progress。**  
   位置：`src/hub/protocol.mjs:232-244`；`src/hub/store.mjs:476-487`。實作只驗證 status 是否在白名單，並無合法轉換或 terminal 封存限制；completed task 可被改回 pending，之後重新進入 `list({status:"pending"})` 並再次被消費，違反 spec 所述 terminal task 不會再認領。  
   建議修法：在 Hub 層強制允許的狀態轉移；terminal task 僅接受規格允許的冪等更新，不得重新開啟。

4. **P1-4 — bridge 接受 task result 提供的 hop_count，可降低 Loop Guard 計數。**  
   位置：`src/hub/task-bridge.mjs:68-79`；`src/router.mjs:54-65`。task result 來自外部；bridge 將其 `hop_count` 當 explicit hop 傳給 router。若原始本機 parent 的 hop_count 較高，router 仍採用 explicit 值而非 parent hop 加一。外部結果可因此重置 hop 計數，讓後續轉送有機會低於原路徑的 max_hops。現有測試只驗證外部值已達 max_hops，未測較低值。  
   建議修法：以本機 parent 記錄計算/限制有效 hop_count，至少不得低於 parent hop_count 加一；不採信外部提供的較小值。

## 風險與殘餘

- 未連接真實 Claude Duet 服務端；目前以 mock `mcp2cli watch --task` shim 驗證模擬閉環。指定測試全數通過，但不能證明外部 Duet 實際輸出與部署 CLI 契約完全一致。
- `reply()` 的 `task.from_name` fallback 與 Hub task 欄位不一致：Hub task 提供 `to_name`，不提供 `from_name`。呼叫者須明確提供 `to`，否則 helper 會拋錯。見 `src/hub/tasks-client.mjs:145-160`、`src/hub/store.mjs:445-457`。

## 建議動作

修正並回歸驗證 P1-1 至 P1-4，再重新審查。完成前不建議合併。
