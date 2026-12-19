---
schema_version: 2
track: core
tags: [hail, core, wave-3, workspace, t3-code, rate-limit]
stage: t3-code-adapter
status: backlog
specs:
  - specs/hail.architecture.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 自 dev/backlog.md Wave 3 #7 與 security-diagnostics 提案轉換立案"
  - "2026-12-17: 使用者指示 T3 Code 先不做，維持 backlog 延後"
  - "2026-12-19: 依 20:03 使用者明確指示，自 STAGE-core.t3-code-adapter.md 明確轉為獨立 BACKLOG-core.t3-code-adapter.md（維持 backlog）"
---
# Backlog: core.t3-code-adapter — T3 Code Workspace Adapter 與原子喚醒限流

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：依 2026-12-19 20:03 使用者指示明確轉為獨立 `BACKLOG-core.t3-code-adapter.md`（原 `STAGE-core.t3-code-adapter.md` 更名），維持 `backlog` 延後
- 阻塞：無（延後處理）
- 下一步：獲授權轉為 `todo` 並立回 stage 後，實作 `src/adapters/workspace/t3-code.mjs` 與原子限流模組
- 最後更新：2026-12-19

## 2. 目標與範圍
補齊 `AGENTS.md` 與 `hail.architecture.md` 預留的 **T3 Code** Workspace Adapter：
1. 實作 `src/adapters/workspace/t3-code.mjs`（偵測 `T3_THREAD_ID` / `T3CODE_HOME`），於 `hostWake()` 前呼叫 `t3 thread show <threadId> --json --messages 0`，排除 `archived` / `settled` / `snoozed` 狀態並區分 `busy`（`activeRunId` / `pendingRequestCount > 0`）與 `resting`。
2. 於 `~/.hail/wake-limits/<hash>/` 以跨行程原子排他檔（`writeFileSync(..., { flag: 'wx', mode: 0o600 })`）實作喚醒頻率限制（如 60 秒內最多 1 次、每小時最多 6 次），防止雙 Agent 夜間互敲迴圈。
3. 透過 `t3 thread send <threadId> <WAKE_TEXT>` 注入固定安全提示文字（不直接內聯對端原話），引導目標執行 `hail drain --mark-read`。

規格依據：[security-governance-and-diagnostics-proposal.md](../specs/proposals/security-governance-and-diagnostics-proposal.md#52-t3-code-workspace-adaptert3-codemjs)。

## 2.x 已交由主控自行決定的項目
- 限流窗口參數預設值與過期計數檔清理策略
- Mock `t3` CLI 單元測試設計

## 3. 工項清單
- [ ] 實作 `src/adapters/workspace/t3-code.mjs` 並註冊至 `src/adapters/workspace/registry.mjs`
- [ ] 實作跨行程原子喚醒限流（`flag: 'wx'`）與固定 `WAKE_TEXT` 邊界
- [ ] 同步更新 `dev/adapters-status.md` Workspace 表格與 `hail workspaces list` 驗證
- [ ] 補齊單元與併發限流測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- `node bin/hail.mjs workspaces list` 正確列出 `t3-code`，且在 `archived`/`settled`/`snoozed` 或超限時不送出喚醒。
- 絕不把對端原始訊息當成 T3 使用者輸入送入 `t3 thread send`。
- `dev/adapters-status.md` 同步更新且 `node --test test/*.test.mjs` 全數通過。
