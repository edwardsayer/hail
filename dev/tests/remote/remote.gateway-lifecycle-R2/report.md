# remote.gateway-lifecycle R2 — 盲審修正與複驗

- 日期：2026-12-23
- 環境：Windows 11 Pro 26300、Node v24.15.0（實作端）；審查者另以 WSL Ubuntu、Node 22.23.3 執行 gateway-lifecycle 與 muse-mcp
- 審查：`review.md`，首輪 FAIL（317cd24），複審 PASS（e71df6e）
- 複審後只改測試、規格與證據（P2-5、P2-6、P2-7），`src/`、`bin/` 與 e71df6e 相同

| 檔案 | 內容 |
|---|---|
| `matrix.log` | 故障矩陣逐案 ID、游標、收件 Thread、喚醒次數、回條 |
| `full-suite.log` | `node --test test/*.test.mjs` |
| `repro-two-workers.mjs` / `.log` | 無 Worker 鎖時的重複回合與換綁衝突 |

保留風險：原信在 Hub 永久遺失時，route 到期後回覆停在本機 `queued`，回條不記原因。
