---
schema_version: 2
track: webui
tags: [hail, webui, server, cli, local, dashboard]
stage: local-dashboard-mvp
status: backlog
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
depends_on:
  - webui.architecture-and-prototype
history:
  - "2026-12-17: 依使用者規劃立案 WebUI 本機 MVP stage"
---
# Stage: webui.local-dashboard-mvp — 本機唯讀 WebUI Server（`hail ui`）與即時監控

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `webui.architecture-and-prototype` 取得使用者核准原型後啟動
- 阻塞：依賴 `webui.architecture-and-prototype`
- 下一步：獲授權轉為 `todo` 後，依鎖定規格實作 `hail ui` 本機 `node:http` 唯讀伺服端與三視圖前端
- 最後更新：2026-12-17

## 2. 目標與範圍
將確認通過的原型落地為內建 CLI 子指令 `hail ui [--port <n>] [--host 127.0.0.1] [--open]`：
1. **唯讀後端服務**：基於 Node 內建 `node:http`，唯讀呼叫 `openReadOnlyStore()`、`runDoctor()` 與 `inspectReceipt()`，搭配輕量 polling 或 SSE 推播即時狀態更新。
2. **安全護欄**：預設僅綁定 `127.0.0.1`，不對 `hail.db` 執行任何寫入；對 `hosts/*.json` 敏感憑證欄位（`csrf_token` 等）做嚴格剝離。
3. **本機三大視圖**：部署狀態總覽、本機 Session × Workspace 拓蹼圖、訊息列表與回條狀態機檢視器（支援依 `ask_id` / `broadcast_id` 過濾）。

## 2.x 已交由主控自行決定的項目
- HTTP API 路由結構與輪詢／SSE 刷新間隔預設值
- 靜態資源內嵌方式與回歸測試（`node:http` 本地隨機 port 整合測試）

## 3. 工項清單
- [ ] 實作本機唯讀遙測匯聚層與脫敏規則（Zero-write guarantee）
- [ ] 實作 `hail ui` CLI 子指令與 `node:http` 靜態頁／API／SSE 端點
- [ ] 落地部署狀態、本機連線拓蹼與訊息傳輸狀態 UI
- [ ] 補齊 API 唯讀不建庫／不洩密測試與 `node --test test/*.test.mjs` 通過

## 4. DoD 出口標準
- `hail ui` 在未初始化 `HAIL_HOME` 下仍可安全啟動並誠實顯示空狀態，不建立或修改 `hail.db`。
- 回應不含敏感 token/secret；三大視圖與已鎖定原型無未授權 UX 漂移。
- `node --test test/*.test.mjs` 全數通過。
