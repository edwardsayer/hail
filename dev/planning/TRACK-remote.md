---
schema_version: 2
track: remote
tags: [hail, remote, transport, mcp2cli, relay, mcp, federation]
specs:
  - specs/hail.architecture.md
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/peer-inspection-and-activity-proposal.md
history:
  - "2026-12-23: 接續 Muse 1.2，規劃 Gateway、VPS 與診斷"
  - "2026-12-17: 依 track-plan 建立 remote 軌，承接跨網聯邦傳輸、雲端中繼郵局與 MCP Hub 路線"
  - "2026-12-17: remote.transport-abstraction 完成並歸檔（merge e3f4a6e）"
  - "2026-12-17: remote.mcp2cli-transport 完成並歸檔（merge ef1c130）"
  - "2026-12-17: 拍板 Route 3A Node VPS hail-hub；cloud-relay-hub 實作與 PoC-3（已交付、待整合）"
  - "2026-12-17: remote.cloud-relay-hub 完成並歸檔（merge fc339d7）"
---
# Track: remote — Hail 跨機傳輸抽象、跨網聯邦與雲端中繼郵局（MCP Hub）

## 0. 預設工作目錄（stage 可覆寫）
| 項目 | 內容 |
|---|---|
| 路徑 | `D:\GitDev\cortex\hail` |
| 分支 | `master` |
| 產品 repo | `D:\GitDev\cortex\hail` |
| 規劃根 | `D:\GitDev\cortex\hail\dev` |

## 1. 目標
將 `src/remote/` 的單一 `ssh`/`via` stdio NDJSON 管道升級為可插拔的 **`Transport Adapter`（`ssh` | `via` | `mcp`）**，以**單一選配 Local Gateway** 統一持有對外長連線與 `mcp2cli` 游標續傳（本機互敲維持無 Daemon 直連 SQLite WAL），並落地 Always-on 雲端中繼郵局（MCP `2026-07-28` Hub / `cli2mcp`），達成筆電關機離線暫存、跨網 Loop Guard 與跨機唯讀觀測。

## 2. Stage 清單
<!-- 只列全部未歸檔及最近一次 finalize 歸檔批次；下一批歸檔替換上一批列，原件保留 archive。TRACK 不另加輪次記錄章節。 -->
| stage | 說明 |
|---|---|
| [remote.gateway-lifecycle](STAGE-remote.gateway-lifecycle.md) | Gateway 故障恢復與收件一致性 |
| [remote.vps-native-session](STAGE-remote.vps-native-session.md) | Yoda 持續性 Agent Session |
| [remote.delivery-observability](STAGE-remote.delivery-observability.md) | 跨主機投遞與延遲診斷 |
| `remote.cloud-relay-hub` | （2026-12-17 已完成並歸檔）Always-on 雲端中繼郵局（Route 3A Node VPS `hail-hub`：MCP `2026-07-28` + `Events` SEP-3415 + `Tasks` + Webhook Ingress + `cli2mcp`） |

## 限制
- 本機 Agent 側嚴禁改走 `.mcp.json` 常駐連線；`mcp2cli` 必須作為選配的外部 CLI Transport，未安裝時不得影響本機 SQLite 與 `ssh`/`via` 功能。
- 禁止走 `mcp2cli daemon` 代理 `events stream`；在 Windows 上必須直接消費 `mcp2cli` stdout NDJSON（避免 Unix socket 問題）。
- 未完成 `core.security-difc-governance` 的 Room／DIFC 防外洩邊界前，不得開放未受限的跨網自動廣播或外網直接寫入本機明文環境。
- 涉及雲端架構二選一（Node VPS `hail-hub` vs Cloudflare Workers + Durable Objects）須留決策點確認後再實作 Hub 主體。

## 3. 跨 stage 注意事項
- **與 `cloudbots` 軌分工**：本軌負責「傳輸層抽象 + 雲端中繼郵局（MCP Hub）基礎設施」；具體雲端 Bot 適配（Webhook Bot、OpenAI Dot `MCP Events`、Claude Duet `MCP Tasks`、Muse Bot）歸屬 `cloudbots` 軌。
- 遠端收進本機的訊息預設一律走 Wave 1 Pointer Envelope 門鈴模式，確保原文先落本地 SQLite 並受 DIFC 標籤管制。

## 4. 規格與依據
- [hail.architecture.md](../specs/hail.architecture.md) — 跨主機 `machine --via` 與 `connect` 基礎架構規格
- [cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md) — Hail 跨網聯邦傳輸、雲端中繼郵局與 MCP Hub 整合路線提案
- [peer-inspection-and-activity-proposal.md](../specs/proposals/peer-inspection-and-activity-proposal.md) — 跨機 `{ op: "peek" }` 規格
