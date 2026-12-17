# 盲審 cloudbots.webhook-adapter（commit b7a15cc）

- gate-verdict: FAIL
- gate-reviewed-rev: b7a15cc

## 範圍

以 `c4e1f5d..b7a15cc` 為審查範圍。核對出站 adapter、callback 驗簽與路由、Router 回條、CLI、測試、Track 限制，以及 proposal §5.3 和 architecture 決策 #8。

審查時工作目錄的 HEAD 是 `7d40e37794eee528af8a5d70ebcf98577685f052`，且有未提交變更；為避免把這些變更混入結果，審查者從指定的 `b7a15cc` 建立隔離副本執行驗證。指定 rev 是 merge commit，父提交為 `c4e1f5d` 與 `7d40e37`。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | 出站 2xx 回報 `accepted_by_transport`，非 2xx／網路錯誤回報 `failed`；Router 對應更新狀態與回條。 | `src/adapters/harness/webhook.mjs`、`src/router.mjs` |
| Security | Callback 要求 HMAC 節點及時間戳驗簽；限制 body 大小；驗證 `ask_id` 目標；入站訊息使用 Pointer Envelope，hop 從 parent 推導。 | `src/adapters/webhook/callback-server.mjs` |
| Tests | Node 24.15.0 下，隔離副本的 webhook 測試 8/8 通過；全套測試 82/82 通過。 | `test/webhook-adapter.test.mjs`；測試在 `b7a15cc` 隔離副本執行 |
| Contract | Proposal §5.3 的出站 adapter、HMAC callback 與 Loop Guard 已落實；architecture 決策 #8 的選配 Local Gateway／loopback callback 模型一致。Track 要求的喚醒速率上限未在此 rev 落實。 | `dev/specs/proposals/cloud-relay-and-mcp-federation-proposal.md` §5.3；`dev/specs/hail.architecture.md` 決策 #8；`dev/planning/TRACK-cloudbots.md` |

## Findings

### P1-1 — Callback 沒有 Track 明定的喚醒速率上限

`dev/planning/TRACK-cloudbots.md:34` 要求所有雙向 Bot 整合強制執行 hop 限制與喚醒速率上限。但 `b7a15cc` 的 `ingestWebhookCallback()` 驗證 `ask_id` 與目標後直接呼叫 `dispatchMessage()`；沒有速率計數或持久化限流。對同一有效 `ask_id` 重送已簽章 callback，會再次 dispatch 並可再次喚醒本機 Agent。

最小修正：在 callback dispatch 前加入 SQLite 持久化、交易保護的 wake rate cap，測試連續與併發 callback 不超過上限。

### P2-1 — 歸檔 Stage 檔不在審查 revision

`dev/archive/stages/STAGE-cloudbots.webhook-adapter.md` 在 `b7a15cc` 中不存在；該 rev 保留 `dev/planning/STAGE-cloudbots.webhook-adapter.md` 且狀態仍為 `doing`。故以提交中實際存在的 Stage 檔為準，沒有核對後來產生的歸檔版本。

## 風險與殘餘

- 殘餘風險：指定 rev 沒有 wake-rate cap，Loop Guard 不能取代時間窗喚醒限流；真實外部 Bot 尚未實機驗證。
- 建議動作：修正 P1-1 後複審；P2-1 隨最新 Stage revision 再核對。
