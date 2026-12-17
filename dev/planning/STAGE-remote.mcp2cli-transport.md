---
schema_version: 2
track: remote
tags: [hail, remote, mcp2cli, cursor, relay, peek]
stage: mcp2cli-transport
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/peer-inspection-and-activity-proposal.md
depends_on:
  - remote.transport-abstraction
  - core.security-difc-governance
history:
  - "2026-12-17: 自 dev/backlog.md Wave 4 #8 與 cloud-relay 提案 §4.2 階段二轉換立案"
---
# Stage: remote.mcp2cli-transport — `mcp2cli` 傳輸整合、離線游標續傳與跨網回條

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `remote.transport-abstraction` 與 `core.security-difc-governance` 完成
- 阻塞：依賴 `remote.transport-abstraction` 與 `core.security-difc-governance`
- 下一步：獲授權轉為 `todo` 後，實作 `src/adapters/transport/mcp.mjs` 與本地游標持久化機制
- 最後更新：2026-12-17

## 2. 目標與範圍
打通本機 `hail` 透過外部 `mcp2cli`（MCP `2026-07-28` + `SEP-3415`）與遠端 MCP Server 互通及離線補收：
1. **實作 `src/adapters/transport/mcp.mjs`**：直接管理 `mcp2cli <hub> events stream`（不走 `mcp2cli daemon`），於 Windows 讀取 stdout NDJSON 並支援斷線指數退避重連；未安裝 `mcp2cli` 時僅停用 `mcp` transport，不影響本機操作。
2. **單一 Local Gateway 連線池與兩段式游標續傳**：由單一選配 Local Gateway 實例持有對外 `ssh`/`via`/`mcp2cli` 連線池與 `health()` 狀態投影，避免多視窗重複連線與互搶 `~/.hail/relays/<hub>.json` `last_cursor`；啟動或喚醒後先跑 `events poll --cursor` 排空 backlog（以 `message_id` `INSERT OR IGNORE` 去重），再接回 `events stream`。本機內部協作不依賴 Gateway。
3. **強制門鈴與 `room_ack`**：遠端入站訊息一律透過 Wave 1 Pointer Envelope 寫入並標記來源 DIFC taint；本地目標執行 `hail read` 進入 `fetched_by_agent` 後回傳 Hub `room_ack(message_id)`。
4. **跨機 `peek` 與輕量 Hub 成員心跳**：補齊 `connect.mjs` / transport `{ op: "peek" }` 與邏輯在線名單同步。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#51-always-on-中繼郵局支援關機暫存與-cursor-續傳)、[peer-inspection-and-activity-proposal.md](../specs/proposals/peer-inspection-and-activity-proposal.md#四演進路線)。

## 2.x 已交由主控自行決定的項目
- `~/.hail/relays/<hub>.json` 原子寫入與鎖檔實作
- Mock `mcp2cli` NDJSON 測試 harness 設計

## 3. 工項清單
- [ ] 實作 `src/adapters/transport/mcp.mjs`（`events poll` + `events stream` + `room_send` + `room_ack`）
- [ ] 實作 `~/.hail/relays/<hub>.json` 游標持久化與 `message_id` 冪等去重寫入
- [ ] 遠端入站強制 Pointer Envelope 門鈴與 DIFC taint 標記，及 `fetched_by_agent` 觸發 `room_ack`
- [ ] 跨機 `{ op: "peek" }` 支援與受 `HAIL_PEEK_DISABLE=1`／DIFC 委託邊界約束
- [ ] 以模擬 MCP `2026-07-28` Server 完成 PoC-2（斷線離線 → 重連補收不漏不重）自動化驗收

## 4. DoD 出口標準
- 未安裝 `mcp2cli` 的環境下，所有現有本機與 `ssh` 指令維持 100% 正常與 `hail doctor` 明確回報選配狀態。
- 離線期間累積訊息於重連後全數依 cursor 補收且 `INSERT OR IGNORE` 零重複，喚醒本機 idle Agent 並回傳 `room_ack`。
- `node --test test/*.test.mjs` 全數通過。
