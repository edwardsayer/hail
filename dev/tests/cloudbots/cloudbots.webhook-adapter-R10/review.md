# 盲審 cloudbots.webhook-adapter（commit 4d6e873）

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 4d6e873

## 範圍

受審 HEAD `4d6e873b18177006e44472d42c68d4e97abb994f`；增量 `bec7b1a..4d6e873` 為 11 檔、+289/-19，僅含 cloudbots stage、R6–R9 reports、webhook 文件／SKILL 鏡像與測試。工作樹與 HEAD 一致。R10 專項 webhook 測試 14/14 獨立通過；全量 113/113 為 supervisor 記錄。

## Correct / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | Same-room policy 文件精確描述 parent message room 與 asker session room 的比對；callback 不繼承 `--cross-room`。 | adapters-status、architecture、origin-journey、SKILL files；`callback-server.mjs` 使用 `parent.room`。 |
| Tests | `legacy-remote` reply row count=0 assertion 與 remote policy rejection 對稱；test suite 14/14。 | `test/webhook-adapter.test.mjs`。 |
| Contract | R2–R9 review reports 均被保留；R8 追溯差異與 R9 product reason 改動已有紀錄。 | `dev/tests/cloudbots/*/review.md`、Stage R9。 |

## Findings

### P1-1 — R10 diff evidence 使用空 range

Stage R10 證據列寫 `base=bec7b1a head=bec7b1a`，但 R10 commit 是 `4d6e873`，增量 11 檔、+289/-19；列舉範圍亦漏 review reports／SKILL 等檔案。建議 R11 更新為 `base=bec7b1a head=4d6e873` 並列出實際 path set。此為追溯精度，不影響產品或測試。

### P1-2 — Stage 沒有 R9/R10 `審查:` 行

Stage 只有 R8 之 reviewer status；R9/R10 目前只有 evidence／checkpoint，`track-status` 投影仍指向舊 R8 review。建議補 `審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R9/review.md` 與 R10 對應行，保留實際 verdict。

### P2-1 — `reply_to_id` assertion 重複

`test/webhook-adapter.test.mjs` 的 legacy remote case 有兩組字面相同的 reply-row count=0 assertion；刪除一組即可。

### P2-2 — callback room 文件需再明示 parent-room 比對鍵

文件應說明已儲存的 parent message room 必須等於 asker session room；一般讓 asker、webhook node 與 `--room` 一致。這樣可涵蓋同 asker/node room 但傳入不一致 `--room --cross-room` 的情境。非阻擋。

## 風險與殘餘

- callback 僅支援同房 asker；跨房 callback 回 409，不落盤、不扣 slot。
- 無 HMAC nonce cache；真實外部 Bot 尚未實機驗證；`hail webhook serve` 無常駐 Supervisor。
- R6/R7/R9 中間 reviews 的 PASS-with-risk findings 已在後續 round 修正，R10 P1/P2 精度修正待 R11 記錄與複核。

- Merge verdict: PASS-with-risk；產品功能與 R10 tests 通過，stage diff evidence／reviewer round metadata 需在 R11 修正。
