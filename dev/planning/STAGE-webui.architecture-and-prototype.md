---
schema_version: 2
track: webui
tags: [hail, webui, prototype, spec, ux]
stage: architecture-and-prototype
status: todo
worktree: D:\GitDev\hail-wt-webui
branch: feat/webui
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
authorized_through: prototype
authorization_ref: "2026-12-17 使用者核准啟動 webui.architecture-and-prototype"
gates:
  - "self:agent:check_pass"
  - "prototype:user:approved_rev"
history:
  - "2026-12-17: 依使用者規劃建立 WebUI 原型與規格設計 stage"
  - "2026-12-17: 使用者核准啟動原型設計，轉為 todo 並配賦 feat/webui worktree"
---
# Stage: webui.architecture-and-prototype — WebUI 資訊架構、遙測 API 規格與互動原型

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：已獲使用者核准啟動，待 `hail-webui` 於 `D:\GitDev\hail-wt-webui`（`feat/webui`）產出規格與互動原型
- 阻塞：無
- 下一步：於 `D:\GitDev\hail-wt-webui` 執行 `track-ingest` 接手，先依統一技術棧（Node 24 `node:http` + SSE + Native Browser ESM + `preact/htm` + Inline SVG）撰寫 `dev/specs/webui.dashboard.md` 並製作互動式 HTML 原型交使用者檢視
- 最後更新：2026-12-17

## 2. 目標與範圍
在動手寫正式 Server 前，先收斂 WebUI 的視覺架構、資料安全邊界與操作體驗：
1. 建立 `dev/specs/webui.dashboard.md`：定義唯讀 JSON/SSE API（映射 `runDoctor()`、`who --all`、`msg`/`tail`、`schedules`、relay cursor），明定隱私遮罩規則（不暴露 `csrf_token` / secret / 受限房高敏內文）。
2. 設計三大核心面板之資訊架構與互動原型（單檔或靜態 HTML Playground）：
   - **部署狀態**：Hooks / Pi Bridge 版本漂移矩陣、SQLite WAL / 未讀一致性、各宿主 `hostWake` 能力燈號。
   - **連線拓蹼**：Harness × Workspace × Remote Machines × Cloud Hub × Cloudbots 節點圖與活著狀態（`pid`/`ttl`/`offline`）。
   - **訊息傳輸狀態**：訊息生命週期追蹤（`sent` → `accepted_by_transport` → `fetched_by_agent` → `replied`）、Broadcast 展開與 Loop Guard 攔截檢視。
3. 交付原型予使用者檢視並取得 `approved_rev` 鎖定。

## 2.x 已交由主控自行決定的項目
- 原型互動測試資料集（fixture JSON）與圖表／拓蹼排版視覺微調

## 3. 工項清單
- [ ] 建立 `dev/specs/webui.dashboard.md`（唯讀 API 契約與安全脫敏規則）
- [ ] 製作三大視圖互動式 HTML 原型（部署狀態、連線拓蹼、訊息傳輸狀態）
- [ ] 執行原型確定性自檢（HTML/JS 語法與結構）並交使用者審查鎖定 `approved_rev`

## 4. DoD 出口標準
- **保留關卡（User Prototype Gate）**：依原型審查順序鐵律，原型僅做確定性自檢後直接交使用者檢視；未取得 `prototype:user:approved_rev` 前不派獨立 reviewer、不推進正式實作。
- `dev/specs/webui.dashboard.md` 完成並與確認後原型一致。
