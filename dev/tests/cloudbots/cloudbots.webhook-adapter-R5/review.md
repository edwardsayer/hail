# 盲審 cloudbots.webhook-adapter（commit 3738635）

- gate-verdict: PASS
- gate-reviewed-rev: 3738635

## 範圍

受審 HEAD 為 `373863519ba5af64ed3cae9f885bfbc9bab118ee`，與指定 revision `3738635` 相符；`c4e1f5d` 與 `7ecf5b5` 均為其祖先。檢視完整差異 `c4e1f5d..3738635` 與 R5 增量 `7ecf5b5..3738635`，並核對 R4 報告、callback/router 路由、PoC-1、webhook 測試、TRACK 限制、Stage DoD、proposal §5.3、architecture 決策 #8。

工作樹另有未提交的 `dev/planning/STAGE-cloudbots.webhook-adapter.md` 修改及未追蹤的 `dev/tests/`；審查依指定 commit 差異，不把這些工作樹變更納入受審內容。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | 已設定 machine 的 remote asker 在 callback dispatch 前被拒絕，回 `409 remote_asker_unsupported`；不建立 reply row、不更新 parent 的 `replied_at`，也不消耗本機 rate slot。 | `src/adapters/webhook/callback-server.mjs:74`；`test/webhook-adapter.test.mjs:1095` |
| Security | Remote 判定使用已驗證的 parent message `from_session`，先解析 machine 前綴，再查本機 `machines.json`；不依賴 callback header 或 payload 宣稱 remote。 | `src/adapters/transport/machines.mjs:119,158` |
| Security | 未知 machine 前綴不會被此檢查拒絕；只有已設定 machine 才匹配 remote route，符合 Router 判斷方式，避免單憑一般含 `/` 的 session id 就拒絕。PoC-1 本機 session callback 仍成功。 | `callback-server.mjs:74`；PoC-1 `test/webhook-adapter.test.mjs:696` |
| Correct | callback 已持久化時回 HTTP 200、`ok=true`、`callback_persisted=true`；`wake_ok` 獨立反映 `dispatchMessage()` 的 wake 結果。 | `callback-server.mjs:287` |
| Security | HTTP 200 response 移除內部 `delivery_detail`；測試確認 wake 失敗時錯誤 detail 不出現在 JSON response。 | `callback-server.mjs:287`；`test/webhook-adapter.test.mjs:1146` |
| Correct | 已回覆 ask 回 409；wake-rate 超限回 429 並提供 `Retry-After`。R4 原子 claim／slot／reply、滑動窗與 duplicate 行為保持有效。 | `callback-server.mjs:165`；`test/webhook-adapter.test.mjs:982` |
| Tests | webhook 專項測試 13/13 通過，含 PoC-1、duplicate/rate-limit、remote asker 拒絕及 wake 失敗回應。全量 87/87 由 supervisor 執行。 | `test/webhook-adapter.test.mjs`；Stage 記錄 |
| Contract | TRACK 的 Pointer Envelope、Loop Guard 與 wake-rate cap 要求仍被滿足；proposal §5.3 的出站 webhook／HTTP 回應映射未受影響；architecture #8 的可嵌入 callback／選配 Local Gateway 模型保留。 | `TRACK-cloudbots.md` §限制、Stage DoD、proposal §5.3、architecture 決策 #8 |

## R4 P2 狀態

- **P2-1 remote／relay asker 繞過 local callback claim/rate cap：已收斂。** 已設定 remote machine 的 asker 於 `dispatchMessage()` 前回 409，不進入 remote／relay 路由，也不繞過本機 claim 與限流交易。
- **P2-2 HTTP 200 與 wake failure 語意不清，可能洩漏內部 detail：已收斂。** HTTP 200 明確表示 callback 已持久化；`wake_ok` 表達後續 wake 結果，成功 response 移除 `delivery_detail`。測試驗證 wake 失敗仍保留 reply 與 rate slot，且 response 不含內部錯誤文字。

## 新 finding

無。

## 風險與殘餘

- 只有本機 `machines.json` 已設定的 machine 前綴才視為 remote；未設定的遠端前綴不由此檢查拒絕，會沿本機 callback 路徑處理並受本機原子 claim／rate cap 保護。
- HTTP 200 且 `wake_ok=false` 表示 callback 已落盤，但本機 Harness 喚醒失敗；外部服務須依 `wake_ok` 判讀，不可把持久化回覆等同 Agent 已被喚醒。
- 專項測試在本機完成；全量測試依 supervisor 提供的 87/87 記錄。
