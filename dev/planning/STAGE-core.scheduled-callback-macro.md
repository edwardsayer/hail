---
schema_version: 2
track: core
tags: [hail, core, wave-2, schedule, callback, macro, daemonless]
stage: scheduled-callback-macro
status: backlog
specs:
  - specs/hail.architecture.md
  - specs/proposals/scheduled-callback-and-macro-proposal.md
  - specs/proposals/trackman-coordination-parity-proposal.md
depends_on:
  - core.peer-inspection-activity
history:
  - "2026-12-17: 自 dev/backlog.md Wave 2 #5 與 scheduled-callback 提案轉換立案"
---
# Stage: core.scheduled-callback-macro — 無全域 Daemon 排程回呼與 PTY 多步控制宏（`hail schedule`）

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 `core.peer-inspection-activity` 完成與使用者核准後啟動
- 阻塞：依賴 `core.peer-inspection-activity`（`readScreen()` 與真實 `status`）
- 下一步：獲授權轉為 `todo` 後，建立 `schedules` 資料表、On-demand Scoped Worker 與 `hail schedule` 指令
- 最後更新：2026-12-17

## 2. 目標與範圍
在不將 `hail` 改寫為全域常駐 Daemon 的前提下，支援同 Session 定時自我回呼及跨對話 PTY 多步控制序列（如 `/new` → `/track-ingest`）：
1. **階段一（同 Session 排程提醒）**：`store.mjs` 新增 `schedules` 表、`hail schedule add|ls|rm`（`--in` / `--every` / `--if-idle`）與綁定 `host_pid + host_birth_ms` 的 On-demand Scoped Worker（排程清空或原宿主退出即自動終止）。
2. **階段二（Workspace PTY 多步控制宏）**：支援 `--steps` / `--macro`，對 `herdr` / `orca` 透過 `readScreen()` 確認 `connected && writable && idle && no draft`，送出 `/new` 後輪詢就緒訊號再送下一步；於 `osc` / `acp-host` 建立時顯式拒絕。
3. **階段三（Harness 原生控制接力）**：為 `pi` `hail-bridge.ts` 增加原生 `ctx.newSession()` 控制接力路徑。

規格依據：[scheduled-callback-and-macro-proposal.md](../specs/proposals/scheduled-callback-and-macro-proposal.md)。

## 2.x 已交由主控自行決定的項目
- Scoped Worker 鎖定／領取到期任務之 SQLite `BEGIN IMMEDIATE` 與 PID/birthTime 比對實作
- PTY macro 逾時與步驟重試邊界值

## 3. 工項清單
- [ ] `schedules` schema 遷移與 `hail schedule add|ls|rm` CLI
- [ ] On-demand Scoped Worker（綁定 `host_pid + host_birth_ms`、`windowsHide: true`、單次領取互斥）
- [ ] Workspace PTY 多步控制宏執行器（`idle` + 無 `draft` 檢查、有界就緒輪詢、不支援宿主即早拒絶）
- [ ] `pi` bridge 原生 `ctx.newSession()` 控制接力支援
- [ ] 補齊排程生命週期、PID 回收防誤殺與多步宏測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 原宿主退出或所有排程結束後，Scoped Worker 自動退出且不殘留無主背景行程。
- `/new` 未完成就緒前絕不誤送後續 `/track-ingest`；對不支援 PTY 宏之宿主（`osc`/`acp-host`）於建立時即明確報錯。
- `node --test test/*.test.mjs` 全數通過。
