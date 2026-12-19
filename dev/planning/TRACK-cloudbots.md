---
schema_version: 2
track: cloudbots
tags: [hail, cloudbots, webhook, openai-dot, claude-duet, muse, mcp]
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/hail.architecture.md
history:
  - "2026-12-17: 依使用者規劃建立 cloudbots 軌，切分 Webhook Bot、OpenAI Dot、Claude Duet 與 Muse Bot 介接路線"
  - "2026-12-18: cloudbots.webhook-adapter 完成並歸檔（merge 977d3ea；master 5276175 整合後 129/129 通過）"
  - "2026-12-18: 依 2026-12-17 22:39 使用者授權，cloudbots.openai-dot-mcp-events / claude-duet-mcp-tasks / muse-bot-bridge 轉 doing，R1 實作與測試完成（worktree feat/cloudbots，全量 135/135），待審查與申請 master 合併時段"
  - "2026-12-18: hail-main 暫緩 master 時段要求獨立盲審（author != reviewer）。R2：dot FAIL（cursor checkpoint）、duet FAIL（defer/原子認領/terminal/hop 下限）、muse PASS-with-risk（無 P0/P1）。修正後：dot R3 PASS（e9e424d）；duet R3 FAIL（晚到回覆改寫 terminal、LIKE 跳脫）→ R4 PASS-with-risk（b300c9b）；muse R2 PASS-with-risk（5945461）。全量 135/135（20 檔）PASS；duet/muse 待使用者一次性 risk decision，dot 已 PASS，均待 master 合併時段"
---
# Track: cloudbots — 雲端／外部 Bot 介接（Webhook、Muse、OpenAI Dot、Claude Duet）

## 0. 預設工作目錄（stage 可覆寫）
| 項目 | 內容 |
|---|---|
| 路徑 | `D:\GitDev\hail` |
| 分支 | `master` |
| 產品 repo | `D:\GitDev\hail` |
| 規劃根 | `D:\GitDev\hail\dev` |

## 1. 目標
讓本機 Coding Agents（Pi / Claude Code / Codex / Agy / jcode）能透過統一的 `hail send` / `hail ask` / `hail reply` 與遠端／雲端對話式或自動輪詢型 Bot（**Webhook Bots / Grok Bot**、**OpenAI Dot**、**Claude Duet**、**Muse Bot**）安全協作，並保留 `ask_id`、`hop_count` Loop Guard 與防注入邊界。

## 2. Stage 清單
| stage | 說明 |
|---|---|
| `cloudbots.webhook-adapter` | （2026-12-18 已完成並歸檔，merge `977d3ea`）出站 `webhook` Harness Adapter（HTTP POST / HMAC 簽章 / callback 路由 / PoC-1；rate cap、DIFC taint） |
| `cloudbots.openai-dot-mcp-events` | （doing，獨立盲審 R3 PASS）OpenAI Dot 介接（Remote MCP `2026-07-28` `MCP Events` 訂閱 + Fetch-by-ID；`src/hub/events-client.mjs`、`dev/specs/cloudbots.dot.md`；checkpoint 逐筆提交） |
| `cloudbots.claude-duet-mcp-tasks` | （doing，獨立盲審 R4 PASS-with-risk；待 risk decision）Claude Duet 介接（`MCP Tasks` 長等待與非同步續接迴圈；`tasks/wait`、`tasks/claim` 原子認領、`tasks/update` 狀態白名單、`src/hub/tasks-client.mjs`、`src/hub/task-bridge.mjs` hop 下限、`dev/specs/cloudbots.duet.md`） |
| `cloudbots.muse-bot-bridge` | （doing，獨立盲審 R2 PASS-with-risk；待 risk decision）Muse Bot 介接（外層零推論輪詢喚醒／Webhook 雙模橋接與頻率防護；`src/hub/muse-bridge.mjs`、`hail muse check|pull`、`dev/specs/cloudbots.muse.md`） |

## 限制
- 所有外部雲端 Bot 傳入本機的訊息一律視同不可信／跨信任邊界來源，必須經 Pointer Envelope 門鈴與 `core.security-difc-governance` 規則管控，禁止直接作為未隔離的終端指令注入。
- 所有雙向 Bot 整合必須強制執行 `hop_count` / `max_hops` 與喚醒速率上限，嚴防夜間與雲端 Bot 無限互敲。
- 涉及真實外部雲端帳號／Webhook Secret／Token 設定僅存於使用者層級設定（`~/.hail/`），嚴禁寫入 repo。

## 3. 跨 stage 注意事項
- **與 `remote` 軌邊界**：`remote` 負責傳輸通道與 Always-on MCP Hub 基礎設施；本軌專注於個別雲端 Bot 協議適配與認證／喚醒生命週期。
- `cloudbots.webhook-adapter` 已完成並提供共用的 webhook 節點設定／HMAC 簽章／callback 驗簽與 wake-rate cap、DIFC taint 契約；上游 `remote.cloud-relay-hub` 已於 master `5276175` 歸檔。後三項 stage 的共用契約：Hub MCP 可選 Bearer `mcpToken` 認證邊界；外部 Hub 訊息進本機一律 Pointer Envelope + `external:mcp:<hub>` DIFC taint；Muse 喚醒限流重用 webhook sliding-window limiter（bucket `muse:<alias>`）；`hop_count` Loop Guard 由 Hub 與本機雙層套用（bridge 以本機 parent hop+1 為下限，terminal task 不可被晚到回覆改寫）。三項 R1 已於 `feat/cloudbots` 完成並經獨立盲審：dot R3 PASS、duet R4 PASS-with-risk、muse R2 PASS-with-risk（後兩者待使用者一次性 risk decision），後續待 master 合併時段核配後整合並逐項 finalize。

## 4. 規格與依據
- [cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md) — 第 1.1、2.1、4.2、5.3 節（Dot / Duet / Grok / Muse 協作模式與 Webhook / MCP Events / Tasks 介接設計）
- [hail.architecture.md](../specs/hail.architecture.md) — Harness Adapter 與 Loop Guard 核心契約
