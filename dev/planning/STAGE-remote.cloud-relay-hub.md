---
schema_version: 2
track: remote
tags: [hail, remote, cloud-hub, mcp, cli2mcp, cloudflare, vps]
stage: cloud-relay-hub
status: doing
worktree: D:\GitDev\hail-wt-remote
branch: feat/remote
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者指令「remote - Node VPS hail-hub -- 推進 todo」"
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
depends_on:
  - remote.mcp2cli-transport
history:
  - "2026-12-17: 自 dev/backlog.md Wave 4 #8 與 cloud-relay 提案 §4.2 階段三轉換立案"
  - "2026-12-17: 22:39 使用者拍板 Route 3A（Node VPS hail-hub）並核准啟動，轉 doing"
---
# Stage: remote.cloud-relay-hub — Always-on 雲端中繼郵局（MCP `2026-07-28` Hub / `cli2mcp`）

## 1. 現況摘要
- 進度：完成 5；移交 0
- 當前焦點：已交付、待整合（R1 完成 Route 3A `hail-hub`、MCP `2026-07-28` 端點、Webhook Ingress、`cli2mcp` 與 PoC-3；`a26e586` on `feat/remote`）
- 阻塞：無（主線整合待 hail-main 核配序列化合併時段）
- 下一步：向 hail-main 申請序列化 master 合併時段 → 合入後補整合證據並 finalize（status=done／歸檔／TRACK 更新／planning commit）
- 最後更新：2026-12-17（R1）

## 2. 目標與範圍
建立常駐公網可達的雲端訊息交換中樞（Always-on Hub），解決開發機休眠／NAT 隔離與雲端 Agent 互通：
1. **部署路線決策與實作**：
   - **路線 3A（Node VPS `hail-hub`）**：抽出 `hail` `store` + `router` 核心搭配 `@modelcontextprotocol/sdk`，跑在常駐主機／容器上。
   - **路線 3B（Cloudflare Workers + Durable Objects + SQLite）**：嚴格移植 `hail` 回條狀態機、游標與 Loop Guard 契約至 Serverless Durable Objects。
2. **MCP `2026-07-28` 協定端點**：提供 `room_send`、`room_fetch`、`room_ack` Tools、`io.modelcontextprotocol/events`（SEP-3415 `list`/`poll`/`stream`/`subscribe`）、`io.modelcontextprotocol/tasks` 與 HTTP Webhook Ingress Router。
3. **選配 `cli2mcp` 邊緣橋接**：讓僅支援 MCP 的客戶端可薄型對接 `hail` 生態。
4. **PoC-3 跨雲端閉環驗證**：本機 `hail ask` → 雲端 Hub → 模擬雲端節點回覆 → `ask_id` 喚醒本機 + `room_ack` + `hop_count` 遞增。

規格依據：[cloud-relay-and-mcp-federation-proposal.md](../specs/proposals/cloud-relay-and-mcp-federation-proposal.md#42-前置依賴與-wave-4-三階段交付路線)。

## 2.x 已交由主控自行決定的項目
- Hub 單調遞增 `cursor` 生成、過期 TTL 清理與冪等儲存細節
- `cli2mcp` 獨立模組結構與測試夾具

## 3. 工項清單
- [x] 完成雲端中樞部署路線決策（Route 3A Node VPS `hail-hub`，2026-12-17 22:39 使用者拍板）並寫入設計規格（`dev/specs/hail.architecture.md` §3.7、設計決策 #9）
- [x] 實作雲端中繼存儲（`src/hub/store.mjs`：`cursor` 佇列、TTL、`queued_at_relay` / `relayed_at` / `fetched_at` / `room_ack_at`、Hub 端 Loop Guard、tasks、subscriptions、members）
- [x] 實作 MCP `2026-07-28` Server 端點（`src/hub/protocol.mjs` + `server.mjs`：Tools + `MCP Events` SEP-3415 list/poll/stream/subscribe + `MCP Tasks` + Webhook Ingress + `/health`；`hail hub serve`）
- [x] 實作選配 `cli2mcp` 薄型邊緣 MCP Server（`src/hub/cli2mcp.mjs`；`hail cli2mcp serve`）
- [x] 完成 PoC-3 跨雲端問答閉環與斷線續傳端到端驗證（`test/cloud-relay-hub.test.mjs` 4 tests；全量 111/111 PASS）

## 4. DoD 出口標準
- **保留關卡（User Decision Gate）**：實作 Hub 主體前須先由使用者確認 Route 3A（Node VPS）或 Route 3B（Cloudflare Workers + DO）。
- `remote.mcp2cli-transport` 無需修改協定即可直連該中樞，完成「關機暫存 → 開機補收 → `room_ack`」與 `hop_count` 防迴圈閉環。
- 通過對應單元與端到端整合測試。

## 5. 輪次記錄

### R1（2026-12-17）：Route 3A `hail-hub` 實作、MCP `2026-07-28` 端點、`cli2mcp` 與 PoC-3（已交付、待整合）
- 授權依據：2026-12-17 22:39 使用者指令「remote - Node VPS hail-hub -- 推進 todo」（authorized_through: local_integration）；track-master 協調訊息 msg_51af5d0eb716 指示於 `D:\GitDev\hail-wt-remote`（`feat/remote`）接手，先同步 master `32e73c1`。
- 核准證據：route-3a:user:approved_rev｜rev: 32e73c1｜ref: 使用者 2026-12-17 22:39 於 hail-main 指令「remote - Node VPS hail-hub -- 推進 todo」（拍板 Route 3A Node VPS `hail-hub`，不採 Cloudflare DO）
- 做了什麼：
  - `src/hub/store.mjs`：SQLite WAL `hub.db`；`hub_messages`（`seq AUTOINCREMENT` 為單調遞增 cursor `c<seq>`；`message_id UNIQUE` 重複丮等回傳不新增 cursor；`expires_at` TTL + `pruneHub()`；回條 `queued_at_relay`→`relayed_at`→`fetched_at`→`room_ack_at` 與 `delivery_status` 狀態；Hub 端 Loop Guard 重用 `applyLoopGuard()`、未帶 `hop_count` 時由 parent +1）；`hub_tasks`（expects_reply 建 `task-<ask_id>` pending，回覆送達 completed）、`hub_subscriptions`、`hub_members`。
  - `src/hub/protocol.mjs` + `src/hub/server.mjs` + `src/hub/http.mjs`：MCP `2026-07-28` stateless JSON-RPC `POST /mcp`：`initialize`/`ping`/`tools/list`/`tools/call`（`room_send`/`room_fetch`/`room_ack`）；`io.modelcontextprotocol/events`（`list`/`poll`/`stream` NDJSON/`subscribe`/`unsubscribe`/`heartbeat`/`members`）；`io.modelcontextprotocol/tasks`（`get`/`update`/`list`）；`POST /webhooks/<target>`（或 `/webhooks/ingress?to=`，選配 `HAIL_HUB_WEBHOOK_TOKEN`）與 `GET /health`。
  - `src/hub/cli2mcp.mjs`：選配邊緣 MCP Server（同檨 JSON-RPC 面，對內直接 `dispatchMessage`/`getMessage`/`markMessageRead`，本地 `messages.rowid` cursor）。
  - `bin/hail.mjs`：`hail hub serve`（`--host`/`--port`/`--db`/`--ttl-ms`）與 `hail cli2mcp serve` 指令；`src/adapters/transport/mcp.mjs` 以 `HAIL_NODE` env 告知 Gateway 節點身分（`mcp2cli` 契約不變，供 Hub 端 `to` 過濾）。
  - 文件：`dev/specs/hail.architecture.md` 新增 §3.7 與設計決策 #9（Route 3A 拍板）；`dev/origin-journey.md` 里程碑摘要。
  - 測試：新增 `test/cloud-relay-hub.test.mjs`（4 tests：store 單元（cursor 冪等／TTL／Loop Guard／tasks／members）、Hub MCP HTTP 端點（tools/events/tasks/webhook token/stream/health）、`cli2mcp`、PoC-3 閉環：關機暫存 → 開機補收（Pointer+taint）→ ask_id 唤醒 → room_ack → hop 遞增 → Hub 端 Loop Guard 降級）。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=hail base=32e73c1 head=a26e586 (src/hub/store.mjs, protocol.mjs, server.mjs, cli2mcp.mjs, http.mjs, bin/hail.mjs, src/adapters/transport/mcp.mjs, test/cloud-relay-hub.test.mjs, dev/specs/hail.architecture.md, dev/origin-journey.md)
- 證據：command: cd D:\GitDev\hail-wt-remote && node --test test/*.test.mjs → PASS (111/111, 0 fail, 0 skipped)
- 證據：command: node --test test/cloud-relay-hub.test.mjs → PASS (4/4)
- 證據：document: dev/specs/hail.architecture.md §3.7「Always-on 雲端中繼郵局 hail-hub（Route 3A：Node VPS，MCP 2026-07-28）」
- Spec：已同步（dev/specs/hail.architecture.md §3.7 與設計決策 #9、dev/origin-journey.md）
- 續接：已交付、待整合：commit `a26e586` 在 `feat/remote`（已同步 master `32e73c1`），待 hail-main 核配序列化合併時段後 `git merge --no-ff feat/remote`；finalize（status=done／歸檔／TRACK）尚未執行。
- 下一步：發 status 向 hail-main 申請序列化 master 合併時段；合入後補整合證據並 finalize（status=done、歸檔至 dev/archive/stages/、TRACK-remote 更新、planning commit）。
- 寫者：hail-remote（term_edbede70-1ce7-43dc-990a-82c1a2f84387）
<!-- track-next:1 -->
<!-- track-exit:1 -->
