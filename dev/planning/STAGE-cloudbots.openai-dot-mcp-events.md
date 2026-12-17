---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, openai-dot, mcp-events, fetch-by-id]
stage: openai-dot-mcp-events
status: backlog
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
depends_on:
  - remote.cloud-relay-hub
history:
  - "2026-12-17: 依使用者需求與 cloud-relay 提案 §1.1/§2.1 立案 OpenAI Dot 介接 stage"
---
# Stage: cloudbots.openai-dot-mcp-events — OpenAI Dot 介接（Remote MCP `MCP Events` 與 Fetch-by-ID）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `remote.cloud-relay-hub` 就緒並獲使用者核准後啟動
- 阻塞：依賴 `remote.cloud-relay-hub` 提供公網 Remote MCP `2026-07-28` + `MCP Events`（SEP-3415）端點
- 下一步：獲授權轉為 `todo` 後，設計並驗證 Dot 端 Remote MCP 訂閱設定與 `room_fetch` / `room_ack` 協作流程
- 最後更新：2026-12-17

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
- [ ] 補齊 Dot 連接 `cloud-relay-hub` 之 Remote MCP 認證與 `MCP Events`（SEP-3415）訂閱規格
- [ ] 驗證 Dot 收到門鈴事件後呼叫 `room_fetch` 並推進 `room_ack` / `fetched_by_agent`
- [ ] 驗證 Dot ↔ 本機 Agent 雙向 `ask`/`reply` 與 `hop_count` 斷路器
- [ ] 撰寫 Dot 介接操作指南（置於 `dev/specs/`）與整合驗證測試

## 4. DoD 出口標準
- 本機 `hail ask` 可透過 Hub 觸發 Dot 訂閱事件並回收回覆；Dot 主動發訊亦可透過 `mcp2cli` 喚醒本機 Agent。
- 端到端測試／實機驗證紀錄齊備，且無明文憑證留存 repo。
