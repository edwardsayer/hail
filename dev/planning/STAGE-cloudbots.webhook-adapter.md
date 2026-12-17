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
---
# Stage: cloudbots.webhook-adapter — 出站 `webhook` Harness Adapter 與 HMAC 回呼契約

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：R1 全部工項與 PoC-1 已完成（`feat/cloudbots` commit `9466439`），待 `hail-main` 將 `feat/cloudbots` 合入 `master` 後執行 finalize
- 阻塞：無（僅剩保留關卡：主線整合）
- 下一步：待主線整合後執行 finalize（末輪／`status: done`／歸檔／`TRACK`／commit）
- 最後更新：2026-12-17（R1）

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
