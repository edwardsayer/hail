- gate-verdict: PASS-with-risk
- gate-reviewed-rev: b300c9b2c07de314486a08f9b495b8f229e6ebc7

## 範圍

- Focused 複審 commit `b300c9b2c07de314486a08f9b495b8f229e6ebc7` 對 R3 的 P1-1（晚到回覆改寫 terminal task）及 P2-1（claim 前綴 LIKE 萬用字元）修正。
- 指定 commit 後的目前 HEAD 為 `4f5a7f1b5072dbec1b35559e64c9f6dfc229702f`；後續 commit 只新增 R3 報告文件，沒有改動本次相關產品碼、測試或 spec。
- 工作樹相對 reviewer 啟動時沒有變更。
- 已對 `src/hub/store.mjs`、`src/hub/protocol.mjs`、`src/hub/tasks-client.mjs`、`src/hub/task-bridge.mjs` 執行 `node --check`，全部通過。
- 主控提供的測試結果：`node --test test/cloudbots-duet.test.mjs test/cloud-relay-hub.test.mjs` 6/6 PASS；`node --test test/*.test.mjs` 135/135 PASS（20 檔）。reviewer 未獨立執行，原因是本 reviewer 環境限制 bash 僅供唯讀檢查及 `node --check`。

## Review（逐項）

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | `completeHubTaskForReply` 僅對 `pending`/`in_progress` task 寫入 `completed`；`completed`、`failed`、`canceled`、`timeout` 都直接回傳既有 task，因此晚到回覆不會改寫狀態或結果。 | `src/hub/store.mjs:558-569` |
| Correct | 新增 `likePrefixPattern()` 將 `!`、`%`、`_` 分別跳脫；claim、poll、list 的 target 前綴查詢均使用 `LIKE ? ESCAPE '!'`。 | `src/hub/store.mjs:36-39, 299-303, 330-338, 529-537` |
| Security | SQL LIKE 前綴查詢不再把 caller 的 `%`、`_` 當萬用字元；helper 亦跳脫 escape 字元 `!`。 | `src/hub/store.mjs:36-39, 299-303, 330-338, 529-537` |
| Tests | 新增測試確認 `to:"%"` 不會認領 `duet-bot` task；晚到 room_send 回覆不會改寫 timeout 的 `result.reason` 或 failed 的 `result.error`。 | `test/cloudbots-duet.test.mjs:128-130, 177-210` |
| Contract | spec 已記錄自動完成僅適用於 `pending`/`in_progress`、terminal 狀態與結果不變，且 claim 使用字面前綴並跳脫 LIKE 字元。 | `dev/specs/cloudbots.duet.md:22-24` |

## Findings

無。

## 風險與殘餘

- 主控回報指定測試與全量測試皆通過；reviewer 未獨立執行，測試結果以主控提供內容為依據。
- 真實 Claude Duet 服務端仍未連線驗證；本 Stage 以模擬閉環測試替代。

## 建議動作

R3 的兩項 finding 已關閉；reviewer 檢查未發現新的 P0/P1。依主控提供的測試結果，可通過本輪複審。
