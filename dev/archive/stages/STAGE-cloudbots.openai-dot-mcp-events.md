---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, openai-dot, mcp-events, fetch-by-id]
stage: openai-dot-mcp-events
status: done
worktree: D:\GitDev\hail-wt-cloudbots
branch: feat/cloudbots
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者授權接續 cloudbots 後三項 stages（hail-main 傳達）；本 stage 為第一項"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
depends_on:
  - remote.cloud-relay-hub
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1/§2.1 立案 OpenAI Dot 介接 stage"
  - "2026-12-18: 使用者授權啟動（todo→doing），完成 R1 實作：hub MCP token 認證邊界、events-client 參考實作、Dot 端到端測試與 dot 規格"
  - "2026-12-18: 獨立盲審 R2 FAIL（P1-1 cursor 提前推進）；R3 修正並補測後複審 PASS（commit e9e424d）"
---
# Stage: cloudbots.openai-dot-mcp-events — OpenAI Dot 介接（Remote MCP `MCP Events` 與 Fetch-by-ID）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：完成並歸檔（master merge `a74f84e`；R3 獨立複審 PASS）
- 阻塞：無
- 下一步：無（stage 已結案歸檔）
- 最後更新：2026-12-19（finalize）

## 2. 目標與範圍
打通本機 `hail` 生態與 **OpenAI Dot（ChatGPT Remote MCP Agent）** 的雙向協作：
1. 驗證並文件化 Dot 對接 `remote.cloud-relay-hub` 之 `io.modelcontextprotocol/events`（`events/subscribe` / `events/stream` / `events/poll`）連接契約與認證邊界。
2. 對齊門鈴通知（Pointer Envelope 攜帶 `message_id` / `ask_id`）→ Dot 呼叫 `room_fetch(message_id)` 讀取原文 → 回報 `room_ack` 的完整回條生命週期。
3. 驗證 Dot 與本機 Coding Agent（Pi / Agy / Claude / Codex）跨網問答、`hop_count` 防迴圈與離線補收。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#11-外部觸發案例)。

## 2.x 已交由主控自行決定的項目
- Dot 專用 Room 權限與訂閱過濾參數建議值
- 模擬 MCP Events Client 整合測試腳本

## 3. 工項清單
- [x] 補齊 Dot 連接 `cloud-relay-hub` 之 Remote MCP 認證與 `MCP Events`（SEP-3415）訂閱規格
- [x] 驗證 Dot 收到門鈴事件後呼叫 `room_fetch` 並推進 `room_ack` / `fetched_by_agent`
- [x] 驗證 Dot ↔ 本機 Agent 雙向 `ask`/`reply` 與 `hop_count` 斷路器
- [x] 撰寫 Dot 介接操作指南（置於 `dev/specs/`）與整合驗證測試

## 4. DoD 出口標準
- 本機 `hail ask` 可透過 Hub 觸發 Dot 訂閱事件並回收回覆；Dot 主動發訊亦可透過 `mcp2cli` 喚醒本機 Agent。
- 端到端測試／實機驗證紀錄齊備，且無明文憑證留存 repo。

### R1（2026-12-18）：Dot 介接認證邊界、MCP Events 參考客戶端與端到端測試
- 授權依據：2026-12-17 22:39 使用者授權接續 `cloudbots` 後三項 stages（hail-main 傳達）；本 stage 為第一項，授權至 `local_integration`。
- 做了什麼：`src/hub/server.mjs` 新增可選 `mcpToken`（`HAIL_HUB_MCP_TOKEN`／`hail hub serve --mcp-token-env`）認證邊界並於 `/health` 回報 `mcp_auth`；新增 `src/hub/events-client.mjs`（Dot 參考客戶端：subscribe/poll/stream、Pointer Envelope 門鈴不含正文、`room_fetch` → `room_ack`、`room_send` 回覆、cursor 補收）；新增 `dev/specs/cloudbots.dot.md` 與 `test/cloudbots-dot.test.mjs`（認證 401、門鈴取件回條、task completed、hop_count 遞增與 Loop Guard、離線補收、Dot 主動發訊經 mcp relay 喚醒本機並帶 DIFC taint）。
- 回合結果：product
- 審查：PASS｜report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R1/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots (src/hub/server.mjs, src/hub/events-client.mjs, src/hub/protocol.mjs, bin/hail.mjs, dev/specs/cloudbots.dot.md, test/cloudbots-dot.test.mjs)
- 證據：report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R1/review.md（R1 PASS）
- 證據：command: node --test test/cloudbots-dot.test.mjs → PASS (2/2)
- Spec：已同步（新增 dev/specs/cloudbots.dot.md）
- 續接：無
- 下一步：全量測試後盲審
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-18）：獨立盲審 FAIL（cursor 提前推進、缺 taint 外流測試）
- 授權依據：依 hail-main 協調指令（msg_caf77d0948b6）暫緩 master 時段，於 worktree 派發 author != reviewer 之獨立 reviewer subagent 盲審產品 commit `72563ac`（相對基線 `72eba4b`）。
- 做了什麼：獨立 reviewer 判 FAIL：P1-1 `src/hub/events-client.mjs` 的 `poll()`／`receiveOnce()`／`openStream()` 在事件 fetch/ack/handler 處理完成前即推進 cursor，失敗重試會永久略過未處理事件；P2-1 `test/cloudbots-dot.test.mjs` 未驗證 tainted session 送往未授權目標被 `ifc_flow_blocked` 拒絕。
- 回合結果：docs
- 審查：FAIL｜report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R2/review.md
- 回合出口：continue
- 證據：report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R2/review.md（R2 獨立盲審 FAIL，P1-1／P2-1）
- Spec：無影響
- 續接：R2 findings 由 R3 修正（commit `e9e424d`）並送獨立複審。
- 下一步：修正 P1-1/P2-1 後送 R3 複審
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R3（2026-12-18）：修正 cursor checkpoint 與 taint 外流測試，獨立複審 PASS
- 授權依據：依 R2 reviewer findings 修正；工作依 2026-12-17 22:39 使用者授權與 hail-main 盲審協調指令（msg_caf77d0948b6）。
- 做了什麼：`src/hub/events-client.mjs` 分離 checkpointCursor（最後已處理）與 readCursor（raw poll 續傳），`receiveOnce` 逐筆事件在 fetch/ack 成功後才提交 checkpoint（`onBell` 明確 skip 仍提交），`openStream` 改為 onEvent 成功後提交；`test/cloudbots-dot.test.mjs` 新增 fetch 失敗後 cursor 不前進且重試可重播 2 則事件的測試，及以 markRead 使 localPi 取得 taint 後外流 `cloudhub/cloud-node` 被 `ifc_flow_blocked` 拒絕的測試（P2-1）；同步 `dev/specs/cloudbots.dot.md` checkpoint 語意。R3 獨立 reviewer focused 複審判 PASS，無新 P0/P1。
- 回合結果：product
- 審查：PASS｜report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R3/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=72563ac head=e9e424d (src/hub/events-client.mjs, test/cloudbots-dot.test.mjs, dev/specs/cloudbots.dot.md)
- 證據：command: node --test test/cloudbots-dot.test.mjs → PASS (2/2)
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files)
- 證據：report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R3/review.md（R3 PASS）
- Spec：已同步（dev/specs/cloudbots.dot.md checkpoint 語意）
- 續接：R2 P1-1／P2-1 已關閉；待與 duet/muse 一併申請 master 合併時段。
- 下一步：待 duet R3 複審完成後回報 hail-main 申請 master 合併時段
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R4（2026-12-19）：master 整合、驗證與 finalize 歸檔
- 授權依據：2026-12-17 22:39 使用者授權 `cloudbots` 後三項 stage 至 `local_integration`；依 hail-main 協調訊息 `msg_313547ef79e7`（使用者 2026-12-19 17:03 選項 A 放行、核配 master `bff5e42` 獨佔合併時段）。
- 做了什麼：在核配時段從來源 `feat/cloudbots` HEAD `6dd0f93` 將 Dot／Duet／Muse 交付以 `git merge --no-ff feat/cloudbots` 合入 master（基線 `bff5e42`，整合 merge `a74f84e`）；整合後全量測試 135/135、20 檔通過，`hail adapters list` 含 webhook；Dot R3 reviewer PASS，risk gate 不適用；status done、pre-finalize/final 檢查通過後歸檔至 `dev/archive/stages/STAGE-cloudbots.openai-dot-mcp-events.md`，更新 TRACK。
- 回合結果：product
- 審查：PASS｜report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R3/review.md
- 回合出口：complete
- 證據：diff: repo=D:\GitDev\hail branch=master base=bff5e42 head=a74f84e（merge feat/cloudbots，來源 HEAD 6dd0f93）
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files, 0 fail/0 skipped)
- 證據：command: node bin/hail.mjs adapters list → includes webhook (http-webhook, queue-while-busy)
- 證據：command: track_status.py --next --track cloudbots --json → state=done, next=null, exitCode=4（查詢成功）
- 證據：command: track_status.py --check --track cloudbots --stage cloudbots.openai-dot-mcp-events --phase pre-finalize → PASS
- 證據：command: track_status.py --check --track cloudbots --phase final --all → PASS
- 證據：report: tests/cloudbots/cloudbots.openai-dot-mcp-events-R3/review.md（獨立複審 PASS，reviewed rev e9e424d）
- Spec：已同步（dev/specs/cloudbots.dot.md；hail.architecture.md、origin-journey.md）
- 續接：無（已合入 master 並歸檔）
- 下一步：無（stage 已結案歸檔）
<!-- track-next:1 -->
<!-- track-exit:1 -->
