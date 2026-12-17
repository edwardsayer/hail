---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, webhook, harness, hmac, poc]
stage: webhook-adapter
status: doing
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
  - "2026-12-17: R5 明確拒絕 remote asker callback 並分離 callback persistence／wake receipt，待複審"
wait_on: external
wait_kind: local_integration
wait_scope: stage
wait_release_condition: external: hail-main merges reviewed feat/cloudbots HEAD 3738635 and R5 checkpoint into master
wait_summary: Webhook adapter, R4 atomic sliding-window guard, and R5 local callback boundary are implemented, reviewed PASS, and all 87 tests pass; awaiting hail-main integration before finalize
wait_artifact: dev/planning/STAGE-cloudbots.webhook-adapter.md
wait_since: 2026-12-17
---
# Stage: cloudbots.webhook-adapter — 出站 `webhook` Harness Adapter 與 HMAC 回呼契約

## 1. 現況摘要
- 進度：完成 6；移交 0
- 當前焦點：R4／R5 修正已通過全量 87/87 測試；R5 commit `3738635` 明確拒絕 remote asker callback 並分離 persistence／wake receipt，待複審
- 阻塞：無
- 下一步：主線整合完成後，在此 worktree 執行 finalize（status=done／歸檔／TRACK-cloudbots／最終規劃 commit）
- 最後更新：2026-12-17（R5）
- 阻塞：無
- 下一步：完成 R4 原子 duplicate 防護／滑動限流窗與 deterministic 測試、複審，之後再請 `hail-main` 整合最新分支並 finalize
- 最後更新：2026-12-17（R3）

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
- 解除條件：external: hail-main merges reviewed feat/cloudbots HEAD 3738635 and R5 checkpoint into master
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
