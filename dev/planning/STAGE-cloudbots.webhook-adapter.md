---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, webhook, harness, hmac, poc]
stage: webhook-adapter
status: todo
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
---
# Stage: cloudbots.webhook-adapter — 出站 `webhook` Harness Adapter 與 HMAC 回呼契約

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：已獲使用者核准啟動，待 `hail-cloudbots` 於 `D:\GitDev\hail-wt-cloudbots`（`feat/cloudbots`）接手實作
- 阻塞：無
- 下一步：於 `D:\GitDev\hail-wt-cloudbots` 執行 `track-ingest` 接手，設計 Webhook Bot 節點註冊格式、`webhook` Harness Adapter 與回呼驗簽（對齊 Hybrid Local Gateway 回呼入站模型）
- 最後更新：2026-12-17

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
- [ ] 設計 Webhook Bot 節點註冊格式與安全憑證讀取（不寫入 repo）
- [ ] 實作出站 `webhook` Harness Adapter（`deliver()` HTTP POST、HMAC 簽章、`accepted_by_transport` 映射）
- [ ] 實作入站 callback 驗簽與 `ask_id` / `hop_count` Loop Guard 銜接
- [ ] 更新 `dev/adapters-status.md` 並完成 PoC-1 模擬 HTTP Bot 自動化測試

## 4. DoD 出口標準
- 本機 Agent 可透過 `hail ask <bot-alias> ...` 觸發外部 HTTP Webhook Bot 並於回呼後喚醒原視窗。
- HTTP 失敗不會偽標 `accepted_by_transport`，且無 secret 洩漏於錯誤訊息或 log 中。
- `node --test test/*.test.mjs` 全數通過。
