---
schema_version: 2
track: core
tags: [hail, core, wave-3, security, difc, room, delegation, testing]
stage: security-difc-governance
status: backlog
specs:
  - specs/hail.architecture.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - core.peer-inspection-activity
history:
  - "2026-12-17: 自 dev/backlog.md Wave 3 #6 與 security-diagnostics 提案轉換立案"
---
# Stage: core.security-difc-governance — Router 安全治理（Room 隔離 / `Writer` / DIFC / 委託邊界）與 Trace 測試

## 1. 現況摘要
- 進度：完成 0；移交 0
- 當前焦點：待 Wave 2 (`core.peer-inspection-activity`) 完成後排入，作為跨網開放前置安全門檻
- 阻塞：依賴 `core.peer-inspection-activity`
- 下一步：獲授權轉為 `todo` 後，設計 Room ACL、DIFC Taint 與 Delegation schema 並實作 Router 守衛
- 最後更新：2026-12-17

## 2. 目標與範圍
在 `hail peek` 普及與 Wave 4 跨網開放前，於 Router 與 SQLite 層落地強制性安全防線：
1. **嚴格 Room 隔離**：`drainInbox()` 與 `dispatchMessage()` 預設驗證 `room` 匹配（`global` 維持向後相容；顯式跨房需 `--cross-room`）。
2. **`Writer`（唯寫）角色**：支援 `hail reg --role writer`，在 CLI 與 Router 層拒絕其呼叫 `drain`、`tail` 與 `peek`。
3. **輕量 DIFC Taint 保護**：Session 讀取受限 Room 或 `peek` 高敏來源後附加 `taint_labels`，Router 主動阻斷其發起 `@all` 廣播或外發至未授權對象（`ifc_flow_blocked`）。
4. **父子委託邊界（`NIP-OA` 啟發）**：支援 `hail reg --parent <sid> --allow-rooms <r> --max-hops <n> [--no-peek]`，由 Router 強制執行。
5. **狀態機 Trace 不變性測試（`buzz-conformance` 啟發）**：對 `dispatchMessage`、`hook`、`rewake`、`SessionEnd`、`read` 進行隨機交錯操作並斷言全域不變性。

規格依據：[security-governance-and-diagnostics-proposal.md](../specs/proposals/security-governance-and-diagnostics-proposal.md#53-room-隔離writer-角色與輕量-difcifc-core-啟發)。

## 2.x 已交由主控自行決定的項目
- SQLite `room_acl` / `taint_labels` / `delegation_json` 欄位配置與向後相容遷移
- 隨機交錯 Trace 測試種子管理與不變性斷言集合

## 3. 工項清單
- [ ] Room 隔離驗證與 `--cross-room` 顯式選項
- [ ] `--role writer` 註冊與唯寫權限攔截（`drain`/`tail`/`peek`）
- [ ] 輕量 DIFC `taint_labels` 傳染與 `@all`／跨房外洩阻斷（`ifc_flow_blocked`）
- [ ] `--parent` / `--allow-rooms` / `--max-hops` / `--no-peek` 委託邊界強制執行
- [ ] 狀態機隨機交錯 Trace 不變性測試集落地並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 既有預設 `global` room 工作流零破壞；受限／tainted session 無法透過 `@all` 或未授權跨房外洩資訊。
- Trace 測試覆蓋 `unread_count` 一致性、無重複消費、`rewake` 取代與別名唯一鍵不變性。
- `node --test test/*.test.mjs` 全數通過。
