# 盲審 cloudbots.webhook-adapter（commit bec7b1a）

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: bec7b1a

## 範圍

受審 HEAD `bec7b1aeb6aed591ed7a2a756b628f1669e2480b`，增量 `5d68e55..bec7b1a`（7 檔、+44/-9），完整差異 `c4e1f5d..bec7b1a`。核對 callback filter reason、remote predicates、DIFC tail taint、PoC-1、Room／policy/router 接縫與契約。專項 webhook 14/14 獨立通過；全量 113/113 為 supervisor 記錄。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | filtered callback 回 409、固定 `policy_filtered`、`callback_persisted=false`；remote predicates 分別檢查設定 machine、`harness=remote` 或 `capabilities=remote`。 | `callback-server.mjs:74-84,299-307`；webhook tests。 |
| Security | `getTail()` taint caller；tainted source flow 受 IFC 阻擋，same webhook source clearance 可回流。 | `router.mjs:getTail()`；PoC-1。 |
| Tests | webhook 14/14 獨立通過；全量 113/113 supervisor PASS。 | `test/webhook-adapter.test.mjs`。 |
| Contract | callback 同房、Pointer／Loop Guard／sliding rate cap、DIFC、Local Gateway 契約一致。 | TRACK-cloudbots、proposal §5.3、architecture #8。 |

## R8 finding 狀態

- P1-1 filtered reason assertion mismatch：已修；`bec7b1a` 不只更新測試，也把產品 reason 固定為 `policy_filtered`。
- P2-1 remote predicate fixture：已拆為 `harness=pi + capabilities=remote` 與 `harness=remote + capabilities=[]` 獨立案例。

## Findings

### P2-1（追溯紀錄）— R8 report 對 5d68e55 行為描述不準

R8 report 稱 `5d68e55` 已回 `policy_filtered`，但該 commit 實際回 `result.reason || callback_not_persisted`；`bec7b1a` 才將對外 reason 改為固定值。影響僅為歷史 review report 追溯精度。

### P2-2 — 同房規則文件未明示 parent message room 比對鍵

實作比對 `parent.room` 與 asker session room。只說 asker 與 webhook node 同房不完全涵蓋 `--cross-room --room <other>`。建議明確寫為「parent message room 必須等於 asker session room；通常讓 asker、webhook node 與 `--room` 值一致」。非阻擋。

### P2-3 — legacy remote test 缺 reply-row 計數斷言

`legacy-remote` case 已驗 409、slot=0、`replied_at=null`；建議再斷言 `reply_to_id` row count=0，與 configured case 對稱。非阻擋。

## 風險與殘餘

- Cross-room webhook ask callback 回 409 且不落盤、不扣 slot；外部只得通用 `policy_filtered`。
- 無 HMAC nonce cache；真實外部 Bot 尚未實機驗證；`hail webhook serve` 無常駐 Supervisor。

- Merge verdict: PASS-with-risk；R10 將收斂文件精度與測試對稱性。
