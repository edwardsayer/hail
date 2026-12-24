---
schema_version: 2
track: webui
tags: [hail, webui, dashboard, topology, receipts, deployment]
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
history:
  - "2026-12-17: 依使用者規劃建立 webui 軌（部署狀態、連線拓蹼、訊息傳輸狀態）"
  - "2026-12-24: 立案 local-observation-fix，更正倉庫路徑"
---
# Track: webui — Hail 觀測儀表板（部署狀態、連線拓蹼、訊息傳輸狀態）

## 0. 預設工作目錄（stage 可覆寫）
| 項目 | 內容 |
|---|---|
| 路徑 | `D:\GitDev\cortex\hail` |
| 分支 | `master` |
| 產品 repo | `D:\GitDev\cortex\hail` |
| 規劃根 | `D:\GitDev\cortex\hail\dev` |

## 1. 目標
提供唯讀視覺化觀測介面（`hail ui`），集中呈現三類營運與除錯現場資訊：
1. **部署狀態（Deployment Health）**：SQLite DB/WAL 健康度、各家 Harness Hooks（Claude / Codex / Agy）與 `pi` bridge 版本漂移、`mcp2cli`／外部宿主可用性。
2. **連線拓蹼（Connection Topology）**：本機 Sessions × Harnesses × Workspaces（Herdr / Orca / T3 Code / ACP）× 遠端 Machines（`ssh`/`via`）× 雲端 Relay Hub × Cloudbots（Webhook / Dot / Duet / Muse）的即時連通與能力圖譜。
3. **訊息傳輸狀態（Message Flow & Receipts）**：訊息追蹤時間軸（`sent` → `queued` → `queued_at_relay` → `relayed_at` → `accepted_by_transport` → `fetched_by_agent` → `replied`）、Broadcast 展開與 Loop Guard 攔截紀錄。

## 2. Stage 清單
| stage | 說明 |
|---|---|
| `webui.architecture-and-prototype` | （已歸檔，Prototype v2 rev `65bc398b8f54` 已核准）WebUI 遙測契約規格（`dev/specs/webui.dashboard.md`）與互動式 HTML 原型設計 |
| `webui.local-dashboard-mvp` | （2026-12-17 已完成並歸檔，master merge `2b77378`）本機唯讀 WebUI Server（`hail ui`）：部署狀態、本機拓蹼與訊息回條追蹤 |
| `webui.federated-topology-monitor` | （2026-12-17 已完成並歸檔，master merge `64d237c`）擴充遠端 `ssh`/`via`/`mcp`、Cloud Relay Hub 游標與 Cloudbots 狀態監控視圖；八階回條時間軸 |
| [webui.local-observation-fix](STAGE-webui.local-observation-fix.md) | 本機診斷正確性：Gateway／Hub 快照、Muse 節點、未知 workspace、Cloudbot 狀態 |

## 限制
- **嚴格唯讀與零專案污染**：WebUI 僅作為本機／使用者層級觀測面板，不得對 `hail.db` 做隱式寫入或修改目標專案設定；API 嚴禁洩漏 `ANTIGRAVITY_CSRF_TOKEN`、Webhook HMAC Secret 或完整高敏訊息原文（預設僅顯示 metadata／受控摘要）。
- **零外部重型前端依賴**：維持 `hail` 輕量化，後端採 Node 24 內建 `node:http` + SSE + `openReadOnlyStore()`/`runDoctor()`，前端採免打包 Native Browser ESM + `preact/htm` + Inline SVG（避免引入龐大 bundler 工具鏈）。
- **原型審查順序鐵律**：`webui.architecture-and-prototype` 產出互動原型後，必須先交使用者檢視鎖定 `approved_rev`，嚴禁未經使用者確認即進入正式實作或派發盲審。

## 3. 跨 stage 注意事項
- **Hybrid Local Gateway 整合**：本機內部協作維持 CLI 直連 SQLite WAL（無單點失效）；`hail ui` 作為 Local Gateway 對人類暴露的唯讀觀測表面（於 `webui.local-dashboard-mvp` 先獨立唯讀啟動，於 `webui.federated-topology-monitor` 對接 Local Gateway 記憶體中的 `relay.health()` 與游標延遲投影）。
- `webui.local-dashboard-mvp` 僅依賴 `core.wave1-baseline` 既有的 `openReadOnlyStore()`、`runDoctor()`、`who` 與 `msg` 回條 API；跨網與 Cloudbots 監控則接在 `webui.federated-topology-monitor`。

## 4. 規格與依據
- [hail.architecture.md](../specs/hail.architecture.md) — 系統雙軸／三軸拓蹼與 CLI Core
- [message-envelope-and-receipt-proposal.md](../specs/proposals/message-envelope-and-receipt-proposal.md) — 多階段送達回條狀態機
- [cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md) — 跨網中繼與 Cloudbots 拓蹼目標
