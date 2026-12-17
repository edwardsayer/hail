- gate-verdict: PASS-with-risk
- gate-reviewed-rev: 33f24bc973b9789a972decf7e745897e39e6cdf3

## Review

### 審查範圍

- 核對 repo `D:\GitDev\hail-wt-webui`、branch `feat/webui`、HEAD `33f24bc973b9789a972decf7e745897e39e6cdf3`；工作樹乾淨。
- 閱讀 R1 審查、R2 stage 記錄、R2 報告與 spec；檢查完整 `eb1fed3..33f24bc` 修正 diff，並依 `5d154b2..33f24bc` 核對本階段前端漂移。
- `node --check` 通過所有修改的 JS/MJS 檔；`node dev/prototypes/webui-dashboard/selfcheck.mjs` 通過，160 passed、0 failed，REV 仍為 `65bc398b8f54`。原型目錄無變更。
- **未執行 `node --test test/webui.test.mjs`**：本次複審要求唯讀且不得修改任何檔案；該測試會建立及清理暫存 home／資料庫檔案。R2 報告記載 12/12 通過，但不是本輪獨立執行結果；測試需由 supervisor 執行。

### Findings

No issues found.

- `semanticPayload` 的 JSON replacer 會遞迴處理巢狀物件與陣列中的屬性，指紋計算時略過所有 `age_ms`；它不修改原 payload，因此已產生的 SSE topology 事件仍包含當次 `age_ms`。實作見 [server.mjs](/D:/GitDev/hail-wt-webui/src/webui/server.mjs:163)，relay 與 hub 的 `age_ms` 仍由遙測投影產生，見 [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:388) 及 [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:509)。
- 新增測試以 relay fixture 觸發 hub 與 relay 的巢狀 `age_ms`，並在多個 polling tick 後斷言只收到一次初始 topology，見 [webui.test.mjs](/D:/GitDev/hail-wt-webui/test/webui.test.mjs:839) 與 [webui.test.mjs](/D:/GitDev/hail-wt-webui/test/webui.test.mjs:862)。API age 欄位型別亦有既存斷言。
- `configured_count` 取 `listWebhooks()` 回傳項目總數，alias 清單另行整理；可用狀態要求 adapter 已註冊且至少有一個配置。空配置時 `sources.cloudbots` 會是 `unavailable`，`serves` 邊依 bot 可用性降級。實作見 [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:376)、[telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:379)、[telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:402) 與 [telemetry.mjs](/D:/GitDev/hail-wt-webui/src/webui/telemetry.mjs:476)；對應 webhook 規格見 [webui.dashboard.md](/D:/GitDev/hail-wt-webui/dev/specs/webui.dashboard.md:234)。
- UI 的 relay age 對 `null` 顯示破折號、cloudbot 空 aliases 顯示破折號；`room_ack` 標籤改為「room_ack（推導）」。部署來源說明將 relay 空狀態標示為「未連線」，對應 feature-detect 語意。規格同步了 duet/muse 範例欄位及時間軸 4×2 呈現，見 [webui.dashboard.md](/D:/GitDev/hail-wt-webui/dev/specs/webui.dashboard.md:453)。
- 本輪無依賴清單或 CDN 變更；受審 server diff 未新增 spawn 路徑。`selfcheck` 證實原型資產 REV 未變。

### 漂移清單

基準為磁碟原型 `approved_rev 65bc398b8f54` 對正式前端，範圍為整個 federated 階段 `5d154b2..33f24bc`。以下差異均有 spec 授權：

1. Hub 節點的降級文字由「未實作／relay transport 未實作」改為表示未觀測到 relay cursor，並將拓蹼標頭與表格狀態改為「hub 未連線／未連線」；符合 hub 由本機狀態檔推導及無狀態不得假裝可用，見 [topology.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/topology.js:345) 和 [webui.dashboard.md](/D:/GitDev/hail-wt-webui/dev/specs/webui.dashboard.md:446)。
2. Cloudbot 節點與表格顯示配置節點數，取代籠統的「可用／已連線」文案；符合 `configured_count` 契約，見 [topology.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/topology.js:400) 和 [webui.dashboard.md](/D:/GitDev/hail-wt-webui/dev/specs/webui.dashboard.md:234)。
3. Hub drawer 加入 status、updated_at 及依本機 relay 檔推導的說明；cloudbot drawer 加入 configured_count、aliases、rate_limit；符合 §6.2 欄位清單，見 [topology.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/topology.js:577)。
4. Host 標頭與 drawer 顯示 mcp hub、reachable、relay cursor／pending ack／age；符合 §6.2 host 欄位要求，見 [topology.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/topology.js:203) 及 [topology.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/topology.js:524)。
5. Hub 的共用狀態標籤由「未實作」改為「未連線」；符合 hub 可用性由 relay 狀態檔推導的契約，見 [ui.js](/D:/GitDev/hail-wt-webui/src/webui/public/ui.js:138)。
6. 訊息明細由五階調整為跨網八階，新增 queued_at_relay、relayed_at、room_ack_reached 欄位及推導標籤；符合 §6.3，見 [messages.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/messages.js:145)。
7. 時間軸版面採 4 欄 × 2 列並截斷每列末端連線；現規格已明文授權，見 [webui.dashboard.md](/D:/GitDev/hail-wt-webui/dev/specs/webui.dashboard.md:453)。
8. 拓蹼表格 hub detail 顯示 age；屬 relay 年齡欄位呈現，符合 §3.3 hub 投影欄位。
9. 本輪 deployment 延伸來源說明改稱 feature-detect，relays 空狀態從「未實作」改為「未連線」；符合 §3.7 的 relay feature-detect 降級，見 [deployment.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/deployment.js:260) 與 [deployment.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/deployment.js:284)。
10. 本輪 `room_ack` 標籤改為「room_ack（推導）」；與 spec 標籤一致，見 [messages.js](/D:/GitDev/hail-wt-webui/src/webui/public/views/messages.js:145)。

### Merge verdict

**OK with notes。** R2 修正與 spec 相符，未發現新的程式問題。合併前請由 supervisor 執行 `node --test test/webui.test.mjs`，補上本輪未能在唯讀限制下取得的測試執行證據。