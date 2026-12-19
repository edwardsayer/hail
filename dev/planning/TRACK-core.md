---
schema_version: 2
track: core
tags: [hail, core, cli, sqlite, router, adapters, security]
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
  - specs/proposals/trackman-coordination-parity-proposal.md
  - specs/proposals/peer-inspection-and-activity-proposal.md
  - specs/proposals/scheduled-callback-and-macro-proposal.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
history:
  - "2026-12-17: 依 track-plan 建立 core 軌並收斂 Wave 1～3 路線"
  - "2026-12-17: finalize 歸檔 core.peer-inspection-activity（merge d7613cf）"
  - "2026-12-17: finalize 歸檔 core.security-difc-governance（merge 0e91035）"
  - "2026-12-17: finalize 歸檔 core.scheduled-callback-macro（merge b3a4401）"
  - "2026-12-17: finalize 歸檔 core.adapter-hardening（merge be3c377）"
  - "2026-12-19: 依 20:03 使用者指示，將 core.t3-code-adapter 轉為獨立 planning/BACKLOG-core.t3-code-adapter.md"
---
# Track: core — Hail 核心基礎設施、安全治理與本機 Adapter

## 0. 預設工作目錄（stage 可覆寫）
| 項目 | 內容 |
|---|---|
| 路徑 | `D:\GitDev\hail` |
| 分支 | `master` |
| 產品 repo | `D:\GitDev\hail` |
| 規劃根 | `D:\GitDev\hail\dev` |

## 1. 目標
持續維護並強化 `hail` 本機核心能力（SQLite WAL 儲存、信封路由與回條狀態機、唯讀診斷／觀測、無全域 Daemon 排程回呼、Router 安全／DIFC 隔離、以及本機 Harness／Workspace Adapters）。既有歷史基線包含 `af738d9`（MVP 核心、Workspace Adapters、Remote Connect）、Squad 三項 CLI 改進與 Codex `codex queue` PoC。

## 2. Stage 清單
<!-- 只列全部未歸檔及最近一次 finalize 歸檔批次；下一批歸檔替換上一批列，原件保留 archive。TRACK 不另加輪次記錄章節。 -->
| stage | 說明 |
|---|---|
| `core.adapter-hardening` | （2026-12-17 已完成並歸檔，merge `be3c377`）Adapter 已知缺口收斂（`capabilities` 路由、`asyncRewake` 實機驗證、插件標準打包評估） |

## 限制
- 維持 User-level 零專案污染原則（不在目標專案寫入 `.mcp.json` 或設定檔）與 Windows First 無原生編譯依賴原則。
- 未經使用者確認授權前，不將 `status: backlog` 之 stage 逕自轉為 `todo`／`doing` 並開始產品實作。
- 改動任何 Harness／Workspace Adapter 前必先核對 `dev/adapters-status.md`，完成後同步更新支援矩陣並跑 `node --test test/*.test.mjs`。

## 3. 跨 stage 注意事項
- `trackman` 去 Orca 化所需的 `hail` 契約由 `core.wave1-baseline`（已完成）、`core.peer-inspection-activity` 與 `core.scheduled-callback-macro` 承接；`D:\GitDev\trackman` 端腳本改接不在本 repo 執行。
- `core.wave1-baseline`、`core.peer-inspection-activity`、`core.security-difc-governance`、`core.scheduled-callback-macro` 與 `core.adapter-hardening` 均已併入 `master` 並歸檔（全量測試基線 `node --test test/*.test.mjs` 102/102 通過）；原 `core.t3-code-adapter` 已依 2026-12-19 20:03 使用者指示轉置於獨立的 `planning/BACKLOG-core.t3-code-adapter.md`。

## 4. 規格與依據
- [hail.architecture.md](../specs/hail.architecture.md) — 去中心化跨 Harness CLI 對講機系統架構與規格
- [message-envelope-and-receipt-proposal.md](../specs/proposals/message-envelope-and-receipt-proposal.md) — Wave 1 通知與原文邊界、Provenance 與多階段回條提案（已實作落地）
- [trackman-coordination-parity-proposal.md](../specs/proposals/trackman-coordination-parity-proposal.md) — Trackman 去 Orca 化對齊提案
- [peer-inspection-and-activity-proposal.md](../specs/proposals/peer-inspection-and-activity-proposal.md) — `hail peek` 與真實活性分離提案
- [scheduled-callback-and-macro-proposal.md](../specs/proposals/scheduled-callback-and-macro-proposal.md) — 無全域 Daemon 排程回呼與多步宏提案
- [security-governance-and-diagnostics-proposal.md](../specs/proposals/security-governance-and-diagnostics-proposal.md) — `hail doctor`、T3 Code 與 DIFC 安全治理提案
- [adapters-status.md](../adapters-status.md) — 各 Harness／Workspace Adapter 實作現況單一入口
