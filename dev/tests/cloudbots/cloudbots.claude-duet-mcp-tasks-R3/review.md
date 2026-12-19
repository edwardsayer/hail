- gate-verdict: FAIL
- gate-reviewed-rev: e9e424d5755346b954a05c3803fc5c46f085de39

## 範圍

- Focused 複審 commit `e9e424d5755346b954a05c3803fc5c46f085de39` 對 R2 P1-1 至 P1-4 的修正與相關迴歸。
- 該 commit 的父版本為 `9d49d46` 之前的產品狀態；目前 HEAD 為 `9d49d46a4c20701b3154468f378c30e0012c2415`，其後續變更只有 docs commit，沒有改動本次 Duet 相關產品碼、測試或 spec。
- 工作樹相對 reviewer 啟動時沒有變更。
- 已對 `src/hub/store.mjs`、`src/hub/protocol.mjs`、`src/hub/tasks-client.mjs`、`src/hub/task-bridge.mjs` 執行 `node --check`，全部通過。
- `node --test test/cloudbots-duet.test.mjs` 與 `node --test test/cloud-relay-hub.test.mjs` 未由 reviewer 執行：此 reviewer 環境的 bash 僅允許唯讀檢查及 `node --check`。兩項測試須由主控執行。主控提供的全量測試結果未獨立驗證。

## Review（逐項）

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | R2 P1-1 defer 重複消費已修正：runLoop 透過 claim 將 task 設為 in_progress；defer 保留該狀態；後續 claim 只找 pending，因此不會在同一 loop 或其他 runner 重新認領。 | `src/hub/tasks-client.mjs:168-218`；`src/hub/store.mjs:497-542`；測試 `test/cloudbots-duet.test.mjs:203-224` |
| Correct | R2 P1-2 多 runner 認領已採交易加條件式 UPDATE；指定 task 及領取下一筆都只認領 pending。 | `src/hub/store.mjs:504-542`；protocol `src/hub/protocol.mjs:274-280`；測試 `test/cloudbots-duet.test.mjs:128-137` |
| Correct | R2 P1-3 `tasks/update` 會檢查合法狀態轉換，terminal task 經該 API 無法重新開啟；Hub RPC 回 `invalid_status_transition`。 | `src/hub/protocol.mjs:250-272`；測試 `test/cloudbots-duet.test.mjs:161-171` |
| Correct | R2 P1-4 bridge 會解析本機 parent，並以 `parent.hop_count + 1` 作為外部 hop 值下限。 | `src/hub/task-bridge.mjs:69-90`；測試 `test/cloudbots-duet.test.mjs:380-422` |
| Security | bridge 仍使用 Pointer Envelope，並將 `external:mcp:<hub>` taint 交給 router；hop floor 已阻止外部 task result 降低本機 parent hop。 | `src/hub/task-bridge.mjs:58-95`；`test/cloudbots-duet.test.mjs:275-338, 380-422` |
| Tests | 新增測試涵蓋 sequential 第二 runner claim 失敗、指定 task claim 失敗、terminal 更新被拒、defer 不重吃及 hop floor。claim 的 transaction/條件式 UPDATE 支援原子性；測試本身不是並行競爭測試。另未覆蓋 `room_send` 晚到回覆改變 terminal task 狀態。 | `test/cloudbots-duet.test.mjs:128-171, 203-224, 380-422` |
| Contract | spec 宣稱 terminal 只允許同狀態更新、不得重開；但 `completeHubTaskForReply` 對 `failed`、`timeout` 沒有保護，仍會寫入 `completed`，繞過新加的 `tasks/update` 轉換驗證。 | `dev/specs/cloudbots.duet.md:19-23`；`src/hub/store.mjs:553-563` |

## Findings

1. **P1-1 — `room_send` 晚到回覆仍可把 `failed` 或 `timeout` task 轉為 `completed`。**  
   位置：`src/hub/store.mjs:553-563`；此函式由 Hub 訊息插入/回覆路徑呼叫。  
   影響：R3 新增的 `tasks/update` terminal 轉換保護只涵蓋該 RPC。對應 ask 已標為 `failed` 或 `timeout` 後，帶 `reply_to_id`／`ask_id` 的晚到回覆仍會被 `completeHubTaskForReply` 改成 `completed`。這違反 spec 的 terminal 不可轉換契約，也會令不同 observer 看到不一致狀態。  
   建議修法：讓自動回覆完成只接受 `pending` 或 `in_progress` 狀態；對所有 terminal 狀態保留原 task 與結果。新增測試：task 先標 `timeout`/`failed`，再送達對應回覆，確認狀態與結果不變。

2. **P2-1 — `tasks/claim` 的 `to` 前綴未跳脫 SQL `LIKE` 萬用字元。**  
   位置：`src/hub/store.mjs:526-529`。  
   影響：`to` 若含 `_` 或 `%`，會被當成 SQL `LIKE` pattern，而非字面名稱。例如 claim prefix `agent_` 可能匹配 `agentA/...`，令該 runner 認領其他 target 的 task。  
   建議修法：對 `to` 中的 `\`、`%`、`_` 進行 LIKE 跳脫，並使用 `ESCAPE` 子句；或改用與 `matchesTaskTarget` 一致的字面前綴比對。

## 風險與殘餘

- 真實 Claude Duet 服務端未連線驗證；spec 記載目前以 mock `mcp2cli watch --task` 閉環替代。
- reviewer 未執行指定兩項測試，須由主控補跑：
  - `node --test test/cloudbots-duet.test.mjs`
  - `node --test test/cloud-relay-hub.test.mjs`
- `node --check` 對四個相關產品檔案均通過；這只確認語法，不替代測試。

## 建議動作

修正 P1-1 並新增晚到回覆測試，再由主控執行兩項指定測試。P2-1 可一併修正並補上含 `_`/`%` target 的 claim 測試。
