已完成獨立盲審（唯讀：未修改任何檔案、未 commit、工作樹於審查前後皆乾淨）。

## Review — `webui.local-dashboard-mvp` 獨立盲審報告

- gate-verdict: PASS-with-risk（部分通過：0 項 P0；2 項 P1 契約偏差、10 項 P2 註記）
- gate-reviewed-rev: e24f7ce644385a8a295817f1d58ba214644494d3

### 0. 受審範圍與事實核對

| 項目 | 實測值 |
|---|---|
| `git rev-parse HEAD` | `e24f7ce644385a8a295817f1d58ba214644494d3`（與任務給定一致） |
| `git status --porcelain` | 空（工作樹乾淨） |
| 分支 | `feat/webui` |
| 受審差異 | `32e73c1..e24f7ce`：36 files, +11900 / -60 |
| 核心檔案 | `src/webui/telemetry.mjs`（706）、`src/webui/server.mjs`（417）、`src/webui/public/**`（index/app/ui/theme.css/views ×3/vendor ×4）、`bin/hail.mjs ui`（+41）、`test/webui.test.mjs`（477） |
| 對照契約 | `dev/specs/webui.dashboard.md`（§1.2/§1.3/§3/§4/§5/§6/§8 A1–A12）、`dev/planning/STAGE-webui.local-dashboard-mvp.md`、`dev/prototypes/webui-dashboard/` |
| 原型鎖定 | `node dev/prototypes/webui-dashboard/selfcheck.mjs` → `REV 65bc398b8f54`、`160 passed, 0 failed`（原型未被後續修改） |

### 1. 逐項 Review 表

| 類別 | 項目 | 結果 | 證據 |
|---|---|---|---|
| Correct | 唯讀存取面：`src/webui/*` 僅 import `openReadOnlyStore`／`runDoctor`／`getTail`／`inspectReceipt`／`listMachines`／`evaluateSessionLiveness`／`getRoomPolicy` | PASS | `grep` 全檔掃 `openStore`／`listSessions`／`upsertSession`／`insertMessage`／`updateDeliveryStatus`／`markMessageRead`／`markMessageReplied`／`setSessionUnreadCount`／`.run(` → 0 命中；`telemetry.mjs:7-12` 為唯一 store 入口 |
| Correct | 零寫入實測（A7） | PASS | SSE 連線 3 個 tick 期間 `fs.statSync(hail.db).mtimeMs` 不變；`sessions.status` 維持 `idle`（未被 `listSessions` 標成 offline） |
| Correct | 空 `HAIL_HOME` 不建目錄／DB（A1） | PASS | `telemetry.mjs`／`server.mjs` 於空 home 全端點 200、`store_exists:false`、`fs.existsSync(home)===false`（另見 test 1） |
| Correct | 脫敏（A2／A5） | PASS | `redactText`（`telemetry.mjs:66-79`）為 §4.2 的超集（多含 `token`）；`safePublicObject` 遞迴鍵名 denylist；`safeSshTarget` 去 userinfo，`ssh://user:secret-password@office.example` → `ssh://office.example` |
| Correct | DIFC 最嚴邊界（A4／A12） | PASS | 獨立探測三種變體（`global` 但 `room_acl.restricted=true`、room 有 sensitivity label、訊息 `sensitivity_labels_json` 非空）：list 與 detail 皆 `text_withheld:true`、`text_excerpt:null`、無 `text`；明文與 `sk-…` 均未出現在任何回應 |
| Correct | 本機護欄（A3） | PASS | 非 GET → 405 + `Allow: GET, HEAD`；非 loopback Host → 421；非同源 Origin → 403；全回應無 `Access-Control-Allow-Origin`；CSP 標頭存在 |
| Correct | SSE 契約（A6／§3.8） | PASS（部分經人工驗證） | `retry: 3000` → `hello` → 四通道快照；`id:` 單調遞增；第 9 條回 503 `stream_limit_reached`（`retryable:true`）；人工探測：另一行程 `insertMessage` 後 ≤1.5 個 `--interval` 即收到**僅** `event: messages`（差異指紋有效，未重送其他通道） |
| Correct | 降級誠實（A8／A10） | PASS | 無 `schedules` 表 → `available:false + reason`；注入後 → `available:true` 且僅 metadata、`payload_json` 不外洩；`last_error` 的 `token=…` 被遮蔽；relays 只投影 3 欄；`hub.available:false`、`cloudbots[4]`、edges 仍完整產出（1 host + 4 cloudbot + 1 direct = 6 條） |
| Correct | 前端與鎖定原型的形狀相容 | PASS | 以 Node 匯入 `dev/prototypes/webui-dashboard/fixtures.js` 與真實 API 回應做鍵集比對：`topology`／`hosts[]`／`gateway`／`hub`／`cloudbots[]`／`edges`（relay/direct）／`sources`／`session`／`deployment`／`wake_matrix`／`hooks.pi`／`deployment.sessions[]` **fixture-only 鍵為 0**；唯一差異為 fixture 有 `text`（正式 API 依 §4.2 不回，前端已改為按需 fetch），API 多 `queued_at_relay`/`relayed_at`（加法欄位） |
| Correct | 免打包技術棧 | PASS | `vendor/*` 與原型 byte-identical（preact 10.25.4 / htm 3.1.1，合計 16.3 KB）；public 內無任何外部 http(s) 參照；圖示為 Inline SVG（`ui.js:186-202`）；import map 於 `index.html`，CSP hash 由 `server.mjs:32-38` 動態對同一檔案計算（`index.html` 無 CR 位元組 → 瀏覽器 hash 與伺服器一致） |
| Correct | `wake_matrix` 對齊 §3.2 | PASS | harness 順序 `["pi","claude-code","codex","jcode","antigravity"]` 與規格一致；20 格 verdict 符合 §3.2（`codex` 全 queue、`claude-code` herdr/acp-host push、orca/osc hook_drain） |
| Correct | `runDoctor()` 5 秒快取（§1.2 #5） | PASS | `telemetry.mjs:495-503` `DOCTOR_CACHE_MS=5000` |
| Security | 靜態檔路徑穿越 | PASS | `serveStatic`（`server.mjs:178-214`）拒絕 `\`、`\0`、封閉在 `PUBLIC_DIR` 之下（絕對路徑注入會被 prefix check 擋成 403） |
| Security | 無 SQL 文字／標頭外洩 | PASS | `errorResponse`（`server.mjs:114-147`）對非 `WebUiError/HailError` 回固定文案；`sqlite_busy` → 503 `retryable:true` |
| Security | 伺服器端遮蔽（前端不自行遮蔽） | PASS | 遮蔽全部在 `telemetry.mjs`；`textExcerpt` 順序與 §4.2 一致（摺疊 → 遮蔽 → 120 code point） |
| Tests | `node --test test/webui.test.mjs` | PASS | 7/7，8.2 s（本輪實跑） |
| Tests | `node --test test/*.test.mjs` | PASS | 114/114，16 檔，52 s（本輪實跑） |
| Tests | `node --check` 新增／修改 JS | PASS | telemetry / server / app / ui / 三 view / test / bin 全通過 |
| Tests | A6–A7、A10 的覆蓋完整度 | 有殘餘缺口 | 見 P2-10 |
| Contract | §1.1–§3.8／§4／§5／§6 逐條比對 | 2 項偏差 | 見 P1-1、P1-2 |

### 2. Findings

#### P0
無。唯讀不變量、零寫入 hail.db、秘密不外洩、DIFC body 最嚴邊界四條硬性限制均經實測成立。

#### P1

**P1-1｜§3.5 `timeline.queued.at` 永遠 `null`（契約未實作）**
- 位置：`src/webui/telemetry.mjs:167`（`timelineFor`）。
- 規格：`dev/specs/webui.dashboard.md` §3.5 —「`queued`（若為 `queued_at_relay` 使用該時間戳；一般 queued 無獨立時間戳）」；STAGE R1 亦宣稱已同步「timeline queued 時戳」。
- 證據（實測 `GET /api/v1/messages/q-0002`，該訊息 `delivery_status="queued_at_relay"`、`queued_at_relay=1999`）：
  `timeline = [{"stage":"sent","at":1000,"reached":true},{"stage":"queued","at":null,"reached":true}, …]`，而 `receipt.queued_at_relay` 為 `1999`。
- 影響：五階時間軸的「排隊」節點永遠顯示「—」；且前端 `views/messages.js:139` 已按規格以 `m.queued_at_relay` 顯示 → API 與 UI 對同一欄位語意不一致。
- 最小修法：`at: status === "queued_at_relay" ? (message.queued_at_relay ?? null) : null`。

**P1-2｜§1.1 非 loopback `--host` 的退出碼是 1 而非 2**
- 位置：`bin/hail.mjs:333-357`（`ui` 分支未攔例外）＋ `bin/hail.mjs:1376-1384`（全域 `main().catch` 固定 `process.exit(1)`）。
- 規格：§1.1 —「非 loopback 的 `--host` 直接拒絕啟動（exit code 2，訊息含 `loopback`）」。
- 證據（實跑）：`node bin/hail.mjs ui --host 0.0.0.0 --port 0` → stderr `WebUI can only bind to loopback addresses (127.0.0.1, localhost, ::1).`、`exit_code=1`（訊息本身正確、確實拒絕啟動）。`--interval 100` 同樣 `exit 1`。
- 影響：以退出碼 2 判定的自動化腳本會誤判為一般錯誤。
- 最小修法：`ui` 分支外層 try/catch，`invalid_args` 時 `process.exit(2)`；或反向同步 §1.1 為「exit code 1」並在規格註明（二者取一即可）。

#### P2（report-only）

**P2-1｜`views/messages.js:139` 多餘逗號造成陣列 elision**
`{ …queued 物件… },,` → `buildTimeline()` 回傳的陣列在 index 2 有 hole（實測 `[a,b,,d]` → `length 4, 2 in a === false, map 索引 [0,1,3]`）。`Timeline` 以 `stages[i + 1]?.reached` 計算連接線，故 `queued` 這格永遠拿不到 `reached-line`（queued→accepted 連接線樣式缺一格）；Preact 會跳過 hole，不會破圖或拋錯。`node --check` 不會報（elision 合法）。最小修法：刪掉多餘逗號。

**P2-2｜無篩選 `/api/v1/messages` 未依 `message_id DESC` 破平手**
`telemetry.mjs:602` 走 `getTail()`（`store.mjs:942-947`：`ORDER BY created_at DESC`）→ 同 `created_at` 時按列序；`:604` 的篩選路徑則依 §3.4 的 `created_at DESC, message_id DESC`。實測三筆同 `created_at=5000` 的訊息：無篩選得 `t-a | t-c | t-b`，`?room=global` 得 `t-c | t-b | t-a`。SSE `messages` 通道走同一無篩選路徑，故兩處排序不一致。最小修法：無篩選路徑改用同一 SQL（或讓 `tailMessages` 加 `message_id DESC` 次要鍵）。

**P2-3｜`limit` 超界回 400 而非「超過截斷」**
§3.4 表格：`limit` 1–200、預設 50、「超過截斷」。實測 `?limit=500` → `400 {"code":"invalid_args","message":"limit must be an integer from 1 to 200"}`（`telemetry.mjs:98-104`）。最小修法：clamp 到 200（非數字仍可 400），或把規格改為「超出回 400」。目前寬容/嚴格的取捨與規格文字相反。

**P2-4｜405／421 回 `text/plain`，非 §2 JSON 錯誤信封**
`server.mjs:306`（421）與 `:322`（405）使用 `sendPlain`。實測 `POST /api/v1/messages` → `405, content-type: text/plain, body "Method Not Allowed"`，無 `code:"method_not_allowed"`。§2 的錯誤碼表列了 `method_not_allowed`／`misdirected_request` 並定義信封形狀。狀態碼與 `Allow` 標頭正確（A3 仍滿足）。最小修法：對 `/api/v1/*` 改用 `sendJson` 帶錯誤信封（靜態路徑維持純文字）。

**P2-5｜`topology.sources` 誠實度兩處**
`telemetry.mjs:392-395`：`schedules` 恆為 `"unavailable"`、`machines` 在 `machines.json` 不存在時仍為 `"ok"`。實測（DB 已有 `schedules` 表）→ `/api/v1/schedules` 回 `available:true`，但 `topology.sources = {…,"machines":"ok","schedules":"unavailable"…}`，且 `fs.existsSync(machines.json)===false`。前端 `topology.js:813` 會把 sources 全部列出為徽章 → 面板會說 schedules 未實作。最小修法：`schedules: db && hasTable(db,"schedules") ? "ok" : "unavailable"`；`machines: listMachines().length ? "ok" : "empty"`。

**P2-6｜Host 白名單用前綴比對，邊界過寬**
`server.mjs:65-70`：`host.startsWith("localhost:")`／`"127.0.0.1:"`／`"[::1]:"` 會接受任意埠（實測 `Host: 127.0.0.1:9999` → 200，伺服器實際在隨機埠）與 `127.0.0.1:4245@evil` 這類 userinfo 形式；`Host: localhost:4245.evil.tld` 則在 `new URL()` 失敗 → **400 純文字**（非規格要求的 421 `misdirected_request`）。DNS rebinding 主線仍被擋（瀏覽器只會送自身來源 domain），屬硬化項。最小修法：改 `^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$` 精確比對（可選擇性比對實際埠）。

**P2-7｜每條 SSE 連線各自輪詢並重算全快照，且 `snapshot()` 多算一次 health**
`server.mjs:262` 每個 client 各有一個 `setInterval`，`:171` `makeSnapshot` 每 tick 呼叫 `telemetry.snapshot()`，後者（`telemetry.mjs:661-673`）開 4 個唯讀連線（health／topology／messages／loop-guard）＋讀 `machines.json`／`relays/` 目錄，其中 `health()` 的結果被 `makeSnapshot` 丟棄。8 條連線 × 500 ms ⇒ 約 16 次全量重算／秒。§3.8 描述的是「伺服器每 `--interval` 重算各通道快照」的單一節奏。最小修法：全 server 共用一個 interval，計算一次快照後廣播給所有 client，並移除 `snapshot()` 內未使用的 `health()`。

**P2-8｜未使用的 import／常數，且 `createWebUiTelemetry()` 未傳 registry 會拋型別錯誤**
`telemetry.mjs:5` `os`、`:10-11` `createHarnessRegistry`／`createWorkspaceRegistry` 均未被使用；`server.mjs:30` `DENIED_API_METHODS` 未被使用（405 判斷改用 `req.method !== "GET" && !== "HEAD"`）。因 `wakeMatrix(harnessRegistry, workspaceRegistry)`（`telemetry.mjs:465`）直接 `.list()`，若外部直接呼叫 `createWebUiTelemetry()`（目前僅 server 呼叫並傳入，故不影響現況）會 `TypeError`。最小修法：把兩個 registry import 當作參數預設值，刪除另外兩個未使用的符號。

**P2-9｜前端初始載入無重試，SSE 事件在 `data === null` 時被丟棄；`generated_at` 不會更新**
`app.js:47-127`：`Promise.all` 七支 GET 只要一支失敗（例如暫時 `503 sqlite_busy`）即 `setError`，`data` 維持 `null`；四個 SSE handler 皆為 `setData((current) => current ? {…} : current)`（`:84/92/100/108`），因此即使串流已連上也不會補資料，畫面永久停在 `:129` 的 boot screen（有「重試中」徽章但無實際重試）。另外 `data.health` 只在首次載入設定，三個視圖標題列的 `generated_at`（`deployment.js:306`／`messages.js:461`／`topology.js:768`）在 SSE 更新後仍顯示載入時刻。最小修法：初始載入失敗時允許 SSE 事件 seed `data`（或加退避重試）；`generated_at` 改讀各通道 payload 自己的 `generated_at`。

**P2-10｜測試覆蓋與文件陳述有落差**
- 無任何測試斷言 `topology.edges`／`cloudbots[4]`（A10 的核心條文）、`hub.available`（僅 test 1 有）、broadcast detail 路徑（`kind:"broadcast"`）、`409 ambiguous_id`、`timeline` 的 `at` 值（僅 `length===5`，故 P1-1 未被測出）、`ping` 事件、以及 A6 的「另一行程寫入後 ≤2 個 interval 收到 `messages`」——本輪我以臨時行程人工驗證該兩項行為成立（delta 推送與 ping 計時器程式碼）。
- `dev/tests/webui/local-dashboard-mvp-R1/report.md` 記「94/94，12 檔」；`dev/planning/STAGE-webui.local-dashboard-mvp.md` R1 證據同為 94/94——同步 master 後實際為 **114/114、16 檔**（`dev/origin-journey.md` 已更新為 16 檔／114/114，與現況一致）。
- 規格「A1–A12 已由 `test/webui.test.mjs` 覆蓋（7 tests）」的陳述對 A6／A10 略為樂觀。最小修法：補一支測試斷言 A10 的 edges/cloudbots 與 timeline `queued.at`，並更新報告數字。

### 3. 原型 → 實作的 UX 漂移清單（供 `漂移清單` 欄位記錄，非「none」）

鎖定原型 `65bc398b8f54` 與 `src/webui/public/` 逐檔 `diff` 結果：

| 檔案 | 漂移 | 判斷 |
|---|---|---|
| `views/topology.js`、`vendor/*` | 完全相同 | — |
| `ui.js` | +`queued_at_relay` token（`info`）與標籤「中繼暫存」 | 必要：§3.4 值域已含 `queued_at_relay` |
| `views/messages.js` | `queued_at_relay` 進 `STATUS_ORDER`／`CURRENT_STAGE`／timeline；`queued` 階段改讀 `queued_at_relay`；「全文」改為按需 `fetch(?include=body)`；meta 多 `queued_at_relay`／`relayed_at`；**多餘逗號（P2-1）** | 必要：正式 API 依 §4.2 不於列表回 `text` |
| `views/deployment.js` | `hooks.pi.bridge_version` 缺失時顯示「版本未知」而非 `bridge null ≠ cli` | 必要：實際 DB 可出現 `bridge_version:null`（本輪實測到） |
| `theme.css` | +38 行 `.boot-screen`（載入中畫面，沿用既有 token） | 合理新增：原型為同步 fixture，正式版需載入態；建議於 `漂移清單` 明確列出 |
| `index.html` | title／description 去原型字樣；+`<link rel="icon" href="data:,">` | 合理（CSP `img-src data:` 已允許） |
| `app.js` | 移除 PROTOTYPE 情境切換與 `rev proto-2` 徽章（符合 §7「原型限定不得帶入」）；改接 `/api/v1/*` + `EventSource`；新增 boot screen | 符合契約 |

§6.0 要求的頁籤角色（`role="tablist"`／`role="tab"`／`aria-selected`）、三個 count badge、`#hash` 深層連結、唯讀/串流徽章皆保留；未見未授權的版面或互動變更。

### 4. 風險與殘餘

1. **P1-1／P1-2 為兩處一行修正**，但目前與規格文字相左，`審查：PASS` 的記錄應在修正後或於 `審查` 欄註明接受偏差。
2. **本輪未重跑瀏覽器端 CDP 驗證**（reviewer 為唯讀且無瀏覽器）。前端僅以「API 鍵集 vs 原型 fixture 鍵集零缺漏 + `node --check`」靜態驗證；A11（`via`/`remoteCmd` 不外洩）與 A2 的 SSE 變體（未對 SSE 串流做 denylist 全掃）屬於現有測試未覆蓋的角落。**建議 supervisor 在合併前對 live `hail ui` 重跑一次 headless Chrome（三視圖 + empty store）**，特別確認 `messages` 視圖在 P2-1 修正後時間軸連接線正常。
3. `topology.js` 與原型 byte-identical，代表該視圖完全依賴 API 形狀；本輪形狀比對通過，但未來 API 欄位更名會靜默顯示空白（無型別防線）。
4. 8 條 SSE 上限與每連線獨立輪詢（P2-7）在多分頁／長時間開啟時的資源成本未經量測。
5. `runDoctor()` 內含 `where/which` 子行程，5 秒快取為必要；若未來 `--interval` 調大於 5 秒會出現快取邊界抖動（非缺陷，供記錄）。
6. 合併程序：`master`（`32e73c1`）為受審基底，工作樹乾淨；push／tag／發布仍未執行（符合保留關卡）。`dev/planning/STAGE-webui.architecture-and-prototype.md` 已歸檔至 `dev/archive/stages/`，`STAGE-webui.local-dashboard-mvp.md` 仍 `status: doing`（待本輪審查後 finalize）。

### 5. 建議動作

1. **必修（P1-1）**：`src/webui/telemetry.mjs:167` → `at: status === "queued_at_relay" ? (message.queued_at_relay ?? null) : null`；並在 `test/webui.test.mjs` 對 `queued_at_relay` 訊息斷言 `timeline[1].at === 1301`。
2. **必修（P1-2）**：`bin/hail.mjs:333-357` 對 `createWebUiServer` 的 `invalid_args` 例外 `process.exit(2)`（訊息已含 `loopback`）；若不打算改，請同步 §1.1 文字為 exit code 1。
3. **建議順手修（各 1–3 行，成本極低）**：P2-1（刪逗號）、P2-2（排序次要鍵）、P2-3（clamp `limit`）、P2-5（`sources` 誠實度）、P2-8（清死碼）。
4. **可延後但有記錄**：P2-4（405／421 JSON 信封）、P2-6（Host 正規式）、P2-7（共用單一 SSE 快照計時器）、P2-9（boot 重試／`generated_at`）、P2-10（補 A10／A6 測試＋更新 `report.md` 與 STAGE 證據的測試數字為 114/114、16 檔）。
5. **建議 supervisor／主線執行，非本輪 reviewer 可做**：`node --test test/webui.test.mjs`、`node --test test/*.test.mjs` 複跑；headless Chrome 三視圖 + empty store 冒煙；`drift_clean` 記錄時使用 §3 的漂移清單（而非 `none`）；完成後再記 `審查：`／`漂移清單：` 並申請 `hail-main` 的序列化合併時段（push／tag／release 維持保留關卡）。

Merge verdict: OK with notes