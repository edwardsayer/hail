## Review

- gate-verdict: PASS-with-risk
- gate-reviewed-rev: eb1fed3e27f31985c83b3895b2f203b4e8eb77e0

### 審查範圍

- Repo／HEAD：`D:\GitDev\hail-wt-webui`、`feat/webui`、`HEAD = eb1fed3e27f31985c83b3895b2f203b4e8eb77e0`（已自 `git rev-parse HEAD` 覆核）；`git status --porcelain` 乾淨、無未追蹤殘留。
- 受審 diff：`git diff 5d154b2..eb1fed3`（10 檔，+515/−118）：`src/webui/telemetry.mjs`、`src/webui/public/views/{topology,messages}.js`、`src/webui/public/{ui.js,theme.css}`、`test/webui.test.mjs`、`dev/specs/webui.dashboard.md`、`dev/planning/STAGE-webui.federated-topology-monitor.md`、`dev/tests/webui/federated-topology-monitor-R1/report.md`、`dev/origin-journey.md`。
- 原型鎖定：`approved_rev 65bc398b8f54` **不是 git revision**（`git diff 65bc398b8f54..eb1fed3` 回 unknown revision），改以磁碟上的 `dev/prototypes/webui-dashboard/` 逐檔 diff 對照 `src/webui/public/`，並以 `node dev/prototypes/webui-dashboard/selfcheck.mjs` 覆核 → 「160 passed, 0 failed / REV 65bc398b8f54」，`git status --porcelain dev/prototypes/` 為空 → 原型未被修改。
- 自行執行（唯讀＋測試自建暫存目錄）：`node --test test/webui.test.mjs` → 11/11 pass；`node --check` 對 telemetry.mjs／ui.js／views/topology.js／views/messages.js 全通過；`ls test/*.test.mjs | wc -l` = 17、`grep -c "^test("` 合計 122（與報告數字一致）。全量 `node --test test/*.test.mjs`、`pnpm`/build 類指令依分工留給 supervisor。
- 契約逐點覆核：relay 投影、hub 推導、remote host（含 gateway 的 `rootFallback`）、edges 三類、cloudbots／`sources.cloudbots`、八階 timeline／`room_ack_reached`（列表 vs 單筆）、脫敏、唯讀零寫入。
- 未見 `writeFile`／`mkdir`／`openStore`／`spawn` 出現在 `src/webui/**`（`grep` 僅命中 `server.mjs:66` 的 `\.exec(` regex）；`listWebhooks()` → `readWebhooks()` 純讀（`src/adapters/webhook/config.mjs:46-57`）；`src/webui/public/**` 無外部 http(s) URL，無新增依賴。

### Findings

**P1 — SSE `topology` 通道在有 relay 狀態檔時每個 tick 都推播，違反 §3.8 差異推播契約**
- 位置：`src/webui/telemetry.mjs:385`（`hub.age_ms`）、`:502`（`relays[].age_ms`）、`:350`（`host.relay` 直接帶入 `age_ms`）＋ `src/webui/server.mjs:163-167`（`semanticPayload` 只刪頂層 `generated_at`）。
- 證據（本次 diff 引入）：`age_ms = Math.max(0, now - updatedAt)`，`now = Date.now()`，故指紋每次輪詢都不同。實測（暫存 home，`intervalMs=500`，~2.3s）：
  - 無 `relays/*.json`：`{"hello":1,"deployment":1,"topology":1,"messages":1,"loop_guard":1}`（對照組，正確）。
  - 有 `relays/cloud-hub.json`：`{"hello":1,"deployment":1,"topology":5,...}` → 每個 poll tick 都送出完整 topology。
  - 契約依據：spec §3.8「差異推播：伺服器每 `--interval` 重算各通道快照，只有內容變更（穩定 JSON 字串比對）才送該通道事件」。
- 最小修正（二選一）：
  1. `semanticPayload` 改成遞迴忽略 `age_ms`：`JSON.stringify(copy, (k, v) => (k === "age_ms" ? undefined : v))`（或等價走訪），保持 API 形狀不變；或
  2. 若刻意要讓 UI 的 `age Ns` 每秒刷新，則在 spec §3.8 明確寫入「含時變衍生欄位（`age_ms`）的通道不參與差異比對」，並在 `test/webui.test.mjs` 加一條對照測試固定行為。
  目前 spec 與實作互相矛盾，且沒有任何測試鎖住。

**P2 — `configured_count` 由「有 alias 的節點」推導，與 spec「`~/.hail/webhooks.json` 節點數」不同**
- 位置：`src/webui/telemetry.mjs:369-375`（`listWebhooks(homeDir).map(node => redactText(node.alias || "")).filter(Boolean)`）、`:402`（`configured_count: webhookAliases.length`）。
- 影響：手寫或缺 `alias` 欄位的 `webhooks.json` 條目會被排除在計數外（`addWebhook()` 恆寫 `alias`，見 `src/adapters/webhook/config.mjs:151`，故現行 CLI 路徑不受影響）。最小修正：`configured_count: listWebhooks(homeDir).length`（或改以 map key 取名），`aliases` 維持過濾＋排序。

**P2 — 空狀態誠實性：未初始化的 `HAIL_HOME` 仍回 `sources.cloudbots:"ok"` 與 `active` 的 `serves` 邊**
- 位置：`src/webui/telemetry.mjs:376`、`:399-404`、`:470-478`。
- 實測（不存在之 home）：`sources = {sessions:"empty", machines:"empty", relays:"unavailable", schedules:"unavailable", cloudbots:"ok"}`、`cloudbot:webhook = {available:true,status:"ok",configured_count:0}`、`edges` 含 `{"from":"hub","to":"cloudbot:webhook","kind":"serves","status":"active"}`、`hub.available:false`。
- 判定：實作符合 spec §3.3 新條文（`available` 依 adapter 註冊），但與 spec §1.2 #3「空資料集與 `available:false` 的來源標記（誠實空狀態）」與 §6.2「不得假裝連通」有語意張力（`hub` 未連線卻有綠色 `active` 連線）。建議由規格端裁決：或明確寫入「`available` 表示 adapter 已註冊，`configured_count:0` 表示未配置」，或改以 `configured_count > 0` 作為 `available`／`serves` 邊條件。報告已誠實列出 `configured_count:0`，故列為報告註記，不卡合入。

**P2 — UI drawer 兩處小瑕疵**
- `src/webui/public/views/topology.js:529`：`age ${Math.round((h.relay.age_ms || 0) / 1000)}s`，當 `age_ms` 為 `null`（relay 檔缺 `updated_at`）會顯示 `age 0s` 而非未知；建議 `h.relay.age_ms == null ? "—" : …`。
- `src/webui/public/views/topology.js:594`：`aliases` 列僅在非空時渲染，而 spec §6.2 cloudbot drawer 欄位清單明列 `aliases`；建議空清單時顯示 `—`（`configured_count: 0` 已常駐，兩者可一致）。

**P2 — 既有（本 diff 未觸及）文案：deployment「延伸來源」把 relays 的 `available:false` 標成「未實作」**
- 位置：`src/webui/public/views/deployment.js:270-284`（本輪未改）。
- 現況：`relays` 已是 feature-detect（只是沒有狀態檔），UI 仍以 `未實作` 徽章＋reason `no relay cursor files under ~/.hail/relays` 呈現，敘述偏低。因非本 diff 引入，僅記錄，後續可一併改為「未連線／無狀態檔」。

**殘餘風險（契約已明訂，非缺陷，但請知悉）**
- `room_ack_reached` 為反推值：任何「已 relayed＋已 fetched」且不在**任一個**可讀 relay 檔 `pending_acks` 中的 `message_id` 皆為 `true`（`src/webui/telemetry.mjs:166-172`）。因此 (a) 狀態檔屬於別的 hub／machine 時，或 (b) hub 已清空 pending 清單時，都會得到 `true`。spec §3.4 與報告「已知限制」均已載明；UI 標籤 `Hub 已確認` 語意略強，可考慮改為「room_ack（推導）」。

**已核對為正確（無 finding）**
- relay 投影：`{hub, machine, last_cursor, updated_at, age_ms, pending_ack_count}`，`pending_acks` id set 僅在 `parseRelayFiles` 內部（`:485-511`）保留，`/api/v1/relays`（`:748-752`）、host、hub 皆不外洩；`hub`／`machine`／`last_cursor` 套 `redactText`。測試以 `"token=relay-secret-xyz"` 當 pending id、`secret:"relay-file-secret"`，斷言輸出不含（`test/webui.test.mjs:786-799`）→ 通過。
- hub 推導：`available`／`status`／`cursor`（最新 `updated_at`）／`updated_at`／`age_ms`／`reason`，含「mcp 機器已配置但無狀態檔」的分支文案，與 spec §3.3 逐字一致。
- 遠端 host：`readGatewaySnapshot(homeDir, hostId, { rootFallback:false })`（`:256-278`, `:335`）→ 僅讀 `hosts[<id>]`／`<id>`，無條目回 `present:false`；`test/webui.test.mjs:366` 的 `hosts[1].status === "configured"` 正是此行為的鎖（seedHome 的 `gateway.json` 為 root 形狀 `{status:"ok"...}`，未被遠端繼承）。`status` 推導、`reachable`（true/false/null）與 spec 一致；`machine.via`／`remoteCmd`／`mcp2cli` 皆未輸出。
- edges：`relayEdgeStatus`（`:281-288`）與 spec「offline → offline；hub 可用且（gateway ok 或配對 relay）→ active；其餘 unavailable」一致；`cursor` 取 `host.relay.last_cursor ?? host.gateway.cursor`；`direct` 依 `online/offline/其餘` 對映 `active/offline/unavailable`（`:450-459`）；`serves` 依 `cloudbot.available`；`hub.available:false` 時仍完整產出 edges（降級契約）。
- cloudbots：`reason` 為 `${stage} not implemented`（dot/duet/muse），`rate_limit:null`，端點／auth env 從未進入投影（只取 `node.alias`，`src/adapters/webhook/config.mjs:67-69`）。測試以 `sk-webhook-secret…`／`HAIL_WEBHOOK_OPS_SECRET` 斷言不外洩（`test/webui.test.mjs:786-799`）。
- 八階 timeline：`timelineFor`（`:174-187`）固定八階且順序與 spec §3.5 一致；`queued` 無時戳＋`delivery_status ∈ {queued, queued_at_relay}`、`queued_at_relay`／`relayed_at` 依時戳非 null、`room_ack` 依 `room_ack_reached`（`at:null`）、`replied` 依 `replied_at`；列表（`:696`）與單筆（`:719-721`）共用同一 `relayData` → 一致（測試 `:783-784` 斷言兩側同值）。非 relay 訊息 `relayed_at === null` → 三階皆 false，符合 spec。
- UI：`messages.js:28-39`（`queued_at_relay → "queued_at_relay"`）、`:136-148`（八階 key 與 `room_ack_reached`）、`:154-156`（`is-current` 比對）互相對齊；`theme.css:1406-1432` 4 欄＋`gap:10px 0`＋`.tl-step:nth-child(4n)::before{display:none}`：`::before` 是「由本站點向右畫」的連接線（`left:14px; right:0`），故第 4、8 階截斷正確，第 5 階起第二列仍正常連到第 6 階。
- 安全性／唯讀：全程 `openReadOnlyStore()`；topology／messages 只做 `fs.readFileSync`／`existsSync`／`readdirSync`；無 ssh／mcp2cli spawn；無 CDN／新依賴；`dev/prototypes/**` 未被修改。
- 文件一致性：spec §3.3/§3.4/§3.5/§3.7/§4.4/§6.2/§6.3/§8（A8／A10／A13）與實作逐條對得上；report 的「11/11」「17 檔 122 測」「REV 65bc398b8f54 160/0」與我的量測一致；`dev/origin-journey.md` 基線更新為 122/122。小瑕疵：spec §3.3 範例中 `cloudbot:duet`／`cloudbot:muse` 省略了 `configured_count`／`aliases`／`rate_limit`，而實作四個 cloudbot 一律輸出這三欄（僅範例不一致，非契約衝突）。

### 漂移清單

比較基準：`dev/prototypes/webui-dashboard/`（磁碟現況＝鎖定 rev `65bc398b8f54`，selfcheck 覆核通過）對 `src/webui/public/`，僅列 **本輪 diff（5d154b2..eb1fed3）造成**的可見差異。全部判定為 spec 授權的必要差異：

1. **Hub 樞紐盒降級文案**：`unavailable · 未實作` → `unavailable`；`relay transport 未實作` → `尚未觀測 relay cursor`（`views/topology.js:348-349`；原型 `:341-342`）。授權：spec §6.2 降級條（「無狀態時顯示『hub 未連線』與 `reason`，不得假裝 `ok`」）＋ §3.3 hub 由 relay 狀態檔推導。
2. **Hub 欄標題計數**：`cursor 同步中`／`MVP 未實作` → `cursor <c>`／`hub 未連線`（`views/topology.js:853`）。授權：同 §6.2。
3. **Cloudbot 盒與表格文案**：`可用`／`已連線` → `N 節點`（`views/topology.js:403`、`683`）。授權：spec §3.3 `configured_count` ＋ §6.2。
4. **Hub drawer**：新增 `status`／`updated_at` 列，並改寫 callout（移除「目標態／MVP 階段回 `available:false`」）（`views/topology.js:580-588`）。授權：spec §6.2 hub drawer 欄位清單（available、status、cursor、updated_at、reason）。
5. **Cloudbot drawer**：新增 `configured_count`／`aliases`／`rate_limit`（`views/topology.js:593-595`）。授權：spec §6.2 cloudbot drawer 欄位清單。
6. **Host drawer／標頭**：新增 `hub`／`reachable`／`relay`（cursor／pending_ack／age）列；`mcp · <hub>` 與 relay cursor 摘要（`views/topology.js:527-529`、`203-215`）。授權：spec §6.2 host drawer 欄位（…ssh、hub、reachable、relay（cursor／pending_ack／age）…）。
7. **樞紐狀態字**：`ui.js:138` hub「未實作」→「未連線」（cloudbot 維持「未實作」）。授權：同 §6.2。
8. **訊息明細**：區段標題「五階回條時間軸」→「回條時間軸（跨網八階）」；metadata 新增 `queued_at_relay`／`relayed_at`／`room_ack_reached`（`views/messages.js:265`、`288-290`）。授權：spec §6.3 八階 stepper。
9. **時間軸版面**：5 階 5 欄 → 8 階 4 欄 × 2 列，新增第 4n 階截線（`theme.css:1406-1432`）。授權：spec §6.3 要求八階；spec 未指定欄數，5 欄放 8 階會過窄，屬版面必要差異（建議 spec §6.3 補一句「八階以 4×2 欄呈現」以免下輪又被視為漂移）。
10. **拓蹼表格 hub 列**：detail 追加 ` · age Ns`（`views/topology.js:673`）。授權：屬新 `age_ms` 欄位的透明呈現，與 §6.2「表格（列：hosts、agents、hub、cloudbots）」不衝突；列為最輕微漂移項。

（比對範圍內另見 `views/deployment.js:38-46` 的 pi 版本文案、`views/{topology,messages,deployment}.js` 的 `generated_at` 來源、`theme.css` 的 `.boot-screen`、`messages.js` 的 `include=body` 取全文等，屬 `webui.local-dashboard-mvp` 前的既有差異，不在本輪漂移範圍。）

### Merge verdict

**OK with notes（需修正 P1 一項；其餘為 P2／文件註記，不阻擋合入 master）**

- 契約、脫敏、唯讀、八階 timeline、hub／host／edges／cloudbots 推導與文件同步皆逐條核對通過；`test/webui.test.mjs` 11/11、`node --check`、原型 selfcheck 160/0（REV 未變）我均已自行覆核。
- 唯一需在 finalize／release 前收斂的是 **P1：SSE `topology` 因 `age_ms` 每 tick 推播**（`telemetry.mjs:385/502` ＋ `server.mjs:163-167`），修正為一行（`semanticPayload` 遞迴忽略 `age_ms`）或在 spec §3.8 明文豁免時變欄位，並補一條測試；請由主控決定採哪一方案後再進 master 合併時段。
- 合併後仍待 supervisor 執行：`node --test test/*.test.mjs` 全量回歸（我只覆核了檔數 17／test 宣告數 122 與 webui 11/11）。