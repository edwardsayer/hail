# webui-dashboard 互動原型

`webui.architecture-and-prototype` 的視覺與互動基準（fixture 驅動，**非正式伺服器**）。
規格權威：`dev/specs/webui.dashboard.md`。

## 檢視方式

原生 ES module 與 import map 需要 HTTP 來源（不能直接雙擊 `file://`），用附帶的零依賴靜態伺服器：

```bash
node dev/prototypes/webui-dashboard/serve.mjs            # http://127.0.0.1:4245/
node dev/prototypes/webui-dashboard/serve.mjs --port 0   # 臨時埠（印出實際 URL）
```

（在 worktree `D:\GitDev\hail-wt-webui` 下同路徑執行；只用 loopback，Ctrl+C 結束。）

## 三個視圖與情境

| 視圖 | 內容 |
|---|---|
| 部署狀態 | KPI 列、Hooks／Pi Bridge 版本漂移矩陣、SQLite WAL 與 unread 對帳、Session 可達性、hostWake 能力矩陣、未實作來源降級 |
| 連線拓蹼 | **v2 三區星狀**（左 Client hosts／中 Cloud Relay Hub／右 Cloudbots）；this-host 展開 Workspace 容器（內含 Agent chips）＋Local Gateway；遠端 host 預設摺疊、可點擊展開；ssh/via 直連；Hub cursor 與 queued_at_relay 邊標；圖形↔表格；節點 drawer |
| 訊息傳輸 | 列表（全部／Ask／廣播／Pointer／斷路＋搜尋）、單筆五階回條時間軸＋hop 預算＋metadata、廣播展開（status_counts 長條＋收件者表）、右側 Loop Guard 面板 |

Topbar 導覽：寬螢幕（≥960px）以橫向頁籤顯示三視圖（含 icon＋count），不使用固定 sidebar；窄螢幕頁籤折到次列並可橫向捲動。

右上角 `PROTOTYPE` 情境切換（**原型限定，正式 MVP 不帶入**）：

- `健康`：Lab MVP 誠實狀態（relay／cloudbot 尚未實作），this-host + office-mac + vps-worker；主機間 ssh／via 直連已配置、Hub/cloudbots 為 unavailable 虛線。
- `需注意`：pi bridge 版本漂移、unread 落差、離線 Agent 與 vps-worker；vps-worker 的 gateway 暫存 `queued_at_relay ×2`（虛線提示）、廣播部分失敗與 hop 斷路。
- `聯邦`：目標態架構示例，多台 Client 主機共用一個 Cloud Hub；this-host cursor `c-1042`、office-mac `c-1039`，離線 vps-worker `c-0980` 且 `queued_at_relay ×2`；Hub→Webhook/Dot/Duet/Muse edges 完整（MVP Cloudbots 仍以 unavailable 虛線呈現）。
- `空狀態`：`HAIL_HOME` 未初始化 → banner＋空狀態卡；只保留 this-host 空容器、Hub/cloudbots unavailable。

topology view v2 互動：

- 點 `office-mac`／`vps-worker` 標頭展開／收合該 Client host 的 workspace 容器與 Agent members。
- 可點 Workspace 內任一 Agent chip；chip 內直接呈現其 harness 與 running／busy／offline 狀態。
- 點 Local Gateway 看 Hybrid 邊界與 cursor／queued_at_relay；點 Cloud Hub 或 Cloudbot 看 protocol／available／reason。
- `?scenario=federated&expand=office-mac#topology` 可直達聯邦示例並預先展開 office-mac；`?scenario=attention&node=host:vps-worker#topology` 可直達離線佇列節點。
- 顏色與文字標籤成對；`edge-unavailable` 與 offline edges 使用虛線。

## 檔案

```text
index.html       外殼與 import map（preact / preact/hooks / htm 指向 ./vendor）
app.js           三個視圖 + Topbar 頁籤 + 情境切換
ui.js            共用元件、狀態 token 與格式化（對齊 spec §5）
fixtures.js      四個情境的 fixture payload（healthy / attention / federated / empty）
views/deployment.js
views/topology.js  三區星狀 host/workspace/gateway/hub/cloudbot 拓蹼
views/messages.js
theme.css        視覺主題、狀態色票、host/workspace 容器與 edge 虛線樣式
serve.mjs        零依賴 loopback 靜態伺服器
selfcheck.mjs    確定性自檢：fixture、拓蹼 edges、denylist、CSP hash、approved_rev
vendor/          Pin 版本原生 ESM：preact 10.25.4（MIT）、preact/hooks、htm 3.1.1（Apache-2.0）
```

技術棧：免打包 Native Browser ESM + `preact` + `htm` + Inline SVG；零 bundler、零 npm 安裝、零外部 CDN 請求。

## 確定性自檢

```bash
# 1) JS 語法（含 vendor）
for f in dev/prototypes/webui-dashboard/{serve,selfcheck}.mjs \
         dev/prototypes/webui-dashboard/{app,ui,fixtures}.js \
         dev/prototypes/webui-dashboard/views/*.js \
         dev/prototypes/webui-dashboard/vendor/*.js; do node --check "$f" || exit 1; done

# 2) 結構與 fixture 形狀自檢（零依賴、不開瀏覽器）— 同時印出 prototype rev
node dev/prototypes/webui-dashboard/selfcheck.mjs
```

`selfcheck.mjs` 檢查項目：
- `index.html` import map 目標、`script[type=module]` src、css href 皆存在，且零外部 URL；import map sha256 與 `serve.mjs` CSP hash 一致。
- 四情境 fixture 形狀：messages 必要欄位與狀態值域、受限房 withheld、global 摘要長度、wake_matrix 20 格、denylist 鍵名不出現。
- 拓蹼 v2：每 host 有四個 workspace 容器、gateway 欄位齊全；Hub／四個 Cloudbots 及每條 relay/serves/direct edge 完整、端點合法；`federated` 情境含多主機 cursor 與 offline `queued_at_relay` 虛線 edge。
- 原型資產 SHA-256（`index.html`＋`app.js`＋`ui.js`＋`fixtures.js`＋`views/*.js`＋`theme.css`）→ `REV <12碼>`，作為 `approved_rev` 基準。

瀏覽器冒煙：`node serve.mjs --port 0` 後以 headless Chrome `--dump-dom` 驗證各視圖×情境可渲染且無 console 錯誤。

## 原型限定 vs 正式 MVP

- 原型限定：`healthy`／`attention`／`federated`／`empty` 情境切換、`rev proto-2` 徽章、fixture 的 `text` 欄位（模擬 `include=body`）、拓蹼 federated cursor／遠端 host 假資料。
- 正式 MVP：`hail ui`（`node:http` + SSE）與 `/api/v1/*`（spec §3）；Topbar tabs 與拓蹼 v2 IA 留存，但不顯示情境切換器；遠端 host 無 gateway presence 時顯示 `configured`、Hub/cloudbots `available:false`。
- 使用者已確認的 Hybrid 目標態：本機內部協作維持無 Daemon 直連 SQLite WAL；對外 `ssh`／`via`／`mcp2cli` 連線池、Webhook callback 與 WebUI 狀態投影匯聚至單一**選配 Local Gateway**。這是架構方向，Gateway 的實作與 lifecycle 尚待對應 stage 拆解。
