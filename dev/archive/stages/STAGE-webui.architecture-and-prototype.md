---
schema_version: 2
track: webui
tags: [hail, webui, prototype, spec, ux]
stage: architecture-and-prototype
status: done
worktree: D:\GitDev\hail-wt-webui
branch: feat/webui
specs:
  - specs/hail.architecture.md
  - specs/proposals/message-envelope-and-receipt-proposal.md
  - specs/webui.dashboard.md
authorized_through: prototype
authorization_ref: "2026-12-17 使用者核准啟動 webui.architecture-and-prototype"
gates:
  - "self:agent:check_pass"
  - "prototype:user:approved_rev"
history:
  - "2026-12-17: 依使用者規劃建立 WebUI 原型與規格設計 stage"
  - "2026-12-17: 使用者核准啟動原型設計，轉為 todo 並配賦 feat/webui worktree"
  - "2026-12-17: R1 完成 webui.dashboard 規格與互動原型自檢，宣告使用者原型關卡"
  - "2026-12-17: 使用者回饋後完成 Prototype v2（Tabs、三區星狀拓蹼、Hybrid Gateway），待重新確認 approved_rev"
  - "2026-12-17: 使用者核准並鎖定 Prototype v2 rev 65bc398b8f54；architecture-and-prototype 結案"
---
# Stage: webui.architecture-and-prototype — WebUI 資訊架構、遙測 API 規格與互動原型

## 1. 現況摘要
- 進度：完成 4；移交 0
- 當前焦點：Prototype v2 rev `65bc398b8f54` 已由使用者核准；stage 已結案
- 阻塞：無
- 下一步：依使用者 2026-12-17 17:24 授權，接續 `webui.local-dashboard-mvp`（實際執行與驗收記於該 stage）
- 最後更新：2026-12-17（R3）

## 2. 目標與範圍
在動手寫正式 Server 前，先收斂 WebUI 的視覺架構、資料安全邊界與操作體驗：
1. 建立 `dev/specs/webui.dashboard.md`：定義唯讀 JSON/SSE API（映射 `runDoctor()`、`who --all`、`msg`/`tail`、`schedules`、relay cursor），明定隱私遮罩規則（不暴露 `csrf_token` / secret / 受限房高敏內文）。
2. 設計三大核心面板之資訊架構與互動原型（單檔或靜態 HTML Playground）：
   - **部署狀態**：Hooks / Pi Bridge 版本漂移矩陣、SQLite WAL / 未讀一致性、各宿主 `hostWake` 能力燈號。
   - **連線拓蹼**：Harness × Workspace × Remote Machines × Cloud Hub × Cloudbots 節點圖與活著狀態（`pid`/`ttl`/`offline`）。
   - **訊息傳輸狀態**：訊息生命週期追蹤（`sent` → `accepted_by_transport` → `fetched_by_agent` → `replied`）、Broadcast 展開與 Loop Guard 攔截檢視。
3. 交付原型予使用者檢視並取得 `approved_rev` 鎖定。

## 2.x 已交由主控自行決定的項目
- 原型互動測試資料集（fixture JSON）與圖表／拓蹼排版視覺微調

## 3. 工項清單
- [x] 建立 `dev/specs/webui.dashboard.md`（唯讀 API 契約與安全脫敏規則）
- [x] 製作三大視圖互動式 HTML 原型（部署狀態、連線拓蹼、訊息傳輸狀態）
- [x] 執行原型確定性自檢（HTML/JS 語法與結構）：v2 `selfcheck.mjs` 160/0、`node --check` 11 檔、headless Chrome 12 視圖×情境 0 console error
- [x] 取得使用者檢視並鎖定 `prototype:user:approved_rev`（rev `65bc398b8f54`；使用者核准證據見 R3）

## 4. DoD 出口標準
- **User Prototype Gate**：原型僅做確定性自檢後直接交使用者檢視；未取得 `prototype:user:approved_rev` 前不派獨立 reviewer、不推進正式實作。
- `dev/specs/webui.dashboard.md` 完成並與確認後原型一致。

## 5. 輪次記錄

### R1（2026-12-17）：建立 webui.dashboard 規格與三視圖互動原型，交付使用者原型關卡
- 授權依據：2026-12-17 使用者核准啟動 `webui.architecture-and-prototype`（`authorized_through: prototype`；`gates: self:agent:check_pass, prototype:user:approved_rev`）；Orca 協調訊息 `msg_c09c6962aad6` 指示全程於 worktree `D:\GitDev\hail-wt-webui`（`feat/webui`，基線 `49c3412`）推進至保留關卡，不修改 `D:\GitDev\hail`（`master`）。
- 做了什麼：新增 `dev/specs/webui.dashboard.md`（唯讀 JSON/SSE API 契約 §3、隱私脫敏規則 §4、狀態語意 §5、三視圖資訊架構 §6、原型基準與 approved_rev §7、A1–A9 驗收契約 §8）；新增 `dev/prototypes/webui-dashboard/` 互動原型（免打包 Native ESM + vendored preact 10.25.4 / preact-hooks / htm 3.1.1 + Inline SVG；healthy／attention／empty 三情境；部署狀態／連線拓蹼／訊息傳輸三視圖，含廣播展開、五階回條時間軸、hop 預算與 Loop Guard 面板；`serve.mjs` 零依賴 loopback 靜態伺服器；`selfcheck.mjs` 確定性自檢）；執行 JS 語法、fixture 形狀、CSP importmap hash 與 headless Chrome 渲染冒煙驗證；未動產品 `src/`／`bin/`／`test/`，未派 reviewer、未進 `webui.local-dashboard-mvp`。
- 回合結果：docs
- 回合出口：external_blocker
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=49c3412 worktree=D:\GitDev\hail-wt-webui (dev/specs/webui.dashboard.md, dev/prototypes/webui-dashboard/{index.html,app.js,ui.js,fixtures.js,theme.css,serve.mjs,selfcheck.mjs,README.md,views/*,vendor/*})
- 證據：document: dev/specs/webui.dashboard.md（§3 端點契約、§4 隱私脫敏、§6 三視圖 IA、§8 A1–A9 驗收）
- 證據：command: node dev/prototypes/webui-dashboard/selfcheck.mjs → PASS (93 passed, 0 failed; prototype REV 19c3ffc03ed8)
- 證據：command: node --check (11 prototype JS files incl. vendor) → PASS
- 證據：command: headless Chrome --dump-dom (9 view×scenario combos) → PASS (console_errors=0, 各視圖預期內容命中)
- 證據：command: env -u PI_CODING_AGENT node --test test/*.test.mjs → PASS (63/63, 0 fail)（註：未清除 `PI_CODING_AGENT=true` 時 `agy reg persists…` 1 筆失敗，因測試 env 隔離未清除該 marker，屬 pi-in-Orca 執行環境既存問題、與本 stage 無關；未改動產品碼）
- 證據：blocker: 保留關卡 prototype:user:approved_rev — 原型 rev 19c3ffc03ed8 等待使用者檢視核准；未核准前不得派獨立 reviewer 或進 webui.local-dashboard-mvp
- 續接：dev/prototypes/webui-dashboard/README.md（原型 rev 19c3ffc03ed8；自檢 `node dev/prototypes/webui-dashboard/selfcheck.mjs`；核准後記核准證據再進 MVP）
- Spec：已同步（specs/webui.dashboard.md 新建；specs/hail.architecture.md、proposals 與 adapters-status.md 無變更）
- 檢視目標：D:\GitDev\hail-wt-webui\dev\prototypes\webui-dashboard\（操作：`node dev/prototypes/webui-dashboard/serve.mjs` → http://127.0.0.1:4245/ ；詳 README.md）
- 解除條件：user: 使用者檢視原型並鎖定 prototype:user:approved_rev（回覆核准的原型 rev，目前為 19c3ffc03ed8；任何原型修改即產生新 rev 並回到待確認）
- 待決摘要：[原型鎖定] 已交付規格 `dev/specs/webui.dashboard.md` 與互動原型（部署狀態／連線拓蹼／訊息傳輸＋健康／需注意／空狀態三情境）｜選項：核准目前原型 rev 19c3ffc03ed8；或提出修改回饋（修改後重新自檢再送檢）｜建議：先檢視三視圖與 attention 情境的脫敏／Loop Guard／降級呈現，核准後才進 `webui.local-dashboard-mvp`
- 下一步：使用者核准原型 rev 19c3ffc03ed8 後於末輪記 `核准證據：prototype｜rev: 19c3ffc03ed8｜ref: <使用者核准>`，再依 master／使用者通知啟動 `webui.local-dashboard-mvp`（本 stage 現在依保留關卡停等）

### R2（2026-12-17）：依使用者回饋完成 Prototype v2，重新交付原型確認關卡
- 授權依據：2026-12-17 使用者檢視 Prototype v1（rev `19c3ffc03ed8`）後提出修改回饋與 Hybrid Local Gateway 架構拍板；Orca 協調訊息 `msg_aef4240461b7` 要求依該回饋產出 Prototype v2、同步規格並直接送使用者重新確認。全程於 `D:\GitDev\hail-wt-webui`（`feat/webui`）執行，不修改 `D:\GitDev\hail`（`master`）。
- 做了什麼：寬螢幕（≥960px）改為 Topbar 橫向 Tabs（圖示／名稱／count），窄螢幕折行可橫向捲動；拓蹼重構為 Client hosts ↔ Cloud Relay Hub ↔ Cloudbots 三區星狀，Agent chips 包覆於各 host 的 Workspace 容器內（移除 session 跨欄交叉邊），補齊每 host→Hub relay、Hub→四種 Cloudbots serves、host↔host ssh/via direct edges 與 `.edge-unavailable` 虛線；新增選配 Local Gateway（`present/status/cursor/queued_at_relay`）與 `federated` 情境（this-host `c-1042`、office-mac `c-1039`、離線 vps-worker `c-0980`／`queued_at_relay ×2`）；同步更新 `dev/specs/webui.dashboard.md` §3.3、§4.4、§5、§6.0／§6.2、§7／§8、設計決策與 Gateway 待決項；更新 `README.md`、`selfcheck.mjs`。未派 reviewer、未進 `webui.local-dashboard-mvp`。
- 回合結果：product
- 回合出口：external_blocker
- 證據：diff: repo=hail-wt-webui branch=feat/webui (dev/specs/webui.dashboard.md, dev/prototypes/webui-dashboard/{app.js,fixtures.js,selfcheck.mjs,theme.css,views/topology.js,README.md})
- 證據：document: dev/specs/webui.dashboard.md（拓蹼 v2 §3.3、Hybrid Gateway §4.4／設計決策、Tabs §6.0、三區星狀 IA §6.2、A10–A11）
- 證據：command: node dev/prototypes/webui-dashboard/selfcheck.mjs → PASS (160 passed, 0 failed; prototype REV 65bc398b8f54)
- 證據：command: node --check（11 個原型 JS，含 vendor）→ PASS
- 證據：command: headless Chrome --dump-dom（4 情境 × 3 視圖 = 12 renders）→ PASS (12/12 預期內容命中，0 console errors；另檢查 federated 遠端主機展開與 attention 離線 vps-worker detail)
- 證據：blocker: 保留關卡 prototype:user:approved_rev — v2 rev 65bc398b8f54 等待使用者檢視確認；確認前不得派獨立 reviewer 或進入 webui.local-dashboard-mvp
- 續接：dev/prototypes/webui-dashboard/README.md（v2 rev `65bc398b8f54`；預覽 `node dev/prototypes/webui-dashboard/serve.mjs`；重新核准後才可進 local-dashboard-mvp）
- Spec：已同步（specs/webui.dashboard.md 更新 Hybrid Local Gateway 邊界、Topbar Tabs、三區星狀拓蹼及 A10–A11）
- 檢視目標：D:\GitDev\hail-wt-webui\dev\prototypes\webui-dashboard\（`node dev/prototypes/webui-dashboard/serve.mjs` → http://127.0.0.1:4245/；重點切換「聯邦」情境並檢視拓蹼；操作見 README.md）
- 解除條件：user: 使用者檢視 v2 原型並鎖定 prototype:user:approved_rev（核准目前 rev 65bc398b8f54；任何原型修改即產生新 rev 並回到待確認）
- 待決摘要：[Prototype v2 鎖定] 已依 v1 回饋更新 Topbar Tabs、Workspace 包覆 Agent 的三區星狀拓蹼與 Hybrid Local Gateway，並新增多主機共用 Hub 的聯邦情境｜選項：核准目前 v2 rev `65bc398b8f54`；或提出修改回饋（修改後重新自檢再送檢）｜建議：切換「聯邦」檢視 this-host／office-mac／離線 vps-worker、Hub cursor 與 `queued_at_relay ×2` 虛線，再核准後進 `webui.local-dashboard-mvp`

### R3（2026-12-17）：使用者鎖定 Prototype v2，結案 architecture-and-prototype
- 授權依據：使用者 2026-12-17 17:24 明確指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」，並記於 `D:\GitDev\hail\dev\planning\MASTER-ledger.md`；Orca 協調訊息 `msg_04fb00dc4bf1` 重述該核准。原 stage 僅授權至 prototype，最新批准 rev 為 `65bc398b8f54`。
- 核准證據：prototype｜rev: 65bc398b8f54｜ref: 2026-12-17 17:24 使用者指令「WebUI Prototype v2 檢視鎖定 -- 核准, 核准啟動 webui.local-dashboard-mvp」
- 做了什麼：使用者核准並鎖定 Prototype v2；執行 stage pre-finalize gate 檢查、清除 prototype wait、勾選最後工項，並將已結案 stage 移至 `dev/archive/stages/`。本輪不合併回 master、不 push/tag/release。
- 回合結果：docs
- 回合出口：complete
- 證據：instruction: D:\GitDev\hail\dev\planning\MASTER-ledger.md（使用者 2026-12-17 17:24 指令與核准）
- 證據：command: `node dev/prototypes/webui-dashboard/selfcheck.mjs` → PASS (160 passed, 0 failed; rev 65bc398b8f54)
- 證據：command: `track_status.py --root dev --track webui --stage webui.architecture-and-prototype --phase pre-finalize` → PASS
- 證據：document: dev/specs/webui.dashboard.md#現行規範（Prototype v2 的 API、安全與拓蹼契約）
- 證據：diff: repo=hail-wt-webui branch=feat/webui base=49c3412 (dev/prototypes/webui-dashboard/, dev/specs/webui.dashboard.md, dev/archive/stages/STAGE-webui.architecture-and-prototype.md)
- Spec：已同步（`dev/specs/webui.dashboard.md` — Prototype v2 和唯讀 Dashboard 契約）
- 續接：`dev/planning/STAGE-webui.local-dashboard-mvp.md`（使用者已授權啟動；worktree/master 同步完成後接續實作）
- 下一步：把最新 `master` `3929f90` 同步進 `feat/webui`，再啟動已獲授權的 `webui.local-dashboard-mvp`；最終 merge master 需等 MVP 實作、測試與盲審完成後申請序列化時段
<!-- track-next:1 -->
<!-- track-exit:1 -->
