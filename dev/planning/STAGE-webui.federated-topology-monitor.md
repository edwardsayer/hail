---
schema_version: 2
track: webui
tags: [hail, webui, remote, topology, relay, cloudbots]
stage: federated-topology-monitor
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
depends_on:
  - webui.local-dashboard-mvp
  - remote.mcp2cli-transport
history:
  - "2026-12-17: 依使用者規劃立案 WebUI 跨網與 Cloudbots 監控擴充 stage"
---
# Stage: webui.federated-topology-monitor — 跨網聯邦拓蹼、Relay 游標與 Cloudbots 狀態監控

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `webui.local-dashboard-mvp` 與 `remote.mcp2cli-transport` 完成
- 阻塞：依賴 `webui.local-dashboard-mvp` 與 `remote.mcp2cli-transport`
- 下一步：獲授權轉為 `todo` 後，擴充遠端 machine、Hub cursor 與 Cloudbots 節點狀態讀取與拓蹼呈現
- 最後更新：2026-12-17

## 2. 目標與範圍
將 `hail ui` 從本機單機擴充為完整的跨機／跨雲觀測面：
1. **跨網部署與連線拓蹼**：納入試算 `~/.config/hail/machines.toml` 遠端節點連通性、SSH/`--via` tunnel 狀態、Cloud Relay Hub 連線與 `~/.hail/relays/<hub>.json` `last_cursor` 延遲指標，以及 Cloudbots（`webhook` / Dot / Duet / Muse）節點狀態與限流配額。
2. **跨網訊息傳輸追蹤**：在時間軸中呈現 `queued_at_relay` → `relayed_at` → `accepted_by_transport` → `fetched_by_agent` → `room_ack` 完整路徑。

## 2.x 已交由主控自行決定的項目
- 跨網健康探測的快取 TTL（避免高頻打遠端 `ssh`/`mcp2cli`）
- 遠端斷線／離線節點視覺降級呈現

## 3. 工項清單
- [ ] 擴充遙測 API 彙整遠端 `machines`、`relays/<hub>.json` 游標與 Cloudbots 節點狀態
- [ ] 拓蹼圖加入跨機邊界、Cloud Hub 與 Cloudbots 連線與健康燈號
- [ ] 訊息追蹤器支援 `queued_at_relay` / `relayed_at` / `room_ack` 狀態顯示
- [ ] 補齊整合測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 遠端節點或 Hub 斷線時，UI 誠實呈現降級／離線狀態而不阻塞本機面板。
- `node --test test/*.test.mjs` 全數通過。
