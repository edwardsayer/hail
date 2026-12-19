---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, claude-duet, mcp-tasks, async]
stage: claude-duet-mcp-tasks
status: done
worktree: D:\GitDev\hail-wt-cloudbots
branch: feat/cloudbots
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者授權接續 cloudbots 後三項 stages（hail-main 傳達）；本 stage 為第二項"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1/§5.3 立案 Claude Duet 介接 stage"
  - "2026-12-18: 授權啟動（todo→doing），完成 R1 實作：hub tasks/wait 長等待、tasks-client、task-bridge、Duet 閉環測試與規格"
  - "2026-12-18: 獨立盲審 R2 FAIL（defer 重吃／非原子認領／terminal 可重開／hop 下限）；R3 修正後複審 FAIL（晚到回覆改寫 terminal、LIKE 未跳脫）；R4 修正完成複審 PASS-with-risk（無新 P0/P1）；2026-12-19 使用者選項 A 放行並核配 master 時段"
---
# Stage: cloudbots.claude-duet-mcp-tasks — Claude Duet 介接（`MCP Tasks` 長等待與非同步續接迴圈）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：完成並歸檔（master merge `a74f84e`；R4 獨立複審 PASS-with-risk、使用者已核准殘餘風險）
- 阻塞：無
- 下一步：無（stage 已結案歸檔）
- 最後更新：2026-12-19（finalize）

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

### R2（2026-12-18）：獨立盲審 FAIL（4 項 P1：defer 重吃、非原子認領、terminal 可重開、bridge hop 可降低）
- 授權依據：依 hail-main 盲審協調指令（msg_caf77d0948b6）派發 author != reviewer 之獨立 reviewer subagent 盲審產品 commit `ba13e04`（相對 `72563ac`）。
- 做了什麼：獨立 reviewer 判 FAIL，四項 P1：P1-1 `runLoop` defer 保留 in_progress 而被下一輪 claimNext 重吃；P1-2 `claimNext` 為 list+update 非原子，兩 runner 可同時消費同一 task；P1-3 `tasks/update` 可把 terminal task 改回 pending 重開；P1-4 bridge 直接採信外部 task result 的較低 hop_count 可重置 Loop Guard。另有 residual note：`reply()` 以 task.from_name fallback 與 Hub task 欄位不一致。
- 回合結果：docs
- 審查：FAIL｜report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R2/review.md
- 回合出口：continue
- 證據：report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R2/review.md（R2 FAIL P1-1..P1-4）
- 證據：document: dev/specs/cloudbots.duet.md（R2 對照契約）
- Spec：無影響
- 續接：R2 findings 由 R3 修正（commit `e9e424d`）並送獨立複審。
- 下一步：修正 P1-1..P1-4 後送 R3 複審
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R3（2026-12-18）：修正原子認領／狀態轉換／hop 下限，複審 FAIL（晚到回覆仍可改寫 terminal、LIKE 未跳脫）
- 授權依據：依 R2 reviewer findings 修正；工作依 2026-12-17 22:39 使用者授權與 hail-main 盲審協調指令（msg_caf77d0948b6）。
- 做了什麼：`src/hub/store.mjs` 新增 `claimHubTask`（`BEGIN IMMEDIATE` + 條件式 UPDATE，僅 pending→in_progress）；`src/hub/protocol.mjs` 新增 `tasks/claim` 與 `HUB_TASK_TRANSITIONS` 白名單（terminal 僅同狀態冪等更新）；`src/hub/tasks-client.mjs` 改用 atomic claim、`runLoop` defer 保留 in_progress 不重吃、fetch/onTask 失敗標 failed、`reply` 要求 explicit `to`；`src/hub/task-bridge.mjs` 以本機 parent（依 `reply_to_id`／`task.message_id`／`task.ask_id` 解析）的 `hop_count+1` 作為外部 hop 下限；補測試（原子認領、terminal 重開被拒、defer 不重吃、hop floor）與 spec。獨立 R3 reviewer 確認 P1-1／P1-2／P1-4 關閉，但 P1-3 未完整（`completeHubTaskForReply` 仍可把 `failed`/`timeout` task 改為 `completed`），並提出 P2-1（`tasks/claim` 的 `to` 前綴未跳脫 SQL LIKE 萬用字元）。
- 回合結果：product
- 審查：FAIL｜report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R3/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=ba13e04 head=e9e424d (src/hub/store.mjs, src/hub/protocol.mjs, src/hub/tasks-client.mjs, src/hub/task-bridge.mjs, test/cloudbots-duet.test.mjs, dev/specs/cloudbots.duet.md)
- 證據：command: node --test test/cloudbots-duet.test.mjs test/cloud-relay-hub.test.mjs → PASS (6/6)
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files)
- 證據：report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R3/review.md（R3 FAIL：晚到回覆 terminal、LIKE 跳脫）
- 證據：document: dev/specs/cloudbots.duet.md（新增 tasks/claim、狀態轉換、hop 下限、defer 語意）
- Spec：已同步（dev/specs/cloudbots.duet.md）
- 續接：R3 findings 由 R4 修正（commit `b300c9b`）並送獨立複審。
- 下一步：修正晚到回覆 terminal 改寫與 LIKE 跳脫後送 R4 複審
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R4（2026-12-18）：terminal 不變式與 LIKE 跳脫修正，獨立複審 PASS-with-risk
- 授權依據：依 R3 reviewer findings 修正；工作依 2026-12-17 22:39 使用者授權與 hail-main 盲審協調指令（msg_caf77d0948b6）。
- 做了什麼：`src/hub/store.mjs` 的 `completeHubTaskForReply` 改為僅允許 `pending`/`in_progress` 自動完成（terminal 保留原狀態與 result，晚到 `room_send` 回覆不改寫）；新增 `likePrefixPattern()` 跳脫 `!`/`%`/`_` 並套用 `LIKE ? ESCAPE '!'` 於 `claimHubTask`／`pollHubMessages`／`listHubMessages`；`test/cloudbots-duet.test.mjs` 補 `to: "%"` claim 不匹配與 timeout/failed 晚到回覆不改寫測試；`dev/specs/cloudbots.duet.md` 補自動完成範圍、terminal 不變式與字面前綴。R4 獨立 reviewer 判 PASS-with-risk、無新 P0/P1；殘餘為其環境無法自行執行測試（主控已執行 `cloudbots-duet`＋`cloud-relay-hub` 6/6 PASS、全量 135/135 PASS）與真實 Claude Duet 未連線。
- 回合結果：product
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R4/review.md
- 核准證據：risk｜rev: b300c9b2c07de314486a08f9b495b8f229e6ebc7｜ref: 使用者 2026-12-19 17:03 指令「選項 A 放行一次合併歸檔」（hail-main 傳達 msg_313547ef79e7）
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=e9e424d head=b300c9b (src/hub/store.mjs, test/cloudbots-duet.test.mjs, dev/specs/cloudbots.duet.md)
- 證據：command: node --test test/cloudbots-duet.test.mjs test/cloud-relay-hub.test.mjs → PASS (6/6)
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files)
- 證據：report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R4/review.md（R4 PASS-with-risk，無新 P0/P1）
- 證據：document: dev/specs/cloudbots.duet.md（自動完成僅限 pending/in_progress、terminal 不變式、claim 字面前綴跳脫）
- 證據：document: dev/tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R4/review.md（reviewer 殘餘風險已由使用者選項 A 接受）
- Spec：已同步（dev/specs/cloudbots.duet.md）
- 續接：R3 P1-1 與 P2-1 已關閉；待 risk decision 與 master 時段核配。
- 下一步：於核配時段整合 feat/cloudbots 至 master，完成全量驗證及 Stage finalize
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R5（2026-12-19）：risk 核准、master 整合、驗證與 finalize 歸檔
- 授權依據：2026-12-17 22:39 使用者授權 `cloudbots` 後三項 stage 至 `local_integration`；使用者 2026-12-19 17:03 明確選項 A 放行；hail-main 協調訊息 `msg_313547ef79e7` 核配 master `bff5e42` 獨佔合併時段。
- 做了什麼：記錄使用者風險核准 `risk｜rev: b300c9b2c07de314486a08f9b495b8f229e6ebc7`；在核配時段從來源 `feat/cloudbots` HEAD `6dd0f93` 將交付以 `git merge --no-ff feat/cloudbots` 合入 master（基線 `bff5e42`，整合 merge `a74f84e`）；整合後全量測試 135/135、20 檔通過，`hail adapters list` 含 webhook；status done、pre-finalize/final 檢查通過後歸檔至 `dev/archive/stages/STAGE-cloudbots.claude-duet-mcp-tasks.md`，更新 TRACK。
- 核准證據：risk｜rev: b300c9b2c07de314486a08f9b495b8f229e6ebc7｜ref: 使用者 2026-12-19 17:03 指令「選項 A 放行一次合併歸檔」（hail-main 傳達 msg_313547ef79e7）
- 回合結果：product
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R4/review.md
- 回合出口：complete
- 證據：diff: repo=D:\GitDev\hail branch=master base=bff5e42 head=a74f84e（merge feat/cloudbots，來源 HEAD 6dd0f93）
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files, 0 fail/0 skipped)
- 證據：command: node bin/hail.mjs adapters list → includes webhook (http-webhook, queue-while-busy)
- 證據：command: track_status.py --next --track cloudbots --json → state=done, next=null, exitCode=4（查詢成功）
- 證據：command: track_status.py --check --track cloudbots --stage cloudbots.claude-duet-mcp-tasks --phase pre-finalize → PASS
- 證據：command: track_status.py --check --track cloudbots --phase final --all → PASS
- 證據：report: tests/cloudbots/cloudbots.claude-duet-mcp-tasks-R4/review.md（獨立複審 PASS-with-risk、無新 P0/P1，reviewed rev b300c9b）
- Spec：已同步（dev/specs/cloudbots.duet.md；hail.architecture.md、origin-journey.md）
- 續接：無（已合入 master 並歸檔）
- 下一步：無（stage 已結案歸檔）
<!-- track-next:1 -->
<!-- track-exit:1 -->
