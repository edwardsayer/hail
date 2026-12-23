# remote.gateway-lifecycle R1 — Gateway 故障矩陣與複驗

- 日期：2026-12-23
- 環境：Windows 11 Pro 26300、Node v24.15.0
- 基線：master 80a7f89；分支 `feat/gateway-lifecycle`（worktree `hail-wt-gateway-lifecycle`）
- 指令：`node --test test/gateway-lifecycle.test.mjs`、`node --test test/*.test.mjs`

## 模擬（隔離 Hub：暫存目錄、隨機埠；Codex queue、Muse 端、模型回合皆為替身）

| 案 | 情境 | 修前 | 修後 |
|---|---|---|---|
| C1 | Gateway 離線時 Muse 寄 5 封，恢復後依序投遞，每分鐘最多 3 次喚醒，未讀不 ACK | 通過 | 通過 |
| C2 | VPS 離線時本機回覆；Hub 回應遺失；Muse 以同 idempotency_key 重送 | 通過 | 通過 |
| C3 | 入列、投遞未讀、已讀未確認三個時點重啟 | 通過 | 通過 |
| C4 | codex queue 進行中強制終止 Gateway 子行程 | **失敗**：信停在 `dispatching`，Hook 取得 0 封 | 通過：釋回未讀，不重新喚醒 |
| C5 | 換綁、舊 Thread 結束、重送交錯 | 通過 | 通過 |
| C6 | Hub 上的訊息消失（已投遞待確認、尚未投遞各一） | **失敗**：整輪 poll 丟 `message_not_found` | 通過 |
| C7 | Yoda Worker：送出或確認失敗、Hub 重啟 | 通過 | 通過 |
| C8 | 第二個 Worker 啟動；持有者被終止後接手 | 無鎖（見下） | 通過 |

逐案 ID、游標、收件 Thread、喚醒次數與回條在 `after-fix.log` 的診斷行（C1～C6）。C7 記 ID、回合次數與游標。修前紀錄在 `before-fix.log`（不含 C8）。

C8 修前以一次性腳本重現（腳本未留存）：

- 兩個 Yoda Worker 同時 poll 同一封信：模型回合 2 次，Muse 收到 1 則回覆。
- 兩個本機 Worker 交錯換綁：舊實例每次 poll 丟 `Session dispatch failed`。
- 兩個本機 Worker 同一綁定、舊游標覆寫：未掉回覆（重播加去重即恢復）。

全套：149/149 通過（`full-suite.log`）。

## 實機

未執行。未部署到 Yoda，未更動現用 `Hail-Local-Gateway`，未使用真實 Codex Thread、SSH 通道或 Muse 帳號。Linux 上的 Worker 鎖行為未驗。C4、C8 的行程終止與檔案鎖是在 Windows 以真實行程執行。

## 過程中的失敗

- 首版 C3、C7 因 Hub 同埠重啟後 `fetch` 重用舊 keep-alive 連線而失敗，測試 client 改用 `connection: close`。現用 Worker 遇到同類錯誤會在下一輪重試。
- 首版 C8 的子行程丟棄鎖參照，連線被回收，`runWorker` 因此進入迴圈直到逾時（連向本機未監聽的 18941）。已修正測試。

## 保留的限制

- 無法確認是否執行的狀態與恢復方式：`dev/specs/cloudbots.muse.md`「故障恢復與收件一致性」。
- `dispatchMessage` 的其他呼叫端（例如 CLI `hail send` 給 Codex）若在 queue 途中被終止，推測同樣停在 `dispatching`。此點只由程式碼推得，未重現，不在本 stage 修正。
