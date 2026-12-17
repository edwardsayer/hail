---
schema_version: 2
track: webui
tags: [hail, webui, remote, topology, relay, cloudbots]
stage: federated-topology-monitor
status: done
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
gates:
  - "review:reviewer:report_pass"
  - "drift:agent:drift_clean"
history:
  - "2026-12-17: 依使用者規劃立案 WebUI 跨網與 Cloudbots 監控擴充 stage"
  - "2026-12-17: 使用者續作授權啟動；worktree D:\GitDev\hail-wt-webui／feat/webui"
  - "2026-12-17: 四輪盲審 PASS、master 整合（64d237c）與 finalize 歸檔"
---
# Stage: webui.federated-topology-monitor — 跨網聯邦拓蹼、Relay 游標與 Cloudbots 狀態監控

## 1. 現況摘要
- 進度：完成 4；移交 0（已 finalize 歸檔）
- 當前焦點：已整合 master 並完成 finalize；webui 全軌已授權項目皆完工歸檔
- 阻塞：無
- 下一步：待命（webui track 無未完成已授權 stage）
- 最後更新：2026-12-17（R4）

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

### R2（2026-12-17）：盲審 findings 修正（受審基底 `eb1fed3`）
- 授權依據：同 R1（2026-12-17 22:39 使用者指令「cloudbots，webui -- 續作」）；限制同 R1。
- 做了什麼：修正 P1（`server.mjs` `semanticPayload` 遞迴忽略 `age_ms` 差異指紋，relay 狀態存在時 SSE 不重送 `topology`；新增測試；spec §3.8 補述）；P2（`configured_count` 改 `listWebhooks().length`；`cloudbot:webhook.available` 需 adapter 且有配置，空狀態誠實降級；UI relay age null-safe、aliases 空顯示「—」；deployment relays 文案改「未連線」；`room_ack` 標籤改「推導」；spec 範例與 §6.3 4×2 欄補述）。初審報告保存為 `review-round1.md`。
- 回合結果：product
- 回合出口：continue
- 證據：command: `node --test test/webui.test.mjs` → PASS (12/12)
- 證據：command: `node --test test/*.test.mjs` → PASS (123/123, 17 files)
- 證據：report: dev/tests/webui/federated-topology-monitor-R1/review-round1.md（初審 PASS-with-risk）
- 證據：report: dev/tests/webui/federated-topology-monitor-R1/report.md（R2 修正紀錄）
- Spec：已同步（§3.3 cloudbots 空狀態／範例、§3.8 差異指紋、§6.3 4×2 欄、§8 A10 空狀態）
- 續接：dev/planning/STAGE-webui.federated-topology-monitor.md#5-輪次記錄；待複審 PASS → 記審查行／漂移清單 → 申請 master 合併時段
- 下一步：派 reviewer 複審新 rev → 修正殘留 → 記 `審查：PASS` 與 `漂移清單` → 向 hail-main 申請序列化合併時段 → 合入／全量驗證／finalize → 回報完工並釋放時段

### R3（2026-12-17）：盲審收斂（PASS）與漂移核對
- 授權依據：同 R1（2026-12-17 22:39 使用者指令「cloudbots，webui -- 續作」）；限制同 R1。
- 做了什麼：初審（rev `eb1fed3`，PASS-with-risk，1 P1＋4 P2）→ R2 修正（`33f24bc`）；二審（`33f24bc`，PASS-with-risk，No issues found；唯一保留為複審未獨立跑測試）→ 補跑測試第三審（PASS-with-risk，No issues found；唯一保留為工作樹有未追蹤 review-round2.md）→ 將 review-round2/3 文件 commit（`3ba1e78`，僅 docs 變更）→ 第四審（HEAD `3ba1e78`）**PASS**（No issues found；工作樹乾淨；三組驗證本輪獨立重跑通過）。報告版本：`review.md`（第四輪最終 PASS）、`review-round1.md`、`review-round2.md`、`review-round3.md`。R2 修正：SSE 差異指紋遞迴忽略 `age_ms`（不每 tick 重送 topology，新增測試）；`configured_count` 用 `listWebhooks().length`；`cloudbot:webhook.available` 需 adapter 且 `configured_count > 0`（空狀態誠實降級）；UI relay age null-safe、aliases 空顯示「—」、`room_ack` 標籤改「推導」、deployment relays 文案改「未連線」；spec §3.3／§3.8／§6.3／§8 同步。
- 回合結果：validation
- 回合出口：external_blocker
- 審查：PASS｜report: tests/webui/federated-topology-monitor-R1/review.md
- 漂移清單：dev/tests/webui/federated-topology-monitor-R1/review-round2.md 漂移清單 1–10（federated 階段累積差異 5d154b2..3ba1e78，原型 approved_rev 65bc398b8f54）：Hub 降級文案／表頭「未連線」、cloudbot configured_count 顯示、hub/cloudbot drawer 新欄位、host 表頭與 drawer 的 hub/reachable/relay、hub 狀態標籤「未連線」、訊息八階時間軸與 room_ack_reached、時間軸 4×2 欄、拓蹼表格 hub age、deployment relays「未連線」、room_ack 標籤「推導」；全部屬 spec §3.3／§6.2／§6.3／§3.7／§3.8 授權差異
- 核准證據：drift｜rev: 3ba1e78d305c37df460c5cc38f2ced57b2aa35b5｜ref: 第四輪盲審 PASS（review.md）確認 10 項漂移皆為 spec 授權差異、無未授權可見行為變更
- 證據：command: `node --test test/webui.test.mjs` → PASS (12/12)（第四輪 reviewer 獨立重跑）
- 證據：command: `node --test test/*.test.mjs` → PASS (123/123, 17 files)（第四輪 reviewer 獨立重跑）
- 證據：command: `node dev/prototypes/webui-dashboard/selfcheck.mjs` → PASS (160/0, REV 65bc398b8f54)
- 證據：report: dev/tests/webui/federated-topology-monitor-R1/review.md（gate-verdict PASS｜gate-reviewed-rev 3ba1e78d305c37df460c5cc38f2ced57b2aa35b5）
- 證據：blocker: 待 hail-main 核配序列化 master 合併時段；已透過 Orca 訊息 msg_86f974973600 申請，等待回覆
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=5d154b2 head=3ba1e78 (src/webui/, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/tests/webui/federated-topology-monitor-R1/*, dev/planning/STAGE-webui.federated-topology-monitor.md)
- Spec：已同步（specs/webui.dashboard.md — §3.3／§3.4／§3.5／§3.7／§3.8／§4.4／§6.2／§6.3／§8 A8/A10/A13）
- 續接：dev/planning/STAGE-webui.federated-topology-monitor.md#5-輪次記錄；待 hail-main 核配 master 合併時段，合入 `D:\GitDev\hail`（master `5d154b2`，為 HEAD 祖先，無需再同步）→ 跑全量測試 → finalize 歸檔 → 回報 [track-finalize 完工] 並釋放時段
- 下一步：待 hail-main 回覆合併時段；取得後 `git -C D:\GitDev\hail merge --no-ff feat/webui` → `node --test test/*.test.mjs` → finalize（status=done／歸檔／TRACK／path-scoped commit）→ 回報 [track-finalize 完工] 並釋放時段
- 解除條件：slot: hail-main 授予序列化 master 合併時段（feat/webui → master，webui.federated-topology-monitor）

### R4（2026-12-17）：master 整合（64d237c）與 finalize
- 授權依據：同 R1；Orca 協調訊息 `msg_6d3bd84a7570` 核配 D:\GitDev\hail（master `5d154b2`）獨佔合併時段予 hail-webui，要求完成本機主線整合與 finalize。
- 做了什麼：確認 master `5d154b2` tracked clean；`git -C D:\GitDev\hail merge --no-ff feat/webui`（來源 HEAD `77c2d0c`、整合前 master `5d154b2`）→ merge commit `64d237c`（無衝突）；master 全量 `node --test test/*.test.mjs` → 123/123 PASS；清除 wait、stage `status: done`、更新 TRACK-webui、歸檔 stage；path-scoped commit；未觸碰未追蹤 `MASTER-ledger.md`／`MASTER-decisions.md`／`dev/archive/ledgers/`，未 push/tag。
- 回合結果：validation
- 回合出口：complete
- 證據：command: `git -C D:\GitDev\hail merge --no-ff feat/webui` → merge commit `64d237c`（來源 `77c2d0c`，master 先前 `5d154b2`）
- 證據：command: `node --test test/*.test.mjs`（master `64d237c`）→ PASS (123/123, 17 files)
- 證據：diff: repo=hail master 5d154b2..64d237c (src/webui/, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/tests/webui/federated-topology-monitor-R1/, dev/planning/STAGE-webui.federated-topology-monitor.md → archive)
- 證據：report: tests/webui/federated-topology-monitor-R1/review.md（gate-verdict PASS｜gate-reviewed-rev 3ba1e78d305c37df460c5cc38f2ced57b2aa35b5）
- Spec：已同步（specs/webui.dashboard.md；無新變更）
- 續接：已結案歸檔；webui 全軌已授權項目（architecture-and-prototype／local-dashboard-mvp／federated-topology-monitor）皆完成
- 下一步：待命；本 stage 已結案歸檔，master 合併時段已釋放
