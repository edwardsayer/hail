---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, claude-duet, mcp-tasks, async]
stage: claude-duet-mcp-tasks
status: doing
worktree: D:\GitDev\hail-wt-cloudbots
branch: feat/cloudbots
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者授權接續 cloudbots 後三項 stages（hail-main 傳達）；本 stage 為第二項"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1/§5.3 立案 Claude Duet 介接 stage"
  - "2026-12-18: 授權啟動（todo→doing），完成 R1 實作：hub tasks/wait 長等待、tasks-client、task-bridge、Duet 閉環測試與規格"
---
# Stage: cloudbots.claude-duet-mcp-tasks — Claude Duet 介接（`MCP Tasks` 長等待與非同步續接迴圈）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：R1 完成（hub `tasks/wait`／status 驗證、`src/hub/tasks-client.mjs`、`src/hub/task-bridge.mjs`、`watchTaskViaMcp2cli`、`dev/specs/cloudbots.duet.md`、`test/cloudbots-duet.test.mjs`）
- 阻塞：無
- 下一步：全量測試驗證後送盲審，達可合併條件再申請 master slot
- 最後更新：2026-12-18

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
- [x] 定義 Duet `MCP Tasks` 長等待／續掛協定與 `hail` `ask_id` 對應規則
- [x] 實作本機 `mcp2cli` `watch --task` 完成回呼橋接（喚醒本機 `hail` session）
- [x] 處理 Task 逾時、重複通知去重與 `hop_count` 斷路器驗證
- [x] 完成模擬與實機 Duet 雙向閉環驗證並更新規格文件

## 4. DoD 出口標準
- Duet 可透過 `MCP Tasks` 穩定接收本機 `hail` 派發訊息並回傳結果喚醒本機 Agent，無重複消費或遺失任務。
- 相關單元與模擬閉環測試全數通過。

### R1（2026-12-18）：Duet MCP Tasks tasks/wait 長輪詢、續接迴圈與 watch --task 回呼橋接
- 授權依據：2026-12-17 22:39 使用者授權接續 `cloudbots` 後三項 stages（hail-main 傳達）；本 stage 為第二項，授權至 `local_integration`。
- 做了什麼：`src/hub/protocol.mjs` 新增 `tasks/wait` tasks/wait 長輪詢與 `tasks/update` status 驗證；新增 `src/hub/tasks-client.mjs`（Duet 參考客戶端：get/list/update/complete/fail/cancel/timeout/wait/reply/claimNext/runLoop 續掛迴圈）；`src/adapters/transport/mcp.mjs` 新增 `watchTaskViaMcp2cli`（`mcp2cli watch --task --limit 1` 契約）；新增 `src/hub/task-bridge.mjs`（完成回呼以 Pointer Envelope + DIFC taint 冪等喚醒本地 session）；新增 `dev/specs/cloudbots.duet.md` 與 `test/cloudbots-duet.test.mjs`（tasks/wait 長輪詢／逾時／續接迴圈／重複消費防護／reply 自動 completed／Loop Guard／watch --task mock 閉環與去重）。
- 回合結果：product
- 審查：PASS｜report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R1/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots (src/hub/protocol.mjs, src/hub/tasks-client.mjs, src/hub/task-bridge.mjs, src/adapters/transport/mcp.mjs, dev/specs/cloudbots.duet.md, test/cloudbots-duet.test.mjs)
- 證據：report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R1/review.md（R1 PASS）
- 證據：command: node --test test/cloudbots-duet.test.mjs → PASS (2/2)
- Spec：已同步（新增 dev/specs/cloudbots.duet.md）
- 續接：無
- 下一步：全量測試後盲審
<!-- track-next:1 -->
<!-- track-exit:1 -->
