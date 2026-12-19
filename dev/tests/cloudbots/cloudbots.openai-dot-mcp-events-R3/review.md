- gate-verdict: PASS
- gate-reviewed-rev: e9e424d5755346b954a05c3803fc5c46f085de39

## 範圍

聚焦複審 R2 的 P1-1（事件處理失敗後 cursor 越過未處理事件）與 P2-1（缺少 tainted session 外流拒絕驗證），並檢查修正是否引入相關迴歸。指定 commit 為 `e9e424d5755346b954a05c3803fc5c46f085de39`；複審時 HEAD 為 `9d49d46a4c20701b3154468f378c30e0012c2415`，工作樹乾淨。e9 之後的提交沒有修改 `src/hub/events-client.mjs`、`test/cloudbots-dot.test.mjs` 或 `dev/specs/cloudbots.dot.md`，僅更新其他 stage 的 R2 review 報告。

執行 `node --test test/cloudbots-dot.test.mjs`：2/2 通過。

## Review（逐項）

| 項目 | 判定與證據 |
|---|---|
| P1-1 cursor checkpoint | 已修正。`poll()` 只更新 `readCursor`，不改 checkpoint（`src/hub/events-client.mjs:137-151`）；`receiveOnce()` 從 checkpoint 開始讀取，並在每筆 fetch/ack 成功後提交事件 cursor（`events-client.mjs:189-225`）。`openStream()` 則在 `onEvent` 成功返回後提交（`events-client.mjs:261-272`）。處理拋錯會中止流程並保留先前 checkpoint，使重試能重播失敗事件。明確略過 `false`/`"skip"` 會提交該事件 cursor，spec 已同步此語意（`dev/specs/cloudbots.dot.md` 的 checkpoint 說明）。新增測試模擬 fetch 首次失敗，檢查 checkpoint 仍空、Hub fetch/ack 時間戳未動，重試成功處理兩筆、ack 後不重播（`test/cloudbots-dot.test.mjs:298-364`）。|
| P2-1 DIFC 外流封鎖 | 已補驗。測試以 `drainInbox(..., { markRead: true })` 讀取 Dot 入站 pointer，確認 `external:mcp:hail-hub-dot` sensitivity label，接著使用同一個 `localPi` session 對未授權遠端目標 dispatch，斷言 `ok === false` 且 `reason === "ifc_flow_blocked"`（`test/cloudbots-dot.test.mjs:426-449`）。這涵蓋了實際 session taint 到外流拒絕的路徑。|
| 相關迴歸 | 未發現新的 P0/P1。Dot 專項測試通過；raw poll 與 receiveOnce 分離 cursor 後，receiveOnce 重試仍從 checkpoint 讀回完整 backlog。 |

## Findings

無。

## 風險與殘餘

- `openStream()` 的 handler 失敗重播語意未新增獨立測例；實作順序已確認為 await handler 成功後才更新 checkpoint（`src/hub/events-client.mjs:267-272`）。
- 無真實 OpenAI Dot Remote MCP 帳號，本複審仍以本機模擬 MCP Events client/relay 驗證。

## 建議動作

R2 的 P1-1 與 P2-1 均已關閉；可通過本次聚焦複審。
