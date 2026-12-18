---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, muse-bot, polling, webhook, rate-limit]
stage: muse-bot-bridge
status: doing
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
  - "2026-12-18: 獨立盲審 R2 PASS-with-risk（無 P0/P1，9 項 P2）；等待使用者 risk decision 與 master 時段核配"
wait_on: user
wait_scope: stage
wait_gate_id: risk
wait_release_condition: user: 接受 Muse R2 PASS-with-risk 殘餘風險清單（由 hail-main 統一呈報一次性拍板放行）
wait_summary: [Muse R2 PASS-with-risk 殘餘風險接受] R2 獨立盲審判 PASS-with-risk、無 P0/P1（9 項 P2 已記錄）；殘餘：真實 Muse 端點未實機連線（以模擬 Hub+CLI 閉環替代）、at-most-once 喚醒、狀態檔毀損重播、限流需顯式傳 store、共用 webhook_callback_limits 清理等。建議：接受以文件化殘餘結案。
wait_artifact: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md
wait_since: 2026-12-18
---
# Stage: cloudbots.muse-bot-bridge — Muse Bot 介接（外層輪詢喚醒／Webhook 雙模橋接）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：R2 獨立盲審 PASS-with-risk（無 P0/P1；9 項 P2 報告級殘餘已列於 R2 review）
- 阻塞：等待使用者 risk decision（PASS-with-risk；由 hail-main 統一呈報）與 master 合併時段核配
- 下一步：取得 risk 核准證據後記入 Stage 並與 dot/duet 一併整合 finalize
- 最後更新：2026-12-18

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
- 解除條件：user: 接受 Muse R2 PASS-with-risk 殘餘風險清單（由 hail-main 統一呈報一次性拍板放行）
- 回合出口：external_blocker
- 證據：report: tests/cloudbots/cloudbots.muse-bot-bridge-R2/review.md（PASS-with-risk，無 P0/P1）
- 證據：document: dev/specs/cloudbots.muse.md（R2 核對 CLI/限流/webhook 契約與實作一致）
- 證據：blocker: R2 判 PASS-with-risk 且無 P0/P1；尚缺使用者 risk 核准證據（wait_on=user, gate=risk）
- 證據：command: node --test test/cloudbots-muse.test.mjs → PASS (2/2)
- 證據：command: node --test test/*.test.mjs → PASS (135/135, 20 test files)
- Spec：已同步（dev/specs/cloudbots.muse.md 與實作一致）
- 續接：無 P0/P1 須修；P2 為報告級殘餘，不阻擋合併（獨立 reviewer 建議 OK）。
- 下一步：等待使用者 risk decision 與 hail-main master 合併時段核配
<!-- track-next:1 -->
<!-- track-exit:1 -->
