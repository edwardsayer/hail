---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, openai-dot, mcp-events, fetch-by-id]
stage: openai-dot-mcp-events
status: doing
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
---
# Stage: cloudbots.openai-dot-mcp-events — OpenAI Dot 介接（Remote MCP `MCP Events` 與 Fetch-by-ID）

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：R1 完成（hub `mcpToken` 認證邊界、`src/hub/events-client.mjs`、`dev/specs/cloudbots.dot.md`、`test/cloudbots-dot.test.mjs`）
- 阻塞：無
- 下一步：全量測試驗證後送盲審，達可合併條件再申請 master slot
- 最後更新：2026-12-18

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
