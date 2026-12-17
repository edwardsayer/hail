---
schema_version: 2
track: remote
tags: [hail, remote, mcp2cli, cursor, relay, peek]
stage: mcp2cli-transport
status: done
worktree: D:\GitDev\hail-wt-remote
branch: feat/remote
authorized_through: local_integration
authorization_ref: "2026-12-17 17:24 使用者指令「遠端軌啟動授權：remote.mcp2cli-transport -- 核准」"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/peer-inspection-and-activity-proposal.md
depends_on:
  - remote.transport-abstraction
  - core.security-difc-governance
history:
  - "2026-12-17: 自 dev/backlog.md Wave 4 #8 與 cloud-relay 提案 §4.2 階段二轉換立案"
  - "2026-12-17: 17:24 使用者核准啟動，轉 doing；前置依賴已併入 master 3929f90"
  - "2026-12-17: 主線整合 merge ef1c130，finalize 結案歸檔"
---
# Stage: remote.mcp2cli-transport — `mcp2cli` 傳輸整合、離線游標續傳與跨網回條

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已完成並歸檔（R1 實作 → 主線整合 merge `ef1c130` → R2 finalize 結案）
- 阻塞：無
- 下一步：無（已結案歸檔）；本軌僅剩 `remote.cloud-relay-hub`（backlog、未獲授權，含雲端架構二選一決策點），不自動啟動
- 最後更新：2026-12-17（R2）

## 2. 目標與範圍
打通本機 `hail` 透過外部 `mcp2cli`（MCP `2026-07-28` + `SEP-3415`）與遠端 MCP Server 互通及離線補收：
1. **實作 `src/adapters/transport/mcp.mjs`**：直接管理 `mcp2cli <hub> events stream`（不走 `mcp2cli daemon`），於 Windows 讀取 stdout NDJSON 並支援斷線指數退避重連；未安裝 `mcp2cli` 時僅停用 `mcp` transport，不影響本機操作。
2. **單一 Local Gateway 連線池與兩段式游標續傳**：由單一選配 Local Gateway 實例持有對外 `ssh`/`via`/`mcp2cli` 連線池與 `health()` 狀態投影，避免多視窗重複連線與互搶 `~/.hail/relays/<hub>.json` `last_cursor`；啟動或喚醒後先跑 `events poll --cursor` 排空 backlog（以 `message_id` `INSERT OR IGNORE` 去重），再接回 `events stream`。本機內部協作不依賴 Gateway。
3. **強制門鈴與 `room_ack`**：遠端入站訊息一律透過 Wave 1 Pointer Envelope 寫入並標記來源 DIFC taint；本地目標執行 `hail read` 進入 `fetched_by_agent` 後回傳 Hub `room_ack(message_id)`。
4. **跨機 `peek` 與輕量 Hub 成員心跳**：補齊 `connect.mjs` / transport `{ op: "peek" }` 與邏輯在線名單同步。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#51-always-on-中繼郵局支援關機暫存與-cursor-續傳)、[peer-inspection-and-activity-proposal.md](../specs/proposals/peer-inspection-and-activity-proposal.md#四演進路線)。

## 2.x 已交由主控自行決定的項目
- `~/.hail/relays/<hub>.json` 原子寫入與鎖檔實作
- Mock `mcp2cli` NDJSON 測試 harness 設計

## 3. 工項清單
- [x] 實作 `src/adapters/transport/mcp.mjs`（`events poll` + `events stream` + `room_send` + `room_ack`；外加 `events heartbeat` 與 `syncSince`／`healthCheck`；不走 `mcp2cli daemon`）
- [x] 實作 `~/.hail/relays/<hub>.json` 游標持久化與 `message_id` 冪等去重寫入（tmp+rename 原子寫入；`dispatchMessage({messageId})` 去重回 `duplicate`）
- [x] 遠端入站強制 Pointer Envelope 門鈴與 DIFC taint 標記（`external:mcp:<hub>`），及 `fetched_by_agent` 觸發 `room_ack`（`--peek` 不觸發）
- [x] 跨機 `{ op: "peek" }` 支援與受 `HAIL_PEEK_DISABLE=1`／DIFC 委託邊界約束（`hail peek <machine>/<agent>`）
- [x] 以模擬 MCP `2026-07-28` Server 完成 PoC-2（斷線離線 → 重連補收不漏不重）自動化驗收（`test/mcp2cli-transport.test.mjs`）

## 4. DoD 出口標準
- 未安裝 `mcp2cli` 的環境下，所有現有本機與 `ssh` 指令維持 100% 正常與 `hail doctor` 明確回報選配狀態。
- 離線期間累積訊息於重連後全數依 cursor 補收且 `INSERT OR IGNORE` 零重複，喚醒本機 idle Agent 並回傳 `room_ack`。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄

### R1（2026-12-17）：`mcp` Transport 整合、離線游標續傳、`room_ack` 與跨機 `peek`（已交付、待整合）
- 授權依據：2026-12-17 17:24 使用者指令「遠端軌啟動授權：remote.mcp2cli-transport -- 核准」（authorized_through: local_integration）；track-master 協調訊息 msg_7908ba3a7610 指示於 `D:\GitDev\hail-wt-remote`（`feat/remote`）接手，先同步 master `3929f90`。
- 做了什麼：
  - `src/adapters/transport/mcp.mjs`：實作 `mcp` Transport（`send`／`startRelay`／`syncSince`／`healthCheck`），以外部選配 `mcp2cli` 直接消費 NDJSON（`events poll --cursor`、`events stream --cursor`、`room_send`（stdin JSON）、`room_ack`、`events heartbeat`），**不走** `mcp2cli daemon`；兩段式啟動（poll 排空 backlog → stream 常駐）、串流退出即指數退避重連回到 poll；`inspectMcp2cli()`／`commandOnPath()` 純路徑掃描判斷是否安裝。`~/.hail/relays/<hub>.json` 以 tmp+rename 原子保存 `last_cursor`／`pending_acks`，每則訊息處理後落盤。
  - Hub 入站：`dispatchMessage` 新增 `messageId`／`createdAt`（`messageId` 冪等去重：已存過回 `duplicate` 只推游標不重寫不重喚；`createdAt` 保留 Hub 排序）；`connect.mjs` relay 層對 mcp 入站強制 `deliveryMode: "pointer"`、sender 標記 `external:mcp:<hub>` taint（`allowIfcOverride` 使訊息 `sensitivity_labels` 落盤並於目標 `read`/`drain` 累加自身 `taint_labels`）；`lookupMessage`／`presence` callback 傳入 transport：`fetched_at` 非空（`fetched_by_agent`）才呼叫 `room_ack`（`--peek` 不觸發），定期心跳同步輕量在線名單。
  - 跨機 `{ op: "peek" }`：`connect-server.mjs` 新增 `peek` op（遠端 `peekSession` + `HAIL_PEEK_DISABLE` 紅線 + `target_not_found` 等錯誤碼回傳）；`ssh.mjs` `send` 支援 `envelopeMeta.extra` 與失敗 `code` 透傳；`bin/hail.mjs` `hail peek <machine>/<agent>` 先本地 `assertCanPeek`（`writer`／`--no-peek` 委託邊界）再經 Transport 送 `{op:"peek", target, screen, lines, limit, callerSession, redact}`，回傳結果照本地規則施加 taint。
  - `machines.mjs`／CLI：`machine add --transport mcp --hub <hub> [--mcp2cli <cmd>]`；`machine ls` 顯示 mcp 型；`hail transports list` mcp 不再是 reserved。`doctor.mjs` 新增 `optional.mcp2cli` 選配狀態（未安裝僅回報，不計 warn／error）。
  - 文件：`dev/specs/hail.architecture.md` §3.6 增列 mcp transport／入站邊界／跨機 peek／心跳規格；`dev/adapters-status.md` §2.5 mcp 列改為已實作；`dev/origin-journey.md` 增里程碑摘要。
  - 測試：新增 `test/mcp2cli-transport.test.mjs`（4 tests：缺 mcp2cli 選配與 doctor、PoC-2 離線→重連補收不漏不重與游標回捲去重、`room_send`＋Loop Guard、`room_ack` 僅在 `fetched_by_agent` 後觸發）與 `test/remote-peek.test.mjs`（跨機 peek＋`HAIL_PEEK_DISABLE`＋委託／writer 邊界）；`test/transport-adapter.test.mjs` 更新 mcp 選配斷言。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=hail base=3929f90 head=91fd228 (src/adapters/transport/mcp.mjs, connect-server.mjs, machines.mjs, registry.mjs, ssh.mjs, src/remote/connect.mjs, src/router.mjs, src/doctor.mjs, bin/hail.mjs, test/mcp2cli-transport.test.mjs, test/remote-peek.test.mjs, test/transport-adapter.test.mjs, dev/specs/hail.architecture.md, dev/adapters-status.md, dev/origin-journey.md)
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/*.test.mjs → PASS (92/92, 0 fail, 0 skipped)
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/mcp2cli-transport.test.mjs test/remote-peek.test.mjs → PASS (5/5)
- 證據：document: dev/specs/hail.architecture.md §3.6「Transport Adapter 抽象、重連與跨機 Loop Guard」
- Spec：已同步（dev/specs/hail.architecture.md §3.6、dev/adapters-status.md §2.5、dev/origin-journey.md）
- 續接：已交付、待整合：commit `91fd228` 在 `feat/remote`（已同步 master `3929f90`），待 hail-main 核配序列化合併時段後 `git merge --no-ff feat/remote`；finalize（status=done／歸檔／TRACK）尚未執行。
- 下一步：發 status 向 hail-main 申請序列化 master 合併時段；合入後補整合證據並 finalize（status=done、歸檔至 dev/archive/stages/、TRACK-remote 更新、planning commit）。
- 寫者：hail-remote（term_edbede70-1ce7-43dc-990a-82c1a2f84387）
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-17）：主線整合完成與 finalize 結案歸檔
- 授權依據：`remote.mcp2cli-transport`（authorized_through: local_integration，2026-12-17 17:24 使用者指令）；track-master 協調訊息 msg_c5879638b703 核配獨佔 master 合併時段（先同步 master e029ecf；於 D:\GitDev\hail 執行 git merge --no-ff feat/remote；勿觸碰未追蹤 MASTER-ledger.md 與 dev/archive/ledgers/）。
- 做了什麼：
  - 先於 `D:\GitDev\hail-wt-remote`（`feat/remote`）`git merge master`（`e029ecf`）同步 `core.scheduled-callback-macro` 與 `core.adapter-hardening`，手動解決 `dev/origin-journey.md`／`dev/specs/hail.architecture.md` 文件衝突（保留兩軌新增條目、測試數更新 107），merge commit `191a5ae`；`node --test test/*.test.mjs` → 107/107 PASS。
  - 於 `D:\GitDev\hail`（master）`git merge --no-ff feat/remote` → merge commit `ef1c130`；`node --test test/*.test.mjs` → 107/107 PASS；未暫存／修改／提交未追蹤 `dev/planning/MASTER-ledger.md` 與 `dev/archive/ledgers/`。
  - finalize：補記整合證據、`status: done`、搬移 stage 至 `dev/archive/stages/STAGE-remote.mcp2cli-transport.md`、更新 `dev/planning/TRACK-remote.md`（本次歸檔批次 mcp2cli-transport；僅留未歸檔 cloud-relay-hub；移除前一歸檔批次列）、path-scoped planning commit（SHA 見結案回報，不寫回檔案避免自我引用），並同步合入 master。
- 回合結果：validation
- 回合出口：complete
- 證據：diff: repo=hail base=e029ecf merge=ef1c130（master；來源 feat/remote `191a5ae` = feat/remote `084b0d1` + master `e029ecf`）
- 證據：diff: repo=hail base=ef1c130 head=planning_commit（feat/remote worktree：archive 搬移與 TRACK-remote.md；planning commit 同步合入 master）
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/*.test.mjs → PASS (107/107, 0 fail, 0 skipped)
- 證據：command: cd D:\GitDev\hail && node --test test/*.test.mjs → PASS (107/107, 0 fail, 0 skipped)（master ef1c130 合入後）
- 證據：command: python track_status.py --check --track remote --stage remote.mcp2cli-transport --phase pre-finalize → PASS
- 證據：command: python track_status.py --check --track remote --phase final --all → PASS
- 證據：document: dev/archive/stages/STAGE-remote.mcp2cli-transport.md
- Spec：已同步（dev/specs/hail.architecture.md §3.6、dev/adapters-status.md §2.5、dev/origin-journey.md）——本次 finalize 未再改 spec
- 續接：本 stage 已結案：merge commit `ef1c130` 合入 master（107/107 PASS）；規劃檔更新於 planning_commit（feat/remote → 同步合入 master）。無未完項。
- 下一步：`track-status --next --track remote --json` → exit 4（本軌無 todo／doing，僅剩 backlog）：`remote.cloud-relay-hub` 仍為未授權 backlog（且含雲端架構二選一決策點 Node VPS vs Cloudflare DO），不自動啟動；本軌收工待機。
- 寫者：hail-remote（term_edbede70-1ce7-43dc-990a-82c1a2f84387）
<!-- track-next:1 -->
<!-- track-exit:1 -->
