---
schema_version: 2
track: core
tags: [hail, core, adapters, hardening, claude, orca, jcode, plugins]
stage: adapter-hardening
status: backlog
specs:
  - specs/hail.architecture.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 收斂 dev/adapters-status.md §4 既有缺口與 agent-plugins 打包評估立案"
---
# Stage: core.adapter-hardening — 既有 Adapter 缺口收斂與插件打包評估

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：收斂 `dev/adapters-status.md` §4 已知缺口
- 阻塞：無
- 下一步：獲授權轉為 `todo` 後，依優先序驗證 Claude Code 實機 `asyncRewake`、`capabilities` 路由與 `orca`/`osc` `hostWake` 可行性
- 最後更新：2026-12-17

## 2. 目標與範圍
處理 `dev/adapters-status.md` §4 記錄的既有實作缺口與跨客戶端打包評估：
1. **實機複驗 Claude Code `asyncRewake`**：於真實 Claude Code CLI 環境驗證 `Stop` 雙軌喚醒、exit code 2 注入與 `SessionEnd` 取代（`adapters-status.md` §4 #2）。
2. **`capabilities` 完整路由消費**：讓 `dispatchMessage()` 除 `queue-while-busy` 外，合理利用 `steer` / `idle-wake` / `agentapi-push` / `hook-drain` 標籤優化投遞與重試決策（`adapters-status.md` §4 #3）。
3. **`orca` / `osc` `hostWake` 與 `jcode` 自動掛載評估**：評估 Orca terminal/chat 喚醒補位與 `jcode` install/bridge 可行性（`adapters-status.md` §4 #1, #5）。
4. **`agent-plugins.org` v1.0.0 打包評估**：依 `security-governance-and-diagnostics-proposal.md` §4 階段四評估將 Skill + Hooks 封裝為標準插件包（`plugin.json`、`skills/`、`extensions["dev.hail"]`）。

規格依據：[adapters-status.md](../adapters-status.md) 與 [security-governance-and-diagnostics-proposal.md](../specs/proposals/security-governance-and-diagnostics-proposal.md)。

## 2.x 已交由主控自行決定的項目
- 路由 `capabilities` 優先順序權重表
- `agent-plugins` 封裝結構草案

## 3. 工項清單
- [ ] 完成真實 Claude Code CLI `asyncRewake` 端到端驗證並記錄證據於 `dev/adapters-status.md`
- [ ] `router.mjs` `dispatchMessage()` 依 `capabilities` 矩陣完善路徑與回退策略
- [ ] 完成 `orca` `hostWake` 與 `jcode` bridge 可行性實測與實作／明確保留決策
- [ ] 視需求產出 `agent-plugins.org` v1.0.0 打包結構與檢查測試

## 4. DoD 出口標準
- `dev/adapters-status.md` 對應缺口列均已解決或標註明確技術限制與驗證紀錄。
- `node --test test/*.test.mjs` 全數通過。
