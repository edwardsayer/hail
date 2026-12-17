---
schema_version: 2
track: core
tags: [hail, core, wave-1, envelope, receipt, whoami, doctor]
stage: wave1-baseline
status: done
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
  - specs/proposals/trackman-coordination-parity-proposal.md
  - specs/proposals/security-governance-and-diagnostics-proposal.md
depends_on: []
history:
  - "2026-12-17: 補建並核實 Wave 1 已實作與測試交付狀態，完成 finalize 歸檔"
---
# Stage: core.wave1-baseline — Wave 1 契約定型與診斷基線

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已完成並歸檔
- 阻塞：無
- 下一步：無（已結案歸檔）
- 最後更新：2026-12-17（R1）

## 2. 目標與範圍
承接並核實 `dev/backlog.md` 中 Wave 1 三大基礎契約之實作與測試覆蓋：
1. 通知與原文邊界（Pointer Envelope / `hail read <id> [--peek]`）+ 多階段回條（`accepted_at` / `fetched_at` / `receipt_detail` / `envelope_mode`）+ 唯讀 `hail msg <id>` + `--json` 結構化錯誤碼（`src/errors.mjs`）。
2. 嚴格唯讀 `hail whoami --json`（未初始化 `HAIL_HOME` 不建庫）與 `hail who --json` 補齊 `name_base` / `name_is_default` / `alive` / `liveness_source`。
3. `hail doctor [--json]` Session 可達性、SQLite WAL / `unread_count` 一致性、`pi` bridge 版本漂移與 hooks 殘留診斷（`src/doctor.mjs`）。

規格依據：[message-envelope-and-receipt-proposal.md](../../specs/proposals/message-envelope-and-receipt-proposal.md)、[trackman-coordination-parity-proposal.md](../../specs/proposals/trackman-coordination-parity-proposal.md#51-嚴格唯讀的-hail-whoami---json)、[security-governance-and-diagnostics-proposal.md](../../specs/proposals/security-governance-and-diagnostics-proposal.md#51-hail-doctor-session-可達性與版本漂移診斷)。

## 3. 工項清單
- [x] Schema 擴充與唯讀開庫：`migrateSchema()` 新增 `accepted_at` / `fetched_at` / `receipt_detail` / `envelope_mode`，新增 `openReadOnlyStore()`（`src/store.mjs`）
- [x] Pointer Envelope 與分層回條：`resolveEnvelopeMode()`、`formatEnvelope()` 強制 `message_id`、`readMessageById()`、`inspectReceipt()`、`agy`/`codex` 停止於 `accepted_by_transport`（`src/router.mjs`、`src/adapters/harness/agy.mjs`、`src/adapters/harness/codex.mjs`）
- [x] CLI 與結構化錯誤：`hail read`、`hail msg`、`hail whoami`、`--delivery` 與 `--json` 結構化錯誤輸出（`bin/hail.mjs`、`src/errors.mjs`、`skills/hail/SKILL.md`）
- [x] `hail doctor` 診斷模組：檢查 DB WAL、未讀數一致性、hooks 舊指令殘留、`pi` bridge 版本漂移與在線 session 可達性（`src/doctor.mjs`）
- [x] 整合回歸驗證：`node --test test/*.test.mjs` 全數通過（含 `test/wave1.test.mjs` Test-1～Test-4）

## 4. DoD 出口標準
- `node --test test/*.test.mjs` 全部通過且無跳過項。
- `hail whoami --json` 與 `hail doctor --json` 在未初始化 `HAIL_HOME` 下保持嚴格唯讀、不建立目錄或 SQLite 檔。
- `pointer` 模式對 `codex queue` 與 `agy agentapi` 僅推進至 `accepted_by_transport`，待目標執行 `hail read` 或 `drain`/`hook` 後才進入 `fetched_by_agent`。

## 5. 輪次記錄
### R1（2026-12-17）：核實 Wave 1 實作交付並完成結案歸檔
- 授權依據：使用者明確指示確認 Wave 1 已實作狀態，若需歸檔依 `track-handoff` 作法進行（對應專案既有 commits `1118539`～`4b0ac51`）。
- 做了什麼：逐項核對 `git show --stat 1118539 068483f 59e3c06 43066ff 4b0ac51`、`bin/hail.mjs --help`、`src/doctor.mjs` 與 `test/wave1.test.mjs`，並於目前 `master` 工作樹執行全量測試確認 63/63 通過；將 Wave 1 三項工項收斂為已驗收交付並依 `track-handoff` 歸檔。
- 回合結果：validation
- 回合出口：complete
- 證據：diff: repo=hail base=af738d9 head=43066ff (bin/hail.mjs, src/doctor.mjs, src/errors.mjs, src/hooks.mjs, src/rewake.mjs, src/router.mjs, src/store.mjs, src/adapters/, skills/hail/SKILL.md, test/)
- 證據：command: node --test test/*.test.mjs → PASS (63/63, 0 fail, 0 skipped)
- 證據：command: node bin/hail.mjs --help → PASS (read, msg, whoami, doctor, --delivery 列於指令清單)
- Spec：已同步（specs/hail.architecture.md、adapters-status.md、origin-journey.md；proposals 已整理至 specs/proposals/）
- 續接：Wave 1 已完整合入 `master`（`43066ff`）並完成歸檔，無未完項。
- 下一步：無（已結案；Wave 2 起始候選為 `core.peer-inspection-activity`、`core.t3-code-adapter`、`remote.transport-abstraction`、`cloudbots.webhook-adapter`、`webui.architecture-and-prototype`，啟動前須獲使用者授權）
<!-- track-next:1 -->
<!-- track-exit:1 -->
