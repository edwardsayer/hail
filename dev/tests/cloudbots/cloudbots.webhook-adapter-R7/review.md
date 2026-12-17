# 盲審 cloudbots.webhook-adapter（commit 1788837）

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 1788837

## 範圍

受審 HEAD `1788837a0779757e28af5c7b8f8a81ea084f470b`，區間 `c4e1f5d..1788837`，包括 master sync `838ed60` 與 R7 差異。核對 TRACK-cloudbots、Stage DoD、proposal §5.3、architecture decision #8、core security/DIFC。獨立測試 `node --test test/webhook-adapter.test.mjs` 14/14 PASS（temp home）；全量 113/113 由 supervisor 執行。另查驗 parent reply／rate transaction、IFC labels、remote identity、CLI response。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | Policy-filtered／無 message id 回 409 `callback_filtered`、`callback_persisted=false`、不 claim／不耗 slot；remote machine 或 remote sender row 回 409；claim timestamp 與 injected rate clock一致。 | callback-server、router atomic transaction、webhook tests。 |
| Security | External callback reply 帶 `external:webhook:<alias>` sensitivity／taint；讀取後 taint local session，clean peer 外流被 IFC block，同來源 webhook clearance 可回流；`allowIfcOverride` 僅 callback ingress。 | policy.mjs、PoC-1 taint／IFC assertions、R7 callback-server。 |
| Correct | Sliding-window rate cap、atomic claim+slot+reply transaction、Retry-After、HTTP persisted-versus-wake receipt、secret detail redaction 保留。 | store/router/callback-server 及 tests。 |
| Tests | webhook 14/14 獨立通過，全量 113/113 supervisor PASS。 | `test/webhook-adapter.test.mjs`、stage record。 |
| Contract | Pointer Envelope、Loop Guard、wake-rate、HMAC、Local Gateway、DIFC／Room／delegation policies 均符合 TRACK、proposal §5.3、architecture #8。 | TRACK-cloudbots、proposal、architecture。 |

## R6 finding 狀態

- Policy-filtered callback 不再假報 persisted；409／false／無 slot。
- 未設定 machine 的 remote session 亦以 `harness=remote` 或 `capabilities=remote` 拒絕。
- Atomic claim timestamp 與 injected rate window 共用時鐘。

## Findings

### P2-1 — Remote-session test fixture 未分開測 capabilities 與 harness 判準

測試同時設定 `harness=remote` 與 `capabilities=[remote]`，無法分別鎖住兩個 predicate。R8 將 fixture 拆成 `harness=pi, capabilities=[remote]`，另測 `harness=remote, capabilities=[]`。

### P2-2 — 跨房 ask 的 callback 必然受 Room policy 過濾

callback 不繼承 `--cross-room`；webhook node 與 asker 不同 room 時回 filtered。R8 文件明確註明 asker 必須與 webhook node 同房，callback 不繼承跨房授權。

### P2-3 — `hail tail` 讀取外部敏感訊息不 taint caller

R7 的 `getTail()` 只檢 role；外部訊息內容可經 `tail` 讀取後未 taint 而外流。R8 在 `getTail()` 對 sensitivity／room labels 加入 caller taint，PoC 測試先 tail 再斷言外流被 IFC 擋下。

### P2-4 — 409 callback_filtered 曾回傳具體 policy reason

R8 固定使用 `policy_filtered`，不向外部 Bot 洩露 room／delegation policy 細節。

## 風險與殘餘

- 本 review 為 PASS-with-risk；四項 P2 建議已在 R8 修正並等待 final review。
- Cross-room webhook ask 會被 callback Room policy filter；功能契約明確要求 asker 與 webhook node 同房。
- 未實作 HMAC nonce cache；未回覆 ask 仍可在 timestamp 窗內重送，但受滑動窗限流約束；真實外部 Bot 未實機驗證，`hail webhook serve` 無常駐 Supervisor。

- Merge verdict: PASS-with-risk (R8 後續修正及 final review 待辦)。
