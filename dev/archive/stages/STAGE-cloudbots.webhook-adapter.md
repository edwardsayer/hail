---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, webhook, harness, hmac, poc]
stage: webhook-adapter
status: done
worktree: D:\GitDev\hail-wt-cloudbots
branch: feat/cloudbots
authorized_through: local_integration
authorization_ref: "2026-12-17 使用者開啟 hail-cloudbots 並指示往下續作"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/hail.architecture.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 自 cloud-relay-and-mcp-federation-proposal §4.2 階段一與 §5.3 轉換立案"
  - "2026-12-17: 使用者開啟 hail-cloudbots 並核准續作，轉為 todo 並配賦 feat/cloudbots worktree"
  - "2026-12-17: R1 完成 webhook adapter／HMAC callback／PoC-1（commit 9466439），已交付待主線整合"
  - "2026-12-17: 主線整合（b7a15cc）測試通過；覆核發現 callback wake-rate cap 缺口並由盲審 P1-1 確認"
  - "2026-12-17: callback 持久化 wake-rate cap／duplicate 防護完成（commit 8a4e262），待複審與重新整合"
  - "2026-12-17: R3 盲審 PASS（8a4e262）；複審提出跨 process 原子性與滑動時間窗建議，納入 R4 修正"
  - "2026-12-17: R4 原子 duplicate claim／sliding-window wake cap 完成（commit 7ecf5b5），盲審 PASS"
  - "2026-12-17: R5 明確拒絕 remote asker callback 並分離 callback persistence／wake receipt，盲審 PASS"
  - "2026-12-17: R6 同步 master 32e73c1 並加入 webhook DIFC taint（merge 838ed60）；部分 review PASS-with-risk 暴露 callback_filtered receipt 缺口"
  - "2026-12-17: R7 修正 policy-filter／remote-session／callback clock edge cases（commit 1788837），review PASS-with-risk；R8 收斂剩餘 findings"
  - "2026-12-17: R8 修正 tail DIFC taint bypass（commit 5d68e55）；複審發現 callback-filter test expected reason 漂移，納入 R9 對齊測試"
  - "2026-12-17: R10 PASS-with-risk；Stage diff/review trace 與重複 assertion 於 R11 收斂"
  - "2026-12-17: R11 Stage reviewer rows／diff evidence 與 test duplicate cleanup 完成（test commit f6c3a7f）；reviewer 提醒 summary stale，納入 R12 修正"
  - "2026-12-18: R12/R13 summary review PASS-with-risk；R14 對齊歷史產品 revision 與 diff evidence path"
  - "2026-12-18: 使用者核准 R14 殘餘風險（A 放行）；同步 master 5276175 並整合（merge 977d3ea），完成 finalize 歸檔"
---
# Stage: cloudbots.webhook-adapter — 出站 `webhook` Harness Adapter 與 HMAC 回呼契約

## 1. 現況摘要
- 進度：完成 11；移交 0
- 當前焦點：已完成並歸檔（merge `977d3ea`；來源 `feat/cloudbots` `17c449c`）
- 阻塞：無
- 下一步：無（已結案歸檔）
- 最後更新：2026-12-18（R15）

## 2. 目標與範圍
讓 `hail send` / `hail ask` 能直接呼叫外部 HTTP Webhook Bot（例如 Grok Bot 或自訂 Webhook Agent）：
1. 新增出站 `webhook` Harness Adapter（支援 `~/.hail/` 下註冊靜態／半靜態雲端 Bot 節點：`endpoint_url`、Auth Header / HMAC-SHA256 簽章、`callback_url` 或 Hub room）。
2. `deliver()` 發出 HTTP POST（攜帶 `message_id`、`ask_id`、`hop_count`、`max_hops` 與安全 payload），依 HTTP 回應映射為 `accepted_by_transport`（`accepted_at`）或 `failed`（保留重試資訊）。
3. 定義回呼驗簽與入站對應（透過本機／Hub callback 寫入本地 SQLite 並依 `ask_id` 喚醒原發訊本機 Agent）。
4. 完成 **PoC-1**：模擬 HTTP Webhook Bot 接收 `hail ask` 並回傳回覆，驗證既有本機測試無迴歸。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#53-webhook--雲端-bot-adapter-與-mcp2cli--cli2mcp-雙向介接)。

## 2.x 已交由主控自行決定的項目
- Webhook 節點設定檔位置（如 `~/.hail/webhooks.json`）與 CLI 管理子指令形狀
- HTTP timeout 與 HMAC header 格式細節

## 3. 工項清單
- [x] 設計 Webhook Bot 節點註冊格式與安全憑證讀取（不寫入 repo）
- [x] 實作出站 `webhook` Harness Adapter（`deliver()` HTTP POST、HMAC 簽章、`accepted_by_transport` 映射）
- [x] 實作入站 callback 驗簽與 `ask_id` / `hop_count` Loop Guard 銜接
- [x] 更新 `dev/adapters-status.md` 並完成 PoC-1 模擬 HTTP Bot 自動化測試
- [x] 實作 callback wake-rate cap 與 duplicate ask 防重播（TRACK-cloudbots 強制限制）
- [x] 將 duplicate ask claim 與 response insert 納入同一 SQLite 交易，改為 sliding-window rate cap，並補 deterministic reset／legacy migration tests
- [x] 限制 callback 僅接受本機 asker，並明確回報 callback persisted 與 local wake 結果
- [x] 接入 core DIFC：標記外部 webhook reply、讀取時 taint local session、阻擋未授權外流
- [x] policy-filtered callback 明確回 409／callback_persisted=false 並補測；拒絕未設定 machine 的 remote session；統一 atomic claim timestamp clock
- [x] 同步 core DIFC governance，將外部 webhook callback 標記 `external:webhook:<alias>` 並驗證讀取 taint／未授權外流攔截
- [x] 保證 `hail tail` 讀取 sensitivity-labeled webhook reply 後也 taint caller，防止 tail path 繞過 DIFC

## 4. DoD 出口標準
- 本機 Agent 可透過 `hail ask <bot-alias> ...` 觸發外部 HTTP Webhook Bot 並於回呼後喚醒原視窗。
- HTTP 失敗不會偽標 `accepted_by_transport`，且無 secret 洩漏於錯誤訊息或 log 中。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄
### R1（2026-12-17）：完成 cloudbots.webhook-adapter 全部工項與 PoC-1（已交付、待整合）
- 授權依據：2026-12-17 使用者開啟 hail-cloudbots 並核准續作 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；遵循 TRACK-cloudbots 限制（Pure Node.js 24 ESM 零第三方 runtime 依賴、Hybrid Local Gateway 模型、改動 adapter 前讀 `dev/adapters-status.md`、嚴禁明文 secret/token 入 repo、push/tag/發布為保留關卡）與工作目錄強制指示（全程於 `D:\GitDev\hail-wt-cloudbots`／`feat/cloudbots`，未修改 `D:\GitDev\hail` master）。
- 做了什麼：
  1. 設定與憑證：`src/adapters/webhook/config.mjs`（`~/.hail/webhooks.json` 節點 map；`auth` 只存 env 變數名 `secret_env`／`token_env`，`publicWebhookView()` 僅輸出 env 名稱，`addWebhook()` 強制顯式 auth）、`src/adapters/webhook/signature.mjs`（HMAC-SHA256 簽章單一實作：`x-hail-signature: sha256=HMAC-SHA256(secret, "<timestamp>.<rawBody>")`、`x-hail-timestamp` 5 分鐘容忍窗、`redactWebhookText()` 遮罩密鑰字面值與 URL query）。
  2. 出站 `webhook` Harness Adapter：`src/adapters/harness/webhook.mjs`（`deliver()` HTTP POST、`redirect: "manual"`、timeout、2xx→`accepted_by_transport`、非 2xx／逾時／網路錯誤／缺設定或密鑰→`failed` 並保留 `[http_500] … retryable=true|false` 重試資訊；`registerWebhookNode()` 以 `session_id=webhook:<alias>`、`harness=webhook` 寫入可定址 session row、alias 被佔用時回 `alias_conflict`），註冊進 `src/adapters/harness/registry.mjs`；`src/router.mjs` 補上 `failed` 與 inline `accepted_by_transport` 回條映射，`dispatchMessage()` 於 `delivery="failed"` 時回 `ok=false`。
  3. 入站 callback（可嵌入選配 Local Gateway 的模組，對齊 Hybrid Local Gateway 決策 #8）：`src/adapters/webhook/callback-server.mjs`（`createWebhookCallbackHandler()`／`startWebhookCallbackServer()`／`ingestWebhookCallback()`）：強制 `auth.type=hmac` 驗簽＋時間戳窗、`ask_id` 對帳（`unknown_ask`／`ask_target_mismatch`）、256KB body 上限、Pointer Envelope 門鈴寫入本地 SQLite 並以 `dispatchMessage()` 喚醒原發訊本機 Agent；`hop_count` 由 parent+1 推導（外部不可低報）、`max_hops` 沿用 parent，達上限 Loop Guard 強制 `expects_reply=false` 並回 `loop_guard_capped: true`。
  4. CLI：`bin/hail.mjs` 新增 `hail webhook add|ls|rm|serve`（`--url`／`--callback-url`／`--hmac-secret-env`／`--token-env`／`--header-name`／`--header-prefix`／`--no-auth`／`--timeout-ms`／`--port`／`--host`）；`hail webhook serve` 為 loopback（預設 127.0.0.1:8787）callback 端點。
  5. 測試與文件：新增 `test/webhook-adapter.test.mjs`（8 tests：簽章竄改／重放、設定與 secret 不落盤、HTTP 回應映射與 secret 不洩漏、Router 回條映射、PoC-1 `hail ask`→簽章 POST→簽章 callback→原發訊者被喚醒（Pointer Envelope→`hail read` 推進 `fetched_by_agent`）、callback 驗簽／授權／Loop Guard、`startWebhookCallbackServer` 預設接線、CLI 端到端）；同步 `dev/adapters-status.md`（§1.1/§1.2/§1.4/§4 缺口 #8/§7）、`dev/specs/hail.architecture.md`（實作現況與限制）、`dev/origin-journey.md`、`src/skill.mjs` 與 `skills/hail/SKILL.md`。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots (branch=feat/cloudbots) base=c4e1f5d head=9466439 (bin/hail.mjs, src/router.mjs, src/adapters/harness/registry.mjs, src/adapters/harness/webhook.mjs, src/adapters/webhook/config.mjs, src/adapters/webhook/signature.mjs, src/adapters/webhook/callback-server.mjs, src/skill.mjs, skills/hail/SKILL.md, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, test/webhook-adapter.test.mjs)
- 證據：command: node --test test/*.test.mjs → PASS (82/82, 0 fail, 0 skipped)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (8/8; 含 PoC-1 模擬 HTTP Webhook Bot 閉環)
- 證據：command: node bin/hail.mjs adapters list → lists `webhook (http-webhook, queue-while-busy)`
- 證據：command: `hail webhook serve --port 0 --json` smoke → listening on 127.0.0.1 + 404 unknown_webhook + SIGINT clean exit
- 證據：checkpoint: dev/planning/STAGE-cloudbots.webhook-adapter.md#1-現況摘要
- 解除條件：external: hail-main 將 feat/cloudbots 合入 master 或核准本軌操作 master 後執行 finalize 歸檔
- Spec：已同步（dev/adapters-status.md §1.4、dev/specs/hail.architecture.md 實作現況與限制、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：4 項工項與 DoD 已於 `D:\GitDev\hail-wt-cloudbots`（`feat/cloudbots`）完成（commit `9466439`），`node --test test/*.test.mjs` 82/82 通過；依工作樹隔離限制未修改 `D:\GitDev\hail`（`master`），待整合主線後執行 finalize（末輪／`status: done`／歸檔／`TRACK`／commit）。
- 下一步：待 `hail-main` 將 `feat/cloudbots` 合入 `master`（或核准由本軌執行合入）後完成 finalize 歸檔
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-17）：主線整合確認與跨 stage 限制覆核（發現 callback wake-rate cap 缺口）
- 授權依據：2026-12-17 使用者開啟 hail-cloudbots 並核准續作 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；依 `hail-main` 主線整合完成通知（msg_a1261ff58a31）與 `track-handoff` 執行整合後驗收。
- 做了什麼：確認 `hail-main` 於 `D:\GitDev\hail` 以 `git merge --no-ff feat/cloudbots` 合入來源 HEAD `7d40e37`（產品 commit `9466439` + R1 checkpoint）至整合前 master HEAD `c4e1f5d`（merge commit `b7a15cc`），合入後全量 `node --test test/*.test.mjs` 82/82 PASS 與 `hail adapters list` 含 `webhook`。finalize 覆核 TRACK-cloudbots 全軌限制時發現雙向 Bot 必須實施 wake rate cap，而 callback 尚未限流且同一已回覆 ask 可重複寫入；故不結案，依已授權範圍補齊安全限制後需再次整合。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail (branch=master) base=c4e1f5d head=b7a15cc (merged feat/cloudbots 7d40e37)
- 證據：command: node --test test/*.test.mjs → PASS (82/82, 0 fail, 0 skipped on master b7a15cc)
- 證據：finding: dev/planning/TRACK-cloudbots.md §限制要求雙向 Bot 強制 `hop_count` / `max_hops` 與喚醒速率上限；`b7a15cc` callback 缺 wake-rate cap，並允許同一已回覆 ask 再次 callback
- 審查：FAIL｜report: tests/cloudbots/cloudbots.webhook-adapter-R2/review.md
- 證據：checkpoint: dev/planning/STAGE-cloudbots.webhook-adapter.md#1-現況摘要
- Spec：待同步（新增 callback 持久化 wake-rate cap 與 duplicate ask 防護契約）
- 續接：既有 R1 產品差異已整合於 `b7a15cc`；尚需在此 worktree 補 callback rate limit／duplicate ask 防護、自動化測試及文件，再由 `hail-main` 合入增量差異。
- 下一步：實作 per-target-session SQLite 持久化限流（預設 5 次／60 秒）、拒絕已回覆 ask 的重播 callback，測試併發／重啟限流與 429／409 回應
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R3（2026-12-17）：補齊 callback 喚醒限流與防重播（複審 PASS，P2 建議續於 R4 收斂）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；依 TRACK-cloudbots 跨 stage 限制與盲審 finding P1-1（R2 report）補齊 webhook callback wake-rate cap。
- 做了什麼：`src/store.mjs` 新增 `webhook_callback_limits` migration table 與 `consumeWebhookCallbackSlot()`，以 `BEGIN IMMEDIATE` 原子限制每個原發訊 session 每 60 秒最多 5 次 callback，計數持久於 SQLite、跨 server／store 重啟；`src/adapters/webhook/callback-server.mjs` 在 dispatch 前消耗限流 slot、對已回覆 ask 回 409、超額回 429 + `Retry-After` 與 `retry_after_ms`；`test/webhook-adapter.test.mjs` 覆蓋 SQLite reopen 後限流仍有效、duplicate ask、並行請求最多一個取得 slot。同步 `dev/adapters-status.md`、`dev/specs/hail.architecture.md`、`dev/origin-journey.md`、`src/skill.mjs`、`skills/hail/SKILL.md`。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=7d40e37 head=8a4e262 (src/store.mjs, src/adapters/webhook/callback-server.mjs, test/webhook-adapter.test.mjs, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, src/skill.mjs, skills/hail/SKILL.md)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (8/8, 0 fail; includes concurrent cap and reopened SQLite)
- 證據：command: node --test test/*.test.mjs → PASS (82/82, 0 fail, 0 skipped)
- 審查：PASS｜report: tests/cloudbots/cloudbots.webhook-adapter-R3/review.md
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R3/review.md P1-1 已修並由 reviewer 確認；P2-1 跨 process duplicate race、P2-2 fixed-window burst、P2-4 deterministic reset test 納入 R4 收斂
- Spec：已同步（dev/adapters-status.md §1.4/§4 缺口 #8/§7、dev/specs/hail.architecture.md Webhook 實作現況、dev/origin-journey.md Wave 4、src/skill.mjs、skills/hail/SKILL.md）
- 續接：R3 commit `8a4e262` 通過 reviewer PASS，P1-1 關閉；複審的 P2-1／P2-2／P2-4 為本 stage 內可解的正確性與測試缺口，已授權續做，不等待新授權。
- 下一步：R4 將 callback duplicate claim 與 reply insert 放同一 SQLite transaction、改 sliding-window 限流並補 deterministic window reset test；文件說明 dispatch 失敗時已驗簽 callback 仍消耗 slot。
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R4（2026-12-17）：原子化 callback claim 並改為 sliding-window 限流（複審 PASS）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；依 R3 reviewer report `tests/cloudbots/cloudbots.webhook-adapter-R3/review.md` 的 P2-1／P2-2／P2-3／P2-4 建議，於既有 stage 授權內收斂跨 process duplicate race、fixed-window burst 與視窗測試缺口。
- 做了什麼：`src/router.mjs` 增加 `atomicReplyToId`／`callbackRateLimit` 路徑：同一 `BEGIN IMMEDIATE` 交易內 conditional-UPDATE claim parent ask、consume sliding-window slot、插入 Pointer reply row；claim／slot／message 任一失敗均 rollback，重複 ask 第二 process 回 409 且不消耗第二個 slot。`src/store.mjs` 以 `hit_times_json` timestamps 實作任意連續 60 秒最多 5 次的真正滑動窗、清除閒置 row，並以 `updated_at` 保守遷移既有固定窗資料。commit 後若本機 harness wake 失敗仍保留 slot（fail-closed）。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=8a4e262 head=7ecf5b5 (src/router.mjs, src/store.mjs, src/adapters/webhook/callback-server.mjs, test/webhook-adapter.test.mjs, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, src/skill.mjs, skills/hail/SKILL.md)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (11/11; sliding-window boundary/reset, legacy migration, multi-connection atomic claim, PoC-1)
- 證據：command: node --test test/*.test.mjs → PASS (85/85, 0 fail, 0 skipped)
- 審查：PASS｜report: tests/cloudbots/cloudbots.webhook-adapter-R4/review.md
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R4/review.md 確認 R3 P2-1／P2-2／P2-3／P2-4 已收斂；新增 P2-1 remote asker route 可繞過 local cap、P2-2 HTTP 200／body wake failure 語意，納入 R5 修正
- Spec：已同步（dev/adapters-status.md §1.4／§4 缺口 #8／§7、dev/specs/hail.architecture.md Wave 4、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：R4 commit `7ecf5b5` 通過 reviewer PASS。R5 對已設定 remote machine 的 asker 明確回 409，避免 remote／relay 路徑略過 local atomic cap；callback HTTP 200 將明確表示本地已持久化，`wake_ok` 回報後續 wake 狀態。
- 下一步：R5 已完成程式與測試，提交後送獨立複審，再通知 `hail-main` 重新整合
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R5（2026-12-17）：限制 callback asker 邊界並分離持久化／喚醒回條（複審 PASS，待重新整合）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；依 R4 reviewer report `tests/cloudbots/cloudbots.webhook-adapter-R4/review.md` 的 P2-1／P2-2 收斂 remote／relay bypass 與 callback response receipt 語意。
- 做了什麼：`src/adapters/webhook/callback-server.mjs` 對已設定 machine 的 remote asker 明確回 `409 remote_asker_unsupported`，避免 callback 繞過本機 atomic claim／wake-rate cap；成功驗簽並持久化後固定回 HTTP 200、`ok=true`、`callback_persisted=true`，以 `wake_ok`／`delivery` 獨立回報後續本機 Harness delivery，並剝除內部 `delivery_detail`。新增測試覆蓋 remote callback 不寫訊息／slot，以及 local wake failed 時回條仍標示已持久化、保留 rate slot 且不洩漏內部 detail。
- 回合結果：product
- 回合出口：external_blocker
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=7ecf5b5 head=3738635 (src/adapters/webhook/callback-server.mjs, test/webhook-adapter.test.mjs, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, src/skill.mjs, skills/hail/SKILL.md)
- 證據：blocker: awaiting hail-main integration of reviewed feat/cloudbots HEAD 3738635; feature code remains isolated from D:\GitDev\hail master
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (13/13, 0 fail)
- 證據：command: node --test test/*.test.mjs → PASS (87/87, 0 fail, 0 skipped)
- 審查：PASS｜report: tests/cloudbots/cloudbots.webhook-adapter-R5/review.md
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R5/review.md R4 P2-1 remote/relay bypass 與 P2-2 callback persistence／wake response 語意已修，無新 finding
- Spec：已同步（dev/adapters-status.md §1.4／§4 缺口 #8／§7、dev/specs/hail.architecture.md Wave 4、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：R1–R5 產品差異已完成並通過複審（R5 reviewed rev `3738635`）；R5 planning checkpoint 與 review reports 將隨本輪規劃 commit 一併提交，等待 `hail-main` 在 master `b7a15cc` 之後合入最新 feature branch HEAD。
- 下一步：通知 hail-main 整合最新 feat/cloudbots HEAD；merge 後再完成 R6 finalize／archive／TRACK 更新／最終 planning commit
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R6（2026-12-17）：同步最新 master 並接入 callback DIFC taint（部分盲審 PASS-with-risk，風險於 R7 修正）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；依 hail-main master 合併時段通知（msg_e5271cc6e1b7），於 `D:\GitDev\hail-wt-cloudbots` 同步 master `32e73c1`，保留 core security governance、remote mcp2cli、scheduler 與 adapter-hardening 能力。
- 做了什麼：在 `feat/cloudbots` 以 `git merge --no-ff 32e73c1` 同步 master（merge commit `838ed60`），解決 `router.mjs`、adapters-status、architecture、origin-journey 重疊；callback reply 加 `external:webhook:<alias>` sensitivity／taint，Pointer ingress 經 system callback 授權寫入訊息，Agent `hail read` 後 session taint，DIFC 阻擋對未授權 clean peer 外流。完整測試 112/112 通過。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=32e73c1 head=838ed60 (master sync merge with webhook DIFC ingress)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (13/13)
- 證據：command: node --test test/*.test.mjs → PASS (112/112, 0 fail, 0 skipped)
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R6/review.md (partial PASS-with-risk; actionable findings fixed in R7–R8)
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R6/review.md P2-1 policy-filtered callback incorrectly reported persisted; P2-2 unconfigured remote asker detection incomplete; P2-3 injected claim timestamp mismatch. All addressed in R7 and awaiting final review.
- Spec：已同步（dev/adapters-status.md／dev/specs/hail.architecture.md／dev/origin-journey.md include core DIFC, mcp2cli, scheduled callbacks, and webhook ingress）
- 續接：`838ed60` contains the reviewed DIFC ingress change; R6 partial review PASS-with-risk found response/remote edge cases, corrected by R7 before main integration.
- 下一步：R7 re-review exact feature head `1788837`, then integrate during allocated master slot
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R7（2026-12-17）：修正 policy-filtered callback receipt 與 remote session 邊界（PASS-with-risk，續 R8）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`；依 R6 partial review report 的 P2-1 policy-filtered persistence、P2-2 remote detection 與 P2-3 injected-clock 建議修正。
- 做了什麼：filtered／無 message id callback 改回 `409 callback_filtered`、`callback_persisted=false` 且不 claim／不扣 slot；remote source 以設定 machine 或本機 sender row 的 `remote` harness/capability 識別；atomic claim 使用 rate window 注入時鐘。提交 `1788837`。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=838ed60 head=1788837
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R7/review.md (PASS-with-risk findings fixed in R8–R10)
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R7/review.md 的 P2-1 test fixture 分判準、P2-2 same-room 契約、P2-3 tail taint、P2-4 policy reason 均於 R8 收斂，R8 final review 待完成
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (14/14)
- 證據：command: node --test test/*.test.mjs → PASS (113/113, 0 fail, 0 skipped)
- Spec：R7 已同步；R8 再補 policy-filtered reason 不洩漏、同房 callback 要求與 tail-taint。
- 續接：R6 P2-1／P2-2／P2-3 已由 R7 修正。R7 review 建議均在 R8 收斂：remote test 兩判準分測；跨房 asker 明確受限於和 webhook node 同房；`getTail()` taints caller；filtered reason 固定化。
- 下一步：完成 R8 複審後整合 master，然後 R9 finalize
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R8（2026-12-17）：補強 tail DIFC taint 與 callback policy-filter 回條（review FAIL，R9 對齊 test）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`；依 R7 reviewer report P2-3 修補 `hail tail` 讀取外部 sensitivity-labeled message 後未 taint caller 的 core security bypass。
- 做了什麼：`src/router.mjs:getTail()` 對回傳 message sensitivity／room labels 加入 caller session taint；PoC 測試驗證 `hail tail` 先看到 webhook callback，再向 clean peer 發訊會被 `ifc_flow_blocked` 阻擋。commit `5d68e55`；當時 full 113/113、webhook 14/14 通過。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=1788837 head=5d68e55 (src/router.mjs, test/webhook-adapter.test.mjs, DIFC docs)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (14/14 before final review)
- 證據：command: node --test test/*.test.mjs → PASS (113/113 before final review)
- 審查：FAIL｜report: tests/cloudbots/cloudbots.webhook-adapter-R8/review.md
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R8/review.md P1-1 HEAD test expected `room_isolation_blocked` while implementation correctly returns generic `policy_filtered`; P2-1 remote predicates needed independent fixtures.
- Spec：已同步（getTail sensitivity／room label taint 加入 read/drain/watch/tail contract）
- 續接：產品行為是 generic `callback_filtered`／`callback_persisted=false`；HEAD 測試仍用舊 reason，且 remote test 同時設定兩個 predicate，R9 修正測試並逐項鎖定。
- 下一步：R9 調整 policy-filtered reason assertion、分離 remote harness/capability fixtures，重跑 14/14 webhook + 113/113 full tests，再送複審
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R9（2026-12-17）：修正 callback filter response 與 remote predicate 測試（複審 PASS-with-risk，R10 收斂精度項）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`；依 R8 reviewer finding P1-1／P2-1 對齊 policy-filtered callback 外部契約與分拆 remote predicates。
- 做了什麼：`bec7b1a` 將產品 HTTP 409 reason 改為固定 `policy_filtered`（不向外洩漏具體 room/IFC reason），測試改斷言該固定值並確認不含 `room_isolation_blocked`；remote fixture 分別覆蓋 `harness=pi, capabilities=[remote]` 與 `harness=remote, capabilities=[]`。
- 回合結果：product
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R9/review.md
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=5d68e55 head=bec7b1a (src/adapters/webhook/callback-server.mjs, test/webhook-adapter.test.mjs, adapter/architecture/origin/skill docs)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (14/14, 0 fail)
- 證據：command: node --test test/*.test.mjs → PASS (113/113, 0 fail, 0 skipped)
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R9/review.md (PASS-with-risk precision/test findings addressed in R10)
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R9/review.md P2-1 R8 report history wording、P2-2 parent.message room comparison text precision、P2-3 legacy remote reply-row symmetry assertion，續於 R10 修整
- Spec：已同步（adapters-status §1.4、architecture、origin-journey、SKILL files；R10 補精確 parent room 比對規則）
- 續接：R9 的 reviewer PASS-with-risk finding 指出 `bec7b1a` 更改了產品 reason 行為（不是只有測試調整）；R10 將 Stage 歷程描述修正，並補測試對稱斷言與 same-room 精確文字。
- 下一步：完成 R10 review report path/docs/test refinement，重跑 test suites 並送 R10 final reviewer
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R10（2026-12-17）：補足 callback parent-room 契約精度與 remote reply-row assertion（複審 PASS-with-risk）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`；依 R9 reviewer P2-2／P2-3 建議補精確 parent room 比對說明並增加等價安全 assertion；更正 R8／R9 歷史變更描述。
- 做了什麼：文件明確說明 callback 比對已持久化 parent message room 與原 asker session room；即使 asker、node 同房，若 ask 顯式用不一致 `--room` 加 `--cross-room`，callback 仍受 Room policy 過濾。測試為 `legacy-remote` case 補 reply-row count=0 斷言；Stage 更正 R8 report 的歷史敘述，記明 `bec7b1a` 將對外 policy reason 改為固定 `policy_filtered`。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=bec7b1a head=4d6e873 (dev/planning/STAGE-cloudbots.webhook-adapter.md, dev/tests/cloudbots/cloudbots.webhook-adapter-R6/review.md, dev/tests/cloudbots/cloudbots.webhook-adapter-R7/review.md, dev/tests/cloudbots/cloudbots.webhook-adapter-R8/review.md, dev/tests/cloudbots/cloudbots.webhook-adapter-R9/review.md, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, skills/hail/SKILL.md, src/skill.mjs, test/webhook-adapter.test.mjs)
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R10/review.md
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (14/14, 0 fail)
- 證據：command: node --test test/*.test.mjs → PASS (113/113, 0 fail, 0 skipped)
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R10/review.md P1-1 self-referential diff range、P1-2 missing R9/R10 review rows、P2-1 duplicate reply-row assertion，於 R11 修正
- Spec：已同步（dev/adapters-status.md §1.4、dev/specs/hail.architecture.md Wave 4、dev/origin-journey.md、SKILL files）
- 續接：R10 reviewer 的 P1 diff range／review rows 與 P2 duplicate assertion 已在 R11 修正；R10 PASS-with-risk report 與 R9 PASS-with-risk report 均已被追蹤。
- 下一步：R11 整理已提交；待 reviewer 審查精確 R11 checkpoint HEAD，PASS 後申請新 master slot
<!-- track-next:1 -->
<!-- track-exit:1 -->
### R11（2026-12-17）：修正 Stage review trace 與 remote assertion 重複（PASS-with-risk，續 R12）
- 授權依據：2026-12-17 使用者原授權 `cloudbots.webhook-adapter`；依 R10 reviewer report P1-1／P1-2／P2-1 修正 R10 自指 diff range、補 R9/R10 格式化審查行並移除重複 reply-row assertion。
- 做了什麼：Stage R10 diff 證據改為 `bec7b1a..4d6e873` 並列明 11 個實際變更路徑；R9/R10 review verdict 與 reports 正式記錄；`legacy-remote` reply-row count assertion 去除重複。test fix 已提交 `f6c3a7f`，Stage/report checkpoint 為 `e8e7a78`。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=4d6e873 head=e8e7a78 (STAGE/R10 report/test evidence checkpoint)
- 證據：command: track_status --check --track cloudbots --stage cloudbots.webhook-adapter → PASS (warnings were interim PASS-with-risk records)
- 證據：command: node --test test/webhook-adapter.test.mjs → PASS (14/14)
- 證據：command: node --test test/*.test.mjs → PASS (113/113, 0 fail, 0 skipped)
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R11/review.md
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R11/review.md P2 Stage §1 summary still described R10 and needs update to current R12 state
- Spec：R11 僅 stage trace／review reports／test cleanup；產品 specs 不變。
- 續接：R11 reviewer PASS-with-risk 的唯一 finding 為摘要過時，無產品或測試缺口；R12 更新現況摘要與下一步後再做 final track check。
- 下一步：R12 更新 §1 焦點／下一步／last updated，重跑 track-status checks，獨立 review summary checkpoint；之後重新申請 master slot
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R12（2026-12-18）：更新現況摘要並準備重新申請 master slot（複審 PASS-with-risk，R13/R14 修正追溯精度）
- 授權依據：2026-12-17 使用者核准 `cloudbots.webhook-adapter` 至 local integration；依 R11 reviewer finding 更新 Stage 現況／續接文字，不擴大產品範圍。
- 做了什麼：提交 R12 planning checkpoint 與 R11 report（`497dcf9`）；當時 §1 摘要記錄 master `32e73c1`／merge `838ed60`、產品 code revisions `1788837`／`5d68e55`／`bec7b1a`，並說明等待新 master slot。
- 回合結果：docs
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R12/review.md
- 回合出口：continue
- 證據：document: dev/planning/STAGE-cloudbots.webhook-adapter.md#1-現況摘要 (summary reflects product revisions and current slot state)
- 證據：diff: repo=D:\GitDev\hail-wt-cloudbots branch=feat/cloudbots base=e8e7a78 head=497dcf9 (dev/planning/STAGE-cloudbots.webhook-adapter.md, dev/tests/cloudbots/cloudbots.webhook-adapter-R11/review.md)
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R11/review.md (R11 PASS-with-risk; stale summary finding)
- 證據：command: track_status --check --track cloudbots --stage cloudbots.webhook-adapter → PASS (intermediate PASS-with-risk warnings)
- Spec：無影響（R12 只改 Stage checkpoint／report，不改產品規格）
- 續接：R12 review 的 §1 product revision／checkpoint trace finding 由 R13/R14 核對與修正。
- 下一步：R13/R14 修正追溯資料後完成 final Stage reviewer，再申請 master slot
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R13（2026-12-18）：核對 R12 summary 與 reviewer findings（複審 PASS-with-risk，精度修正續 R14）
- 授權依據：2026-12-17 使用者授權 `cloudbots.webhook-adapter` 至 local_integration；依 R12 reviewer findings 核對 §1 product revision／checkpoint 說明及 R12 evidence path。
- 做了什麼：R13 reviewer report PASS-with-risk；R13 修正 §1，列出產品 revisions `1788837`／`5d68e55`／`bec7b1a` 且不寫 live HEAD。reviewer 指出 R12 `做了什麼` 尚需重述完整 revision list，並建議 R12 diff row 精確列出 Stage＋R11 report；R14 完成兩項追溯修正。
- 回合結果：docs
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R13/review.md
- 回合出口：continue
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R13/review.md（R12 trace／summary 精度 findings）
- 證據：document: dev/planning/STAGE-cloudbots.webhook-adapter.md#R12-R13
- Spec：無影響（僅 Stage evidence／摘要修正）
- 續接：R13 report 的 P2-1／P2-2／P2-3 已逐條核對 repo 現況；R14 保留可定位的 R12 diff range 並更正文案。
- 下一步：R14 reviewer PASS 後向 hail-main 申請新 master slot
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R14（2026-12-18）：更正 R12/R13 trace 並等待 PASS-with-risk 核准
- 授權依據：2026-12-17 使用者核准 `cloudbots.webhook-adapter` 至 local_integration；依 R12/R13 reviewer reports 更正文案與 path refs，依 `track-handoff` PASS-with-risk 規則等待使用者風險接受。
- 做了什麼：R12 `做了什麼` 列全產品 revisions `1788837`／`5d68e55`／`bec7b1a`、master sync `32e73c1`／merge `838ed60` 與 checkpoint `497dcf9`；R12 增加 `e8e7a78..497dcf9` 的 Stage＋R11 report 兩檔 diff evidence；R13 reviewer report 與實際 Stage 對照結果併陳，避免覆寫 reviewer 原判詞。
- 回合結果：blocked
- 審查：PASS-with-risk｜report: tests/cloudbots/cloudbots.webhook-adapter-R14/review.md
- 解除條件：user: 明確接受 R14 PASS-with-risk 報告所列殘餘並提供 risk approval evidence
- 回合出口：external_blocker
- 證據：document: dev/planning/STAGE-cloudbots.webhook-adapter.md#R12-R14 (product revision, checkpoint and reviewer-trace corrections)
- 證據：blocker: R14 reviewer verdict is PASS-with-risk; no risk approval evidence exists, so track-system does not release the reviewer report_pass wait
- 證據：finding: tests/cloudbots/cloudbots.webhook-adapter-R14/review.md 的 P2-1／P2-2 敘述與同報告 Correct 表及 `git show 520aacd:dev/planning/STAGE-cloudbots.webhook-adapter.md` 矛盾；實際 §1／R12 body 已列 `1788837`／`5d68e55`／`bec7b1a`，R12 diff row `e8e7a78..497dcf9` 亦含 Stage＋R11 report。此為 report 內部矛盾，非未修 Stage finding。
- 證據：report: tests/cloudbots/cloudbots.webhook-adapter-R14/review.md（reviewed rev `520aacd`；PASS-with-risk residuals）
- 證據：command: track_status --check --track cloudbots --stage cloudbots.webhook-adapter → PASS with non-blocking gate-format／stage-too-long warnings
- 待決摘要：[Webhook R14 PASS-with-risk 風險接受] R14 reviewer 對 Stage checkpoint 判 PASS-with-risk；track-handoff 要求 risk approval 才能釋放 reviewer gate。記錄的殘餘為：① 無 HMAC nonce cache（同 ask duplicate 由 atomic claim／rate cap 擋下）；② 真實外部 Bot 未實機驗證（本 stage DoD 是 mock Bot PoC）；③ `hail webhook serve` 無常駐 Supervisor（Gateway 由宿主管理）；④ webhook callback 限同房，不繼承 `--cross-room`。選項：A 核准以目前 Stage DoD 與文件化限制結案，之後重新申請 master slot；B 不核准，指定要在此 stage 追加的 mitigation（需重新評估範圍與驗收）。建議：A，前三項屬本 stage PoC／選配 Gateway 邊界，重播與喚醒另受 atomic ask claim／sliding rate cap 保護，跨房限制已明文記錄。
- 檢視目標：dev/tests/cloudbots/cloudbots.webhook-adapter-R14/review.md
- Spec：無影響（R14 僅修正 Stage/R12-R13 trace）
- 續接：R14 reviewer 未發現產品碼或測試缺陷；其 Stage P2-1／P2-2 與受審 repo 事實矛盾，已如實並陳。Track-handoff 仍要求對 PASS-with-risk 殘餘明確 risk approval；未取得之前不釋放 report_pass、不寫 master、不宣告 done。
- 下一步：取得 user risk decision 後，若核准則記 `核准證據：risk` 並重新申請 master slot；若不核准則依指示評估額外 mitigation
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R15（2026-12-18）：使用者風險核准、主線整合與 finalize 歸檔
- 授權依據：2026-12-17 使用者核准 `cloudbots.webhook-adapter`（`authorized_through: local_integration`）；2026-12-18 07:41 使用者拍板接受 R14 殘餘風險（A 放行）；依 hail-main 協調指令（msg_8693faf2fb2d）核配 master `5276175` 獨佔合併時段完成整合與 finalize。
- 核准證據：risk｜rev: 520aacd｜ref: 使用者 2026-12-18 07:41 明確拍板「R14 PASS-with-risk 殘餘風險拍板 -- A 放行」（hail-main 傳達 msg_8693faf2fb2d）
- 做了什麼：在 worktree 合併 master `5276175` 並解決 `dev/origin-journey.md`／`dev/specs/hail.architecture.md` 衝突（merge commit `17c449c`，全量 129/129 通過）；於核配時段在 `D:\GitDev\hail` 執行 `git merge --no-ff feat/cloudbots`（整合前 master `5276175`，merge commit `977d3ea`），重跑 `node --test test/*.test.mjs` 129/129 與 `hail adapters list` 含 `webhook`；清除 wait_on=user、`status: done`、通過 pre-finalize 檢查後歸檔至 `dev/archive/stages/STAGE-cloudbots.webhook-adapter.md` 並更新 `dev/planning/TRACK-cloudbots.md`。
- 回合結果：product
- 回合出口：complete
- 證據：diff: repo=D:\GitDev\hail (branch=master) base=5276175 head=977d3ea (merge feat/cloudbots 17c449c: webhook adapter, atomic callback rate cap, DIFC taint, tests/docs)
- 證據：command: node --test test/*.test.mjs → PASS (129/129, 0 fail, 0 skipped on master 977d3ea; 17 test files)
- 證據：command: node bin/hail.mjs adapters list → includes webhook (http-webhook, queue-while-busy)
- 證據：command: track_status.py --check --track cloudbots --stage cloudbots.webhook-adapter --phase pre-finalize → PASS
- 證據：command: track_status.py --check --track cloudbots --phase final --all → PASS
- Spec：已同步（dev/adapters-status.md §1.4／§4／§7、dev/specs/hail.architecture.md、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：本 stage 已合入 `master`（`977d3ea`）並歸檔至 `dev/archive/stages/STAGE-cloudbots.webhook-adapter.md`，無未完項。
- 下一步：無（本 stage 已結案；後續依 2026-12-17 22:39 使用者授權，釋出 master 時段後於 D:\GitDev\hail-wt-cloudbots 依序推進 `cloudbots.openai-dot-mcp-events` -> `cloudbots.claude-duet-mcp-tasks` -> `cloudbots.muse-bot-bridge`）
<!-- track-next:1 -->
<!-- track-exit:1 -->
