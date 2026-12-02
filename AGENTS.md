# hail — Decentralized User-level CLI Walkie-Talkie

獨立專案 repo，提供跨 Harness（Pi / Claude Code / Codex / Antigravity / jcode）與跨 Workspace（Herdr / Orca / T3 Code / SDK-ACP Host）的去中心化 CLI 對講機。

## 目錄結構
- `bin/hail.mjs`：CLI 進入點
- `src/store.mjs`：Node.js 24 `node:sqlite` WAL 儲存層（預設 `~/.hail/hail.db`）
- `src/identity.mjs`：`HAIL_SESSION_ID` > Harness Marker / PID 身分判定
- `src/router.mjs`：路由、Smart Queuing、Loop Guard 與遠端透傳
- `src/adapters/harness/`：可插拔 Agent 適配器（`pi` / `claude` / `codex` / `jcode` / `agy`）
- `src/adapters/workspace/`：可插拔宿主控制面（`herdr` / `orca` / `osc` / `acp-host`）
- `src/remote/`：跨主機 `machine --via` 與 `connect` 雙向 stdio NDJSON 中繼
- `skills/hail/SKILL.md`：User-level Agent Skill 規範
- `dev/specs/hail.architecture.md`：系統架構與循序圖規格

## 常用驗證
```bash
node --test test/*.test.mjs
node bin/hail.mjs --skill
node bin/hail.mjs adapters list
```
