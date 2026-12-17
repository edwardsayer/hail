---
status: draft
tags: [hail, webui, dashboard, api, sse, privacy, topology, receipts]
superseded_by: []
history:
  - "2026-12-17: 建立 WebUI 觀測儀表板規格草案（唯讀 JSON/SSE API、隱私脫敏規則、三視圖資訊架構與原型基準）"
  - "2026-12-17: Prototype v2 回饋：Topbar 頁籤版面、三區星狀拓蹼（Client hosts ↔ Cloud Hub ↔ Cloudbots）、Hybrid Local Gateway 邊界"
  - "2026-12-17: 依核准 Prototype v2 實作 hail ui（src/webui/telemetry.mjs、server.mjs、public/ 三視圖、bin/hail.mjs ui、test/webui.test.mjs）"
---
# webui.dashboard — Hail 唯讀觀測儀表板（API 契約、隱私邊界與資訊架構）

## 範圍與權威

本檔是 `hail ui` 唯讀觀測儀表板的單一權威，定義：
1. 唯讀 HTTP JSON/SSE API 契約（觀測側投影，不改動既有寫入路徑）。
2. 隱私與脫敏規則（永不出現的憑證欄位、訊息內文邊界、受限房政策）。
3. 三大視圖（部署狀態／連線拓蹼／訊息傳輸狀態）的資訊架構、狀態語意與原型基準。
4. 供 `webui.local-dashboard-mvp` 使用的驗收契約。

上游契約沿用且不重複定義：[hail.architecture.md](hail.architecture.md)（系統架構、別名與存活規則）、[message-envelope-and-receipt-proposal.md](proposals/message-envelope-and-receipt-proposal.md)（多階段送達回條狀態機）、[cloud-relay-and-mcp-federation-proposal.md](proposals/cloud-relay-and-mcp-federation-proposal.md)（跨網 Relay／Cloudbots）。[adapters-status.md](../adapters-status.md) 仍是各 adapter 支援現況的權威；本檔 §3.2 的 `wake_matrix` 只是它的唯讀投影。

互動原型（在取得使用者 `approved_rev` 前為視覺準據）：`dev/prototypes/webui-dashboard/`。原型鎖定後，正式實作的視覺與互動以本規格＋鎖定原型為準；未經使用者確認不得派獨立 reviewer 或提前實作 `webui.local-dashboard-mvp`。

---

## 現行規範

### 1. 執行模型與唯讀保證

#### 1.1 CLI 與綁定

```text
hail ui [--port <n>] [--host 127.0.0.1] [--home <dir>] [--interval <ms>] [--open]
```

- 預設 `--host 127.0.0.1`、`--port 4245`（mnemonic HAIL）；`--port 0` 使用臨時埠並在 stdout 印出實際 URL。
- **只允許 loopback 綁定**（`127.0.0.1`、`::1`、`localhost`）。非 loopback 的 `--host` 直接拒絕啟動（exit code 2，訊息含 `loopback`）；MVP 不提供遠端綁定的逃生門。
- `--open` 僅是啟動後開啟預設瀏覽器，不改變唯讀性質。
- `--interval` 為 SSE 輪詢間隔（預設 1000 ms，允許 500–5000 ms）。

#### 1.2 唯讀不變量（規範性）

1. Server 模組**只能**使用 `openReadOnlyStore()`；不得 import 或呼叫 `openStore()` 及任何寫入函式（`upsertSession`、`updateDeliveryStatus`、`markMessageRead`、`markMessageReplied`、`setSessionUnreadCount`、`insertMessage`…）。
2. **不得呼叫 `listSessions()`**：它在 `src/store.mjs` 內會執行 `UPDATE sessions SET status='offline'`。遙測層必須以唯讀 `SELECT` 取得 sessions 後，逐列呼叫 `evaluateSessionLiveness(row)` 自行投影（連同 `alive`／`liveness_source`）。
3. `~/.hail` 或 `hail.db` 不存在時：**不得建立目錄或 DB 檔**；所有端點回 `200`，`store_exists: false`，空資料集與 `available:false` 的來源標記（誠實空狀態，不假造 0 以外的數字）。
4. DB 唯讀失敗：`SQLITE_BUSY` → `503` `sqlite_busy`（`retryable:true`）；其他錯誤 → `500` `internal_error`（不回傳 SQL 文字）。每次請求短開短關唯讀連線，沿用 `busy_timeout`。
5. `runDoctor()` 為唯讀（`openReadOnlyStore()` + 檔案檢查 + `where/which` 探測），可直接使用；但 `isCommandOnPath` 會 spawn 子行程，MVP 需快取 doctor 結果 **5 秒**，避免每個請求重跑。
6. SSE 為輪詢式差異推播（§3.8），不得引入 DB trigger、WAL hook 或任何寫入。

#### 1.3 本機 HTTP 護欄

- `Host` 標頭白名單：嚴格比對 `^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$`（埠可省略；若帶埠必須為 1–65535 且等於實際監聽埠）。不符 → `421 misdirected_request`（防 DNS rebinding）；語法上無效的 Host 可能由 Node HTTP parser 直接回 400。
- 若帶 `Origin` 標頭：必須與伺服器同源（`http://<loopback-host>:<port>`），否則 `403 forbidden_origin`。**永遠不輸出 `Access-Control-Allow-Origin`**。
- 方法僅允許 `GET`、`HEAD`；其餘 → `405 method_not_allowed` 並附 `Allow: GET, HEAD`。不解析請求 body。
- 全站回應標頭：
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Cache-Control: no-store`（JSON／靜態檔）；SSE 為 `no-cache`
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-<importmap-hash>'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`（前端以 inline import map 宣告原生 ESM 套件路徑，故 `script-src` 僅加該 import map 內容的 sha256；內容變更時須同步更新 hash）
- 無 cookie、無登入、無 session；靜態前端只從同源載入。

### 2. JSON 信封與錯誤

- 所有 `/api/v1/*` JSON 回應（除 `/stream`）頂層信封：

```json
{ "ok": true, "api_version": 1, "read_only": true, "generated_at": 1797489055879 }
```

  加上各端點 payload（同一層展開）。`generated_at` 為伺服器產生回應時的 epoch ms。
- 錯誤形狀（與 `src/errors.mjs` 的結構化錯誤一致）：

```json
{ "ok": false, "api_version": 1, "read_only": true, "generated_at": 1797489055879,
  "code": "sqlite_busy", "message": "…", "retryable": true }
```

- 錯誤碼對照：`invalid_args` 400、`not_found` 404、`ambiguous_id` 409（附 `matches`）、`method_not_allowed` 405、`forbidden_origin` 403、`misdirected_request` 421、`sqlite_busy` 503（`retryable:true`）、`stream_limit_reached` 503（`retryable:true`）、`internal_error` 500。
- 時間戳一律 epoch ms 整數，未到達為 `null`。**欄位命名沿用 DB 與 CLI `--json` 的 snake_case**，不另造 camelCase DTO。

### 3. 端點契約

#### 3.1 `GET /api/v1/health`

```json
{ "cli_version": "0.1.0", "store_exists": true,
  "home_dir": "C:\\Users\\user\\.hail", "db_path": "C:\\Users\\user\\.hail\\hail.db",
  "sse_clients": 1 }
```

來源：`getCliVersion()`、`openReadOnlyStore()` 的 `exists` / `homeDir` / `dbPath`。

#### 3.2 `GET /api/v1/deployment`

部署狀態（醫療級 KPI）＋喚醒能力矩陣。payload：

```json
{
  "status": "ok|warn|error",
  "cli_version": "0.1.0",
  "storage": {
    "home_dir": "C:\\Users\\user\\.hail", "db_path": "…",
    "exists": true, "writable": true,
    "journal_mode": "wal", "integrity": "ok",
    "unread_mismatches": [{ "session_id": "…", "name": "…", "stored_unread": 2, "actual_unread": 1 }],
    "issues": []
  },
  "hooks": {
    "claude":      { "path": "…", "exists": true, "status": "ok", "issues": [], "legacy_commands": [] },
    "codex":       { "path": "…", "exists": true, "status": "ok", "issues": [], "legacy_commands": [] },
    "antigravity": { "path": "…", "exists": true, "status": "ok", "issues": [], "legacy_commands": [] },
    "pi":          { "path": "…", "exists": true, "bridge_version": "0.1.0", "cli_version": "0.1.0", "version_drift": false }
  },
  "sessions": [
    { "session_id": "…", "name": "hail-webui", "harness": "pi",
      "workspace_type": "orca", "workspace_target": "…",
      "liveness": { "live": true, "source": "pid", "reason": "pid_alive" },
      "reachable": true, "mode": "watch_waiter",
      "bridge_version": "0.1.0", "version_drift": false, "issues": [] }
  ],
  "wake_matrix": {
    "harness": ["pi", "claude-code", "codex", "jcode", "antigravity"],
    "workspace": ["herdr", "orca", "acp-host", "osc"],
    "cells": [
      { "harness": "pi", "workspace": "orca", "verdict": "push", "via": "harness" }
    ]
  }
}
```

- `status` / `storage` / `hooks` / `sessions`：`.local` 為 `runDoctor()` 回傳投影（形狀不變，含 `status: missing|ok|warn|invalid_json`）。
- `sessions` 是 doctor 的「在線或非 offline」清單，另補「唯讀投影」的離線 session 不在本端點（見 §3.3 `topology`）。
- `wake_matrix` 是**靜態能力矩陣**（來源：`adapters-status.md` §1.2／§3 與 `adapters list`／`workspaces list`），`verdict` ∈ `push`（可即時喚醒）｜`queue`（可排隊稍後處理）｜`hook_drain`（依賴下次 hook／drain）｜`pull_only`（僅輪詢）；`via` ∈ `harness`｜`workspace`｜`none`。MVP 矩陣值：
  - `pi`：全 workspace `push`（harness bridge `triggerTurn`）。
  - `antigravity`：全 `push`（harness `agentapi send-message`，失敗退 `queue`/`hook_drain`）。
  - `jcode`：全 `push`（harness `jcode transcript`）。
  - `codex`：全 `queue`（harness `codex queue`；hybrid hook）。
  - `claude-code`：`herdr` → `push`（workspace `hc send`）、`acp-host` → `push`（host watcher）、`orca`／`osc` → `hook_drain`（活躍 `asyncRewake` waiter 時 runtime 可為 `push`，以 `sessions[].mode` 為準）。
  - 各 adapter 以 `adapters list` 的 `capabilities` 對齊；`workspaces list` 為 `supportsDraftWait` 來源。

#### 3.3 `GET /api/v1/topology`

拓蹼 v2：**三區星狀**（左：Client hosts；中：Cloud Relay Hub；右：Cloudbots）。host 內以 Workspace 容器包覆 Agent
sessions（不再有跨欄的 session→harness／session→workspace 邊），edges 只描述區間連線與主機間直連。payload：

```json
{
  "hosts": [
    {
      "id": "host:this-host", "host_id": "this-host", "label": "this-host",
      "role": "local", "status": "online", "transport_kind": "local", "reachable": true,
      "gateway": {
        "id": "gateway:this-host", "label": "Local Gateway",
        "present": false, "optional": true, "mode": "relay+webui",
        "status": "unavailable", "cursor": null, "queued_at_relay": 0
      },
      "workspaces": [
        {
          "workspace": "orca", "supports_draft_wait": false,
          "sessions": [
            { "id": "session:<sid>", "label": "hail-webui", "status": "live",
              "session_id": "…", "harness": "pi", "workspace_type": "orca", "workspace_target": "…",
              "cwd": "D:\\GitDev\\hail", "room": "global", "pid": 43200,
              "liveness": { "live": true, "source": "pid", "reason": "pid_alive" },
              "unread_count": 0, "capabilities": ["watch","idle-wake","steer"],
              "id_source": "pi:sessionManager", "pid_source": "flag:--pid", "name_is_default": true }
          ]
        }
      ]
    },
    {
      "id": "host:office-mac", "host_id": "office-mac", "label": "office-mac",
      "role": "remote", "status": "online", "transport_kind": "ssh", "ssh": "office-mac.local",
      "reachable": true,
      "gateway": { "id": "gateway:office-mac", "label": "Local Gateway", "present": true, "optional": true,
        "mode": "relay+webui", "status": "ok", "cursor": "c-1039", "queued_at_relay": 0 },
      "workspaces": [ … ]
    },
    {
      "id": "host:edge-mcp", "host_id": "edge-mcp", "label": "edge-mcp",
      "role": "remote", "status": "online", "transport_kind": "mcp", "hub": "cloud-hub",
      "reachable": true,
      "relay": { "hub": "cloud-hub", "machine": "edge-mcp", "last_cursor": "c-1042",
        "updated_at": 1797480000000, "age_ms": 40000, "pending_ack_count": 1 },
      "gateway": { "id": "gateway:edge-mcp", "label": "Local Gateway", "present": false, "optional": true,
        "mode": "relay+webui", "status": "unavailable", "cursor": null, "queued_at_relay": 0 },
      "workspaces": [ … ]
    }
  ],
  "hub": { "id": "hub", "kind": "hub", "label": "Cloud Relay Hub", "available": true,
    "status": "ok", "cursor": "c-1042", "updated_at": 1797480000000, "age_ms": 40000, "reason": null },
  "cloudbots": [
    { "id": "cloudbot:webhook", "kind": "cloudbot", "label": "Webhook", "protocol": "HTTP Webhook",
      "available": true, "status": "ok", "reason": null,
      "configured_count": 2, "aliases": ["deploy-bot", "ops-bot"], "rate_limit": null },
    { "id": "cloudbot:dot", "kind": "cloudbot", "label": "OpenAI Dot (MCP Events)", "protocol": "MCP Events",
      "available": false, "status": "unavailable",
      "reason": "cloudbots.openai-dot-mcp-events not implemented",
      "configured_count": 0, "aliases": [], "rate_limit": null },
    { "id": "cloudbot:duet", "kind": "cloudbot", "label": "Claude Duet (MCP Tasks)", "protocol": "MCP Tasks",
      "available": false, "status": "unavailable",
      "reason": "cloudbots.claude-duet-mcp-tasks not implemented",
      "configured_count": 0, "aliases": [], "rate_limit": null },
    { "id": "cloudbot:muse", "kind": "cloudbot", "label": "Muse Bot", "protocol": "polling",
      "available": false, "status": "unavailable",
      "reason": "cloudbots.muse-bot-bridge not implemented",
      "configured_count": 0, "aliases": [], "rate_limit": null }
  ],
  "edges": [
    { "from": "host:this-host", "to": "hub", "kind": "relay", "status": "active", "label": "cursor c-1042",
      "cursor": "c-1042", "queued_at_relay": 0 },
    { "from": "host:office-mac", "to": "hub", "kind": "relay", "status": "active", "label": "cursor c-1039",
      "cursor": "c-1039", "queued_at_relay": 0 },
    { "from": "host:vps-worker", "to": "hub", "kind": "relay", "status": "offline",
      "label": "queued_at_relay ×2", "cursor": null, "queued_at_relay": 2 },
    { "from": "hub", "to": "cloudbot:webhook", "kind": "serves", "status": "active", "label": "HTTP Webhook" },
    { "from": "host:this-host", "to": "host:office-mac", "kind": "direct", "transport_kind": "ssh",
      "status": "active", "label": "ssh" }
  ],
  "sources": {
    "sessions": "ok", "machines": "ok", "relays": "ok",
    "schedules": "unavailable", "cloudbots": "ok"
  }
}
```

- **hosts**：`this-host`（`role:"local"`）固定存在；遠端 Client 主機由 `machines.json`（`listMachines()`）投影，只暫露 `label`、`role:"remote"`、`transport_kind`（`ssh`｜`via`｜`mcp`｜`relay`）、`ssh`（若 ssh 型）、`hub`（mcp 型機器設定之 hub 名稱）、`relay`（見下）、`status`（`configured`｜`online`｜`offline`）、`reachable`（`true`｜`false`｜`null`）與 `gateway`。`machines.json` 只證明已配置，不代表主機在線；`reachable` 僅在 gateway 快照有該 host 條目時才能證明 `true`/`false`，否則 `null`（configured）。WebUI **不主動執行 ssh/mcp2cli 健康探測**（不 spawn 子行程、不阻塞面板）。
  - `gateway`：本機取自 `~/.hail/gateway.json` 根物件或 `hosts["this-host"]`；遠端 host **只**讀 `hosts["<host_id>"]` 或 `<host_id>` 條目（不繼承 root 設定）；無條目時為預設 `present:false`。`host.status` 推導：gateway `ok` → `online`；gateway `offline` → `offline`；其餘 `configured`。
  - `relay`：由 `~/.hail/relays/*.json` 狀態檔 feature-detect 配對（`hub` 或 `machine` 命中 host 的 `hub` 或 `host_id`）；形狀同 §3.7 單筆 relay 投影。無命中時欄位省略。
  - `workspaces[]`：固定四個 workspace（`herdr`／`orca`／`acp-host`／`osc`，來源 `workspaces list`），每個容器帶 `supports_draft_wait` 與所屬 `sessions[]`。
  - **session 物件**：唯讀 `SELECT * FROM sessions`（不經 `listSessions()`），逐列 `evaluateSessionLiveness()`；`status` ∈ `live`｜`busy`｜`offline`（`busy`：DB `status` ∈ `thinking|tool|busy`）；無歸屬 workspace 的 session 歸入 `osc` 或 `workspace_type || ""` 容器（MVP 保證四容器齊全，無 session 時 `sessions: []`）。
  - **gateway（Hybrid Local Gateway，選配）**：`present`（是否配置／存在）、`optional:true`、`mode:"relay+webui"`、`status` ∈ `ok`｜`degraded`｜`offline`｜`unavailable`、`cursor`（上次同步的 Hub 游標，未配置時 `null`）、`queued_at_relay`（離線時暫存等待 relay 的訊息數）。runtime 對接來源屬 Gateway 實作範圍；只投影這些欄位，原始設定不整包透傳；檔案不存在時 `present:false, status:"unavailable", cursor:null, queued_at_relay:0`，且**不得建立該檔**。
- **hub**：Cloud Relay Hub 節點狀態由本機 `~/.hail/relays/*.json` 游標狀態檔推導（feature-detect，不主動探測）：`available` = 至少存在一個可解析 relay 狀態檔；`status` = `ok`｜`unavailable`；`cursor` = 最新（`updated_at` 最大）relay 的 `last_cursor`；`updated_at`／`age_ms` = 該 relay 的更新時間與距今年齡；`reason` 不可用時為 `no relay cursor files under ~/.hail/relays`（若 `machines.json` 有 mcp/hub 機器設定但尚無狀態檔，reason 註明 `mcp hub configured but no relay cursor state under ~/.hail/relays yet`）；可用時 `reason:null`。
- **cloudbots**：固定四節點 — `Webhook`（HTTP Webhook）、`OpenAI Dot (MCP Events)`、`Claude Duet (MCP Tasks)`、`Muse Bot`（polling）。每節點皆帶 `available`／`status`／`reason`／`configured_count`／`aliases`／`rate_limit`。`cloudbot:webhook` 之 `available` 需 **harness registry 註冊 `webhook` adapter 且 `~/.hail/webhooks.json` 至少配置一個節點**（`configured_count > 0`）；`configured_count` 為 `~/.hail/webhooks.json` 條目數，`aliases` 為節點 alias 名稱（過濾空值、依字母排序；不外洩 endpoint／auth env 名稱）；未註冊 adapter → `reason:"webhook harness adapter not registered"`，已註冊但零配置 → `available:false`、`reason:"webhook adapter available but no webhook nodes configured (~/.hail/webhooks.json)"`（誠實空狀態，`sources.cloudbots:"unavailable"`、`serves` 邊 `unavailable`）。其餘三節點維持 `available:false`，`reason` 指向對應 stage（`cloudbots.openai-dot-mcp-events`／`cloudbots.claude-duet-mcp-tasks`／`cloudbots.muse-bot-bridge` `not implemented`）。`rate_limit`：目前 hail 無配額資料來源，固定 `null`（不以假資料呈現）。
- **edges**：三類：
  - `host→hub`（`kind:"relay"`）：`status` 依主機 `offline`→`offline`；Hub 可用且（Gateway `ok` 或 host 有配對 `relay` 狀態）→`active`；其餘→`unavailable`；`label` 於 `active` 為 `cursor <c>`（`host.relay.last_cursor` 優先，其次 `gateway.cursor`）、於離線且有 queue 時為 `queued_at_relay ×N`、其餘空字串。`cursor` 欄位同上來源。
  - `hub→cloudbot`（`kind:"serves"`）：`status` 依 cloudbot `available`；`label` 為 protocol。
  - `host↔host`（`kind:"direct"`）：主機間 `ssh`／`via` 直連配置，`transport_kind`，`status` ∈ `active`｜`offline`｜`unavailable`。`host.status` 為 `online` → `active`；`offline` → `offline`；其餘（configured 無 tunnel presence）→ `unavailable` 虛線。
  - `status` 值域：`active`（線色 ok）、`offline`（虛線）、`unavailable`（虛線，未實作或只有設定無即時狀態）。
- **sources**：`sessions`／`machines`／`relays`／`schedules`／`cloudbots`，值域 `ok|empty|unavailable`（`empty` = 來源可讀但 store 尚未建立且無資料；不影響 HTTP 200）。`relays` 有 relay 狀態檔 → `ok`；`cloudbots` 有任一可用 cloudbot → `ok`。
- **降級契約**：即使 `hub.available:false` 或 `cloudbot.available:false`，edges 仍必須完整產出（`status:"unavailable"`），前端以 `.edge-unavailable` 虛線呈現；不得因未實作而省略連線、也不得假裝 `active`。

#### 3.4 `GET /api/v1/messages`

查詢參數（皆可省略）：

| 參數 | 說明 |
|---|---|
| `limit` | 1–200，預設 50，超過截斷 |
| `room` | 精確比對；`all` 或不給 = 全部 |
| `status` | 逗號分隔 `delivery_status` 過濾 |
| `ask_id` / `broadcast_id` | 精確比對 |
| `session` | 比對 `from_session`／`to_session`／`from_name`／`to_name` |
| `include` | `summary`（預設）｜`body`（僅 global 房生效，見 §4.2） |

順序：`created_at DESC, message_id DESC`（新到舊）。payload 的 `items` 每筆：

```json
{ "message_id": "…", "ask_id": "…", "reply_to_id": null, "broadcast_id": null,
  "is_broadcast": false,
  "from_session": "…", "from_name": "hail-core-2",
  "to_session": "…", "to_name": "hail-webui", "room": "global",
  "envelope_mode": "pointer", "delivery_status": "fetched_by_agent",
  "expects_reply": true, "hop_count": 1, "max_hops": 5,
  "loop_guard_budget": "ok",
  "created_at": 1797480000000, "accepted_at": 1797480000500, "fetched_at": 1797480009000,
  "queued_at_relay": null, "relayed_at": null,
  "read_at": 1797480009000, "replied_at": null,
  "receipt_detail": "agy agentapi accepted",
  "attachment_count": 0,
  "room_ack_reached": false,
  "text_excerpt": "請檢查 webui 規格…", "text_withheld": false }
```

- `delivery_status` 值域（來自 DB）：`sent`、`queued`、`queued_at_relay`、`woken`、`dispatching`、`accepted_by_transport`、`read`、`fetched_by_agent`、`replied`、`failed`。`queued_at_relay` 配合 `queued_at_relay` 時戳表示訊息仍在本地 relay 型 machine 佇列等待 peer 連線。
- `loop_guard_budget`：`hop_count >= max_hops` → `"exhausted"`，否則 `"ok"`。
- `text_excerpt`／`text_withheld`：見 §4.2。`text` 欄位只在 `include=body` 且非受限房時出現。
- `receipt_detail` 套用 §4.2 的秘密遮蔽。
- `room_ack_reached`：由本機 `~/.hail/relays/*.json` 的 `pending_acks` 反推——訊息 `relayed_at`／`fetched_at` 皆非 null、relay 狀態可讀、且 `message_id` 不在任何 `pending_acks` 中時為 `true`，否則 `false`（本機 DB 無 room_ack 時戳，故無 `at`）。非 relay 訊息固定 `false`。
- 每筆 `items[]` 不超過上述欄位（不回傳 `text` 全文、`attachments` 陣列、raw `capabilities_json`）。

#### 3.5 `GET /api/v1/messages/{id}`

- `{id}` 可為 `message_id`、`ask_id`、`broadcast_id` 或唯一前綴（沿用 `getReceiptById()` 的解析）。可附 `?include=body`，但仍受 §4.2 sensitivity／room policy 規則約束。找不到 → `404 not_found`；前綴不唯一 → `409 ambiguous_id`（`matches: [...]`）。

```json
{ "kind": "message",
  "receipt": { "…同 3.4 的單筆欄位…": "" },
  "timeline": [
    { "stage": "sent", "at": 1797480000000, "reached": true },
    { "stage": "queued", "at": null, "reached": false },
    { "stage": "queued_at_relay", "at": null, "reached": false },
    { "stage": "relayed_at", "at": null, "reached": false },
    { "stage": "accepted_by_transport", "at": 1797480000500, "reached": true },
    { "stage": "fetched_by_agent", "at": 1797480009000, "reached": true },
    { "stage": "room_ack", "at": null, "reached": false },
    { "stage": "replied", "at": null, "reached": false }
  ] }
```

- `timeline` 固定八階（canonical 順序）：`sent`（`created_at`）→ `queued`（無獨立時間戳；`delivery_status` 為 `queued`／`queued_at_relay` 時 reached）→ `queued_at_relay`（`queued_at_relay`）→ `relayed_at`（`relayed_at`）→ `accepted_by_transport`（`accepted_at`）→ `fetched_by_agent`（`fetched_at`）→ `room_ack`（無本機時戳，`at:null`；`reached` 依 `room_ack_reached` 推導，見 §3.4）→ `replied`（`replied_at`）。`reached` 以前述時間戳／推導非 null／true 判定。非 relay 訊息之 `queued_at_relay`／`relayed_at`／`room_ack` 皆為 reached=false。
- 廣播：回 `kind: "broadcast"`，欄位 `broadcast_id`、`from_session`、`from_name`、`room`、`created_at`、`total`、`status_counts`、`recipients`（每筆同 3.4 單筆欄位，含 timeline？**不含**，recipients 為 3.4 單筆投影）；`loop_guard` 以 `suppressions` 另列（§3.6）。
- `GET /api/v1/messages/{id}` 的 `receipt` 與 `recipients[]` 同樣受 §4 脫敏。

#### 3.6 `GET /api/v1/loop-guard`

Loop Guard 觀測面：廣播回覆抑制現況（`broadcast_suppressions` 唯讀投影）。

```json
{ "suppressions": [
  { "broadcast_id": "b-…", "message_id": "…",
    "recipient_session": "…", "recipient_name": "hail-webui",
    "sender_session": "…", "sender_name": "hail-remote-2",
    "created_at": 1797480000000, "reply_used_at": null }
] }
```

- 排序 `created_at DESC`，上限 100 筆。`recipient_name`／`sender_name` 由 sessions 表 join（無對應時退回 session id）。
- `reply_used_at` 非 null 表示該抑制已被 `--allow-broadcast-reply` 消耗（已放行單播回覆）。

**誠實邊界**：router 的即時攔截（`ask @all`／`reply` 對廣播被 `broadcast_ping_pong_blocked` 拒絕）**不會落盤**，因此 MVP 的 Loop Guard 面板只能呈現：(a) 上表 suppression 現況與消耗狀態，(b) 每筆訊息的 `hop_count/max_hops` 預算與 `expects_reply`（§3.4）。持久化的攔截稽核事件屬 Wave 3 診斷演進，不在 MVP。

#### 3.7 `GET /api/v1/schedules` 與 `GET /api/v1/relays`（feature-detect）

```json
{ "available": false, "reason": "schedules table not present in this database", "items": [] }
```

```json
{ "available": false, "reason": "no relay cursor files under ~/.hail/relays", "relays": [] }
```

- `schedules`：feature-detect `sqlite_master` 是否有 `schedules` 表；不存在 → 上列降級形狀（HTTP 200）。存在時 `items[]` 每筆欄位（metadata only，**不含 `payload_json`**）：`schedule_id`、`owner_session`、`owner_name`、`mode`、`next_run_at`、`interval_ms`、`if_idle`、`status`、`last_error`（套秘密遮蔽）、`created_at`。`owner_name` 優先取 schedules row，缺失時 join sessions table。`core.scheduled-callback-macro` 已提供 `schedules` 表後，真實 DB 預期回 `available:true`（即使 `items:[]`）。
- `relays`：feature-detect `~/.hail/relays/*.json`（由 `mcp` transport 寫入的 relay 狀態檔）；存在時 `relays[]` 每筆 `{ "hub": "…", "machine": "…"|null, "last_cursor": "…", "updated_at": …, "age_ms": …|null, "pending_ack_count": n }`（`age_ms` = now - updated_at；`pending_acks` 的 message id 清單與其他欄位不外洩，僅投影 count）；目錄不存在或無可解析檔 → 上列降級形狀。`hub`／`machine` 套用 §4.2 秘密遮蔽。
- 兩者皆不得因降級回 4xx/5xx，且**不得**自動建立目錄／檔案。

#### 3.8 `GET /api/v1/stream`（SSE）

- 回應 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`。
- 連線建立後依序送出：`retry: 3000` → `event: hello` → 全通道快照（`deployment`、`topology`、`messages`、`loop_guard`）。
- 事件型別（`event:` + `data:` JSON；`id:` 為每連線單調遞增整數）：

| event | data |
|---|---|
| `hello` | `{ "api_version": 1, "generated_at": … }` |
| `deployment` | 同 3.2 payload（含信封核心欄位） |
| `topology` | 同 3.3 payload |
| `messages` | `{ "generated_at": …, "count": n, "items": [ …3.4 單筆… ] }`（同 `?limit=50` 預設視窗） |
| `loop_guard` | 同 3.6 payload |
| `ping` | `{ "generated_at": … }`，每 15000 ms |

- **差異推播**：伺服器每 `--interval` 重算各通道快照，只有內容變更（穩定 JSON 字串比對）才送該通道事件；`ping` 獨立計時。比對指紋遞迴忽略時變衍生欄位 `age_ms`（事件 payload 仍帶最新值），因此 relay 狀態存在時不會每 tick 重送 `topology`。重連（`Last-Event-ID`）一律重送完整快照，不承諾 delta。
- **上限**：最多 8 條並行 stream；超過 → `503 stream_limit_reached`（JSON 錯誤形狀）。連線關閉／錯誤即釋放，不留計時器。
- SSE 只讀、不寫入，任何事件都不得觸發 DB 寫入或 `markMessageRead`。

### 4. 隱私與脫敏規則（規範性）

#### 4.1 永不出現的欄位（denylist，遞迴套用）

- 鍵名：`csrf_token`、`ls_address`、`agentapi_exe`、`token`、`secret`、`hmac_secret`、`password`、`passwd`、`authorization`、`api_key`、`access_token`。
- 環境變數名：`ANTIGRAVITY_CSRF_TOKEN`、`ANTIGRAVITY_LS_ADDRESS`。
- `~/.hail/hosts/<sid>.json` 只可貢獻**衍生值**：`bridge_version`、存在性布林；嚴禁整包 JSON 透傳。即便前端／測試以 `fetch()` 掃全回應，回應文字也不得含 `csrf_token` 或任何金鑰值。
- `~/.hail/machines.json` 的 raw `via` 命令與 `remoteCmd` 不輸出（§4.4）。

#### 4.2 訊息內文邊界與秘密遮蔽

- **預設（`include=summary`）**：每筆訊息只回 `text_excerpt`。產生方式：空白／換行摺疊為單一空格 → 套用秘密遮蔽（見下）→ 取前 **120 個 Unicode code point**，超過以 `…` 截尾。回應**不含** `text` 欄位。
- **`include=body`**：只在 `room === "global"` 且訊息的 `sensitivity_labels` 為空時額外回 `text`（完整原文，仍套秘密遮蔽）。非 `global` 房、`room_acl.restricted=true`、room policy 有 sensitivity labels，或訊息本身帶 sensitivity labels 時，即使帶 `include=body` 也不回正文：`text_withheld: true`、`text_excerpt: null`。這是因 WebUI 沒有 DIFC clearance context，敏感內容採最嚴顯示邊界。
- `text_withheld` 為每筆訊息必帶 boolean：`true` 表示內文未提供。
- **秘密遮蔽次序**（套用於 `text_excerpt`、`text`、`receipt_detail`）：

| 正則（不分大小寫） | 取代 |
|---|---|
| `\b(csrf[_-]?token\|hmac[_-]?secret\|secret\|password\|passwd\|api[_-]?key\|authorization\|access[_-]?token\|bearer)\b\s*[:=]\s*["']?[^\s"',;)]{3,}` | `$1=[REDACTED]`（保留鍵名，只遮蔽值） |
| `\bbearer\s+[A-Za-z0-9._-]{8,}` | `Bearer [REDACTED]` |
| `\b(sk\|tvly\|ghp\|gho\|xoxb\|xoxp)-[A-Za-z0-9_-]{8,}` | `[REDACTED]` |
| `[A-Fa-f0-9]{40,}` | `[REDACTED]` |

- `attachments`：只回 `attachment_count`；raw 附件 JSON／路徑不回。
- 遮罩必須是伺服器端行為；前端不得依賴自行遮蔽。

#### 4.3 房間分級

- `room === "global"` 且無 sensitivity labels：預設公開房，內文可依 `include=body` opt-in 顯示。
- 其餘任何 room／帶 sensitivity labels 的訊息：一律視為受限資料（預設最嚴），只回 metadata，永不回 body 欄位；WebUI 不推導／持有 room clearance。

#### 4.4 遠端主機與路徑

- 遠端 host 節點只輸出 `label`、`role`、`transport_kind`、`ssh`（ssh 型）、`hub`（mcp 型設定之 hub 名，套遮蔽）、`relay`（§3.7 投影）、`reachable`、`status` 與 `gateway`（衍生値）；raw `via` 命令與 `remoteCmd` 不出現（`via` 可能內嵌 token／路徑）。
- gateway 只揭露 `present`、`optional`、`mode`、`status`、`cursor`、`queued_at_relay`；`~/.hail/gateway.json` 內部欄位不整包透傳（含 hosts map 的其他鍵）。
- `~/.hail/relays/*.json` 只投影 §3.7 欄位；`pending_acks` 的 message id 清單與其他欄位不外洩（僅 `pending_ack_count`）。`hub`／`machine` 字串套秘密遮蔽。
- `~/.hail/webhooks.json` 只投影 `aliases`（alias 名稱）與 `configured_count`；`endpoint_url`、`callback_url`、`auth`（含 env 變數名）一律不輸出。
- 可出現的檔案路徑僅限：`home_dir`、`db_path`、`cwd`、hook `path`（與 `doctor --json`／`who --json` 既有揭露一致）；其餘不輸出。
- 錯誤訊息不回傳 SQL、連線字串或請求標頭內容。

### 5. 狀態語意與色彩（UI 契約）

所有視圖共用一組狀態 token，必須「顏色＋文字標籤」成對出現（不得只靠顏色）：

| token | 意義 | 對應範例 | 色票（CSS 變數） |
|---|---|---|---|
| `ok` | 健康、在線 | doctor status ok、live session、hook ok | `--st-ok` 綠 |
| `info` | 已受理、過渡、排隊中 | `accepted_by_transport`、`pointer`、`queued` | `--st-info` 青藍 |
| `warn` | 需注意、降級 | version drift、warn hook、unavailable 但已知 | `--st-warn` 琥珀 |
| `error` | 失敗、錯誤 | failed、invalid_json、doctor error | `--st-error` 紅 |
| `offline` | 離線、不存在 | offline session、missing hook、not configured | `--st-offline` 灰 |

- 磁碟／DB 健康：`integrity !== ok` → `error`；`unread_mismatches` 非空、`journal_mode !== wal`、issues 非空 → `warn`；否則 `ok`。
- Session：`live` → `ok`；`busy` → `info`；`offline` → `offline`；doctor `issues` 非空 → 在徽章旁顯示 `warn` 小燈。
- 訊息：`replied` → `ok`；`fetched_by_agent`／`read` → `ok`；`accepted_by_transport`／`woken`／`queued`／`sent` → `info`；`failed` → `error`；`dispatching` → `info`。`hop_count >= max_hops` → `warn`（Loop Guard 斷路）。
- 未知／不可用來源（relays／cloudbots／schedules）：`offline` 灰＋虛線外框，附 `reason` tooltip。
- 拓蹼邊（`edges[].status`）：`active` → `ok` 線色；`offline` → `offline` 灰虛線；`unavailable` → `offline` 灰虛線（`.edge-unavailable`，表未實作）。hover／選取節點時相鄰邊 `is-hot`、其餘 `is-dim`。
- 主機：`online` → `ok`；`offline` 主機卡片虛線外框（`.host-card.is-offline`）；`gateway.present=false` → `offline` 灰（選配、未配置）。

### 6. 三視圖資訊架構

> 互動原型 `dev/prototypes/webui-dashboard/` 為本節的視覺基準（fixture 情境可切換，見 §7）。以下為正式 UI 必須保留的資訊層級與欄位映射。

#### 6.0 應用外殼與導覽（寬螢幕 Tabs）

- **寬螢幕（≥960px）**：**不用左側 sidebar**。改為 Topbar 內橫向頁籤：品牌（`hail ui`）→ 頁籤（圖示＋名稱＋count badge）→ 右側（PROTOTYPE 情境切換〔原型限定〕、唯讀模式徽章、即時串流〔模擬〕徽章、rev 徽章）。釋放的水平寬度全數給拓蹼與表格。
- 頁籤：ARIA `role="tablist"`／`role="tab"`＋`aria-selected`；三個頁籤：部署狀態（count = `deployment.sessions.length`）、連線拓蹼（count = 拓蹼 hosts 內 agents 総數）、訊息傳輸（count = `messages.items.length`）。
- **窄螢幕（<960px，緊湊模式）**：Topbar 折行；頁籤自成一列、可橫向捲動（`overflow-x:auto`）；隱藏次要徽章（唯讀模式、串流）；品牌副標題隱藏。
- 頁籤 state 反映於 URL hash（`#deployment`／`#topology`／`#messages`；原型友善深層連結）。

#### 6.1 部署狀態（Deployment Health）

| 區塊 | 顯示元素 | API 欄位 |
|---|---|---|
| KPI 列 | 總體 `status`、CLI 版本、`journal_mode`／`integrity`、pi bridge 漂移旗標、unread mismatch 數 | `deployment.status`、`cli_version`、`storage.*`、`hooks.pi.version_drift` |
| 版本漂移矩陣 | 4 列 hook：`path`／`exists`／`status`／detected bridge 版本／CLI 版本／漂移燈／issues | `hooks.claude`、`hooks.codex`、`hooks.antigravity`、`hooks.pi` |
| SQLite WAL 與未讀一致性 | journal mode、integrity、issues、`unread_mismatches` 表（stored vs actual） | `storage.*` |
| Session 可達性 | 每列：name、harness、mode、reachable、bridge_version、issues | `sessions[]` |
| hostWake 能力燈 | harness × workspace 矩陣格：verdict／via＋狀態燈 | `wake_matrix` |

#### 6.2 連線拓蹼（Connection Topology）

- **三區星狀版面**（Inline SVG、無物理引擎、確定性版面）：
  - **左區 Client hosts**：垂直堆疊 host 卡片。`this-host`（`role:"local"`）**預設展開**：內含四個 **Workspace 容器**（`herdr`／`orca`／`acp-host`／`osc`，盒内列出所屬 Agent chips，chip 顯示 status dot、label、harness、狀態字、unread badge），底部為選配 **Local Gateway** strip（`選配`、mode、status、cursor、queued_at_relay；點擊看詳情）。其他遠端 Client 主機（`office-mac`、`vps-worker`…）**預設折疊**（一行摘要：transport、agents 數、gateway 狀態），點擊標頭展開／收合工作區容器與邏輯成員。
  - **中區 Cloud Relay Hub**：置中樞紐盒（label、`available`／`cursor`／離線時 `queued_at_relay` 暫存數）。各 host 的 Gateway／relay 邊向 hub 收斂，邊旁標 `cursor <c>`（active）或 `queued_at_relay ×N`（offline，amber 字）。
  - **右區 Cloudbots**：四節點（`Webhook`、`OpenAI Dot (MCP Events)`、`Claude Duet (MCP Tasks)`、`Muse Bot`），各自連向 hub（`serves` 邊，不可用時虛線）。
  - 主機間 `ssh`／`via` **直連線**量在左側 lane：從 this-host 邊緣拉至遠端 host 卡片，標 `ssh`／`via`。
- **無交叉穿線**：不再畫 session→harness 或 session→workspace 邊；Agent 直接居住在所屬 Workspace 容器內、harness 以 chip 文字呈現。
- **互動**：點主機標頭選取（遠端主機同時切換展開／收合）；點 Agent chip／Local Gateway／Hub／Cloudbot → 右側 detail drawer（host：role、transport、ssh、hub、reachable、relay（cursor／pending_ack／age）、agents 分布、gateway；gateway：present／optional／mode／status／cursor／queued_at_relay＋Hybrid 說明；agent：session_id、harness、host/ws、workspace_target、cwd、room、pid、liveness、id_source、pid_source、unread、capabilities；hub：available、status、cursor、updated_at、reason；cloudbot：protocol、available、configured_count、aliases、rate_limit、reason）。hover host／hub／cloudbot 高亮相鄰邊。
- **篩選**：room、harness、workspace、顯示離線（套用於 Workspace 容器內的 Agent chips）。**視圖切換**：圖形 ↔ 表格（列：hosts、agents、hub、cloudbots）。
- **降級**：`hub.available:false` 與 `cloudbot.available:false` 時仍須畫出全部 edges（`.edge-unavailable` 虛線）和節點（虛線框），並以 `sources` 徽章顯示未實作；**不得**因未實作而隐藏或假裝連通。Hub 可用性與 cursor 由本機 relay 狀態檔推導；無狀態時顯示「hub 未連線」與 `reason`，不得假裝 `ok`。

#### 6.3 訊息傳輸狀態（Message Flow & Receipts）

- **左列**（主清單）：訊息列表，可篩選 全部／ask／廣播／pointer 模式／狀態，可依 id 前綴搜尋；每列：`from_name → to_name`、狀態 chip、`envelope_mode`、相對時間、`broadcast` 圖示。
- **右側明細**：
  - 回條 metadata：`message_id`、`ask_id`、`reply_to_id`、`room`、`envelope_mode`、`delivery_status`、`expects_reply`、`receipt_detail`、`text_excerpt`（受限房顯示 `text_withheld` 鎖頭）。
  - **八階時間軸 stepper**：`sent → queued → queued_at_relay → relayed_at → accepted_by_transport → fetched_by_agent → room_ack → replied`，每階顯示 `at` 或「—」；未達階段灰階（`room_ack` 無本機時戳，顯示「—」並以 `room_ack_reached` 標記 reached；標籤為「room_ack（推導）」）。八階以 4 欄 × 2 列呈現，每列第 4 階截斷連接線。
  - **Hop budget 電平**：`hop_count / max_hops`，`exhausted` 顯示 Loop Guard 斷路警示。
  - **廣播選取**：`status_counts` 長條＋每位收件者一列（`to_name`、狀態 chip、timeline 摘要）；`total` 對齊。
  - **Loop Guard 面板**：`suppressions` 表（broadcast_id、recipient、sender、建立時間、`reply_used_at` 狀態：待回覆／已放行），並列出 `loop_guard_budget === "exhausted"` 的訊息。需明示「即時攔截事件不落盤，MVP 只顯示抑制現況與 hop 預算」。

#### 6.4 空狀態與降級

- `store_exists:false`（`HAIL_HOME` 未初始化）：全站 banner「HAIL_HOME 尚未初始化，僅顯示空狀態」＋三視圖空狀態卡；不得出現捏造資料或 0 除錯誤。
- 個別來源 `available:false`：對應區域顯示 `unavailable` 徽章與 `reason`，其餘面板照常運作。
- SSE 斷線：標示「即時串流中斷，重試中」並保留最後快照；重連成功後以最新快照覆蓋。

### 7. 原型基準與 `approved_rev`

- 位置：`dev/prototypes/webui-dashboard/`
  - `index.html`：外殼與 import map（Pin 版本，見下）
  - `app.js`、`views/` 或單檔元件：Native Browser ESM + `preact` + `htm` + Inline SVG；外殼為 Topbar 頁籤（§6.0）
  - `fixtures.js`：四個 prototype-only 情境（`healthy`／`attention`／`federated`／`empty`）＋對應三視圖 payload 形狀（與 §3 一致）；`federated` 展示目標態：多 Client 主機共用 Cloud Hub、Local Gateway、cursor 同步、離線主機 `queued_at_relay`
  - `theme.css`：§5 色彩 token 與 `.edge-unavailable` 虛線樣式
  - `serve.mjs`：零依賴靜態伺服器（`node:http`，僅 loopback，預設埠 4245／可 `--port 0`＋印 URL），供本機檢視與 `node --check` 自檢
  - `selfcheck.mjs`：確定性自檢（HTML 結構、CSP hash、fixture 形狀、denylist 掃描、資產 hash）
  - `vendor/preact.module.js`（10.25.4, MIT）、`vendor/preact-hooks.module.js`（MIT）、`vendor/htm.module.js`（3.1.1, Apache-2.0）
- 技術棧限制：**免打包 Native Browser ESM**、import map 指向本地 `vendor/`；零 bundler、零 npm 安裝、零網路 CDN 請求。
- 原型限定（正式 MVP 不得帶入）：情境切換器（`healthy`／`attention`／`federated`／`empty`）與 prototype rev 徽章。
- **`approved_rev` 鎖定程序**：使用者確認原型後，於 stage 末輪記 `核准證據：prototype｜rev: <hash>｜ref: <使用者訊息摘錄>`；`<hash>` 取原型資產（`index.html`＋`*.js`＋`theme.css`，依 `selfcheck.mjs` 列出之檔案集）串接後的 SHA-256 前 12 碼（`selfcheck.mjs` 印出 `REV <hash>`），並同時記錄 `dev/specs/webui.dashboard.md` 的 git blob hash。任何原型修改（含依回饋）即回到「未鎖定」，需重新自檢並交使用者確認。
- Prototype v1 (`19c3ffc03ed8`) 後依使用者 2026-12-17 回饋修訂 v2：Topbar 頁籤取代左側 sidebar（§6.0）、拓蹼三區星狀＋Workspace 容器包覆 Agent＋Hub↔Cloudbot edges＋Hybrid Local Gateway（§3.3／§6.2）、新增 `federated` fixture 情境。v2 原型目前待使用者重新鎖定 `approved_rev`。

### 8. 驗收契約（供 `webui.local-dashboard-mvp`）

- **A1 空狀態唯讀**：`HAIL_HOME` 指向不存在目錄時，`hail ui` 可啟動、各 GET 端點回 200 且 `store_exists:false`；啟動與請求後該目錄與 `hail.db` 仍不存在。
- **A2 秘密不外洩**：即使 `hosts/<sid>.json` 含 `csrf_token:"secret-xyz"`、`ls_address`，全 API 回應（含 SSE）皆不含秘密值（`secret-xyz`）也不含任何 denylist 鍵名（遞迴掃描物件鍵名，見 §4.1）；訊息內文僅允許出現遮蔽後的標記（如 `csrf_token=[REDACTED]`）。
- **A3 本機護欄**：非 GET → 405（附 `Allow`）；Host 不在白名單 → 421；非同源 Origin → 403；所有回應無 `Access-Control-Allow-Origin`；CSP 標頭存在。
- **A4 受限房**：`room !== "global"` 的訊息（含 `include=body`）回 `text_withheld:true`，無 `text`／`text_excerpt`。
- **A5 秘密遮蔽**：global 房 `include=body` 對 `sk-…`、`csrf_token=…`、`Bearer …` 套用 §4.2 表格遮蔽後才輸出。
- **A6 SSE**：連線收到 `hello`＋四通道快照；另一行程寫入新訊息後 ≤ 2 個 `--interval` 內收到 `messages` 事件；連線維持期間有 `ping`；第 9 條並行連線回 503 `stream_limit_reached`。
- **A7 零寫入**：完成一次全端點快照＋3 個 SSE tick 後，DB 檔案 mtime／WAL 內容與 `sessions.status` 未被本伺服器改動（尤其不得把 stale session 標成 offline）。
- **A8 降級**：無 `schedules` 表時 `/api/v1/schedules` 回 `available:false` 與 `reason`；注入含 `schedules` 表的 fixture DB 後回 `items[]`。無 `relays/` 時 `/api/v1/relays` 回 `available:false` 與 `reason`；有 relay 狀態檔時每筆投影 `{hub, machine, last_cursor, updated_at, age_ms, pending_ack_count}`（不外洩 `pending_acks` 清單）。
- **A9 回歸**：`node --test test/*.test.mjs` 全數通過（新增測試覆蓋 A1–A8）。
- **A10 拓蹼 v2 形狀**：`/api/v1/topology` 回傳 `hosts[]`（`this-host` 固定存在，含四個 `workspaces[]` 容器與 `sessions[]`、`reachable`）、`hub`、`cloudbots[4]`、`edges[]`（每 host 一條 `relay`、每 cloudbot 一條 `serves`、host 直連 `direct`）；`edges` 的端點必命中文中 id。`gateway.present:false` 的 host 亦必須出現 `relay` 邊；只有 `machines.json` 設定、無 gateway 快照／relay 狀態時 direct edge 標 `unavailable`（有 gateway 快照則 `online`→`active`、`offline`→`offline`）；無 `gateway.json` 時 `gateway.present:false` 且不得建立該檔。`hub` 無 relay 狀態檔時 `available:false`＋`reason`，有狀態檔時 `available:true`、`cursor` 取最新 `last_cursor`、`age_ms` 為更新距今；edges 與節點不論可用與否皆完整出現。無 `~/.hail/webhooks.json` 配置時 `cloudbot:webhook` 為 `available:false`（reason 指向未配置）、`serves` 邊 `unavailable`、`sources.cloudbots:"unavailable"`（誠實空狀態）。
- **A11 無原始 via 外洩**：回應不含 machines 的 raw `via` 字串、`remoteCmd` 或 gateway 內部欄位鍵（遞迴掃描鍵名與值）。
- **A12 DIFC body 最嚴邊界**：`room_acl.restricted=true`、room sensitivity labels 非空，或訊息 `sensitivity_labels_json` 非空時，`include=body` 仍不回 `text`；API 僅回 `text_withheld:true` 與 `text_excerpt:null`。
- **A13 聯邦拓蹼與跨網時間軸**：存在 `machines.json`（含 mcp/hub 機器）、`gateway.json` hosts 快照與 `relays/<hub>.json` 時：`hub.available:true` 且 `cursor` 為最新 `last_cursor`；mcp host 帶 `hub` 與配對 `relay`（`last_cursor`／`pending_ack_count`），其 relay edge `active`；gateway 快照 `offline` 的 host `status:"offline"`、relay edge `offline` 且 label `queued_at_relay ×N`、direct edge `offline`；`cloudbot:webhook` `available:true`、`configured_count`／`aliases` 反映 `~/.hail/webhooks.json`（不外洩 endpoint／env 名），其餘三 cloudbot `available:false` 且 reason 指向對應 stage；`timeline` 固定八階且 `room_ack.reached` 依 relay `pending_acks` 反推（id 仍在 pending → false；已 fetched 且不在 pending → true）；`room_ack_reached` 同時出現在單筆與列表投影；`pending_acks` id 清單不得外洩。

---

## 設計決策

1. **欄位沿用 DB／CLI snake_case 而不造 DTO**：讓 `who --json`、`msg --json`、`doctor --json` 與 WebUI API 共用同一詞彙，降低語意漂移；前端直接吃同名欄位。
2. **不呼叫 `listSessions()` 而自組唯讀投影**：`listSessions()` 會把 stale session 寫成 `status='offline'`，違反零寫入保證（§1.2 #2）。遙測層另建純讀投影（`SELECT` + `evaluateSessionLiveness`）。重訪條件：若上游把 `listSessions` 拆成唯讀版／寫入版。
3. **SSE＋輪詢指紋，不用 WAL hook／DB trigger**：不需 SQLite 擴充或寫入；本機規模（數百訊息）整快照比對足夠，且能以 `Last-Event-ID` 重連重送。重訪條件：訊息量使快照比對成本明顯（>10k 列）時，改以增量查詢（`rowid > last`）並仍保持唯讀。
4. **`include=body` 僅對 `global` 且無 sensitivity labels 的訊息生效、預設只給受控摘要**：WebUI 不持有 DIFC clearance context，因此 room policy restricted／label 或 message taint 時保持 metadata-only，不以 UI 查詢繞過 `src/policy.mjs` 的資訊流邊界。
5. **整體 vendored preact／htm（Pin 版本）而非 CDN**：零網路、零 bundler、可重現自檢；MIT 授權、總大小 < 20 KB。重訪條件：專案願引入打包工具時。
6. **預設埠 4245（HAIL mnemonic）且只綁 loopback**：本機觀測面板不應曝露到區網；`--port 0` 供測試與自動化。
7. **即時 Loop Guard 攔截不落盤 → 不做假資料**：MVP 只呈現 suppression 現況與 hop 預算（§3.6）；不為了 UI 好看而在伺服器端寫入事件表。想持久化攔截稽核，須走 Wave 3 診斷規格決策。
8. **`runDoctor()` 5 秒快取**：`isCommandOnPath` 的 `where/which` 子行程成本高（Windows 約百毫秒計），且 dashboard 輪詢會放大；快取避免拖慢 SSE 迴圈。
9. **寬螢幕 Topbar tabs**：WebUI 的主工作區是拓蹼與表格，固定 220px sidebar 會壓縮可視區；≥960px 以水平頁籤釋出寬度，窄螢幕再折行緊湊呈現。
10. **拓蹼以主機為聚合根、三區星狀**：Session 是主機內 Workspace 的 Agent 成員，不是獨立跨欄節點；因此 Workspace 容器包覆 Agent chips，直接避免 session→workspace/harness 交叉穿線；主機 Gateway→Hub→Cloudbots 清楚展示聯邦邊界。MVP 未實作來源仍輸出完整 `unavailable` edge，以虛線誠實降級。
11. **Hybrid Local Gateway 是選配對外邊界**：本機內部互通繼續無 Daemon 直連 SQLite WAL；遠端傳輸、Webhook callback 與 WebUI 狀態投影匯聚至可選 Local Gateway，不為本機 MVP 強制引入 daemon 或改變現行內部訊息路徑。

---

## 實作現況與限制

- **建立日期**：2026-12-17；基線 commit `49c3412`（`feat/webui` worktree `D:\GitDev\hail-wt-webui`）；`webui.local-dashboard-mvp` 已 finalize 歸檔並合入 master `2b77378`（merge）／`5d154b2`（finalize commit）；`webui.federated-topology-monitor` 已在 `feat/webui` 實作，`test/webui.test.mjs` 11 項、全量 `node --test test/*.test.mjs` 122/122。
- **已存在**：
  - 本文（`status: draft`；已含 Prototype v2 資訊架構契約與 MVP 實作驗收）。
  - 互動原型 `dev/prototypes/webui-dashboard/`（v2 rev `65bc398b8f54` 已由使用者鎖定；自檢 160/0、headless Chrome 12/12 視圖×情境、0 console errors）。
  - `hail ui` 唯讀伺服器：`src/webui/telemetry.mjs`（唯讀投影、脫敏、迴圈防護、SSE 快照）、`src/webui/server.mjs`（`node:http` GET/HEAD、Host/Origin/CSP 護欄、8 條 SSE 上限）、`src/webui/public/`（正式三視圖 Topbar Tabs 前端；vendored preact/htm；無情境切換器）、`bin/hail.mjs ui [--port --host --open --interval --home]`、`test/webui.test.mjs`。
  - `deployment` 投影直接呼叫 `runDoctor()`（5 秒快取）；`topology` 自建唯讀 `SELECT` + `evaluateSessionLiveness()`（不呼叫 `listSessions()`）；`messages`/`messages/{id}` 使用 `getTail()`／`inspectReceipt()` 後投影；`loop-guard` 讀 `broadcast_suppressions`。
  - 安全邊界：`include=body` 僅在 `global`、room policy 非 restricted、且訊息無 `sensitivity_labels` 時回全文；`text_excerpt` 固定 120 code point + 秘密遮蔽；machines raw `via`／`remoteCmd`、hosts hint `csrf_token`/`ls_address`、gateway 內部欄位皆不外洩。
- **聯邦對齊（federated-topology-monitor）**：`remote.mcp2cli-transport`（`~/.hail/relays/*.json` 游標狀態）、`remote.cloud-relay-hub`（`hail-hub` 服務）與 `cloudbots.webhook-adapter`（`~/.hail/webhooks.json`、harness registry `webhook` adapter）均已併入 master 並被本 spec 對接：`hub` 狀態由 relay 狀態檔 feature-detect 推導（`available`／`cursor`／`age_ms`／`reason`），mcp host 附 `hub` 與配對 `relay` 投影，`cloudbot:webhook` 反映 adapter 與配置狀態（`available` 需 adapter 且 `configured_count>0`；`aliases` 僅名稱）與 `configured_count`；`timeline` 擴為八階並加入 `room_ack` 推導；`room_ack_reached` 加入回條投影；SSE 差異指紋忽略時變 `age_ms`，relay 狀態存在時不每 tick 重送 `topology`。`schedules` 表（`core.scheduled-callback-macro`）已由對應 stage 提供，以 feature-detect 回 `available:true`／metadata 或 `available:false + reason`。
- **未實作／仍待後續 stage**：`cloudbots.openai-dot-mcp-events`、`cloudbots.claude-duet-mcp-tasks`、`cloudbots.muse-bot-bridge` 尚未實作；對應 cloudbot 節點維持 `available:false` 並以虛線呈現。Local Gateway process 尚未實作，`~/.hail/gateway.json` 存在時僅投影衍生欄位（含 `hosts.<host_id>` 遠端快照）。`rate_limit` 無配額資料來源，固定 `null`。
- **已知限制**：
  - 廣播即時攔截事件未落盤 → Loop Guard 面板僅呈現 suppression＋hop 預算（§3.6）。
  - **WebUI 不主動執行跨網健康探測**（不 spawn ssh／mcp2cli），跨網狀態僅由本機快照（`gateway.json`、`relays/*.json`、`machines.json`）推導；無快照時遠端 host `status:"configured"`、`reachable:null`，direct edge `unavailable` 虛線。
  - 本機 DB 無 `room_ack` 時戳；`room_ack` 階段 `at` 固定 `null`，`reached` 由 relay 狀態檔 `pending_acks` 反推（可能受 relay 狀態檔缺失／重置影響）。
  - `wake_matrix` 的 `claude-code × orca/osc` 為靜態最強保證；活躍 `asyncRewake` waiter 造成的 runtime `push` 以 `deployment.sessions[].mode` 表達。
  - A1–A13 已由 `test/webui.test.mjs` 覆蓋（11 tests：A1/A2/A3/A4/A5/A7/A8/A10/A11/A12/A13 + SSE A6＋delta＋ping + 第 9 條 stream + CLI 啟動）；未有真正 `Last-Event-ID` delta 或外部 Hub 實機測試。
- **驗證證據位置**：`dev/tests/webui/local-dashboard-mvp-R1/`（本輪報告）與 `webui.local-dashboard-mvp` stage 末輪 `證據：command:`。

---

## 待決策與後續演進

1. **Hybrid Local Gateway 實作契約**：已確認方向為本機內部協作維持無 Daemon 直連 SQLite WAL；遠端 `ssh`/`via`/`mcp2cli` 連線池、Webhook callback 與 WebUI 狀態投影收進一個**選配 Local Gateway**。Gateway process、設定儲存與 lifecycle 尚待對應實作 stage 規劃；WebUI DTO 先固定 `present/status/cursor/queued_at_relay`，MVP 本機 UI 不依賴 Gateway。
2. **持久化 Loop Guard 攔截稽核**：是否在 Wave 3（`security-governance-and-diagnostics`）新增 `audit_events` 表，讓 UI 能列出 `broadcast_ping_pong_blocked` 等即時攔截；需該 track 授權後決定。
3. **跨機 presence 交換**：等 `remote.*`／Gateway presence 落地；在那之前 MVP 拓蹼只畫已配置主機。
4. **`schedules`／`relays` payload 細節**：對應 stage 實作時回填 §3.7 與 §3.3 的欄位；`payload_json` 類內文仍受 §4.2 邊界。
5. **多 Hub／多房分級**：Wave 3 DIFC 房間分級落地後，擴充 §4.3 的白名單與可見性規則。
