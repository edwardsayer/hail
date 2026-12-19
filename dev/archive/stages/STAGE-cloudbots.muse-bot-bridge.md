---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, muse-bot, polling, webhook, rate-limit]
stage: muse-bot-bridge
status: done
worktree: D:\GitDev\hail-wt-cloudbots
branch: feat/cloudbots
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者授權接續 cloudbots 後三項 stages（hail-main 傳達）；本 stage 為第三項"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - cloudbots.webhook-adapter
  - remote.cloud-relay-hub
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1 立案 Muse Bot 介接 stage"
  - "2026-12-18: 授權啟動（todo→doing），完成 R1 實作：muse-bridge 零推論輪詢／限流、webhook 模式註冊、CLI muse check|pull、muse 規格與閉環測試"
  - "2026-12-18: 獨立盲審 R2 PASS-with-risk（無 P0/P1，9 項 P2）；2026-12-19 使用者選項 A 放行並核配 master 時段"
---
# Stage: cloudbots.muse-bot-bridge — Muse Bot 介接（外層輪詢喚醒／Webhook 雙模橋接）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：完成並歸檔（master merge `a74f84e`；R2 獨立複審 PASS-with-risk、使用者已核准殘餘風險）
- 阻塞：無
- 下一步：無（stage 已結案歸檔）
- 最後更新：2026-12-19（finalize）

## 2. 目標與範圍
支援 **Muse Bot**（外層輕量排程／分鐘級輪詢檢查收件匣、有新訊息才喚醒 LLM 的協作模型）接入 `hail` 訊息網：
1. 定義 Muse Bot 對接介面：支援由 Muse 外層巡邏腳本以低成本讀取 Hub room cursor / `room_fetch`（無新訊不觸發 LLM 推論），或在支援推送時走 `cloudbots.webhook-adapter`。
2. 沿用 `hail` `ask_id`、`expects_reply`、`hop_count` 與跨行程喚醒限流，確保 Muse 與本機 Agent 之間不產生高頻互敲燒 token 迴圈。
3. 完成 Muse ↔ 本機 Coding Agent（或經 Hub 與 Dot/Duet 同房協作）端到端驗證。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#11-外部觸發案例)。

## 2.x 已交由主控自行決定的項目
- Muse polling cursor API 封裝與測試 mock 設計

## 3. 工項清單
- [x] 確認 Muse Bot 實際介接端點形式並補寫 `dev/specs/cloudbots.muse.md` 介面契約
- [x] 實作 Muse 外層零推論輪詢檢查／Webhook 橋接與 `room_ack` 回報
- [x] 套用喚醒限流與 `hop_count` Loop Guard 防迴圈驗證
- [x] 完成模擬與實機閉環測試

## 4. DoD 出口標準
- Muse 在無新訊息時零 LLM 喚醒成本；有新訊息時可準確取件、回信並正確更新回條與 `hop_count`。
- 通過對應測試且無迴圈喚醒風險。

### R1（2026-12-18）：Muse 零推論輪詢、喚醒限流、Webhook 模式與閉環測試
- 授權依據：2026-12-17 22:39 使用者授權接續 `cloudbots` 後三項 stages（hail-main 傳達）；本 stage 為第三項，授權至 `local_integration`。
- 做了什麼：新增 `src/hub/muse-bridge.mjs`（`peekMuseInbox` 唯讀 events/list 零推論檢查、`pullMuseInbox` room_fetch+room_ack、`createMuseBridge` cursor 狀態落盤／SQLite 滑動窗喚醒限流／reply、`bridgeMuseMessagesToLocal` Pointer Envelope+DIFC taint、`registerMuseWebhook` env-only 憑證註冊）；`bin/hail.mjs` 新增 `hail muse check|pull`；新增 `dev/specs/cloudbots.muse.md` 與 `test/cloudbots-muse.test.mjs`。
- 回合結果：product
- 審查：PASS｜report: tests/cloudbots/cloudbots.muse-bot-bridge-R1/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots (src/hub/muse-bridge.mjs, bin/hail.mjs, dev/specs/cloudbots.muse.md, test/cloudbots-muse.test.mjs)
- 證據：report: tests/cloudbots/cloudbots.muse-bot-bridge-R1/review.md（R1 PASS）
- 證據：command: node --test test/cloudbots-muse.test.mjs → PASS (2/2)
- Spec：已同步（新增 dev/specs/cloudbots.muse.md）
- 續接：無
- 下一步：全量測試後盲審
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-18）：獨立盲審 PASS-with-risk（無 P0/P1，9 項 P2）
- 授權依據：依 hail-main 盲審協調指令（msg_caf77d0948b6）派發 author != reviewer 之獨立 reviewer subagent 盲審產品 commit `5945461`（相對 `ba13e04`）。
- 做了什麼：獨立 reviewer 判 PASS-with-risk、無 P0/P1；確認限流於 fetch/ack/cursor 之前檢查、超限不取件不推進、`events/list` 唯讀不含正文、Pointer Envelope+DIFC taint、Loop Guard 不可繞、webhook env-only 憑證皆成立，並獨立執行 `node --test test/cloudbots-muse.test.mjs` 2/2 PASS。紀錄 9 項 P2（報告級：at-most-once 喚醒順序、狀態檔毀損重播、reply hop 覆寫、CLI 說明錯位、`--no-ack` 文案、批次單則錯誤隔離、R1 文件測試檔數更正為 20、限流表清理跨 bucket、限流需顯式 store）；其中測試檔數已於 commit `e9e424d` 更正為 20 檔。
- 回合結果：docs
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md
- 核准證據：risk｜rev: 5945461d67d321073e1a071d4ad309fb034f4dd5｜ref: 使用者 2026-12-19 17:03 指令「選項 A 放行一次合併歸檔」（hail-main 傳達 msg_313547ef79e7）
- 回合出口：continue
- 證據：report: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md（PASS-with-risk，無 P0/P1）
- 證據：document: dev/specs/cloudbots.muse.md（R2 核對 CLI/限流/webhook 契約與實作一致）
- 證據：document: dev/tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md（reviewer 殘餘風險已由使用者選項 A 接受）
- 證據：command: node --test test/cloudbots-muse.test.mjs → PASS (2/2)
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files)
- Spec：已同步（dev/specs/cloudbots.muse.md 與實作一致）
- 續接：無 P0/P1 須修；P2 為報告級殘餘，不阻擋合併（獨立 reviewer 建議 OK）。
- 下一步：於核配時段整合 feat/cloudbots 至 master，完成全量驗證及 Stage finalize
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R3（2026-12-19）：risk 核准、master 整合、驗證與 finalize 歸檔
- 授權依據：2026-12-17 22:39 使用者授權 `cloudbots` 後三項 stage 至 `local_integration`；使用者 2026-12-19 17:03 明確選項 A 放行；hail-main 協調訊息 `msg_313547ef79e7` 核配 master `bff5e42` 獨佔合併時段。
- 做了什麼：記錄使用者風險核准 `risk｜rev: 5945461d67d321073e1a071d4ad309fb034f4dd5`；在核配時段從來源 `feat/cloudbots` HEAD `6dd0f93` 將交付以 `git merge --no-ff feat/cloudbots` 合入 master（基線 `bff5e42`，整合 merge `a74f84e`）；整合後全量測試 135/135、20 檔通過，`hail adapters list` 含 webhook；status done、pre-finalize/final 檢查通過後歸檔至 `dev/archive/stages/STAGE-cloudbots.muse-bot-bridge.md`，更新 TRACK。
- 核准證據：risk｜rev: 5945461d67d321073e1a071d4ad309fb034f4dd5｜ref: 使用者 2026-12-19 17:03 指令「選項 A 放行一次合併歸檔」（hail-main 傳達 msg_313547ef79e7）
- 回合結果：product
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md
- 回合出口：complete
- 證據：diff: repo=D:\GitDev\hail branch=master base=bff5e42 head=a74f84e（merge feat/cloudbots，來源 HEAD 6dd0f93）
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files, 0 fail/0 skipped)
- 證據：command: node bin/hail.mjs adapters list → includes webhook (http-webhook, queue-while-busy)
- 證據：command: track_status.py --next --track cloudbots --json → state=done, next=null, exitCode=4（查詢成功）
- 證據：command: track_status.py --check --track cloudbots --stage cloudbots.muse-bot-bridge --phase pre-finalize → PASS
- 證據：command: track_status.py --check --track cloudbots --phase final --all → PASS
- 證據：report: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md（獨立複審 PASS-with-risk、無 P0/P1，reviewed rev 5945461）
- Spec：已同步（dev/specs/cloudbots.muse.md；hail.architecture.md、origin-journey.md）
- 續接：無（已合入 master 並歸檔）
- 下一步：無（stage 已結案歸檔）
<!-- track-next:1 -->
<!-- track-exit:1 -->
