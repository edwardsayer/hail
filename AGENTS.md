# hail — Decentralized User-level CLI Walkie-Talkie

獨立專案 repo，提供跨 Harness（Pi / Claude Code / Codex / Antigravity / jcode）與跨 Workspace（Herdr / Orca / T3 Code / SDK-ACP Host）的去中心化 CLI 對講機。

## 目錄結構
- `bin/hail.mjs`：CLI 進入點
- `src/store.mjs`：Node.js 24 `node:sqlite` WAL 儲存層（預設 `~/.hail/hail.db`）
- `src/identity.mjs`：身分判定（`--session` > `HAIL_SESSION_ID` > harness token > 容器 id > PID，並輸出 `id_source`／`pid_source`）
- `src/router.mjs`：路由、Smart Queuing、Loop Guard 與遠端透傳
- `src/adapters/harness/`：可插拔 Agent 適配器（`pi` / `claude` / `codex` / `jcode` / `agy`）；共用身分解析在 `host-identity.mjs`
- `src/adapters/workspace/`：可插拔宿主控制面（`herdr` / `orca` / `osc` / `acp-host`）
- `src/remote/`：跨主機 `machine --via` 與 `connect` 雙向 stdio NDJSON 中繼
- `skills/hail/SKILL.md`：User-level Agent Skill 規範
- `dev/planning/`：Track 規劃入口（`TRACK-{track}.md` 與未歸檔 `STAGE-{track}.{stage}.md`）
- `dev/archive/stages/`：已完成或取消之歸檔 `STAGE`
- `dev/specs/`：系統架構規格（`hail.architecture.md`）與演進提案（`proposals/`）
- `dev/tests/`、`dev/scratch/`、`dev/track.config`：Stage DoD 證據報告、暫存與 Track 規劃設定
- `dev/adapters-status.md`：**各 harness／workspace adapter 支援狀態、喚醒能力與已知缺口（改動 adapter 前必讀）**
- `dev/backlog.md`：歷史波次總覽與 Squad／Codex PoC 驗收紀錄（現行規劃見 `dev/planning/`）
- `dev/origin-journey.md`：專案緣起、設計轉折與里程碑級演進脈絡

## 常用驗證
```bash
node --test test/*.test.mjs
node bin/hail.mjs --skill
node bin/hail.mjs adapters list
node bin/hail.mjs workspaces list
```

## 支援狀態與文件維護
- 動手改任何 adapter 前，先讀 `dev/adapters-status.md`：它列出每個 harness／workspace adapter 的 id 鏈、presence 來源、`deliver()` 語意、實際喚醒能力與已知缺口。
- 往後本專案有**重要功能演進、架構轉折或跨 Harness／Workspace 關鍵能力突破**時，需同步反應於 `dev/origin-journey.md`。請維持里程碑與脈絡層級的濃縮摘要，**切勿寫成逐筆 commit 或細瑣除錯的流水帳**（實作細節與缺口留在 `dev/adapters-status.md`、`dev/backlog.md` 或 `dev/specs/hail.architecture.md`）。
