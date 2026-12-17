---
schema_version: 2
track: core
tags: [hail, core, wave-2, peek, transcript, liveness, trackman]
stage: peer-inspection-activity
status: todo
worktree: D:\GitDev\hail-wt-core
branch: feat/core
authorized_through: local_integration
authorization_ref: "2026-12-17 使用者核准啟動 core.peer-inspection-activity"
specs:
  - specs/hail.architecture.md
  - specs/proposals/peer-inspection-and-activity-proposal.md
  - specs/proposals/trackman-coordination-parity-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 自 dev/backlog.md Wave 2 #4 與 peer-inspection 提案轉換立案"
  - "2026-12-17: 使用者核准啟動，轉為 todo 並配賦 feat/core worktree"
---
# Stage: core.peer-inspection-activity — 真實活性分離與跨宿主唯讀觀測（`hail peek`）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：已獲使用者核准啟動，待 `hail-core` 於 `D:\GitDev\hail-wt-core`（`feat/core`）接手實作
- 阻塞：無
- 下一步：於 `D:\GitDev\hail-wt-core` 執行 `track-ingest` 接手，從 `store.mjs` `last_activity_at`／`status` 分離與 `herdr`/`orca` `readScreen()` 開始實作
- 最後更新：2026-12-17

## 2. 目標與範圍
解決 `last_seen_at` 心律心跳與真實工作活動混淆的盲區，並補齊跨宿主唯讀現場觀測能力（`hail peek`）：
1. **活動狀態分離**：區分 `last_seen_at` 與 `last_activity_at`／`current_tool`，由 `pi` bridge、`claude`/`codex`/`agy` hooks 與 `acp-host`（`reportHostActivity`）回報 `working` / `tool` / `awaiting_human` / `idle`，並於 `hail who --json` 輸出供 `track_liveness.py` 消費。
2. **Workspace `readScreen()`**：為 `herdr`（`hc read`）與 `orca`（`orca terminal read --screen` 且刻意過濾 `draft`、以及 `orca agent read`）實作唯讀螢幕與對話抓取。
3. **Harness `readTranscript()`**：實作 ~32KB 反向尾讀解析器（`pi`、`claude-code`、`codex`、`antigravity`），透過 `~/.hail/hosts/<sid>.json` 定位 transcript 路徑。
4. **`hail peek` CLI 與防注入邊界**：落地 `hail peek <target> [--screen] [--lines 40] [--json]`，包裹 `<hail-peek>` 唯讀框架並支援 `HAIL_PEEK_DISABLE=1`。

規格依據：[peer-inspection-and-activity-proposal.md](../specs/proposals/peer-inspection-and-activity-proposal.md)、[trackman-coordination-parity-proposal.md](../specs/proposals/trackman-coordination-parity-proposal.md#55-活性欄位整合對接-track_livenesspy)。

## 2.x 已交由主控自行決定的項目
- SQLite `sessions` 欄位遷移細節與 JSONL 尾讀 parser 實作結構
- `test/` 單元測試與 mock CLI fixture 設計

## 3. 工項清單
- [ ] `store.mjs` 擴充 `last_activity_at` / `current_tool` 與 `who --json` 欄位輸出
- [ ] `pi` bridge、hooks（`claude`/`codex`/`agy`）與 `acp-host` 同步活動狀態與 `transcript_path`
- [ ] `herdr` / `orca` Workspace Adapter 實作 `readScreen()`（嚴禁回傳人類輸入草稿 `draft`）
- [ ] Harness `readTranscript()` 32KB 反向尾讀器實作（`pi` / `claude-code` / `codex` / `antigravity`）
- [ ] `hail peek <target>` CLI 與 `<hail-peek>` 唯讀防注入輸出及 `HAIL_PEEK_DISABLE=1`
- [ ] 補齊單元與整合測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- `hail peek` 嚴格唯讀，不觸發 `deliver()`／`hostWake()`、不變更對端 `read_at`、不洩漏 `orca` `draft`。
- 無論目標在 PTY 或無 PTY（ACP / `osc`）環境，皆能誠實回報 `source`（`transcript` / `screen` / `agent-read` / `store-only`）與 `last_activity_at`。
- `node --test test/*.test.mjs` 全數通過。
