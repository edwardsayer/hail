---
schema_version: 2
track: core
tags: [hail, core, wave-2, schedule, callback, macro, daemonless]
stage: scheduled-callback-macro
status: done
worktree: D:\GitDev\hail-wt-core
branch: feat/core
authorized_through: local_integration
authorization_ref: "2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」"
specs:
  - specs/hail.architecture.md
  - specs/proposals/scheduled-callback-and-macro-proposal.md
  - specs/proposals/trackman-coordination-parity-proposal.md
depends_on:
  - core.peer-inspection-activity
history:
  - "2026-12-17: 自 dev/backlog.md Wave 2 #5 與 scheduled-callback 提案轉換立案"
  - "2026-12-17: 依 16:49 使用者授權轉為 doing，於 D:\\GitDev\\hail-wt-core（feat/core）開始實作"
  - "2026-12-17: 併入 master (b3a4401) 並通過全量測試 97/97，finalize 歸檔"
---
# Stage: core.scheduled-callback-macro — 無全域 Daemon 排程回呼與 PTY 多步控制宏（`hail schedule`）

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已完成並併入 master（b3a4401）
- 阻塞：無
- 下一步：歸檔完成，接續執行 core.adapter-hardening
- 最後更新：2026-12-17（R2）

## 2. 目標與範圍
在不將 `hail` 改寫為全域常駐 Daemon 的前提下，支援同 Session 定時自我回呼及跨對話 PTY 多步控制序列（如 `/new` → `/track-ingest`）：
1. **階段一（同 Session 排程提醒）**：`store.mjs` 新增 `schedules` 表、`hail schedule add|ls|rm`（`--in` / `--every` / `--if-idle`）與綁定 `host_pid + host_birth_ms` 的 On-demand Scoped Worker（排程清空或原宿主退出即自動終止）。
2. **階段二（Workspace PTY 多步控制宏）**：支援 `--steps` / `--macro`，對 `herdr` / `orca` 透過 `readScreen()` 確認 `connected && writable && idle && no draft`，送出 `/new` 後輪詢就緒訊號再送下一步；於 `osc` / `acp-host` 建立時顯式拒絕。
3. **階段三（Harness 原生控制接力）**：為 `pi` `hail-bridge.ts` 增加原生 `ctx.newSession()` 控制接力路徑。

規格依據：[scheduled-callback-and-macro-proposal.md](../../specs/proposals/scheduled-callback-and-macro-proposal.md)。

## 2.x 已交由主控自行決定的項目
- Scoped Worker 鎖定／領取到期任務之 SQLite `BEGIN IMMEDIATE` 與 PID/birthTime 比對實作
- PTY macro 逾時與步驟重試邊界值

## 3. 工項清單
- [x] `schedules` schema 遷移與 `hail schedule add|ls|rm` CLI
- [x] On-demand Scoped Worker（綁定 `host_pid + host_birth_ms`、`windowsHide: true`、單次領取互斥）
- [x] Workspace PTY 多步控制宏執行器（`idle` + 無 `draft` 檢查、有界就緒輪詢、不支援宿主即早拒絶）
- [x] `pi` bridge 原生 `ctx.newSession()` 控制接力支援
- [x] 補齊排程生命週期、PID 回收防誤殺與多步宏測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 原宿主退出或所有排程結束後，Scoped Worker 自動退出且不殘留無主背景行程。
- `/new` 未完成就緒前絕不誤送後續 `/track-ingest`；對不支援 PTY 宏之宿主（`osc`/`acp-host`）於建立時即明確報錯。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄
### R1（2026-12-17）：完成 core.scheduled-callback-macro 全部實作與驗證（已交付、待核配整合）
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）；先完成 `core.security-difc-governance` 合入與歸檔（`3929f90`）後，於 `D:\GitDev\hail-wt-core`（`feat/core`）執行本 stage。
- 做了什麼：
  1. `src/store.mjs`：新增 `schedules` SQLite WAL 資料表與索引，`createSchedule()`、`getSchedule()`、`listSchedules()`、`cancelSchedule()`、`cancelSchedulesForOwner()`、`cancelSchedulesForHost()`、`claimDueSchedules()`（`BEGIN IMMEDIATE` 原子領取）、`completeScheduleRun()`、`getNextScheduleTimeForHost()`。
  2. `src/schedule.mjs`：實作 `parseDurationMs()`、`getProcessBirthMs()`（Windows/Linux/POSIX 啟動時間比對）、`isHostAlive()`（防 PID 重用誤判）、`resolveHostBinding()`（不綁定短命 CLI self PID）、`parseMacroSteps()`、`validateScheduleWorkspace()`、`isStepReady()`、`runPtyMacro()`、`executeSchedule()`、`ensureScheduleWorker()`（`windowsHide: true`）、`runScheduleWorker()`（無排程／宿主退出／PID 重用即自動清理結束）。
  3. `src/adapters/workspace/`（`herdr.mjs`、`orca.mjs`、`acp-host.mjs`、`registry.mjs`）：補齊 `supportsPtyMacro`、`canRunPtyMacro()`、`sendPtyInput()` 及 `readScreen()` 連線／草稿／狀態回報；`osc`、`acp-host` 與 Orca chat-only 於建立時顯式拒絕。
  4. `src/adapters/harness/pi.mjs`：實作僅限同源 `from_session === selfSessionId` 的 `[hail:pi-control]` 訊息解析與 `ctx.newSession()` → 後續 user prompt 原生控制接力，新增 `native-session-control` 能力。
  5. `src/hooks.mjs` & `bin/hail.mjs`：`SessionEnd` 自動取消該 session 排程；整合 `hail schedule add|ls|rm|worker` CLI 與 `--in`/`--every`/`--if-idle`/`--steps`/`--macro`/`--native`/`--ready-pattern`/`--step-timeout-ms`/`--no-worker`。
  6. `test/scheduled-callback-macro.test.mjs` & 文件同步：補齊 10 項測試，同步 `src/skill.mjs`、`skills/hail/SKILL.md`、`dev/adapters-status.md`、`dev/specs/hail.architecture.md` 與 `dev/origin-journey.md`。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-core (branch=feat/core) base=3929f90 head=82be77c (bin/hail.mjs, src/store.mjs, src/schedule.mjs, src/hooks.mjs, src/skill.mjs, src/adapters/harness/pi.mjs, src/adapters/workspace/herdr.mjs, src/adapters/workspace/orca.mjs, src/adapters/workspace/acp-host.mjs, src/adapters/workspace/registry.mjs, skills/hail/SKILL.md, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, test/scheduled-callback-macro.test.mjs)
- 證據：command: node --test test/*.test.mjs (in D:\GitDev\hail-wt-core) → PASS (97/97, 0 fail, 0 skipped)
- 證據：command: node bin/hail.mjs --help && node bin/hail.mjs --skill && node bin/hail.mjs adapters list && node bin/hail.mjs workspaces list → PASS
- 證據：checkpoint: planning/STAGE-core.scheduled-callback-macro.md#1-現況摘要
- 解除條件：external: hail-main 核配 master 合併時段後由本軌執行本地整合與 finalize 歸檔
- Spec：已同步（dev/adapters-status.md、dev/specs/hail.architecture.md、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：5 項工項與 DoD 驗證均已於 `D:\GitDev\hail-wt-core`（`feat/core` `82be77c`）完成，待 `hail-main` 核配獨佔 `master` 合併時段後執行本地整合與 finalize 歸檔，並接續 `core.adapter-hardening`。
- 下一步：待 `hail-main` 核配 `master` 合併時段後合入並 finalize，接著執行 `core.adapter-hardening`

### R2（2026-12-17）：完成本地整合至 master（b3a4401）與 finalize 歸檔
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）及 `hail-main` 核配獨佔合併時段（`msg_1d069ae0f463`）
- 做了什麼：依核配獨佔合併時段於 `D:\GitDev\hail`（`master`）執行 `git merge --no-ff feat/core`（`b3a4401`），通過主線全量測試 `97/97`，並執行本 stage 的 finalize 歸檔與 `TRACK-core.md` 同步。
- 回合結果：done
- 回合出口：complete
- 證據：merge: repo=D:\GitDev\hail (branch=master) base=3929f90 head=b3a4401 (merge --no-ff feat/core eb13fa6)
- 證據：command: node --test test/*.test.mjs (in D:\GitDev\hail) → PASS (97/97, 0 fail, 0 skipped)
- Spec：已同步
- 續接：已結案歸檔；下一順位啟動 `core.adapter-hardening`
- 下一步：執行 `core.adapter-hardening`
<!-- track-next:2 -->
<!-- track-exit:2 -->
