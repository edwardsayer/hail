# `hail` 專案緣起與架構演進歷程

最後更新：2026-12-17  
主討論來源：Antigravity 對話 `71221ae4-8ccb-4f3c-b254-1bcf41b0355f`（2026-11-14 ～ 2026-12-15，工作目錄 `D:\GitDev\agent-coder`），並彙整獨立建倉後 `D:\GitDev\hail`（12/02 ～ 12/08）之架構實作與 PoC 紀錄。

---

## 一、核心動機：我們當初想解決什麼問題？

在多視窗、多 Coding Agent（Pi、Claude Code、Codex CLI、Antigravity、jcode、OpenCode）並行工作的日常場景中，我們需要一套符合以下四項條件的對講工具：

1. **各開各的視窗、去中心化互相敲門**：不強迫把所有 Agent 塞進同一個大管家視窗。
2. **Idle 時能主動收到通知並喚醒（Push / Wake）**：對方停下來等人類輸入時，寄信過去仍能叫醒它處理，而非永遠卡在信箱等人工提醒。
3. **零專案污染（User-level）**：不在每個專案 Repo 塞 `.mcp.json`、`.concord/` 或改寫專案 `AGENTS.md` / `CLAUDE.md`，且支援跨 Repo 與跨主機互通。
4. **Windows 原生穩定**：不踩 Unix socket、`fsyncSync EPERM`、`node-gyp` 原生編譯或 `.vbs` 閃窗坑。

---

## 二、演進時間軸（從調研到獨立建倉）

### Phase 1：跨 Harness Intercom 探索與純 MCP 天限（2026-11-14 ～ 2026-11-24）
- **實測 `@ctliz/agent-intercom-*`**（紀錄於 `D:\GitDev\agent-coder\docs\agent-intercom-windows-evaluation.md`）：
  - 在 Windows 上踩到 `fsyncSync EPERM`、`tsx` 路徑、`broker-launch.vbs` 閃窗、以及 `AGENT_INTERCOM_SCOPE_ID` 隔離等問題。
  - 更根本的發現：**純 MCP 協定本身是請求-回應模型，Server 在 Agent 處於 `idle` 時無權主動 `triggerTurn`**；唯獨 Pi 透過原生 Extension（`pi.sendMessage(..., { triggerTurn: true })`）能即時醒來。
- **盤點協定與各家原生 IPC（2026-11-24）**：
  - 檢視 Zed **ACP**（主從式 stdio 子進程包裝，非獨立視窗互敲）、Google **A2A**（協定有 Push 但前景 TUI 不會自開 HTTP Server）、**OpenAB**（中心化聊天平台橋接）。
  - 實機盤點 6 大 Coding Agent 的前景注入能力：確認 `jcode`（`jcode transcript --mode send` / `debug`）、`OpenCode`（`opencode serve/api`）、`Pi`（Extension API）、`Codex`（`codex queue` / `app-server`）具備不同程度的門鈴；`Agy` 與本機 `Claude Code` 前景視窗則無原生對外 socket 注入。

### Phase 2：關鍵轉折點 — `Get-Concord-AI/concord-mcp` 評估與四家實測（2026-11-25 ～ 2026-12-01）
- **初步評估（2026-11-25）**：船長提出評估 `Get-Concord-AI/concord-mcp`。研究發現它比純 MCP 更進一步，透過「本地 SQLite (`concord.db`) + `concord inbox watch --once` 背景阻塞喚醒 + `Stop`/`PostToolUse` Hooks + Codex app-server」繞過純 MCP 無法喚醒的天限。
- **四家實機相容性測試（2026-12-01）**（紀錄於 `D:\GitDev\agent-coder\docs\concord-mcp-compatibility-evaluation.md`）：
  - 在隔離目錄 `.scratch/concord-repo` 實測 `@concord-ai/concord-mcp@0.26.0` 與 **Claude Code、Codex CLI、Antigravity (`agy`)、Pi**：
    - **Claude Code**：`native-monitor` 最順。
    - **Codex CLI**：一般啟動無 idle 喚醒，須走 `concord adapters codex`（app-server）。
    - **Antigravity (`agy`)**：驗證 `concord inbox watch --once` 確實能秒收來自 `codex-t1` 的訊息並退出喚醒；但也踩到兩個坑——`agy -p` 非互動模式會因背景 watcher 永不退出，且 Agy 匯出的 `ANTIGRAVITY_AGENTAPI_EXE` 會滲透到子 shell 造成身分誤判。
    - **Pi**：官方無 adapter 且 `pi -p` 看不到 MCP 工具，但改跑 **`concord work` 純 CLI** 即可無縫與其他三家共讀寫同一份 SQLite。
  - **同時觀察到 `concord` 的全域副作用**：`concord setup` 會掃描並修改本機其他工具設定（例如連帶寫入 DeepSeek Harness 的 `cordis.patch.yml`），且內建 Telemetry。

### Phase 3：關鍵拍板 — 拔掉 MCP，自建 `hail`（2026-12-01 22:43 ～ 2026-12-02 16:05）
- **架構決策（2026-12-01 晚間）**：
  - 既然 `concord work` 證明了「純 CLI + SQLite」比 MCP 更通用、零相容門檻，船長拍板直接走 **「User-level Agent Skill + 純 CLI 核心 + 可插拔 Adapter」** 路線，並提出要比 `concord-mcp` 做得更好的三項關鍵設計：
    1. **將 Adapter 拆為兩條正交擴充軸**：**Harness Adapter**（管身分與喚醒）與 **Workspace / Host Control Plane**（整合 Herdr / Orca / T3 Code 的 Tab 名稱同步、未讀徽章與補位喚醒，後續於 `12/02` 補強支援無 PTY 之原生 SDK / ACP UI 宿主與 `HAIL_SESSION_ID > PID` 優先序）。目前實作已涵蓋 5 家 Harness（`pi` / `claude-code` / `codex` / `jcode` / `antigravity`，`OpenCode` 暫未納入）與 4 個 Workspace（`acp-host` / `herdr` / `orca` / `osc`；`T3 Code` 尚留待規格規劃，且 `draft_wait` 目前僅 `herdr` 實作）。
    2. **吸收三家開源精華**：借鑑 `herdr-core`（`draft_wait`、`--if idle`、自帶回信信封、`--skill`、以及 `machine --via` + `connect` 跨主機 stdio NDJSON 穿透 NAT）、`nicobailon/pi-intercom`（狀態廣播與 Busy Smart Queue）、`@ctliz/agent-intercom`（`ask`/`send` 語意分離與 Loop Guard）。
    3. **Windows First & 零依賴**：採用 Node.js 24 內建 `node:sqlite`（WAL），零 `node-gyp` 編譯、零 Telemetry、無 `fsyncSync EPERM`。
- **規劃與三階段實作（2026-12-01 ～ 2026-12-02）**：
  - 於 `D:\GitDev\agent-coder` 立 `intercom` 軌並產出架構規格（含架構圖與 4 張循序圖），依序完成並整併 `mvp-core`、`workspace-adapters`、`remote-connect` 三個 Stage，並於 Windows 實測 Pi / Agy / Claude Code / Codex CLI / jcode 五家連通性，同時補上 PID 存活自動剔除幽靈與非互動／Subagent 過濾。
- **定名 `hail` 與獨立搬遷（2026-12-02 16:05）**：
  - 因 `intercom` 撞名過多，船長選定航海呼叫用語 **`hail`**（4 字母、短且呼應船長／Orca 生態），正式搬遷獨立成專案 `D:\GitDev\hail`（root commit `af738d9`），並切換全域 CLI 與 User-level Skill／Pi Extension。

### Phase 4：獨立深化、喚醒突破與借鑑落地（2026-12-04 ～ 2026-12-08）
- **身分溯源、Hooks 遷移與控制面打磨（12/04 ～ 12/08）**：
  - 統一 `host-identity.mjs` 原子身分解析與 `id_src`／`pid_src` 溯源，導入 `~/.hail/hosts/<sid>.json` 零延遲 PID 提示、90 秒心跳 TTL 與舊版 `<harness>-<pid>` row 收編；補齊 `hail hook`／`install --dry-run` 舊 hook 遷移、`--reset-name` 與 `unreg` 保留離線 row、Herdr（`hc get` `labels.where`）／Orca（`ORCA_TAB_NAME`／`whoami`）名稱同步及 `pi` bridge 穩定 fnm node 路徑，並建立 `dev/adapters-status.md` 作為實作現況單一入口。
- **Codex CLI `codex queue --thread` 與競態防護（12/08）**：
  - 完成 Codex CLI 0.174.0 三路徑 PoC（idle、active-turn 排隊、無 server 保留），改走 `codex queue --thread`（刻意不帶 `--resume` 以免搶奪 single active writer），並以 `dispatching` 中介狀態防止與 `PostToolUse`／`Stop` hooks 重複投遞或失敗漏訊。
- **Antigravity (`agy`) 升級免背景 `agentapi` 直投（12/08）**：
  - 實測確認 `agy.exe` 會注入 `ANTIGRAVITY_LS_ADDRESS` 與 `ANTIGRAVITY_CSRF_TOKEN`：`hail reg` 將 endpoint 寫入 `~/.hail/hosts/<sid>.json` 後，發送端可直接以 `agy agentapi send-message` 即時喚醒 `idle` 對話（不再強依賴背景 `hail watch --once`），並配合 `~/.gemini/config/hooks.json`（camelCase protojson `SessionStart`/`PreInvocation`/`Stop` 及 subagent／loop 過濾）保底補收。
- **`mco-org/squad` 對比與三項 CLI 改進落地（12/08）**：
  - 對比 Rust 專案 `mco-org/squad`（見 `D:\GitDev\agent-coder\docs\mco-squad-vs-hail-review.md`），確認純阻塞式 `receive --wait` 無法解決 idle 喚醒，但提煉出 3 項改進並已於本倉實作與回歸測試完成（見 `dev/backlog.md`）：`--file <path|->`、`name_base`／`name_key` 唯一索引與穩定後綴、以及本機 `@all`／`--all-prefix` 廣播＋Router 層 `broadcast_ping_pong_blocked`／`--allow-broadcast-reply` 防護（V1 廣播限本機，未納遠端）。

---

## 三、`hail` 與 `concord-mcp` 及各參考專案的血緣對照

| 來源專案 | `hail` 吸收的設計 | `hail` 刻意捨棄／改進之處 |
|---|---|---|
| **`Get-Concord-AI/concord-mcp`** | 本地 SQLite 共享狀態、純 CLI（`work`）取代 MCP 的驗證思路、`watch --once` 背景阻塞喚醒、依 Harness 拆分 Hooks／Monitor | 移除 MCP Server 與 Repo 內 `.concord/` 污染；移除 Telemetry 與自動掃描亂改他廠設定；將耦合的 15 家適配抽離成可插拔 Registry；補齊 Pi / jcode 與 Workspace Control Plane，並進一步演化出 `agy agentapi` 免背景直投與 `codex queue` 競態防護 |
| **`herdr-core` (`hc`)** | `--skill` 自帶手冊、`--if idle`、`draft_wait`（選配）、自帶回信指令信封、`machine --via` + `connect` 跨機 stdio NDJSON 穿透 NAT | 不強制所有 Agent 必須由 PTY 託管啟動，保留各開獨立視窗與 SDK/ACP UI 宿主支援 |
| **`nicobailon/pi-intercom` & `@ctliz/agent-intercom`** | `idle/thinking/tool` 狀態感知、Busy 排隊、`send`/`ask`/`reply` 語意與 `askId`、Pi Extension `triggerTurn` | 以 SQLite WAL（`node:sqlite`）取代常駐 Broker Daemon，避開 Windows `fsyncSync EPERM` 與 `.vbs` 閃窗 |
| **`mco-org/squad`** | `--file <path-or->` 讀檔／stdin、全域唯一別名與穩定自動後綴、`@all` / `--all-prefix` 本機群播（升級加入 Router 層防 ping-pong，**已實作落地**） | 不採 Repo 內 `.squad/` 隔離與純阻塞式 `--wait` 工作迴圈 |

---

## 四、原始紀錄與證據索引

- 本機四家 Agent 盤點確認（2026-12-15 查證 `2026-11-24`～`12-02`）：`pi`、`codex`、`claude` 在該時間窗內皆無額外 `concord` 架構討論（僅參與 `12/01`～`12/02` 相容性／連通性實測），完整脈絡均集中於 Antigravity 主對話 `71221ae4-8ccb-4f3c-b254-1bcf41b0355f`。
- 相關研究與歷史文件（位於 `D:\GitDev\agent-coder`）：
  - `docs/agent-intercom-windows-evaluation.md`（2026-11-14）
  - `docs/concord-mcp-compatibility-evaluation.md`（2026-12-01）
  - `dev/planning/TRACK-intercom.md` 與 `dev/archive/stages/STAGE-intercom.*.md`（2026-12-01 ～ 12-02）
  - `docs/mco-squad-vs-hail-review.md` 與 `docs/hail-squad-adoption-draft.md`（2026-12-08）
- 本倉現行架構與工程紀錄（位於 `D:\GitDev\hail`）：
  - `dev/specs/hail.architecture.md`：系統架構與循序圖規格
  - `dev/adapters-status.md`：各 harness／workspace adapter 實作現況、喚醒能力與已知缺口
  - `dev/backlog.md`：Squad 三項 CLI 改進落實摘要與 Codex CLI `codex queue` PoC 驗收紀錄
  - Wave 1 契約定型與診斷基線落地（2026-12-16）：區分 `inline` 與 `pointer` 門鈴邊界（`--delivery` / `hail read [--peek]`）、建立 `accepted_at` / `fetched_at` 多階段回條與唯讀 `hail msg <id>`、補齊嚴格唯讀 `hail whoami --json` 與 `who --json`（`name_base` / `alive` / `liveness_source`）及 `--json` 結構化錯誤，並新增 `hail doctor` 檢查 SQLite 健康、hook/bridge 版本漂移與在線 Session 可達性。
  - Wave 2 真實活性分離與跨宿主唯讀觀測（2026-12-17）：分離 `last_seen_at` 心跳與 `last_activity_at`／`current_tool`（由 `pi` bridge、hooks 與 `acp-host` 同步），並落地跨 Harness 32KB 反向 `readTranscript()`、`herdr`/`orca` `readScreen()`（過濾 `draft`）及 `<hail-peek>` 唯讀防注入 `hail peek` CLI。
  - Wave 2 無全域 Daemon 排程回呼與多步控制宏（2026-12-17）：新增 SQLite `schedules` 與綁定宿主 `pid + birthTime` 的 On-demand Scoped Worker（`hail schedule add|ls|rm`），由可插拔 PTY Macro 執行器（`herdr`／`orca` 螢幕就緒輪詢防誤送）與 Pi 原生 `ctx.newSession()` 接力支援定時提醒及 `/new` → `/track-ingest` 跨對話自動化。
  - Wave 3 Router 安全治理與 Trace 不變性驗證（2026-12-17）：新增 `src/policy.mjs` 與 `room_acl`，落地 Room 隔離、`--role writer`、DIFC Taint／`@all` 外洩阻斷、父子委託邊界，並以隨機交錯狀態機 Trace 測試驗證不變性。
  - Wave 4 Transport Adapter 抽象與 `mcp2cli` 傳輸整合（2026-12-17）：`src/remote/` 封裝為 `src/adapters/transport/`（`ssh`／`via`／`mcp`）與跨機 Loop Guard 單一實作；新增 relay 斷線退避與回條欄位，`mcp` transport 直接消費 `mcp2cli` poll／stream NDJSON，保存 Hub cursor、去重並回傳 `room_ack`，另支援跨機 `{ op: "peek" }`。
  - Wave 4 出站 Webhook Bot 介接（2026-12-17）：新增 `webhook` Harness Adapter（`~/.hail/webhooks.json` 節點設定、`hail webhook add|ls|rm|serve`）、HMAC-SHA256 出站簽章與 `accepted_by_transport`／`failed` 回條映射，以及可嵌入選配 Local Gateway 的 loopback callback（HMAC 驗簽、`ask_id` 對帳、Pointer Envelope 與 hop Loop Guard）。callback 使用 SQLite sliding-window rate cap（任意連續 60 秒最多 5 次／原發訊 session），claim／slot／reply 同交易原子提交；已設定 remote asker 明確拒絕，HTTP receipt 分別回報 `callback_persisted` 和 `wake_ok`，Room／IFC policy-filtered reply 回 409 `callback_filtered`／`callback_persisted=false`、固定 reason 且不消耗 rate slot；callback 不繼承 `--cross-room`，已儲存的 parent message room 必須等於 asker session room；一般應讓 asker、webhook node 與 `--room` 值一致；reply message 帶 `external:webhook:<alias>` sensitivity，Agent 以 read／drain／watch／tail 讀取後 taint session，DIFC 阻擋外流至未授權 clearance。PoC-1 完成模擬 HTTP Bot 閉環。
  - Adapter 缺口收斂與標準插件清單（2026-12-17）：`resolveDeliveryStrategy()` 完整消費 capabilities 矩陣、補齊 Orca Chat `hostWake()`、jcode Skill／Transcript 支援，並加入 `agent-plugins.org` v1.0.0 `plugin.json` manifest 驗證。
  - Wave 4 Always-on 雲端中繼郵局 `hail-hub`（2026-12-17 拍板 Route 3A Node VPS）：新增 `src/hub/`（`store`／`protocol`／`server`／`cli2mcp`）與 `hail hub serve`／`hail cli2mcp serve`，以純 Node.js 24 實作 MCP `2026-07-28` stateless JSON-RPC（`room_send`／`room_fetch`／`room_ack` Tools、`io.modelcontextprotocol/events` list/poll/stream/subscribe、`tasks`、輕量成員心跳）與 HTTP Webhook Ingress Router；SQLite cursor 佇列、TTL、`queued_at_relay`→`relayed_at`→`fetched_at`→`room_ack_at` 回條與 Hub 端 Loop Guard；PoC-3 以 `mcp2cli` HTTP shim 直連真實 Hub 完成「關機暫存 → 開機補收 → ask_id 喚醒 → room_ack → hop_count 遞增」閉環。
  - 本機唯讀 WebUI 觀測儀表板（2026-12-17）：鎖定 Prototype v2（Topbar Tabs、三區星狀主機↔Cloud Hub↔Cloudbots 拓蹼、Workspace 容器包覆 Agents、選配 Local Gateway 邊界）後，落地 `hail ui`：`node:http` + SSE、`openReadOnlyStore()`／`runDoctor()`／`inspectReceipt()` 純讀投影、嚴格脫敏（`csrf_token` 不外洩、受限/敏感訊息 `include=body` 仍 withheld）與零寫入保證；前端只讀 API 驅動，無原型情境切換器。
  - WebUI 跨網聯邦拓蹼與回條監控（2026-12-17）：`hail ui` 對接 `remote.mcp2cli-transport`（`~/.hail/relays/*.json` 游標）、`remote.cloud-relay-hub`（`hail-hub`）與 `cloudbots.webhook-adapter`：hub 可用性／cursor／age 由本機 relay 狀態檔推導、mcp host 附 `hub`/`relay` 資訊與 gateway 快照狀態（online/offline/configured），Cloudbot Webhook 反映 adapter 與 `~/.hail/webhooks.json` 設定（僅 alias 清單，不外洩 endpoint/env），並把回條時間軸擴為八階（`queued_at_relay`→`relayed_at`→`room_ack` 推導）且全程不主動跨網探測、維持嚴格唯讀。
  - Wave 4 雲端 Bot 介接（2026-12-18）：新增三個 `cloudbots` 介接模組與規格：OpenAI Dot 走 Remote MCP `MCP Events`（`hail-hub` 可選 `mcpToken` Bearer 認證邊界、Pointer 門鈴 → `room_fetch` → `room_ack`、離線 cursor 補收、`src/hub/events-client.mjs`、`dev/specs/cloudbots.dot.md`）；Claude Duet 走 `MCP Tasks` 長等待（`tasks/wait` 長輪詢、status 驗證、`src/hub/tasks-client.mjs` 續掛迴圈、`mcp2cli watch --task` 完成回呼橋接 `src/hub/task-bridge.mjs`、`dev/specs/cloudbots.duet.md`）；Muse Bot 採外層零推論輪詢（唯讀 `events/list` 檢查、`room_fetch`+`room_ack`、cursor 狀態檔、SQLite 滑動窗喚醒限流、`hail muse check|pull`）與 Webhook 模式註冊（`registerMuseWebhook`），`src/hub/muse-bridge.mjs`、`dev/specs/cloudbots.muse.md`。外部 Hub 訊息入本機一律 Pointer Envelope + `external:mcp:<hub>` DIFC taint，`hop_count` Loop Guard 全程套用；三階段各自有模擬閉環測試（`test/cloudbots-dot.test.mjs`、`test/cloudbots-duet.test.mjs`、`test/cloudbots-muse.test.mjs`）。
- 驗證基線：master `5276175` 同步至 `feat/cloudbots` 後，`node --test test/*.test.mjs`（17 支測試檔，129/129 通過）；cloudbots 後三項 R1 完成後 20 支測試檔 135/135 通過（worktree `feat/cloudbots`）

### 2026-12-23，Muse 跨主機雙向通訊

Meta Muse 首次透過公開 MCP 入口回報延遲與身分對應問題。實測顯示橋接取件成功仍可能等不到 Agent 回應。後續將取件、模型回覆與明確確認分開，加入可讀別名及收件服務心跳。本機與 Herdr Core 託管的 VPS 收件程式均已透過隔離的 Codex 回合完成自動回覆。操作方式見 [Muse 規格](specs/cloudbots.muse.md)。

### 2026-12-23，hail-main 接回原生 Session

先前自動推論未共用主對話上下文。本機改用完整 Codex Thread ID 綁定，沿用既有 Hail 指標、Hook 與 Queue，並將原生 hail reply 依照原訊息 ID 送回 Hub。公網測試 NATIVE-1223 已由正在進行的對話實際接收和回覆。VPS 仍維持獨立推論。

### 2026-12-23，Gateway 責任分層
雲端 Adapter 負責供應商協定與授權，共用 Gateway 負責冪等、游標與收件人交接。本機沿用 Agent 及 Workspace 的投遞能力。SSH 重新連線後保留舊收件人，投遞成功的 Codex 指標避免由 Hook 同時消費。
