---
schema_version: 2
track: webui
tags: [hail, webui, server, cli, local, dashboard]
stage: local-dashboard-mvp
status: done
worktree: D:\GitDev\hail-wt-webui
branch: feat/webui
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
  - specs/webui.dashboard.md
depends_on:
  - webui.architecture-and-prototype
authorized_through: local_integration
authorization_ref: "2026-12-17 17:24 使用者指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」"
gates:
  - "review:reviewer:report_pass"
  - "drift:agent:drift_clean"
history:
  - "2026-12-17: 依使用者規劃立案 WebUI 本機 MVP stage"
  - "2026-12-17: Prototype v2 rev 65bc398b8f54 核准，使用者明確授權啟動 local-dashboard-mvp"
  - "2026-12-17: 完成三輪盲審 PASS、master 整合（2b77378）與 finalize 歸檔"
---
# Stage: webui.local-dashboard-mvp — 本機唯讀 WebUI Server（`hail ui`）與即時監控

## 1. 現況摘要
- 進度：完成 4；移交 0（已 finalize 歸檔）
- 當前焦點：已整合 master 並完成 finalize；接續 `webui.federated-topology-monitor`
- 阻塞：無
- 下一步：接續已授權的 `webui.federated-topology-monitor`
- 最後更新：2026-12-17（R4）

## 2. 目標與範圍
將確認通過的原型落地為內建 CLI 子指令 `hail ui [--port <n>] [--host 127.0.0.1] [--open]`：
1. **唯讀後端服務**：基於 Node 內建 `node:http`，唯讀呼叫 `openReadOnlyStore()`、`runDoctor()` 與 `inspectReceipt()`，搭配輕量 polling 或 SSE 推播即時狀態更新。
2. **安全護欄**：預設僅綁定 `127.0.0.1`，不對 `hail.db` 執行任何寫入；對 `hosts/*.json` 敏感憑證欄位（`csrf_token` 等）做嚴格剝離。
3. **本機三大視圖**：部署狀態總覽、本機 Session × Workspace 拓蹼圖、訊息列表與回條狀態機檢視器（支援依 `ask_id` / `broadcast_id` 過濾）。

## 2.x 已交由主控自行決定的項目
- HTTP API 路由結構與輪詢／SSE 刷新間隔預設值
- 靜態資源內嵌方式與回歸測試（`node:http` 本地隨機 port 整合測試）

## 3. 工項清單
- [x] 實作本機唯讀遙測匯聚層與脫敏規則（Zero-write guarantee）：`src/webui/telemetry.mjs`
- [x] 實作 `hail ui` CLI 子指令與 `node:http` 靜態頁／API／SSE 端點：`src/webui/server.mjs`、`bin/hail.mjs ui`
- [x] 落地部署狀態、本機連線拓蹼與訊息傳輸狀態 UI：`src/webui/public/`（正式三視圖 Topbar Tabs，無情境切換）
- [x] 補齊 API 唯讀不建庫／不洩密測試與 `node --test test/*.test.mjs` 通過：`test/webui.test.mjs`（10 tests），全量 121/121

## 4. DoD 出口標準
- `hail ui` 在未初始化 `HAIL_HOME` 下仍可安全啟動並誠實顯示空狀態，不建立或修改 `hail.db`。
- 回應不含敏感 token/secret；三大視圖與已鎖定原型無未授權 UX 漂移。
- `node --test test/*.test.mjs` 全數通過。

## 5. 輪次記錄

### R1（2026-12-17）：實作唯讀 `hail ui`（API/SSE/三視圖）與整合測試
- 授權依據：使用者 2026-12-17 17:24 指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」（記於 MASTER-ledger）；Orca 協調訊息 `msg_04fb00dc4bf1`。限制：嚴格唯讀零寫入 `hail.db`、零敏感 token/secret 外洩、免打包 Native Browser ESM + preact/htm + Inline SVG；`webui.federated-topology-monitor` 維持 backlog；push／tag／發布為保留關卡；全程 `D:\GitDev\hail-wt-webui`（`feat/webui`）。
- 做了什麼：
  - 新增 `src/webui/telemetry.mjs`：純讀投影 health／deployment（`runDoctor()` 5s 快取 + `wake_matrix`）／topology（`hosts[]` 四 workspace 容器、`gateway`、`hub`、`cloudbots`、`edges`）／messages（`getTail()`/`inspectReceipt()` + 120cp excerpt + 秘密遮蔽 + `include=body` 最嚴邊界）／loop-guard（`broadcast_suppressions`）／schedules/relays feature-detect；SSE 四通道快照。
  - 新增 `src/webui/server.mjs`：`node:http` GET/HEAD-only、loopback Host 白名單 421、同源 Origin 403、CSP（importmap hash）/nosniff/no-store、8 條 SSE 上限（503 `stream_limit_reached`）、靜態資源限 `src/webui/public/`、`sqlite_busy` → 503 retryable。
  - 新增 `src/webui/public/`：正式三視圖（部署狀態／連線拓蹼／訊息傳輸）+ Topbar Tabs + EventSource SSE（無情境切換器）；vendored preact 10.25.4／htm 3.1.1（MIT／Apache-2.0）。
  - 新增 `bin/hail.mjs ui [--port --host --interval --open --home --json]`（預設 4245、loopback-only、非 loopback 拒絕啟動）。
  - 新增 `test/webui.test.mjs` 7 tests（空 HAIL_HOME 唯讀、脫敏/受限與 labeled body/零寫入 session 不變、schedules/relays metadata、Host/Origin/method/CSP 護欄、SSE 初始快照與釋放、第 9 條 stream 503、CLI `--port 0 --json`）。
  - 同步更新 `dev/specs/webui.dashboard.md`（實作現況、delivery_status 值域 `queued_at_relay`、timeline queued 時戳、direct edge `unavailable`、DIFC body 最嚴邊界 A12、receipt_detail `token` 遮蔽）與 `dev/origin-journey.md` 里程碑摘要；報告 `dev/tests/webui/local-dashboard-mvp-R1/report.md`。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=2ed837f (src/webui/telemetry.mjs, src/webui/server.mjs, src/webui/public/, bin/hail.mjs, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/origin-journey.md)
- 證據：command: `node --test test/webui.test.mjs` → PASS (7/7)
- 證據：command: `node --test test/*.test.mjs` → PASS (94/94, 12 files)
- 證據：command: `node --check` 全部新增／修改 JS → PASS
- 證據：command: CDP headless Chrome（live `hail ui`，3 視圖 + empty store）→ PASS（title `hail ui — 觀測儀表板`、0 console errors）
- 證據：report: dev/tests/webui/local-dashboard-mvp-R1/report.md
- Spec：已同步（specs/webui.dashboard.md — §3.4/§3.5/§4.2/§4.3/§5/§8 與實作現況；origin-journey 里程碑摘要）
- 續接：dev/planning/STAGE-webui.local-dashboard-mvp.md#5-輪次記錄；待同步最新 master（`32e73c1`）→ 派盲審 reviewer → drift_clean → 向 hail-main 申請序列化合併時段 → finalize
- 下一步：先把最新 master 同步進 `feat/webui`，送獨立 reviewer 盲審（`dev/tests/webui/local-dashboard-mvp-R1/review.md`），通過後記 `審查：PASS｜report:` 與 `漂移清單：none (compared: 65bc398b8f54..<rev>)`，再向 hail-main 申請 master 合併時段並完成 finalize（歸檔／TRACK／commit）
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-17）：盲審 findings 修正與 master 同步（受審基底 e24f7ce）
- 授權依據：同 R1（使用者 2026-12-17 17:24 指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」）；限制同 R1。依 Orca 訊息 `msg_04fb00dc4bf1`：同步最新 master `32e73c1` 後才送盲審。
- 做了什麼：合併 master `32e73c1` 至 `feat/webui`（解 `bin/hail.mjs` import 與 `dev/origin-journey.md` 條目衝突，保留兩側）；完成獨立 reviewer 盲審（報告 `dev/tests/webui/local-dashboard-mvp-R1/review.md`，受審 rev `e24f7ce`）並修 findings：P1-1 timeline `queued.at` 讀 `queued_at_relay`；P1-2 `hail ui` 非 loopback `--host` / 非法 `--interval` 以 exit code 2 結束；P2-1 多餘逗號造成 timeline hole；P2-2 無篩選 messages 改用 `created_at DESC, message_id DESC`；P2-3 `limit` 超過 200 截斷（clamp）；P2-4 API 路徑 405/421 改回 JSON 錯誤信封（`method_not_allowed`／`misdirected_request`）；P2-5 topology.sources 的 `schedules`／`machines` feature-detect 誠實度；P2-6 Host 嚴格 loopback 正規式（只接受 loopback 名＋可省略埠；帶埠須等於實際監聽埠；拒絕 `127.0.0.1:4245@evil`／`localhost:4245.evil.tld`）；P2-7 SSE 改單一 server 計時器廣播（移除每連線 poll 與 `snapshot()` 內未用 health）；P2-8 清死碼與 registry 預設值；P2-9 前端初始載入失敗退避重試、SSE 事件可 seed 資料、`generated_at` 改讀各通道；P2-10 補測（A10 edges/cloudbots、timeline queued.at、broadcast detail、409 ambiguous_id、limit clamp、SSE delta 推送、ping、CLI exit 2），同步規格（§1.1 exit 2、§3.4 limit clamp、§3.5 timeline、§2 錯誤信封、§3.7 原因文案與 relays feature-detect）與報告測試數（116/116、16 檔）。
- 回合結果：product
- 回合出口：continue
- 證據：diff: repo=hail-wt-webui branch=feat/webui (src/webui/telemetry.mjs, src/webui/server.mjs, src/webui/public/app.js, src/webui/public/views/*.js, bin/hail.mjs, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/tests/webui/local-dashboard-mvp-R1/*)
- 證據：report: dev/tests/webui/local-dashboard-mvp-R1/review.md（盲審 PASS-with-risk；0 P0、2 P1 已修、P2 修 9 項）
- 證據：command: `node --test test/webui.test.mjs` → PASS (10/10)
- 證據：command: `node --test test/*.test.mjs` → PASS (117/117, 16 files)
- 證據：command: `node --check` 全部新增／修改 JS → PASS
- Spec：已同步（specs/webui.dashboard.md — exit code 2、limit clamp、queued.at、405/421 JSON 信封、sources 誠實度）
- 續接：dev/planning/STAGE-webui.local-dashboard-mvp.md#5-輪次記錄；修正後待複審（或記錄 PASS）→ 記審查行／漂移清單 → 申請 hail-main 序列化合併時段
- 下一步：把 R2 修正提交，複審盲審 finding 修正；確認 `審查：PASS｜report: dev/tests/webui/local-dashboard-mvp-R1/review.md` 與 `漂移清單` 後向 hail-main 申請序列化 master 合併時段，合入後跑全量測試並 finalize

### R3（2026-12-17）：三輪盲審收斂（PASS）與漂移核對
- 授權依據：同 R1（使用者 2026-12-17 17:24 指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」）；限制同 R1。
- 做了什麼：初審（rev `e24f7ce`，PASS-with-risk，2 P1＋10 P2）後修正 P1-1／P1-2 與多項 P2（`505f82f`）；二審指出 P2-5 machines source 殘餘、P2-6 Host 前綴比對未實際生效、缺 ping 斷言，再修（`641d925`）：`topology.sources.machines` 改依 `remoteHosts.length > 0 ? "ok" : "empty"`、`loopbackHost()` 改嚴格正規式且帶埠須等於實際監聽埠、新增 `pingIntervalMs` 選項與 SSE ping 斷言測試；三審（rev `641d925`）確認 **PASS**（0 P0／0 P1／0 新 finding）。報告版本：`review.md`（最終 PASS）、`review-round1.md`、`review-round2.md`。規格同步 Host 正規式與 Node parser 可能回 400 註記。
- 回合結果：product
- 回合出口：external_blocker
- 審查：PASS｜report: tests/webui/local-dashboard-mvp-R1/review.md
- 漂移清單：dev/tests/webui/local-dashboard-mvp-R1/review-round1.md §3 — 必要差異：`queued_at_relay` token／timeline／meta、全文改按需 `fetch(?include=body)`、pi bridge 版本未知文案、`.boot-screen` 載入態、title/icon、移除原型限定情境切換；全部源自 spec §3.4／§7／§6.0，無未授權 UX 變更
- 核准證據：drift｜rev: 641d9259bbf4a23f9c9af834f9a40cdfbd4e8203｜ref: 審查報告 §3 逐項判定皆屬規格要求（queued_at_relay 值域、原型限定移除、載入態、版本未知文案）；無未授權可見行為變更
- 證據：command: `node --test test/webui.test.mjs` → PASS (10/10)
- 證據：command: `node --test test/*.test.mjs` → PASS (117/117, 16 files)
- 證據：report: dev/tests/webui/local-dashboard-mvp-R1/review.md（gate-verdict PASS｜rev 641d9259bbf4a23f9c9af834f9a40cdfbd4e8203）
- 證據：blocker: 合併主線序列化時段未空出（目前 hail-cloudbots 持有）；已透過 Orca 訊息 msg_c321c63ec467 向 hail-main 申請，等待回覆
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=32e73c1 head=641d925 (src/webui, bin/hail.mjs ui, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/tests/webui/local-dashboard-mvp-R1/*)
- Spec：已同步（specs/webui.dashboard.md — Host 白名單正規式、machines source、exit code 2、limit clamp、timeline queued.at、405/421 JSON 信封）
- 續接：dev/planning/STAGE-webui.local-dashboard-mvp.md#5-輪次記錄；待 hail-main 授予序列化 master 合併時段，合入後跑全量測試並完成 finalize（末輪／status=done／歸檔／TRACK／commit）
- 下一步：待 hail-main 回覆合併時段；取得後以 `git merge --no-ff feat/webui` 合入 `D:\GitDev\hail`（不得觸碰未追蹤 MASTER-ledger.md 與 dev/archive/ledgers/）、跑全量測試、finalize 歸檔，再接續已授權的 `webui.federated-topology-monitor`
- 解除條件：slot: hail-main 授予序列化 master 合併時段（feat/webui → master）
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R4（2026-12-17）：master 整合（2b77378）與 finalize
- 授權依據：同 R1；Orca 協調訊息 `msg_f45c75ffb1dd` 核配 D:\GitDev\hail（master `4cc1481`）獨佔合併時段（Queue #1）給 hail-webui，要求完成本機主線整合與 finalize。
- 做了什麼：在 `D:\GitDev\hail-wt-webui`（`feat/webui`）合併最新 master `4cc1481`（含 `remote.cloud-relay-hub`；解 `bin/hail.mjs` 參數宣告與 `dev/origin-journey.md` 條目衝突）→ `9f4d1ca`；在 `D:\GitDev\hail` 以 `git merge --no-ff feat/webui` 合入（整合前 master `4cc1481`、來源 HEAD `9f4d1ca`、合入 commit `2b77378`），跑全量測試 121/121 PASS；清除 wait_*、更新 TRACK-webui、歸檔 stage；未觸碰未追蹤 `MASTER-ledger.md`／`MASTER-decisions.md`／`dev/archive/ledgers/`，未 push/tag。
- 回合結果：validation
- 回合出口：complete
- 證據：command: `git -C D:\GitDev\hail merge --no-ff feat/webui` → merge commit `2b77378`（來源 `9f4d1ca`，master 先前 `4cc1481`）
- 證據：command: `node --test test/*.test.mjs`（master `2b77378`）→ PASS (121/121, 17 files)
- 證據：diff: repo=hail master 4cc1481..2b77378 (src/webui/, bin/hail.mjs, test/webui.test.mjs, dev/specs/webui.dashboard.md, dev/planning/STAGE-webui.local-dashboard-mvp.md → archive)
- 證據：report: tests/webui/local-dashboard-mvp-R1/review.md（gate-verdict PASS）
- Spec：已同步（specs/webui.dashboard.md；無新變更）
- 續接：已結案歸檔；後續工作見 `dev/planning/STAGE-webui.federated-topology-monitor.md`
- 下一步：依 2026-12-17 22:39 使用者授權接續 `webui.federated-topology-monitor`（backlog → doing）；本 stage 已結案歸檔，master 合併時段已釋放。
