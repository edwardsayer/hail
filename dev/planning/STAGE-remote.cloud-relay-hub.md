---
schema_version: 2
track: remote
tags: [hail, remote, cloud-hub, mcp, cli2mcp, cloudflare, vps]
stage: cloud-relay-hub
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
depends_on:
  - remote.mcp2cli-transport
history:
  - "2026-12-17: 自 dev/backlog.md Wave 4 #8 與 cloud-relay 提案 §4.2 階段三轉換立案"
---
# Stage: remote.cloud-relay-hub — Always-on 雲端中繼郵局（MCP `2026-07-28` Hub / `cli2mcp`）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `remote.mcp2cli-transport` 完成並拍板部署形態（Route 3A Node VPS vs Route 3B Cloudflare DO）
- 阻塞：依賴 `remote.mcp2cli-transport` 與部署路線決策（保留關卡）
- 下一步：獲授權轉為 `todo` 後，先拍板部署形態（Route 3A vs 3B）並建立 Hub 規格與 PoC-3 閉環
- 最後更新：2026-12-17

## 2. 目標與範圍
建立常駐公網可達的雲端訊息交換中樞（Always-on Hub），解決開發機休眠／NAT 隔離與雲端 Agent 互通：
1. **部署路線決策與實作**：
   - **路線 3A（Node VPS `hail-hub`）**：抽出 `hail` `store` + `router` 核心搭配 `@modelcontextprotocol/sdk`，跑在常駐主機／容器上。
   - **路線 3B（Cloudflare Workers + Durable Objects + SQLite）**：嚴格移植 `hail` 回條狀態機、游標與 Loop Guard 契約至 Serverless Durable Objects。
2. **MCP `2026-07-28` 協定端點**：提供 `room_send`、`room_fetch`、`room_ack` Tools、`io.modelcontextprotocol/events`（SEP-3415 `list`/`poll`/`stream`/`subscribe`）、`io.modelcontextprotocol/tasks` 與 HTTP Webhook Ingress Router。
3. **選配 `cli2mcp` 邊緣橋接**：讓僅支援 MCP 的客戶端可薄型對接 `hail` 生態。
4. **PoC-3 跨雲端閉環驗證**：本機 `hail ask` → 雲端 Hub → 模擬雲端節點回覆 → `ask_id` 喚醒本機 + `room_ack` + `hop_count` 遞增。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#42-前置依賴與-wave-4-三階段交付路線)。

## 2.x 已交由主控自行決定的項目
- Hub 單調遞增 `cursor` 生成、過期 TTL 清理與冪等儲存細節
- `cli2mcp` 獨立模組結構與測試夾具

## 3. 工項清單
- [ ] 完成雲端中樞部署路線決策（3A Node VPS vs 3B Cloudflare DO）並寫入設計規格
- [ ] 實作雲端中繼存儲（`cursor` 佇列、TTL、`queued_at_relay` / `relayed_at` / `room_ack`、Loop Guard）
- [ ] 實作 MCP `2026-07-28` Server 端點（Tools + `MCP Events` SEP-3415 + `MCP Tasks` + Webhook Ingress）
- [ ] 視需求實作選配 `cli2mcp` 薄型邊緣 MCP Server
- [ ] 完成 PoC-3 跨雲端問答閉環與斷線續傳端到端驗證

## 4. DoD 出口標準
- **保留關卡（User Decision Gate）**：實作 Hub 主體前須先由使用者確認 Route 3A（Node VPS）或 Route 3B（Cloudflare Workers + DO）。
- `remote.mcp2cli-transport` 無需修改協定即可直連該中樞，完成「關機暫存 → 開機補收 → `room_ack`」與 `hop_count` 防迴圈閉環。
- 通過對應單元與端到端整合測試。
