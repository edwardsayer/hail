# Hail Backlog

> **Track 規劃入口已啟用**：本文件各需求提案與波次工項已依 `track-plan` 轉換至 [dev/planning/](planning/README.md)（分為 `core`、`remote`、`cloudbots`、`webui` 四軌）。Wave 1 已完成實作驗證並依 `track-handoff` 歸檔於 [STAGE-core.wave1-baseline.md](archive/stages/STAGE-core.wave1-baseline.md)；現行追蹤與相依圖請以 `track-status --tracks` 與各 `TRACK-*.md` 為準。本文件保留原始演進波次脈絡及早期已驗收紀錄（Squad CLI 改進與 Codex `codex queue` PoC）。

## 建議推進路線（五大需求提案整合順序）

以下將目前 `dev/specs/proposals/` 下的六份演進提案依**技術依賴與價值密度**排定四波推進順序（避免送達回條、`readScreen`、安全邊界重複造輪子）；各細節規格見對應提案與轉換後之 Track/Stage：

- Wave 1（契約定型與診斷基線 — **已實作並歸檔於 `core.wave1-baseline`**）→ 通知與原文邊界、統一查信／身分回條契約與可維運性
- Wave 2（真實活性、觀測與排程 — `core.peer-inspection-activity` / `core.scheduled-callback-macro`）→ 達成 `trackman` 完全去 Orca 化與無 Daemon 自我回呼
- Wave 3（安全護欄與新宿主 — `core.security-difc-governance` / `core.t3-code-adapter`）→ 在跨網開放前先補齊 `peek`/Room 防洩漏與狀態機驗證
- Wave 4（跨網聯邦、雲端中樞與 Cloudbots — `remote.*` / `cloudbots.*`）→ 將已定型的本機契約往外網離線暫存與雲端 AI 延伸

| 波次 | 順序 | 主題項目 | 來源提案 | 對應 Track.Stage | 狀態 |
|---|---|---|---|---|---|
| **Wave 1** | 1 | **通知與原文邊界（Pointer Envelope / `hail read`）+ 多階段回條（`accepted_at`/`fetched_at`）+ `hail msg <id>` + `--json` 結構化錯誤** | [message-envelope-receipt](specs/proposals/message-envelope-and-receipt-proposal.md) & [trackman-parity](specs/proposals/trackman-coordination-parity-proposal.md) | `core.wave1-baseline` | ✅ 已實作並歸檔 |
| **Wave 1** | 2 | **嚴格唯讀 `hail whoami --json` + `who --json` 補齊 `name_base`/`alive`** | [trackman-parity](specs/proposals/trackman-coordination-parity-proposal.md#51-嚴格唯讀的-hail-whoami---json) | `core.wave1-baseline` | ✅ 已實作並歸檔 |
| **Wave 1** | 3 | **`hail doctor` Session 可達性與版本漂移診斷** | [security-diagnostics](specs/proposals/security-governance-and-diagnostics-proposal.md#51-hail-doctor-session-可達性與版本漂移診斷) | `core.wave1-baseline` | ✅ 已實作並歸檔 |
| **Wave 2** | 4 | **分離 `last_activity_at`/`status` + `hail peek`（`readScreen` & Transcript 尾讀）** | [peer-inspection](specs/proposals/peer-inspection-and-activity-proposal.md) | `core.peer-inspection-activity` | `backlog` |
| **Wave 2** | 5 | **無全域 Daemon 排程回呼（`hail schedule`：同 Session 提醒 & PTY 多步宏 `/new`）** | [scheduled-callback](specs/proposals/scheduled-callback-and-macro-proposal.md) | `core.scheduled-callback-macro` | `backlog` |
| **Wave 3** | 6 | **Router 安全治理（Room 隔離、`Writer`、輕量 DIFC、委託邊界與 Trace 測試）** | [security-diagnostics](specs/proposals/security-governance-and-diagnostics-proposal.md#53-room-隔離writer-角色與輕量-difcifc-core-啟發) | `core.security-difc-governance` | `backlog` |
| **Wave 3** | 7 | **T3 Code Workspace Adapter（`t3 thread` + 原子限流 + 固定 `WAKE_TEXT`）** | [security-diagnostics](specs/proposals/security-governance-and-diagnostics-proposal.md#52-t3-code-workspace-adaptert3-codemjs) | `core.t3-code-adapter` | `backlog` |
| **Wave 4** | 8 | **Transport 抽象 + Outbound Webhook + `mcp2cli` + Always-on 雲端中樞 + Cloudbots（Dot / Duet / Muse）** | [cloud-relay](specs/proposals/cloud-relay-and-mcp-federation-proposal.md) | `remote.*` & `cloudbots.*` | `backlog` |

---

## T3 Code Workspace Adapter（`t3 thread` ＋ 原子喚醒限流）

**Status:** Proposed（借鑑 `concord-mcp` v0.29.0 `#510`）

- 為 `AGENTS.md` / `hail.architecture.md` 預留的 **T3 Code** 補上對應 Workspace Adapter：
  - 透過 `t3 thread show <threadId> --json --messages 0` 讀取狀態（排除 `archived` / `settled` / `snoozed` 為 `dismissed`，依 `activeRunId` / `pendingRequestCount` 判斷 `busy` vs `resting`），並以 `t3 thread send <threadId> <notice>` 喚醒已關閉或休眠的 T3 thread（隔離 `T3CODE_HOME`）。
  - 採跨行程原子遞增檔（`writeFileSync(..., { flag: 'wx' })`）實作喚醒限流（如每 60 秒最多 1 次、每小時最多 6 次），避免雙 Agent 夜間互敲迴圈。
  - 注入固定邊界提示文字（不直接把對端原話當成使用者輸入），引導目標執行 `hail drain --mark-read`。

## `hail doctor` Session 可達性與版本漂移診斷

**Status:** Proposed（借鑑 `concord-mcp` v0.29.0 `#501`/`#508`）

- 新增 `hail doctor` 指令，從「靜態設定檢查」升級為檢驗在線 session 是否**實際可收訊**：
  1. SQLite DB／WAL 健康度與鎖檢查。
  2. 各在線 session 的真實可達狀態：`pi` bridge 執行版本是否落後現行 CLI（需重啟 `pi`）、`antigravity` 是否已透過 `hail reg` 寫入 `~/.hail/hosts/<sid>.json` 升級 `agentapi` 直投、`claude-code` `asyncRewake` waiter `.live` 心跳是否活躍、以及目標所在 Workspace 是否具備 `hostWake` 能力。
  3. 檢查已安裝的 hooks 設定（`~/.claude/settings.json`、`~/.codex/hooks.json`、`~/.gemini/config/hooks.json`）是否存在舊版殘留或格式異常。

## Adopt three Squad CLI improvements

**Status:** Implemented; regression tests added

Source: `D:\GitDev\agent-coder\docs\hail-squad-adoption-draft.md` and its comparison report.
The detailed contract is in [architecture spec](specs/hail.architecture.md#squad-三項-cli-改進已實作).

### Implementation order

1. **Message body via `--file`** for `send`, `ask`, and `reply`; accept UTF-8 paths and `-` stdin, reject conflict with positional body, preserve contents without shell interpolation.
2. **Collision-free aliases** with a schema migration (`name_base`, normalized key and unique index), transaction-safe suffix allocation, idempotent same-session registration, and deterministic repair of existing duplicates.
3. **`@all` and prefix broadcast** with shared `broadcast_id`, per-recipient delivery records, one-way ask/reply rejection, self/room/live filtering, and router-enforced ping-pong suppression with explicit single-target override.

### Acceptance coverage

- Added tests cover UTF-8/multiline path and stdin bodies, send/ask/reply parity, positional conflict, normalized alias collisions and idempotent registration, prefix CLI matching, local room filtering, shared broadcast records, ask rejection, ping-pong blocking and one-time unicast override.
- TTY stdin, remote `--file` body round-trip, failed adapter partial delivery, offline alias reservation, and concurrent process registration remain untested; V1 broadcast intentionally stays local because remote presence is not exchanged.

## Codex app-server integration

**Status:** Idle/active/no-server PoCs passed; queue-hook duplicate acceptance implemented

Add an optional Codex app-server delivery path so Hail can deliver inbound messages to the
matching Codex thread while it is active or idle. Keep the existing lifecycle-hook drain as
the fallback, and prevent a message from being delivered twice when both paths are enabled.

### PoC result (2026-12-08)

- On Windows with Codex CLI 0.174.0, `hail reg` registered the live TUI thread as
  `01a2537d-0fe3-79a1-867c-c065dadfbb60`.
- A separate `hail send` while the TUI was idle caused Codex to run a queue-triggered turn and
  reply `HAIL-POC-RECEIVED-1032`. The initial implementation called CLI acceptance `woken`;
  after the no-server test, it was corrected to report `queued` because acceptance does not
  confirm immediate execution.
- While a 30-second Codex command was running, a second `hail send` did not interrupt it.
  Codex completed the command first, then processed the queued message in the next turn and
  replied `ACTIVE-QUEUE-RECEIVED`.
- With the managed daemon stopped, `codex queue` still exited 0 and printed `Queued message`.
  It did not process the message until the session was resumed; after resume it replied
  `NO-SERVER-RECEIVED`. Therefore exit code 0 means accepted into Codex's queue, not necessarily
  woken now. Hail now reports `queued` for that result and marks its own copy read to prevent
  duplicate delivery. A CLI error leaves Hail's copy unread and eligible for fallback.
- Hail used `codex queue --thread <thread-id> --message <envelope>` against the CLI-managed
  app-server. It intentionally omitted `--resume`, so it did not start a second server to
  claim an already-loaded thread. Process inspection showed one TUI and its managed app-server;
  the queue client exited after submission. The temporary managed daemon was stopped afterward.
- Unit coverage and the full test suite passed (37/37).

The idle, active-turn queueing, and no-server durable-queue paths are validated. Duplicate behavior
is covered by a deterministic race acceptance test: a `PostToolUse` hook fires while the mocked
`codex queue` invocation is still pending, sees no in-flight message, and sees no duplicate after
queue acceptance. A queue error releases the message for exactly one later hook drain. This validates
Hail's queue/hook handoff; it does not claim Codex CLI's queue acceptance is proof of model execution.

### Architecture implications

- The router now honors Codex's `queue-while-busy` capability and submits messages while the
  registry marks the thread busy. This queues a follow-up turn; it does not steer or interrupt
  the current turn.
- Use `codex queue` as the Codex control channel. A successful CLI call consumes Hail's copy,
  even if Codex defers execution; a CLI error leaves Hail's message available for hook or
  workspace fallback.
- Codex-targeted messages enter `dispatching` in the same transaction that inserts them. Hook
  drains and unread counts skip this state; queue success marks the row read atomically, while
  queue failure changes it back to `queued` so a later hook can drain it once.
- Prefer connecting from the existing Hail command/adapter to a Codex-owned endpoint; do not
  require a Hail sidecar. Spawn `codex app-server` only if the supported connection mode requires
  it and can resume the exact target thread safely. Never launch a second server to resume a
  thread that is already owned by another server; Codex enforces a single active writer per thread.
- Track session/thread identity and active-turn state from the app-server lifecycle, with a
  heartbeat so presence does not depend on user commands.
- Make delivery claims idempotent across app-server and hook paths before marking a queued
  message consumed.

### Acceptance criteria

- Identify and validate a supported way to connect to the Codex app-server used by the
  target CLI or desktop session, and map Hail session IDs to Codex thread IDs reliably.
- Queue messages during an active turn for the next turn, and wake an idle loaded thread without
  requiring a new user prompt.
- Preserve Hail ask/reply and loop-guard semantics, and retain hook delivery as a fallback.
- Verify behavior for active, idle, unavailable-server, and duplicate-delivery cases.
