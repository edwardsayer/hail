# 盲審 cloudbots.webhook-adapter（commit 5d68e55）

- gate-verdict: FAIL
- gate-reviewed-rev: 5d68e55

## 範圍

核對受審 HEAD `5d68e554aa4b5e5bddb1d90a2d20551ffbad33df` 與增量 `1788837..5d68e55`，重點為 R7 findings P2-1～P2-4、`getTail()` DIFC taint，以及 callback HMAC／Pointer／Loop Guard／atomic claim／rate slot。專項 webhook 測試 14/14 PASS；全量 113/113 由 supervisor 記錄。HEAD 測試預期與 callback response reason 有一處不一致，見 P1-1。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | `getTail()` 對回傳 message sensitivity／room labels taint caller；policy-filtered callback 回 409／`callback_persisted=false`；HMAC、Pointer、Loop Guard、atomic claim 保留。 | `src/router.mjs:getTail()`；`callback-server.mjs` filtered handler；webhook tests。 |
| Security | `external:webhook:<alias>` label 經 callback reply 持久化、read 後傳染 session；clean peer 外流阻擋，同源 webhook clearance 可回流。 | PoC-1 taint／IFC tests；`src/policy.mjs`。 |
| Tests | HEAD PoC 覆蓋 tail taint；filtered callback 測試仍期待舊 reason，與實作不符。 | `test/webhook-adapter.test.mjs` filtered callback case。 |
| Contract | Stage 文件記錄同房要求及 callback 不繼承 `--cross-room`；跨房測試檢查 filtered、無 reply row、無 rate slot。 | Stage R8／filtered callback test。 |

## R7 P2 狀態

- P2-1 remote predicate：當時 fixture 同時設 `harness=remote` 與 `capabilities=remote`；R9 分別驗證兩個條件。
- P2-2 同房限制：文件明確記錄 callback 不繼承 `--cross-room`，跨房 callback 由 Room policy filter。
- P2-3 tail taint：`getTail()` taint caller，PoC 驗證 tail 後阻止 clean-peer 外流。
- P2-4 policy reason：callback response 固定 `policy_filtered`，不含具體房間／委託狀態；R9 對齊測試 assertion。

## Findings

### P1-1 — HEAD 測試預期與 callback policy reason 實作不符

`src/adapters/webhook/callback-server.mjs` 回固定 reason `policy_filtered`；`test/webhook-adapter.test.mjs` 的 filtered callback case 仍斷言 `room_isolation_blocked`。以 `5d68e55` 執行 webhook test 會因 assertion mismatch 失敗。

修正：R9 將測試更新為斷言 `policy_filtered`，並確認 response 不含 `room_isolation_blocked`。

### P2-1 — remote predicate 測試沒有分開驗證兩個判準

unconfigured remote fixture 同時設定 `harness=remote` 與 `capabilities=["remote"]`，移除任一檢查仍會通過。

修正：R9 分為 `harness=pi, capabilities=["remote"]` 與 `harness=remote, capabilities=[]` 兩個案例，各驗證拒絕、不寫回覆、不扣 rate slot。

## 風險與殘餘

- R8 HEAD 測試 assertion mismatch 為明確 FAIL；R9 工作樹含修正，尚待對新 revision 複審。
- Callback 只支援同房 asker；跨房 callback 回 409 且不落盤、不消耗 slot。
- 未實作 HMAC nonce cache；真實外部 Bot 尚未實機驗證；`hail webhook serve` 無常駐 Supervisor。
