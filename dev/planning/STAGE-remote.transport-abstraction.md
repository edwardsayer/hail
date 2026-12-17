---
schema_version: 2
track: remote
tags: [hail, remote, transport, ssh, via, loop-guard]
stage: transport-abstraction
status: todo
worktree: D:\GitDev\hail-wt-remote
branch: feat/remote
authorized_through: local_integration
authorization_ref: "2026-12-17 使用者核准啟動 remote.transport-abstraction"
specs:
  - specs/hail.architecture.md
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 自 cloud-relay-and-mcp-federation-proposal §4.2 階段一與 §5.5 轉換立案"
  - "2026-12-17: 使用者核准啟動，轉為 todo 並配賦 feat/remote worktree"
---
# Stage: remote.transport-abstraction — `Transport Adapter` 抽象層重構、重連與跨機 Loop Guard

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：已獲使用者核准啟動，待 `hail-remote` 於 `D:\GitDev\hail-wt-remote`（`feat/remote`）接手實作
- 阻塞：無
- 下一步：於 `D:\GitDev\hail-wt-remote` 執行 `track-ingest` 接手，將 `src/remote/` 重構為 `src/adapters/transport/` 並保持既有 `remote-connect.test.mjs` 向後相容
- 最後更新：2026-12-17

## 2. 目標與範圍
建立與 `Harness Adapter`、`Workspace Adapter` 正交並列的第三軸 **`Transport Adapter`**：
1. 將 `src/remote/`（`connect.mjs`、`machines.mjs`）整理並對接至 `src/adapters/transport/`（`registry.mjs`、`ssh.mjs`，預留 `mcp.mjs`），提供統一契約 `send(target, envelopeMeta)`、`startRelay(onInbound)`、`syncSince(cursor)`、`healthCheck()`。
2. 強化 `ssh`/`via` 長連線斷線偵測、指數退避重連與 Relay 健康檢查，改善 `dispatchMessage` 對已知 `relay` 型態 machine 的路由。
3. 擴充遠端回條狀態（`queued_at_relay`、`relayed_at`）與跨機 Loop Guard（保留 `ask_id`、`reply_to_id`、`hop_count`、`max_hops`；達上限強制降為 `expects_reply=false`）。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#55-transport-adapter-抽象與跨機-loop-guard-延伸)。

## 2.x 已交由主控自行決定的項目
- `src/remote/` 與 `src/adapters/transport/` 之間 re-export 向後相容策略
- SQLite `messages` 欄位擴充與舊庫遷移細節

## 3. 工項清單
- [ ] 設計並落地 `src/adapters/transport/registry.mjs` 與 `ssh.mjs`（封裝既有 `machines.mjs` / `connect.mjs`）
- [ ] 擴充 `store.mjs` 遠端中繼回條欄位（`queued_at_relay`、`relayed_at`）
- [ ] 補齊跨機 `connect` 斷線指數退避重連與 `healthCheck()`
- [ ] 強化跨機 Loop Guard（`hop_count` / `max_hops` / `ask_id` 雙向保留與強制降級）
- [ ] 確保 `test/remote-connect.test.mjs` 無迴歸並新增 Transport 抽象與重連測試

## 4. DoD 出口標準
- 既有 `hail machine`、`hail connect` 與 `test/remote-connect.test.mjs` 完全向後相容。
- 雙端傳訊達 `max_hops` 時由 Router 與 Transport 雙邊強制禁止自動回覆。
- `node --test test/*.test.mjs` 全數通過。
