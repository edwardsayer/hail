## Review

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 505f82f1117e647cd19cbe5daa588e9da4a28ad4

### 範圍與核對

已核對指定差異 `e24f7ce644385a8a295817f1d58ba214644494d3..505f82f1117e647cd19cbe5daa588e9da4a28ad4`，涵蓋 11 個檔案。HEAD 與指定 rev 相符，分支為 `feat/webui`，工作樹乾淨。`templates/review.md` 在此 repo 中不存在；以下依照任務要求列出範圍、逐項 Review、Findings、風險與殘餘、建議動作。

指定的兩組 `node --test` 未由本審查子代理執行：審查規則要求測試執行由 supervisor 負責。我已通知 supervisor 執行。R2 的 [report.md](/D:/GitDev/hail-wt-webui/dev/tests/webui/local-dashboard-mvp-R1/report.md:13) 和 STAGE 記錄列出 9/9、116/116，但這些是文件中的結果，不能視為本輪實際執行結果。

已執行修改檔案的 `node --check`，全部通過；`git diff --check` 也通過。

### 逐項 Review

| 項目 | 結果 | 證據 |
|---|---|---|
| P1-1 timeline `queued.at` | 已修正 | [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:166) 在 `queued_at_relay` 狀態讀取 `message.queued_at_relay`；測試新增對 `timeline[1].at` 的斷言。 |
| P1-2 CLI 退出碼 | 已修正 | [hail.mjs](/D:/GitDev/hail-wt-webui/bin/hail.mjs:347) 對 `invalid_args` 顯示錯誤並以 exit code 2 結束；新增測試涵蓋非 loopback host 與錯誤 interval。 |
| P2-1 多餘逗號 | 已修正 | [messages.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/messages.js:137) 的 timeline 陣列已移除多餘逗號。 |
| P2-2 無篩選排序 | 已修正 | [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:597) 使用 `created_at DESC, message_id DESC` 排序。 |
| P2-3 limit clamp | 已修正 | [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:97) 將有效數字限制在 1–200，測試新增 `limit=500`。 |
| P2-4 API 405/421 JSON 信封 | 已修正 | [server.mjs](/D:/GitDev/hail-wt-webui/src/webui/server.mjs:333) 對 API 路徑回 JSON 錯誤信封；測試檢查 status、Content-Type 和錯誤碼。 |
| P2-5 `topology.sources` 誠實度 | **部分修正，仍有殘餘** | `schedules` 現在檢查資料表；但 [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:391) 在 `remoteHosts` 為空時，只要 store 存在仍回 `"ok"`。這保留了初審指出的「沒有 machines 設定卻顯示 ok」情況。 |
| P2-6 Host 嚴格 loopback 比對 | **未修正** | [server.mjs](/D:/GitDev/hail-wt-webui/src/webui/server.mjs:64) 仍以 `startsWith` 接受任意埠及符合此前綴的 Host 字串；修復 diff 沒有改動此函式。新增測試甚至明確接受 `127.0.0.1:9999` 回 200。與規格的 Host 白名單及 R2 宣稱採用嚴格正規式不符。 |
| P2-7 單一 SSE 計時器 | 已修正 | [server.mjs](/D:/GitDev/hail-wt-webui/src/webui/server.mjs:286) 共用 poll/ping 計時器並廣播同一快照；閒置時停止計時器。 |
| P2-8 死碼與 registry 預設值 | 已修正 | `createWebUiTelemetry()` 現在為兩個 registry 提供預設值；相關無用 import/常數已移除。 |
| P2-9 前端初始重試、SSE seed、generated_at | 已修正 | [app.js](/D:/GitDev/hail-wt-webui/src/webui/public/app.js:49) 加入失敗後重試與 SSE 最新資料暫存；各視圖改讀自身通道的 `generated_at`。 |
| P2-10 補測與文件數字 | **部分完成；本輪未能執行測試** | 新增測試涵蓋 timeline 時戳、broadcast detail、ambiguous ID、limit clamp、拓蹼 edge、SSE delta、CLI exit code。report/STAGE 已更新為 9 個 WebUI tests、116/116、16 檔；但本輪未執行測試確認該結果。新增測試仍未見對 `ping` 事件的直接斷言。 |

### Findings

**P2-5｜machines source 在空資料時仍回報 `ok`**

- 位置：[telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:391)
- 證據：`remoteHosts.length === 0` 且 `storeExists === true` 時，條件式仍回 `"ok"`。因此 machines 設定不存在或沒有遠端主機時，source 狀態仍顯示成功。
- 最小修正：依 `listMachines()` 的來源可用性與資料量回報 `empty` 或 `ok`，不要以 store 是否存在作為 machines 狀態的判斷。

**P2-6｜Host 白名單仍使用前綴判斷**

- 位置：[server.mjs](/D:/GitDev/hail-wt-webui/src/webui/server.mjs:64)
- 證據：`loopbackHost()` 仍以 `host.startsWith("localhost:")`、`"127.0.0.1:"`、`"[::1]:"` 接受 Host。修復 diff 未包含這個函式，測試也明確接受不同埠號的 loopback Host。
- 最小修正：依規格限制 Host 為預期 loopback 名稱與有效埠格式，並確認埠與實際服務埠一致；測試涵蓋不合法尾綴與額外 userinfo 形式。

### 風險與殘餘

- P2-5、P2-6 在 R2 宣稱的修復中仍未完全解決，因此保留為 findings。
- 本輪未執行 `node --test test/webui.test.mjs` 與 `node --test test/*.test.mjs`；兩項測試結果需由 supervisor 確認。
- `ping` 事件仍缺少直接測試斷言。

### 建議動作

1. 修正 P2-5 的 machines source 狀態判斷。
2. 落實 P2-6 的嚴格 Host 驗證，並調整測試以驗證非法 Host 被拒絕。
3. 請 supervisor 執行兩組指定測試並更新實際結果。
4. 可在 P2-10 補上 `ping` 事件斷言。

Merge verdict: OK with notes。 P2-5 與 P2-6 尚有殘餘，且兩組測試尚待 supervisor 執行。