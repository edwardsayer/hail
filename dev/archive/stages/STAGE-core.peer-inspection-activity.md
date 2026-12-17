---
schema_version: 2
track: core
tags: [hail, core, wave-2, peek, transcript, liveness, trackman]
stage: peer-inspection-activity
status: done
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
  - "2026-12-17: 主線整合（d7613cf）驗證通過，完成 finalize 歸檔"
---
# Stage: core.peer-inspection-activity — 真實活性分離與跨宿主唯讀觀測（`hail peek`）

## 1. 現況摘要
- 進度：完成 6；移交 0
- 當前焦點：已完成並歸檔（merge `d7613cf`）
- 阻塞：無
- 下一步：無（已結案歸檔）
- 最後更新：2026-12-17（R2）

## 2. 目標與範圍
解決 `last_seen_at` 心律心跳與真實工作活動混淆的盲區，並補齊跨宿主唯讀現場觀測能力（`hail peek`）：
1. **活動狀態分離**：區分 `last_seen_at` 與 `last_activity_at`／`current_tool`，由 `pi` bridge、`claude`/`codex`/`agy` hooks 與 `acp-host`（`reportHostActivity`）回報 `working` / `tool` / `awaiting_human` / `idle`，並於 `hail who --json` 輸出供 `track_liveness.py` 消費。
2. **Workspace `readScreen()`**：為 `herdr`（`hc read`）與 `orca`（`orca terminal read --screen` 且刻意過濾 `draft`、以及 `orca agent read`）實作唯讀螢幕與對話抓取。
3. **Harness `readTranscript()`**：實作 ~32KB 反向尾讀解析器（`pi`、`claude-code`、`codex`、`antigravity`），透過 `~/.hail/hosts/<sid>.json` 定位 transcript 路徑。
4. **`hail peek` CLI 與防注入邊界**：落地 `hail peek <target> [--screen] [--lines 40] [--json]`，包裹 `<hail-peek>` 唯讀框架並支援 `HAIL_PEEK_DISABLE=1`。

規格依據：[peer-inspection-and-activity-proposal.md](../../specs/proposals/peer-inspection-and-activity-proposal.md)、[trackman-coordination-parity-proposal.md](../../specs/proposals/trackman-coordination-parity-proposal.md#55-活性欄位整合對接-track_livenesspy)。

## 2.x 已交由主控自行決定的項目
- SQLite `sessions` 欄位遷移細節與 JSONL 尾讀 parser 實作結構
- `test/` 單元測試與 mock CLI fixture 設計

## 3. 工項清單
- [x] `store.mjs` 擴充 `last_activity_at` / `current_tool` 與 `who --json` 欄位輸出
- [x] `pi` bridge、hooks（`claude`/`codex`/`agy`）與 `acp-host` 同步活動狀態與 `transcript_path`
- [x] `herdr` / `orca` Workspace Adapter 實作 `readScreen()`（嚴禁回傳人類輸入草稿 `draft`）
- [x] Harness `readTranscript()` 32KB 反向尾讀器實作（`pi` / `claude-code` / `codex` / `antigravity`）
- [x] `hail peek <target>` CLI 與 `<hail-peek>` 唯讀防注入輸出及 `HAIL_PEEK_DISABLE=1`
- [x] 補齊單元與整合測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- `hail peek` 嚴格唯讀，不觸發 `deliver()`／`hostWake()`、不變更對端 `read_at`、不洩漏 `orca` `draft`。
- 無論目標在 PTY 或無 PTY（ACP / `osc`）環境，皆能誠實回報 `source`（`transcript` / `screen` / `agent-read` / `store-only`）與 `last_activity_at`。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄
### R1（2026-12-17）：完成 core.peer-inspection-activity 全部實作與驗證（已交付、待整合）
- 授權依據：2026-12-17 使用者指令核准啟動 `core.peer-inspection-activity`（`authorized_through: local_integration`）；遵循 `TRACK-core.md` 限制（零專案污染、Windows First 無原生編譯、改動 Adapter 前核對 `dev/adapters-status.md`、T3 Code 維持 backlog）及禁止修改 `D:\GitDev\hail`（`master`）工作樹之工作目錄規範。
- 做了什麼：
  1. `src/store.mjs` 與 `src/router.mjs`：新增 `sessions.last_activity_at`／`current_tool` 欄位與無痛舊庫遷移，新增 `updateSessionActivity()`／`recordSessionActivity()`，保護 `watchInbox()` 與 `upsertSession()` 心跳不覆寫既有活動狀態，並在 `who --json`／`whoami --json` 輸出 `last_activity_at`、`last_activity_sec`、`current_tool`。
  2. `src/hooks.mjs`、`src/adapters/harness/`（`host-identity.mjs`、`pi.mjs`、`claude.mjs`、`codex.mjs`、`agy.mjs`）與 `src/adapters/workspace/acp-host.mjs`：加入 `PreToolUse`、`UserPromptSubmit`、`PreInvocation`、`PostToolUse`、`Stop` 活動轉換（含 `AskUserQuestion` / `request_permission` → `awaiting_human`）與 `hosts/<sid>.json` 持久化 `transcript_path`（支援 `HAIL_PEEK_DISABLE=1` 抑制）；`pi` bridge 新增 `agent_start`/`tool_execution_*`/`agent_end`；`acp-host` 新增 `reportHostActivity()`／`reportAcpEvent()`。
  3. `src/adapters/workspace/`（`herdr.mjs`、`orca.mjs`、`registry.mjs`）：實作 `readScreen()`（`herdr` `hc read`、`orca` 動態解析 connected handle 跑 `terminal read --screen` 且嚴格剝除 `draft` 僅回 `user_draft_present`，並支援 Chat UI `orca agent read`；`acp-host`／`osc` 回報 `unavailable`）。
  4. `src/transcript.mjs` 與 Harness `readTranscript()`：實作 32KB 反向尾讀 JSONL 解析器（單則截斷 ≤500 字元、容錯壞行），串接 `pi`、`claude-code`、`codex`、`antigravity`。
  5. `src/peek.mjs` 與 `bin/hail.mjs`：實作嚴格唯讀（`openReadOnlyStore`、不建庫、不改 `read_at`、不呼叫 `deliver`/`hostWake`）之 `hail peek <target> [--screen] [--lines N] [--limit N] [--json]`、`<hail-peek>` 防注入包裹與 `HAIL_PEEK_DISABLE=1` 內容遮蔽。
  6. 補齊 `test/peer-inspection.test.mjs` 並更新 `test/hail.test.mjs`、`test/install-uninstall.test.mjs`，同步 `dev/adapters-status.md`、`src/skill.mjs`、`skills/hail/SKILL.md`、`dev/specs/hail.architecture.md` 與 `dev/origin-journey.md`。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-core (branch=feat/core) base=49c3412 merged_master=e3f4a6e head=d6998e1 (bin/hail.mjs, src/store.mjs, src/router.mjs, src/hooks.mjs, src/transcript.mjs, src/peek.mjs, src/adapters/, src/skill.mjs, skills/hail/SKILL.md, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, test/peer-inspection.test.mjs, test/hail.test.mjs, test/install-uninstall.test.mjs)
- 證據：command: node --test test/*.test.mjs → PASS (74/74, 0 fail, 0 skipped)
- 證據：command: node bin/hail.mjs --help && adapters list && workspaces list && --skill → PASS
- 證據：checkpoint: planning/STAGE-core.peer-inspection-activity.md#1-現況摘要
- 解除條件：external: hail-main 將 feat/core 合入 master 或核准本軌操作 master 後執行 finalize 歸檔
- Spec：已同步（dev/adapters-status.md、dev/specs/hail.architecture.md、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：6 項工項與 DoD 驗證均已於 `D:\GitDev\hail-wt-core`（`feat/core`）完成，並已同步合入最新 `master`（`e3f4a6e`）重跑 `74/74` 全量通過；依工作樹隔離限制未修改 `D:\GitDev\hail`（`master`），待整合主線後執行 finalize（末輪／`status: done`／歸檔／`TRACK`／commit）。
- 下一步：待 `hail-main` 將 `feat/core` 合入 `master`（或核准由本軌執行合入）後完成 finalize 歸檔
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-17）：主線整合確認與 finalize 結案歸檔
- 授權依據：2026-12-17 使用者指令核准啟動 `core.peer-inspection-activity`（`authorized_through: local_integration`）；依 `track-handoff` 執行主線整合後 finalize 歸檔。
- 做了什麼：確認 `hail-main` 於 `D:\GitDev\hail` 以 `git merge --no-ff feat/core` 合入來源 HEAD `bf964aa` 至整合前 master HEAD `e3f4a6e`（產生 merge commit `d7613cf`），並於合入後通過全量 `node --test test/*.test.mjs`（74/74）與 `hail peek --help` 驗證；清除 `wait_*`、轉為 `status: done`、執行 `--phase pre-finalize` 檢查後歸檔至 `dev/archive/stages/STAGE-core.peer-inspection-activity.md` 並更新 `dev/planning/TRACK-core.md`。
- 回合結果：product
- 回合出口：complete
- 證據：diff: repo=D:\GitDev\hail (branch=master) base=e3f4a6e head=d7613cf (merged feat/core bf964aa)
- 證據：command: node --test test/*.test.mjs → PASS (74/74, 0 fail, 0 skipped on master d7613cf)
- 證據：command: track_status.py --check --track core --stage core.peer-inspection-activity --phase pre-finalize → PASS
- Spec：已同步（dev/adapters-status.md、dev/specs/hail.architecture.md、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：本 stage 已合入 `master`（`d7613cf`）並歸檔至 `dev/archive/stages/STAGE-core.peer-inspection-activity.md`，無未完項。
- 下一步：無（已結案；core 軌其餘項目 `scheduled-callback-macro`、`t3-code-adapter`、`security-difc-governance`、`adapter-hardening` 皆為 `backlog`，啟動前須獲使用者授權）
<!-- track-next:1 -->
<!-- track-exit:1 -->
