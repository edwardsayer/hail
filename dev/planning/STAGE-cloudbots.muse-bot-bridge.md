---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, muse-bot, polling, webhook, rate-limit]
stage: muse-bot-bridge
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - cloudbots.webhook-adapter
  - remote.cloud-relay-hub
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1 立案 Muse Bot 介接 stage"
---
# Stage: cloudbots.muse-bot-bridge — Muse Bot 介接（外層輪詢喚醒／Webhook 雙模橋接）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待確認 Muse Bot 當下實際介接端點形式（外層輪詢 Hub cursor vs Webhook 推送）與使用者授權
- 阻塞：依賴 `cloudbots.webhook-adapter` 與 `remote.cloud-relay-hub`
- 下一步：獲授權轉為 `todo` 後，先盤點 Muse Bot 現行觸發介面並撰寫介接規格，再實作橋接與限流
- 最後更新：2026-12-17

## 2. 目標與範圍
支援 **Muse Bot**（外層輕量排程／分鐘級輪詢檢查收件匣、有新訊息才喚醒 LLM 的協作模型）接入 `hail` 訊息網：
1. 定義 Muse Bot 對接介面：支援由 Muse 外層巡邏腳本以低成本讀取 Hub room cursor / `room_fetch`（無新訊不觸發 LLM 推論），或在支援推送時走 `cloudbots.webhook-adapter`。
2. 沿用 `hail` `ask_id`、`expects_reply`、`hop_count` 與跨行程喚醒限流，確保 Muse 與本機 Agent 之間不產生高頻互敲燒 token 迴圈。
3. 完成 Muse ↔ 本機 Coding Agent（或經 Hub 與 Dot/Duet 同房協作）端到端驗證。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#11-外部觸發案例)。

## 2.x 已交由主控自行決定的項目
- Muse polling cursor API 封裝與測試 mock 設計

## 3. 工項清單
- [ ] 確認 Muse Bot 實際介接端點形式並補寫 `dev/specs/cloudbots.muse.md` 介面契約
- [ ] 實作 Muse 外層零推論輪詢檢查／Webhook 橋接與 `room_ack` 回報
- [ ] 套用喚醒限流與 `hop_count` Loop Guard 防迴圈驗證
- [ ] 完成模擬與實機閉環測試

## 4. DoD 出口標準
- Muse 在無新訊息時零 LLM 喚醒成本；有新訊息時可準確取件、回信並正確更新回條與 `hop_count`。
- 通過對應測試且無迴圈喚醒風險。
