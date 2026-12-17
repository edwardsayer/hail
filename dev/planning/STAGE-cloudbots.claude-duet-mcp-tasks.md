---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, claude-duet, mcp-tasks, async]
stage: claude-duet-mcp-tasks
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1/§5.3 立案 Claude Duet 介接 stage"
---
# Stage: cloudbots.claude-duet-mcp-tasks — Claude Duet 介接（`MCP Tasks` 長等待與非同步續接迴圈）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `remote.cloud-relay-hub` 就緒並獲使用者核准後啟動
- 阻塞：依賴 `remote.cloud-relay-hub` 支援 `io.modelcontextprotocol/tasks`
- 下一步：獲授權轉為 `todo` 後，設計 Duet 長等待 Task 契約與 `mcp2cli --background` / `watch --task` 雙向橋接
- 最後更新：2026-12-17

## 2. 目標與範圍
支援透過 **`io.modelcontextprotocol/tasks`** 在雲端長等待收信的 **Claude Duet** 協作模式：
1. 在雲端 Hub 側與本機 `mcp2cli` 側定義並驗證 Duet 使用 `MCP Tasks`（`tasks/get`、`tasks/update`）長等房間新信、收件處理後重新掛起下一輪等待任務的完整狀態機。
2. 整合 `mcp2cli` `--background` / `watch --task <id> --limit 1` 備援路徑，當本機將非同步長任務交給 Duet 處理時，於 Task 完成瞬間自動觸發本機 `hail send` 喚醒原發訊視窗。
3. 確保 Task 逾時、重試與 `ask_id` / `hop_count` 跨網一致性。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#53-webhook--雲端-bot-adapter-與-mcp2cli--cli2mcp-雙向介接)。

## 2.x 已交由主控自行決定的項目
- Task TTL、重掛週期與斷線重接退避參數
- 模擬 MCP Tasks 測試夾具

## 3. 工項清單
- [ ] 定義 Duet `MCP Tasks` 長等待／續掛協定與 `hail` `ask_id` 對應規則
- [ ] 實作本機 `mcp2cli` `watch --task` 完成回呼橋接（喚醒本機 `hail` session）
- [ ] 處理 Task 逾時、重複通知去重與 `hop_count` 斷路器驗證
- [ ] 完成模擬與實機 Duet 雙向閉環驗證並更新規格文件

## 4. DoD 出口標準
- Duet 可透過 `MCP Tasks` 穩定接收本機 `hail` 派發訊息並回傳結果喚醒本機 Agent，無重複消費或遺失任務。
- 相關單元與模擬閉環測試全數通過。
