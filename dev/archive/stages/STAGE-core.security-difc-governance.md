---
schema_version: 2
track: core
tags: [hail, core, wave-3, security, difc, room, delegation, testing]
stage: security-difc-governance
status: done
worktree: D:\GitDev\hail-wt-core
branch: feat/core
authorized_through: local_integration
authorization_ref: "2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」"
specs:
  - specs/hail.architecture.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on:
  - core.peer-inspection-activity
history:
  - "2026-12-17: 自 dev/backlog.md Wave 3 #6 與 security-diagnostics 提案轉換立案"
  - "2026-12-17: 依 16:49 使用者授權轉為 doing，於 D:\\GitDev\\hail-wt-core（feat/core）開始實作"
  - "2026-12-17: 併入 master (0e91035) 並通過全量測試 87/87，finalize 歸檔"
---
# Stage: core.security-difc-governance — Router 安全治理（Room 隔離 / `Writer` / DIFC / 委託邊界）與 Trace 測試

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已完成並併入 master（0e91035），解鎖 remote.mcp2cli-transport
- 阻塞：無
- 下一步：歸檔完成，接續執行 core.scheduled-callback-macro
- 最後更新：2026-12-17（R2）

## 2. 目標與範圍
在 `hail peek` 普及與 Wave 4 跨網開放前，於 Router 與 SQLite 層落地強制性安全防線：
1. **嚴格 Room 隔離**：`drainInbox()` 與 `dispatchMessage()` 預設驗證 `room` 匹配（`global` 維持向後相容；顯式跨房需 `--cross-room`）。
2. **`Writer`（唯寫）角色**：支援 `hail reg --role writer`，在 CLI 與 Router 層拒絕其呼叫 `drain`、`tail` 與 `peek`。
3. **輕量 DIFC Taint 保護**：Session 讀取受限 Room 或 `peek` 高敏來源後附加 `taint_labels`，Router 主動阻斷其發起 `@all` 廣播或外發至未授權對象（`ifc_flow_blocked`）。
4. **父子委託邊界（`NIP-OA` 啟發）**：支援 `hail reg --parent <sid> --allow-rooms <r> --max-hops <n> [--no-peek]`，由 Router 強制執行。
5. **狀態機 Trace 不變性測試（`buzz-conformance` 啟發）**：對 `dispatchMessage`、`hook`、`rewake`、`SessionEnd`、`read` 進行隨機交錯操作並斷言全域不變性。

規格依據：[security-governance-and-diagnostics-proposal.md](../../specs/proposals/security-governance-and-diagnostics-proposal.md#53-room-隔離writer-角色與輕量-difcifc-core-啟發)。

## 2.x 已交由主控自行決定的項目
- SQLite `room_acl` / `taint_labels` / `delegation_json` 欄位配置與向後相容遷移
- 隨機交錯 Trace 測試種子管理與不變性斷言集合

## 3. 工項清單
- [x] Room 隔離驗證與 `--cross-room` 顯式選項
- [x] `--role writer` 註冊與唯寫權限攔截（`drain`/`tail`/`peek`）
- [x] 輕量 DIFC `taint_labels` 傳染與 `@all`／跨房外洩阻斷（`ifc_flow_blocked`）
- [x] `--parent` / `--allow-rooms` / `--max-hops` / `--no-peek` 委託邊界強制執行
- [x] 狀態機隨機交錯 Trace 不變性測試集落地並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 既有預設 `global` room 工作流零破壞；受限／tainted session 無法透過 `@all` 或未授權跨房外洩資訊。
- Trace 測試覆蓋 `unread_count` 一致性、無重複消費、`rewake` 取代與別名唯一鍵不變性。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄
### R1（2026-12-17）：完成 core.security-difc-governance 全部實作與 Trace 驗證（已交付、待整合）
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）；遵循 `TRACK-core.md` 與 `AGENTS.md` 限制及禁止修改 `D:\GitDev\hail`（`master`）工作樹規範。
- 做了什麼：
  1. `src/store.mjs`：新增 `room_acl` 表、`sessions.role`／`sensitivity_labels_json`／`taint_labels_json`／`delegation_json` 與 `messages.sensitivity_labels_json` 遷移，實作 `setRoomPolicy()`、`getRoomPolicy()`、`listRoomPolicies()`、`addSessionTaintLabels()`、room 範圍過濾 `getUnreadMessages()`，並確保 `upsertSession()` 保留既有 `room`/`role`/`taint_labels`/`delegation` 與準確 `unread_count`。
  2. `src/policy.mjs`：實作 `validateRole()`、`normalizeDelegation()`、`assertCanRead()`、`assertCanPeek()`、`evaluateRoomPolicy()`、`evaluateDelegationPolicy()`、`evaluateIfcFlow()`。
  3. `src/router.mjs`、`src/peek.mjs`、`src/hooks.mjs`、`bin/hail.mjs`：落地預設 Room 隔離（顯式 `--cross-room` 跨房）、`--role writer` 唯寫攔截（拒絕 `drain`/`read`/`watch`/`tail`/`peek`）、DIFC `taint_labels` 傳染與 `@all`／未授權外發阻斷（`ifc_flow_blocked`／`--allow-ifc-override`）、父子委託約束（`--parent`/`--allow-rooms`/`--max-hops`/`--no-peek`）及 `hail room set|get|ls` 指令。
  4. `test/security-difc-trace.test.mjs`：新增 Room 隔離、`writer` 角色、DIFC Taint、委託邊界及 3 種子 × 150 步狀態機隨機交錯 Trace 不變性測試，並同步 `src/skill.mjs`、`skills/hail/SKILL.md`、`dev/adapters-status.md`、`dev/specs/hail.architecture.md` 與 `dev/origin-journey.md`。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：diff: repo=D:\GitDev\hail-wt-core (branch=feat/core) base=b7a15cc head=8b3e0ae (bin/hail.mjs, src/store.mjs, src/policy.mjs, src/router.mjs, src/peek.mjs, src/hooks.mjs, src/skill.mjs, skills/hail/SKILL.md, dev/adapters-status.md, dev/specs/hail.architecture.md, dev/origin-journey.md, test/security-difc-trace.test.mjs)
- 證據：command: node --test test/*.test.mjs → PASS (87/87, 0 fail, 0 skipped)
- 證據：command: node bin/hail.mjs --help && node bin/hail.mjs --skill → PASS
- 證據：checkpoint: planning/STAGE-core.security-difc-governance.md#1-現況摘要
- 解除條件：external: hail-main 將 feat/core 合入 master 後由本軌執行 finalize 歸檔
- Spec：已同步（dev/adapters-status.md、dev/specs/hail.architecture.md、dev/origin-journey.md、src/skill.mjs、skills/hail/SKILL.md）
- 續接：5 項工項與 DoD 驗證均已於 `D:\GitDev\hail-wt-core`（`feat/core` `8b3e0ae`）完成，依工作樹隔離限制未修改 `D:\GitDev\hail`（`master`），待主線合入後執行 finalize 歸檔並續作 `core.scheduled-callback-macro`。
- 下一步：待 `hail-main` 將 `feat/core` 合入 `master` 後執行 finalize 歸檔，並啟動 `core.scheduled-callback-macro`

### R2（2026-12-17）：完成本地整合至 master（0e91035）與 finalize 歸檔
- 授權依據：2026-12-17 16:49 使用者指令「授權 hail-core 執行後續工項」（`authorized_through: local_integration`）及 `hail-main` 核配獨佔合併時段（`msg_33f7ac05987f`）
- 做了什麼：依核配獨佔合併時段於 `D:\GitDev\hail`（`master`）執行 `git merge --no-ff feat/core`（`0e91035`），通過主線全量測試 `87/87`，並執行本 stage 的 finalize 歸檔與 `TRACK-core.md` 同步。
- 回合結果：done
- 回合出口：complete
- 證據：merge: repo=D:\GitDev\hail (branch=master) base=b7a15cc head=0e91035 (merge --no-ff feat/core 3f26ffb)
- 證據：command: node --test test/*.test.mjs (in D:\GitDev\hail) → PASS (87/87, 0 fail, 0 skipped)
- Spec：已同步
- 續接：已結案歸檔；下一順位啟動 `core.scheduled-callback-macro`
- 下一步：執行 `core.scheduled-callback-macro`
<!-- track-next:2 -->
<!-- track-exit:2 -->
