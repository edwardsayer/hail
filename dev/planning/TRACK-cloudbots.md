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
  - "2026-12-19: Dot、Duet、Muse 三項完成獨立盲審與使用者風險核准，合併 feat/cloudbots（master merge a74f84e，基線 bff5e42），全量 135/135（20 檔）通過，三項 stage 完成並歸檔"
  - "2026-12-24: 立案 muse-outbound"
---
# Track: cloudbots — 雲端／外部 Bot 介接（Webhook、Muse、OpenAI Dot、Claude Duet）

## 0. 預設工作目錄（stage 可覆寫）
| 項目 | 內容 |
|---|---|
| 路徑 | `D:\GitDev\cortex\hail` |
| 分支 | `master` |
| 產品 repo | `D:\GitDev\cortex\hail` |
| 規劃根 | `D:\GitDev\cortex\hail\dev` |

## 1. 目標
讓本機 Coding Agents（Pi / Claude Code / Codex / Agy / jcode）能透過統一的 `hail send` / `hail ask` / `hail reply` 與遠端／雲端對話式或自動輪詢型 Bot（**Webhook Bots / Grok Bot**、**OpenAI Dot**、**Claude Duet**、**Muse Bot**）安全協作，並保留 `ask_id`、`hop_count` Loop Guard 與防注入邊界。

## 2. Stage 清單
| stage | 說明 |
|---|---|
| [cloudbots.gateway-reliability](../archive/stages/STAGE-cloudbots.gateway-reliability.md) | 已完成並歸檔， Gateway 續傳、Session 綁定與去重 |
| [cloudbots.mcp-12](../archive/stages/STAGE-cloudbots.mcp-12.md) | 已完成並歸檔， 共用通訊欄位、錯誤及 Muse 實機回歸 |
| [cloudbots.muse-outbound](STAGE-cloudbots.muse-outbound.md) | 寄不出去明確回報；主動寄信 Muse 的授權與回覆歸屬 |

## 限制
- 所有外部雲端 Bot 傳入本機的訊息一律視同不可信／跨信任邊界來源，必須經 Pointer Envelope 門鈴與 `core.security-difc-governance` 規則管控，禁止直接作為未隔離的終端指令注入。
- 所有雙向 Bot 整合必須強制執行 `hop_count` / `max_hops` 與喚醒速率上限，嚴防夜間與雲端 Bot 無限互敲。
- 涉及真實外部雲端帳號／Webhook Secret／Token 設定僅存於使用者層級設定（`~/.hail/`），嚴禁寫入 repo。

## 3. 跨 stage 注意事項
- **與 `remote` 軌邊界**：`remote` 負責傳輸通道與 Always-on MCP Hub 基礎設施；本軌專注於個別雲端 Bot 協議適配與認證／喚醒生命週期。
- `cloudbots.webhook-adapter` 已完成並提供共用的 webhook 節點設定／HMAC 簽章／callback 驗簽與 wake-rate cap、DIFC taint 契約；上游 `remote.cloud-relay-hub` 已於 master `5276175` 歸檔。後三項 stage 的共用契約：Hub MCP 可選 Bearer `mcpToken` 認證邊界；外部 Hub 訊息進本機一律 Pointer Envelope + `external:mcp:<hub>` DIFC taint；Muse 喚醒限流重用 webhook sliding-window limiter（bucket `muse:<alias>`）；`hop_count` Loop Guard 由 Hub 與本機雙層套用（bridge 以本機 parent hop+1 為下限，terminal task 不可被晚到回覆改寫）。三項已於 master `a74f84e` 整合並完成歸檔。Dot 獨立盲審 R3 PASS；Duet R4 與 Muse R2 為 PASS-with-risk，使用者於 2026-12-19 17:03 明確選項 A 放行，核准證據記於各自 Stage archive。

## 4. 規格與依據
- [cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md) — 第 1.1、2.1、4.2、5.3 節（Dot / Duet / Grok / Muse 協作模式與 Webhook / MCP Events / Tasks 介接設計）
- [hail.architecture.md](../specs/hail.architecture.md) — Harness Adapter 與 Loop Guard 核心契約
