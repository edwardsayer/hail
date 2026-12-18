- gate-verdict: FAIL
- gate-reviewed-rev: 72563acaa59ed4f5f07aee8539597ba4c27263ab

## 範圍

- 盲審產品 commit `72563acaa59ed4f5f07aee8539597ba4c27263ab`，比較基線 `72eba4b`；核對指定核心檔案及 `git show --stat`。
- 核對時 HEAD 為 `560d70f71bc376a339388d79c2834d9f23dbbe37`，工作樹乾淨。commit 後指定範圍只有 `bin/hail.mjs` 有後續修改（新增 Muse CLI，未改 MCP token 取值/傳入路徑）；`events-client.mjs`、`server.mjs`、`protocol.mjs`、Dot spec 與測試與產品 commit 相同。
- 執行 `node --test test/cloudbots-dot.test.mjs`：2/2 通過。
- 未操作 `D:\GitDev\hail`。沒有真實 OpenAI Dot 帳號，僅能依模擬閉環測試驗證。

## Review（逐項）

### Correct

| 項目 | 結果與證據 |
|---|---|
| MCP token 邊界、401 | `src/hub/server.mjs:110-114` 在解析 JSON-RPC 與分流 stream 前統一驗證 `/mcp` 請求，未帶/錯誤 token 回 HTTP 401、JSON-RPC `-32001`；`/health` 不受限制且回報 `mcp_auth`（`server.mjs:226-237`）。CLI 只以 `--mcp-token-env` 指定環境變數名稱取 token，輸出僅顯示 `bearer/none`（`bin/hail.mjs`）。
| Pointer、fetch/ack、task、hop guard | `events-client.mjs:27-51` 格式化不含正文的 pointer；`receiveOnce` 按事件取件再回條（`events-client.mjs:176-201`）。Hub `room_fetch`/`room_ack` 更新回條（`protocol.mjs:160-177`）；`hub/store.mjs:203-210` 推導回覆 hop，並套用 Loop Guard；自動 task 完成由 Hub store 的回覆處理完成。整合測試驗證取件正文與 `fetched_at`、ack 後 `room_acked`、回覆 hop=2、task completed 與 capped 訊息（`test/cloudbots-dot.test.mjs:221-275`）。
| Dot 入站本機 relay | MCP transport 將入站包成 pointer 並加 `external:mcp:<hub>` taint（`src/adapters/transport/mcp.mjs:491-507`）；測試檢查 pointer、taint label 與 relay 收件（`test/cloudbots-dot.test.mjs:358-372`）。

### Security

| 項目 | 結果與證據 |
|---|---|
| `/mcp` 認證覆蓋 stream | 認證判斷在共用 `handleMcp` 前段，stream 分支在成功驗證後才執行（`src/hub/server.mjs:110-129`），因此 stream 與普通 JSON-RPC 共用邊界。錯誤憑證回應不含提供的 token。環境變數名稱由 CLI 讀取，輸出沒有 token 值（`bin/hail.mjs`）。
| DIFC 外流 | `src/policy.mjs:186-199` 會在目標缺少 taint clearance 時回 `ifc_flow_blocked`。此 commit 的 Dot 測試只證明 taint 標籤進入本機訊息，沒有驗證被 taint session 再送往未授權目標時確實遭拒，見 P2-1。

### Tests

| 項目 | 結果與證據 |
|---|---|
| 指定測試 | `node --test test/cloudbots-dot.test.mjs` 通過，2 tests、0 failures。測試建立真 Hub、呼叫參考 client 與 MCP relay，並驗證 token 401、pointer 不帶正文、fetch/ack、離線 cursor、hop/task 與 Dot 主動入站。
| 覆蓋缺口 | 測試未讓 tainted Dot session 執行外流操作並斷言 `ifc_flow_blocked`；亦未測試 events stream 實際取件/handler 失敗後的 cursor 行為。前者記為 P2-1，後者是 P1-1 的可重現缺陷。

### Contract

| 項目 | 結果與證據 |
|---|---|
| Spec 與實作 | `dev/specs/cloudbots.dot.md` 的 endpoint、token、Pointer→fetch→ack、task、loop guard 與 `to` 前綴過濾符合 `src/hub/server.mjs`、`src/hub/protocol.mjs`、`src/hub/store.mjs`。Hub poll cursor 以實際最後一筆 event 的 seq 前進（`src/hub/store.mjs:290-322`）。
| Cursor 完成語意 | spec 說明保存「最後處理完成」的 cursor，但 client poll 先把整頁末端 cursor 寫進狀態，再由 `receiveOnce` 逐則 fetch/ack；若處理中斷會跳過尚未完成的事件，與 spec 的離線補收契約不符（`src/hub/events-client.mjs:130-139,176-201`）。stream 同樣在 callback 前前進 cursor（`events-client.mjs:237-244`）。

## Findings

### P1-1 — 處理完成前推進游標會永久略過未處理事件

- 位置：`src/hub/events-client.mjs:130-139,176-201,237-244`
- 影響：`poll()` 在回傳整頁事件後立即將 `currentCursor` 設為 page cursor；`receiveOnce()` 後續逐筆 `room_fetch`、`room_ack`，若任一操作或 `onBell` 拋錯，呼叫端重試會從頁尾 cursor 繼續，失敗事件及其後仍未處理事件不再出現。`openStream()` 也先更新 cursor 再 await `onEvent`，handler 失敗時同樣暴露已前進 cursor。這會破壞 spec 所要求的離線補收與最後已處理位置。
- 建議修法：將「收到的頁尾 cursor」與「最後已處理 cursor」分開保存；在每個 event 的 fetch/ack/handler 成功後逐筆提交其 cursor。失敗時保留該 event 前的 checkpoint，讓重連可以重播；明確定義 skip 的 checkpoint 語意。

### P2-1 — 測試沒有驗證 tainted session 的外流封鎖

- 位置：`test/cloudbots-dot.test.mjs:358-389`
- 影響：測試只斷言入站訊息含 `external:mcp:hail-hub-dot`，之後用另一個未 taint 的 `localAgy` 回覆。它沒有驗證 taint 隨 session 讀取傳播，也沒有驗證 tainted sender 對未授權目標發訊會被 `ifc_flow_blocked` 拒絕；因此 Stage/spec 中的安全敘述沒有這個端到端測試證據。
- 建議修法：以實際收到 tainted 入站訊息的 session 作 sender，先對無對應 clearance 的目標呼叫 dispatch 並斷言拒絕原因為 `ifc_flow_blocked`；若 session taint 需經 read/drain 才成立，測試中執行該路徑。

## 風險與殘餘

- 無真實 OpenAI Dot Remote MCP 帳號，認證與 Events 互通性以本機模擬 MCP client/relay 閉環代替；真實服務端相容性尚未實測。
- `events-client` checkpoint 目前會在處理失敗時越過事件，屬於主要功能的資料漏收風險（P1-1）。

## 建議動作

修正 P1-1 的 cursor 提交時機並補上失敗重試驗證後再重新審查；同時補足 P2-1 的 DIFC 外流拒絕測試。真實 Dot 實機驗證可在取得帳號後作為後續驗證。
