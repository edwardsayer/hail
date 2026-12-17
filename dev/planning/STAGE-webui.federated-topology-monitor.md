---
schema_version: 2
track: webui
tags: [hail, webui, remote, topology, relay, cloudbots]
stage: federated-topology-monitor
status: doing
worktree: D:\GitDev\hail-wt-webui
branch: feat/webui
specs:
  - specs/proposals/cloud-relay-and-mcp-federation-proposal.md
  - specs/webui.dashboard.md
depends_on:
  - webui.local-dashboard-mvp
  - remote.mcp2cli-transport
authorized_through: local_integration
authorization_ref: "2026-12-17 22:39 使用者指令「cloudbots，webui -- 續作」"
history:
  - "2026-12-17: 依使用者規劃立案 WebUI 跨網與 Cloudbots 監控擴充 stage"
  - "2026-12-17: 使用者續作授權啟動；worktree D:\GitDev\hail-wt-webui／feat/webui"
---
# Stage: webui.federated-topology-monitor — 跨網聯邦拓蹼、Relay 游標與 Cloudbots 狀態監控

## 1. 現況摘要
- 進度：完成 4；移交 0（R1 實作與測試完成，待盲審）
- 當前焦點：R1 完成 telemetry／topology UI／八階 timeline／測試；待盲審與 drift 核對
- 阻塞：無
- 下一步：派盲審 reviewer → 修正 → 申請序列化 master 合併時段 → finalize
- 最後更新：2026-12-17（R1）

## 2. 目標與範圍
將 `hail ui` 從本機單機擴充為完整的跨機／跨雲觀測面：
1. **跨網部署與連線拓蹼**：納入試算 `~/.config/hail/machines.toml` 遠端節點連通性、SSH/`--via` tunnel 狀態、Cloud Relay Hub 連線與 `~/.hail/relays/<hub>.json` `last_cursor` 延遲指標，以及 Cloudbots（`webhook` / Dot / Duet / Muse）節點狀態與限流配額。
2. **跨網訊息傳輸追蹤**：在時間軸中呈現 `queued_at_relay` → `relayed_at` → `accepted_by_transport` → `fetched_by_agent` → `room_ack` 完整路徑。

## 2.x 已交由主控自行決定的項目
- 跨網健康探測的快取 TTL（避免高頻打遠端 `ssh`/`mcp2cli`）
- 遠端斷線／離線節點視覺降級呈現

## 3. 工項清單
- [x] 擴充遙測 API 彙整遠端 `machines`、`relays/<hub>.json` 游標與 Cloudbots 節點狀態
- [x] 拓蹼圖加入跨機邊界、Cloud Hub 與 Cloudbots 連線與健康燈號
- [x] 訊息追蹤器支援 `queued_at_relay` / `relayed_at` / `room_ack` 狀態顯示
- [x] 補齊整合測試並通過 `node --test test/*.test.mjs`

## 4. DoD 出口標準
- 遠端節點或 Hub 斷線時，UI 誠實呈現降級／離線狀態而不阻塞本機面板。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄

### R1（2026-12-17）：跨網拓蹼、Relay 游標與八階回條時間軸
- 授權依據：2026-12-17 22:39 使用者指令「cloudbots，webui -- 續作」（記於 MASTER-ledger；Orca msg_9145ef8c1e24）；worktree `D:\GitDev\hail-wt-webui`、branch `feat/webui`、`authorized_through: local_integration`；限制：嚴格唯讀零寫入 `hail.db`、零敏感 token/secret 外洩、免打包 Native Browser ESM + preact/htm + Inline SVG、push/tag/release 為保留關卡。
- 做了什麼：`telemetry.mjs` 重構 relay 解析（公開 `{hub,machine,last_cursor,updated_at,age_ms,pending_ack_count}`，內部保留 `pending_acks` id set 供 `room_ack` 推導而不外洩）；topology 的 `hub` 由 relay 狀態檔推導（cursor／age_ms／reason）、遠端 host 加 `hub`/`relay`/`reachable` 並以 gateway `hosts.<id>` 快照推導 online/offline/configured、edges 依 gateway/relay 狀態推導、`cloudbot:webhook` 反映 harness `webhook` adapter 與 `webhooks.json`（configured_count／aliases，不外洩 endpoint/env）、其餘 cloudbot 指向對應 stage reason、`rate_limit:null`；`mapReceipt` 加 `room_ack_reached`、`timelineFor` 擴為八階（sent／queued／queued_at_relay／relayed_at／accepted_by_transport／fetched_by_agent／room_ack／replied）；UI topology/messages/ui/theme 同步（動態 hub/cloudbot 文案、drawer 新欄位、八階 stepper 4×2 欄）；spec §3.3/§3.4/§3.5/§3.7/§4.4/§6.2/§6.3/§8 更新並新增 A13；origin-journey 里程碑更新；`test/webui.test.mjs` 更新＋新增 federated 整合測試。
- 回合結果：product
- 回合出口：continue
- 證據：command: `node --test test/webui.test.mjs` → PASS (11/11)
- 證據：command: `node --test test/*.test.mjs` → PASS (122/122, 17 files)
- 證據：command: `node dev/prototypes/webui-dashboard/selfcheck.mjs` → PASS (160/0, REV 65bc398b8f54)
- 證據：report: dev/tests/webui/federated-topology-monitor-R1/report.md
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=5d154b2 (src/webui/telemetry.mjs, src/webui/public/views/{topology,messages}.js, src/webui/public/{ui.js,theme.css}, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/origin-journey.md)
- Spec：已同步（specs/webui.dashboard.md — §3.3 hub/hosts/relay/cloudbots/edges/sources、§3.4 room_ack_reached、§3.5 八階 timeline、§3.7 relays 投影、§4.4 脫敏、§6.2/§6.3 UI、§8 A8/A10/A13）
- 續接：dev/planning/STAGE-webui.federated-topology-monitor.md#5-輪次記錄；待盲審（reviewer）與 drift 清單，再申請 master 合併時段
- 下一步：派盲審 reviewer → 修正 findings → 記錄審查行／漂移清單 → 申請 hail-main 序列化合併時段 → 合入 `D:\GitDev\hail` 全量驗證 → finalize 歸檔 → 回報 [track-finalize 完工] 並釋放合併時段
<!-- track-next:1 -->
<!-- track-exit:1 -->
