# 盲審 cloudbots.webhook-adapter（commit 838ed60）

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 838ed60

## 範圍

審查 `32e73c1..838ed60` webhook DIFC ingress／router／store／PoC-1 與 core.security-difc-governance 接縫。審查者在中途停止後提交此 partial review；獨立核對確認 webhook DIFC taint 程式與測試確實已包含在 `838ed60`。R6 findings 已在 R7 修正並等待 R7 最終複審。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | Callback sender 加 `external:webhook:<alias>` sensitivity／taint；Router 將標籤存入 reply row，`hail read` 後 taint recipient session。 | `callback-server.mjs` botIdentity；`router.mjs` sensitivity_labels／addSessionTaintLabels；PoC-1 test。 |
| Security | DIFC 阻擋向無 clearance 的 clean peer 外流；同來源 webhook session 具 label clearance；`allowIfcOverride` 只由 callback ingress 使用且 reply 仍持久化 taint label。 | `policy.mjs` evaluateIfcFlow／targetClearance；`callback-server.mjs` allowIfcOverride；PoC-1 exfil block。 |
| Correct | Atomic claim／rate slot／reply row 共用一個 BEGIN IMMEDIATE；sliding-window cap、Pointer Envelope、Loop Guard、remote asker configured-machine rejection 保留。 | `src/router.mjs` callback transaction；`src/store.mjs` sliding window；`callback-server.mjs` ingress. |
| Tests | 審查者未完整重跑測試；supervisor 於該 rev 記錄 webhook 13/13、全量 112/112 PASS。 | test/webhook-adapter.test.mjs；supervisor test record。 |
| Contract | TRACK-cloudbots 的 Pointer／DIFC、wake-rate cap、secret boundary，以及 proposal §5.3／architecture #8 保留。 | TRACK-cloudbots §限制、proposal §5.3、architecture #8。 |

## Findings

### P2-1 — Policy-filtered callback 回 HTTP 200 並錯報 callback_persisted

Room／IFC policy 可以在 reply row 插入前回 `{ filtered: true }`，但 callback handler 當時仍回 `ok:true, callback_persisted:true`；ask parent 未標 replied、reply row 不存在、rate slot 也未消耗。外部 Bot 依「已持久化勿重試」契約可能遺失回覆。

- R7 修正：filtered 或缺 message_id 時回 `409 callback_filtered`、`callback_persisted:false`、reason；不 claim parent、不消耗 rate slot。補跨房 policy-filter test。

### P2-2 — 未設定 machine 的 remote asker 未被識別

當 parent `from_session` 是 `<machine>/<session>`，但 machine 未登錄本機 `machines.json` 時，callback 可能進 Router local fallback。

- R7 修正：除已設定 machine 外，也以本地 session `harness=remote` 或 `capabilities=remote` 判定 remote asker，回 `409 remote_asker_unsupported`。補未設定 machine 的 remote-session test。

### P2-3 — Claim timestamp 與 rate window 注入時鐘不一致

Atomic parent claim 使用 `Date.now()`，rate window 使用 callback 注入 `now`；只有 deterministic testing semantics 差異。

- R7 修正：claim timestamp 使用 `callbackRateLimit.now ?? Date.now()`。

## 風險與殘餘

- 此 review 曾中途停止，R6 結論為 PASS-with-risk；三項 finding 均由 R7 改動修正，R7 reviewer PASS 是最終合併關卡。
- 無簽章 nonce cache，同一未回覆 ask 在 5 分鐘 HMAC 時間窗內仍可重送，但受滑動窗 rate cap 限制；真實外部 Bot 未實機驗證；`hail webhook serve` 無常駐 supervisor，均載於 `dev/adapters-status.md` 缺口 #8。
