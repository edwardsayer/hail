---
schema_version: 2
track: remote
tags: [hail, remote, transport, ssh, via, loop-guard]
stage: transport-abstraction
status: doing
worktree: D:\GitDev\hail-wt-remote
branch: feat/remote
authorized_through: local_integration
authorization_ref: "2026-12-17 使用者核准啟動 remote.transport-abstraction"
specs:
  - specs/hail.architecture.md
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
depends_on:
  - core.wave1-baseline
history:
  - "2026-12-17: 自 cloud-relay-and-mcp-federation-proposal §4.2 階段一與 §5.5 轉換立案"
  - "2026-12-17: 使用者核准啟動，轉為 todo 並配賦 feat/remote worktree"
  - "2026-12-17: R1 實作 Transport Adapter/重連/Loop Guard，已交付、待整合"
---
# Stage: remote.transport-abstraction — `Transport Adapter` 抽象層重構、重連與跨機 Loop Guard

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已交付、待整合（R1 完成 Transport Adapter 抽象、relay 重連、store 回條欄位與跨機 Loop Guard；`ae86bb2` on `feat/remote`）
- 阻塞：無（主線整合待 hail-main 執行：`D:\GitDev\hail` master 工作樹由其持有，本終端禁止修改）
- 下一步：hail-main 於 `D:\GitDev\hail`（master）`git merge --no-ff feat/remote` 並跑 `node --test test/*.test.mjs`；合入後補末輪整合證據並執行 finalize（status=done／歸檔／TRACK 更新／commit）
- 最後更新：2026-12-17（R1）

## 2. 目標與範圍
建立與 `Harness Adapter`、`Workspace Adapter` 正交並列的第三軸 **`Transport Adapter`**：
1. 將 `src/remote/`（`connect.mjs`、`machines.mjs`）整理並對接至 `src/adapters/transport/`（`registry.mjs`、`ssh.mjs`，預留 `mcp.mjs`），提供統一契約 `send(target, envelopeMeta)`、`startRelay(onInbound)`、`syncSince(cursor)`、`healthCheck()`。
2. 強化 `ssh`/`via` 長連線斷線偵測、指數退避重連與 Relay 健康檢查，改善 `dispatchMessage` 對已知 `relay` 型態 machine 的路由。
3. 擴充遠端回條狀態（`queued_at_relay`、`relayed_at`）與跨機 Loop Guard（保留 `ask_id`、`reply_to_id`、`hop_count`、`max_hops`；達上限強制降為 `expects_reply=false`）。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#55-transport-adapter-抽象與跨機-loop-guard-延伸)。

## 2.x 已交由主控自行決定的項目
- `src/remote/` 與 `src/adapters/transport/` 之間 re-export 向後相容策略
- SQLite `messages` 欄位擴充與舊庫遷移細節

## 3. 工項清單
- [x] 設計並落地 `src/adapters/transport/registry.mjs` 與 `ssh.mjs`（封裝既有 `machines.mjs` / `connect.mjs`；預留 `mcp.mjs`、抽出 `loop-guard.mjs` 與 `connect-server.mjs`；`src/remote/*` 保留向後相容層）
- [x] 擴充 `store.mjs` 遠端中繼回條欄位（`queued_at_relay`、`relayed_at`，含舊庫 migration 與 `hail msg` 回條輸出）
- [x] 補齊跨機 `connect` 斷線指數退避重連（ping 握手確認、`startRelay` 事件與 `health()`）與 `healthCheck()`
- [x] 強化跨機 Loop Guard（`hop_count` / `max_hops` / `ask_id` / `reply_to_id` 雙向保留；Router 兩端與 Transport 雙邊違制降級；`relay` 型 machine 本地 `queued_at_relay` 佇列路由）
- [x] 確保 `test/remote-connect.test.mjs` 無迴歸並新增 Transport 抽象與重連測試（`test/transport-adapter.test.mjs` 6 tests；全量 69/69 通過）

## 4. DoD 出口標準
- 既有 `hail machine`、`hail connect` 與 `test/remote-connect.test.mjs` 完全向後相容。
- 雙端傳訊達 `max_hops` 時由 Router 與 Transport 雙邊強制禁止自動回覆。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄

### R1（2026-12-17）：Transport Adapter 抽象、relay 重連與跨機 Loop Guard 實作（已交付、待整合）
- 授權依據：2026-12-17 使用者核准啟動 `remote.transport-abstraction`（authorized_through: local_integration）；track-master 協調訊息 msg_d66cd0fe575b 指示於 worktree `D:\GitDev\hail-wt-remote`（`feat/remote`）接手，全程不修改 `D:\GitDev\hail` master 工作樹。
- 做了什麼：
  - 新增 `src/adapters/transport/`：`registry.mjs`（依 machine 設定選 adapter：`via` > `ssh`，`machine.transport` 明確指定優先）、`ssh.mjs`（`send`／`startRelay`／`syncSince`／`healthCheck` 契約）、`mcp.mjs`（預留，`available=false`）、`machines.mjs`、`connect-server.mjs`、`loop-guard.mjs`（單一實作 `applyLoopGuard()`）；`src/remote/connect.mjs` 與 `src/remote/machines.mjs` 改為向後相容 re-export／轉接層，`hail machine`／`hail connect` 簽名與 `test/remote-connect.test.mjs` 行為不變。
  - `store.mjs`：`messages` 新增 `queued_at_relay`／`relayed_at`（含 `ALTER TABLE` migration）；`insertMessage`、`updateDeliveryStatus`、`formatMessageReceipt` 支援，並於 `hail msg <id>` 回條輸出。
  - `dispatchMessage()` 對已知 `relay: true` machine 不再撥號，寫入本地 `queued_at_relay` 佇列（`to_name` 保留 `machine/agent` 供 `--subscribe` 拉取）；`connect --subscribe` 推送時以 COALESCE 寫入 `queued_at_relay`／`relayed_at`，接收端入庫時帶回。
  - `startRelay()`：以 `{op:"ping"}` 握手確認連線（spawn 成功不等於可達，`helloTimeoutMs` 未回應即重試）；非預期退出以 `backoffBaseMs * backoffFactor^(attempt-1)` 指數退避重連（預設 250ms×2，上限 30s；連線穩定 10s 後 attempt 歸零）；回傳 `health()`（`status`／`connected`／`attempts`／`lastError`／`lastConnectedAt`）。Adapter `healthCheck()` 以 ping RPC 回報 `{ok, reachable, status, latency_ms, pong, error}`（未知 machine→`unknown_machine`、程序退出→`unreachable`、reserved mcp→`unavailable`）。
  - 跨機 Loop Guard：Router 本機送出（含 remote machine/target 分支）與 connect server 遠端收件（`dispatchMessage`）都套用，Transport 在 `send()` 與 relay 推送／拉回時再套一次；達 `hop_count >= max_hops` 時 `expects_reply` 強制 `false`、`op` 由 `ask` 降為 `send`／`reply`，回報 `loop_guard_capped: true`；`ask_id`／`reply_to_id`／`hop_count`／`max_hops` 隨 envelopeMeta 與 relay 事件雙向保留。
  - CLI：`hail machine add <name> --relay`、`hail machine ls` 顯示 relay 型、`hail transports list`；`--help` 補相關選項說明。
  - `test/hail.test.mjs`：`makeIsolatedEnv` 補刪 `PI_CODING_AGENT`，修正 pre-existing 環境洩漏（Pi 工作階段內跑測試時 `pi` detector 蓋過 agy）導致的既有失敗；master 基線同樣失敗，非本 stage 邏輯問題。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=hail base=49c3412 head=ae86bb2 (bin/hail.mjs, src/adapters/transport/, src/remote/connect.mjs, src/remote/machines.mjs, src/router.mjs, src/store.mjs, test/transport-adapter.test.mjs, test/hail.test.mjs, dev/specs/hail.architecture.md, dev/adapters-status.md)
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/*.test.mjs → PASS (69/69, 0 fail, 0 skipped)
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/remote-connect.test.mjs → PASS (2/2；既有跨機 ask + NAT relay 回覆無迴歸)
- 證據：document: dev/specs/hail.architecture.md §3.6「Transport Adapter 抽象、重連與跨機 Loop Guard」
- Spec：已同步（dev/specs/hail.architecture.md §3.6；dev/adapters-status.md §2.5 Transport adapters）
- 續接：已交付、待整合：commit `ae86bb2` 在 `feat/remote`，尚未合入 master（`D:\GitDev\hail` 工作樹由 hail-main 持有，本終端禁改）；finalize（status=done／歸檔／TRACK）尚未執行。
- 下一步：hail-main 於 `D:\GitDev\hail`（master）執行 `git merge --no-ff feat/remote` 並跑 `node --test test/*.test.mjs`；合入後本軌補末輪整合證據、status=done、歸檔至 `dev/archive/stages/`、TRACK-remote 更新與 planning commit。
- 寫者：hail-remote（term_edbede70-1ce7-43dc-990a-82c1a2f84387）
<!-- track-next:1 -->
<!-- track-exit:1 -->
