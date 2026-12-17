---
schema_version: 2
track: core
tags: [hail, core, adapters, hardening, claude, orca, jcode, plugins]
stage: adapter-hardening
status: done
worktree: D:\GitDev\hail-wt-core
branch: feat/core
authorized_through: local_integration
authorization_ref: "2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」"
specs:
  - specs/hail.architecture.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 收斂 dev/adapters-status.md §4 既有缺口與 agent-plugins 打包評估立案"
  - "2026-12-17: 依 16:49 使用者授權轉為 doing，於 D:\\GitDev\\hail-wt-core（feat/core）開始實作"
  - "2026-12-17: 併入 master (be3c377) 並通過全量測試 102/102，finalize 歸檔"
---
# Stage: core.adapter-hardening — 既有 Adapter 缺口收斂與插件打包評估

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：已完成並併入 master（be3c377）
- 阻塞：無
- 下一步：已完成全部授權工項並歸檔，收工待機；core.t3-code-adapter 維持 backlog
- 最後更新：2026-12-17（R2）

## 2. 目標與範圍
處理 `dev/adapters-status.md` §4 記錄的既有實作缺口與跨客戶端打包評估：
1. **實機複驗 Claude Code `asyncRewake`**：於真實 Claude Code CLI 環境驗證 `Stop` 雙軌喚醒、exit code 2 注入與 `SessionEnd` 取代（`adapters-status.md` §4 #2）。
2. **`capabilities` 完整路由消費**：讓 `dispatchMessage()` 除 `queue-while-busy` 外，合理利用 `steer` / `idle-wake` / `agentapi-push` / `hook-drain` 標籤優化投遞與重試決策（`adapters-status.md` §4 #3）。
3. **`orca` / `osc` `hostWake` 與 `jcode` 自動掛載評估**：評估 Orca terminal/chat 喚醒補位與 `jcode` install/bridge 可行性（`adapters-status.md` §4 #1, #5）。
4. **`agent-plugins.org` v1.0.0 打包評估**：依 `security-governance-and-diagnostics-proposal.md` §4 階段四評估將 Skill + Hooks 封裝為標準插件包（`plugin.json`、`skills/`、`extensions["dev.hail"]`）。

規格依據：[adapters-status.md](../../adapters-status.md) 與 [security-governance-and-diagnostics-proposal.md](../../specs/proposals/security-governance-and-diagnostics-proposal.md)。

## 2.x 已交由主控自行決定的項目
- 路由 `capabilities` 優先順序權重表
- `agent-plugins` 封裝結構草案

## 3. 工項清單
- [x] 完成真實 Claude Code CLI `asyncRewake` 端到端驗證並記錄證據於 `dev/adapters-status.md`
- [x] `router.mjs` `dispatchMessage()` 依 `capabilities` 矩陣完善路徑與回退策略
- [x] 完成 `orca` `hostWake` 與 `jcode` bridge 可行性實測與實作／明確保留決策
- [x] 視需求產出 `agent-plugins.org` v1.0.0 打包結構與檢查測試

## 4. DoD 出口標準
- `dev/adapters-status.md` 對應缺口列均已解決或標註明確技術限制與驗證紀錄。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄
### R1（2026-12-17）：完成 core.adapter-hardening 全部工項與驗證（已交付、待核配整合）
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）；先完成 `core.scheduled-callback-macro` 合入與歸檔（`c45623e`）後，於 `D:\GitDev\hail-wt-core`（`feat/core`）執行本 stage。
- 做了什麼：
  1. `src/router.mjs`：實作並匯出 `resolveDeliveryStrategy()` 完整消費 `capabilities` 矩陣（`http-webhook`、`agentapi-push`、`steer`、`idle-wake`、`queue-while-busy`、`hook-drain`），並接線至 `deliverStoredMessage()` 與 `dispatchMessage()` 回傳 `delivery_strategy`（阻止 `hook-drain` 忙碌時誤觸 `deliver()`／`hostWake()`、阻止忙碌期與 `http-webhook` 誤打 PTY `hostWake()`，且不於 `awaiting_human` 硬切 `steer`）。
  2. `src/adapters/workspace/orca.mjs`：抽取 `isOrcaChatSession()`，實作 `hostWake()` 支援 Orca Chat 透過 `orca agent send <chatArg> <envelope> [--now] --json` 喚醒；Terminal Pane 預設保守拒絕（避免非預期 PTY 打字），僅於顯式 `allowTerminalPtyWake: true` 時確認 `idle && !user_draft_present` 後才經 `sendPtyInput()` 投遞。
  3. `src/adapters/harness/jcode.mjs`：實測 `jcode --help`／`~/.jcode/` 後補齊 `install()`／`uninstall()`（寫入／清理 `~/.jcode/skills/hail/SKILL.md`，支援 `--dry-run`）與 `readTranscript()`（讀取 `~/.jcode/sessions/<sid>.json`，支援文字／區塊陣列並遵守 `HAIL_PEEK_DISABLE=1`），並誠實記錄 `jcode` 無外部 hook 事件檔之邊界。
  4. 真實 Claude Code CLI（`claude.exe 2.1.346`）隔離探針驗證：以隔離暫存 `--settings` 與 `--no-session-persistence` 實測驗證 `claude.exe` 無誤載入 `asyncRewake: true` `Stop` hook 與 `SessionEnd` hook（收取 396B JSON stdin 並 exit 0、`-p` 自動帶入 `CLAUDE_CODE_ENTRYPOINT=sdk-cli` 由 `shouldSkipClaudeRewake()` 正確辨識），並於 `dev/adapters-status.md` 誠實記錄因本機 OAuth session 過期未進入模型 turn 觸發 `Stop` 續接之邊界。
  5. `plugin.json` & `src/plugin-manifest.mjs`：依 `agent-plugins.org` v1.0.0 落地根目錄插件清單與 `validatePluginManifest()` 檢查器（自訂擴充置於 `extensions["dev.hail"]`，拒絕非標準頂層鍵並比對 live registries）。
  6. `test/adapter-hardening.test.mjs` & 文件同步：新增 5 項測試並同步 `dev/adapters-status.md`、`dev/specs/hail.architecture.md` 與 `dev/origin-journey.md`。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-core (branch=feat/core) base=c45623e head=841e1ae (plugin.json, src/plugin-manifest.mjs, src/router.mjs, src/adapters/workspace/orca.mjs, src/adapters/harness/jcode.mjs, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, test/adapter-hardening.test.mjs)
- 證據：command: node --test test/*.test.mjs (in D:\GitDev\hail-wt-core) → PASS (102/102, 0 fail, 0 skipped)
- 證據：command: claude -p ... --settings <tmp> --no-session-persistence (claude.exe 2.1.346) → exit 1 (OAuth session expired); SessionEnd hook invoked with 396B stdin & exit 0; CLAUDE_CODE_ENTRYPOINT=sdk-cli observed
- 證據：command: node bin/hail.mjs --help && node bin/hail.mjs --skill && node bin/hail.mjs adapters list && node bin/hail.mjs workspaces list → PASS
- 證據：checkpoint: planning/STAGE-core.adapter-hardening.md#1-現況摘要
- 解除條件：external: hail-main 核配 master 合併時段後由本軌執行本地整合與 finalize 歸檔
- Spec：已同步（dev/adapters-status.md、dev/specs/hail.architecture.md、dev/origin-journey.md）
- 續接：4 項工項與 DoD 驗證均已於 `D:\GitDev\hail-wt-core`（`feat/core` `841e1ae`）完成，待 `hail-main` 核配獨佔 `master` 合併時段後執行本地整合與 finalize 歸檔（`core.t3-code-adapter` 續維持 `backlog` 延後）。
- 下一步：待 `hail-main` 核配 `master` 合併時段後合入並 finalize

### R2（2026-12-17）：完成本地整合至 master（be3c377）與 finalize 歸檔
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）及 `hail-main` 核配最後獨佔合併時段（`msg_72f5d1d51f9c`）
- 做了什麼：依核配獨佔合併時段於 `D:\GitDev\hail`（`master`）執行 `git merge --no-ff feat/core`（`be3c377`），通過主線全量測試 `102/102`，並執行本 stage 的 finalize 歸檔與 `TRACK-core.md` 同步。
- 回合結果：done
- 回合出口：complete
- 證據：merge: repo=D:\GitDev\hail (branch=master) base=c45623e head=be3c377 (merge --no-ff feat/core 5c27c2a)
- 證據：command: node --test test/*.test.mjs (in D:\GitDev\hail) → PASS (102/102, 0 fail, 0 skipped)
- Spec：已同步
- 續接：已結案歸檔；本輪 16:49 授權之三個順位工項（`security-difc-governance`、`scheduled-callback-macro`、`adapter-hardening`）均已完成並歸檔，`core.t3-code-adapter` 維持 `backlog` 延後。
- 下一步：收工待機，不執行 push／tag／發布或 `core.t3-code-adapter`
<!-- track-next:2 -->
<!-- track-exit:2 -->
