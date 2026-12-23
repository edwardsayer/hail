---
status: draft
tags: [hail, cli, adapters, workspace, remote, architecture]
superseded_by: []
history:
  - "2026-12-01: 建立產品規格與系統架構草案（含架構圖與循序圖）"
  - "2026-12-02: 補充原生 SDK / ACP UI 宿主場景（Host Control Plane、Session Token、Host-side Watcher）"
  - "2026-12-05: 回填實作現況：reg/unreg/--force、hook bridge、install/uninstall、workspace tab 名稱偵測與別名規則"
  - "2026-12-17: 新增 Transport Adapter 第三軸（ssh/via/reserved mcp）、relay 回條欄位（queued_at_relay/relayed_at）與跨機 Loop Guard 規格"
  - "2026-12-17: mcp transport（mcp2cli events poll/stream、游標續傳、room_ack）、Hub 入站 Pointer+DIFC taint 與跨機 peek 規格"
  - "2026-12-17: 拍板 Hybrid 運行模型：本機協作維持無 Daemon SQLite WAL 直連；遠端連線池與 WebUI 統一收斂為選配單一 Local Gateway"
  - "2026-12-17: 拍板 Route 3A（Node VPS hail-hub）並新增 §3.7 雲端中繼郵局（MCP 2026-07-28 / Webhook Ingress / cli2mcp）規格"
---
# hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格

## 範圍與權威

本文件為 `hail` 領域之架構與介面契約權威，涵蓋：
1. User-level Agent Skill 與零 MCP 的純 CLI 核心設計。
2. 本地 SQLite WAL 狀態與信封路由規格（含 Loop Guard 與 Smart Queuing）。
3. 三正交擴充軸：**Harness Adapter**（Agent 身分識別與喚醒）、**Workspace Adapter**（Herdr / Orca / T3 Code 之 Tab 同步與終端補位喚醒）與 **Transport Adapter**（跨機／跨網傳送：`ssh` / `via` / `mcp`（`mcp2cli`））。
4. 跨主機傳訊機制（借鑑 `herdr-core` 的 `machine --via` 與 `connect` 雙向 stdio 管道，現由 Transport Adapter 抽象承接）。

外部實測前置依據見 [agent-hail-windows-evaluation.md](../../docs/agent-hail-windows-evaluation.md) 與 [concord-mcp-compatibility-evaluation.md](../../docs/concord-mcp-compatibility-evaluation.md)。

---

## 現行規範

### 1. 系統整體架構圖

系統完全去中心化運行於使用者層級（User-level），不依賴 MCP Server，也不在專案 Repo 寫入設定檔。各元件與外部實體互動關係如下：

```mermaid
flowchart TB
    User["使用者 / 總控視窗 (Human Operator)"]

    subgraph ExtAgents["外部 Coding Agents (各開獨立視窗)"]
        Pi["Pi Coding Agent"]
        Claude["Claude Code"]
        Codex["Codex CLI"]
        Agy["Antigravity (agy)"]
        Jcode["jcode TUI / Daemon"]
    end

    subgraph ExtWorkspaces["外部 Workspace Apps (Terminal PTY 或 UI/SDK/ACP 宿主)"]
        Herdr["Herdr (core / hc / app)"]
        Orca["Orca (terminal / chat)"]
        T3["T3 Code / Zed / 原生 SDK/ACP UI Host"]
    end

    subgraph ExtRemote["遠端環境 (可選)"]
        RemoteHost["遠端主機 / WSL / Docker (執行 hail connect)"]
    end

    subgraph HailSys["Hail User-level 系統核心 (~/.hail & ~/.agents/skills)"]
        Skill["User-level Skill (--skill / SKILL.md)"]
        CLI["Hail CLI Core (who / send / ask / reply / drain / watch / tail)"]
        Router["Router & Loop Guard (askId / expects_reply / hop_count / Smart Queue)"]
        DB["SQLite WAL Store (Node 24 node:sqlite)"]
        HAdapters["Harness Adapter Registry (detect / install / deliver / capabilities)"]
        WAdapters["Workspace / Host Control Plane (syncTitle / badge / hostWake)"]
        RBridge["Transport Adapter Registry (ssh / via / mcp; machines.json; stdio NDJSON)"]
    end

    User -->|"監看 tail / 直接操作"| CLI
    User <-->|"互動對話"| ExtAgents

    ExtAgents -->|"讀入規範"| Skill
    ExtAgents -->|"執行 CLI 指令"| CLI

    CLI --> Router
    Router <-->|"讀寫訊息/狀態/佇列"| DB
    Router -->|"派送喚醒"| HAdapters
    Router -->|"同步名稱/未讀徽章/Host 喚醒"| WAdapters
    Router <-->|"machine/target 跨機轉發"| RBridge

    HAdapters <-->|"Pi Extension triggerTurn"| Pi
    HAdapters <-->|"User Hooks / rewake"| Claude
    HAdapters <-->|"Hooks / app-server"| Codex
    HAdapters <-->|"watch --once 背景通知"| Agy
    HAdapters <-->|"jcode transcript / debug"| Jcode

    WAdapters <-->|"hc label / hc send --if idle"| Herdr
    WAdapters <-->|"Tab/Pane Title & Mailbox API"| Orca
    WAdapters <-->|"ANSI OSC 或 Host-side Watcher + session/prompt"| T3

    RBridge <-->|"SSH / --via (stdio NDJSON)"| RemoteHost
```

---

### 2. 核心元件職責

| 元件 | 職責 | 關鍵設計約束 |
|---|---|---|
| **User-level Skill** | 安裝於 `~/.agents/skills/` 等全域目錄，規範 Agent 何時報到、發訊、回覆與防迴圈。 | 零專案污染；CLI 內建 `--skill` 輸出最新精簡手冊。 |
| **CLI Core** | 提供 `reg`／`unreg`（`register`／`unregister` 相容長名）、`who`、`send`、`ask`、`reply`、`drain`、`watch`、`tail`、`hook`、`install`／`uninstall`、`machine`、`connect`。 | 純 CLI、啟動快速、無 Telemetry、Windows 原生優先；`reg --force` 先刪除當前 session row 再重建預設別名。 |
| **SQLite WAL Store** | 儲存 `sessions`、`messages`。 | 使用 Node.js 24 內建 `node:sqlite`，避開原生編譯與 `fsyncSync EPERM`。 |
| **Router & Loop Guard** | 管理房間/標籤路由、Busy 排隊、`askId` 配對與 `hop_count` 斷路器。 | `expects_reply: false` 或達 `max_hops` 禁止自動回覆。 |
| **Harness Adapter Registry** | 可插拔之 Agent 適配層，宣告 `capabilities`（`watch`, `hook-drain`, `steer`, `idle-wake`, `monitor-command`）。 | 身分為**單一原子解析**：一次呼叫同時得出 session id、host PID 與各自來源（`id_source`／`pid_source`）。id 優先序：`flag:--session` > `env:HAIL_SESSION_ID` > harness 自身 token（`env:PI_SESSION_ID`／`env:JCODE_SESSION_ID`／`env:JCODE_SESSION`／`env:ANTIGRAVITY_CONVERSATION_ID`） > 容器 id（`env:ORCA_AGENT_SESSION_ID` > `env:ORCA_TAB_ID` > `env:ORCA_TERMINAL_HANDLE` > `env:HC_TERMINAL_ID`） > `pid:<pid source>`；pid 優先序：`flag:--pid` > `host-file:<harness>`（bridge 公布真實 PID） > `ancestor:<exe>`（程序樹掃描，有快取） > `self`（僅靠 90 秒心跳 TTL）。同時避免同程序多 SDK Session 撞車與祖先環境變數滲透；別名不重複 harness 名稱。 |
| **Workspace Adapter Registry** | 可插拔之宿主控制面（Host Control Plane），同步 Tab/卡片名稱、未讀狀態與宿主層喚醒。 | Terminal 宿主支援 `PTY send` + `draft_wait`（選配）；SDK/ACP 宿主無 PTY，`draft_wait` 降為選配，改由外層 Host 驅動 `session/prompt` 或 SDK `send()`。Herdr tab 名稱由 `hc get <id>` 的 `labels.where`（`<space> / <tab>`）解析，Orca 直接呼叫原生 `orca` CLI（`terminal list --include-visual-layouts` / `agent list`）取得；`HERDR_TAB_NAME` / `ORCA_TAB_NAME` 可覆寫。`install`／`uninstall` 目前為 no-op 契約（使用宿主既有 env/CLI）。 |
| **Transport Adapter Registry** | 可插拔之跨機／跨網傳送層（`ssh` | `via` | `mcp`（`mcp2cli`）），管理 `~/.hail/machines.json`，封装舊有 `machines.mjs`／`connect.mjs`。 | 介面契約：`send(target, envelopeMeta)`、`startRelay(machineName, onInbound)`（斷線指數退避重連；ssh/via 以 ping 握手確認，mcp 以 `events poll` 確認並以 `events stream` 常駐）、`syncSince(cursor)`（ssh/via 不支援，`mcp` 以 `events poll --cursor` 單輪補收）、`healthCheck(machineName)`。`relay: true` 型 machine 不撥號，訊息寫入本地 `queued_at_relay` 佇列等對方 `connect --subscribe` 取走；`mcp` 以 `~/.hail/relays/<hub>.json` 保存 `last_cursor`／`pending_acks`，未安裝 `mcp2cli` 僅停用 `mcp`；零開放 Port、可穿透 NAT。 |

---

### 3. 關鍵互動循序圖

#### 3.1 本地跨視窗發訊、Busy 排隊與喚醒流程

說明發訊方 Agent A（如 `Agy`）如何透過 `ask` 喚醒接收方 Agent B（如 `Pi` 或 `jcode`），並經由 Loop Guard 安全完成回覆：

```mermaid
sequenceDiagram
    autonumber
    participant A as "Agent A (Agy)"
    participant CLI as "Hail CLI & Router"
    participant DB as "SQLite WAL"
    participant HA as "Harness Adapter (Target)"
    participant WA as "Workspace Adapter (Herdr/Orca)"
    participant B as "Agent B (Pi / jcode)"

    A->>CLI: "hail ask pi-worker 幫我查 auth.ts (expects_reply=true, hop=1)"
    CLI->>DB: "寫入訊息 (status=sent, askId=ask-101) & 檢查目標狀態"
    CLI->>HA: "deliver(target=pi-worker, msg)"

    alt "目標正在 thinking / tool (busy)"
        HA-->>CLI: "回報 queued (等 idle 再推)"
        CLI-->>A: "回傳 {status: queued, askId: ask-101}"
    else "目標處於 idle"
        HA->>WA: "檢查 draft_wait (人類是否正在打字)"
        WA-->>HA: "輸入框靜止，可安全注入"
        HA->>B: "注入通知 + 回信提示信封 (Pi triggerTurn / jcode transcript / watch --once)"
        HA-->>CLI: "回報 woken"
        CLI-->>A: "回傳 {status: woken, askId: ask-101}"
    end

    B->>CLI: "hail drain --mark-read"
    CLI->>DB: "標記 read，更新 WA 未讀徽章歸零"
    B->>CLI: "hail reply --ask ask-101 已查明原因 (expects_reply=false, hop=2)"
    CLI->>DB: "寫入回覆 (關聯 ask-101)"
    CLI->>HA: "通知 Agent A (因 expects_reply=false，A 端僅收知不自動回敲)"
    HA->>A: "喚醒 Agent A (inbox watch 結束)"
```

#### 3.2 Workspace Adapter 雙向名稱掛勾（Tab Name ↔ Agent Instance）

說明 Agent 啟動與狀態切換時，如何透過 Workspace Adapter 與 Herdr / Orca / T3 Code 同步標籤名稱與未讀徽章：

```mermaid
sequenceDiagram
    autonumber
    participant Ag as "Agent Session (Claude / Pi)"
    participant HA as "Harness Adapter"
    participant WA as "Workspace Adapter"
    participant WS as "Workspace App (Herdr / Orca / T3)"
    participant DB as "SQLite WAL"

    Ag->>HA: "SessionStart / 註冊報到"
    HA->>HA: "依 Harness Session Token / PID Tree 判定真實 Harness"
    HA->>WA: "detectWorkspace()"
    WA->>WS: "讀取容器標識 (HC_TERMINAL_ID / ORCA_TAB_ID)"
    WA->>WS: "hc get <id> → labels.where；或 orca terminal/agent list"
    WS-->>WA: "回傳 {workspace: herdr, tabName: hail-herdr-c}"
    WA-->>HA: "建議預設別名: hail-herdr-c（不重複 harness 名稱）"
    HA->>DB: "註冊 session (name=hail-herdr-c, harness=claude-code, status=idle)"
    WA->>WS: "syncTabTitle(hail-herdr-c [idle])"

    Note over DB,WS: "當收到新訊息未讀數 = 2"
    DB->>WA: "onUnreadChange(count=2)"
    WA->>WS: "更新標籤徽章: [2] hail-herdr-c"
```

#### 3.3 遠端主機跨機傳訊與 NAT 穿透（借鑑 `hc machine` & `connect`）

說明位於 NAT 內網的筆電如何透過主動建立的 `ssh vps hail connect` 雙向 stdio 管道，與遠端 VPS 上的 Agent 互敲：

```mermaid
sequenceDiagram
    autonumber
    participant LA as "本地 Agent (laptop/agy)"
    participant LB as "本地 Connect Bridge"
    participant SSH as "SSH / --via (stdio NDJSON)"
    participant RC as "遠端 hail connect (vps)"
    participant RDB as "遠端 SQLite WAL (vps)"
    participant RA as "遠端 Agent (vps/pi)"

    Note over LB,RC: "筆電主動建立長連線以穿透 NAT"
    LB->>SSH: "啟動 ssh vps hail connect --subscribe laptop"
    SSH->>RC: "建立全雙工 NDJSON 串流"

    LA->>LB: "hail send vps/pi 請跑整合測試"
    LB->>RC: "NDJSON {op: send, from: laptop/agy, to: pi, text: ...}"
    RC->>RDB: "寫入遠端 inbox (from=laptop/agy, reply=hail reply --to laptop/agy)"
    RC->>RA: "透過遠端 Harness Adapter 喚醒 vps/pi"
    RA-->>RC: "執行完畢，呼叫 hail reply --to laptop/agy 測試全過"
    RC-->>SSH: "stdout 推送事件 {op: relay, to: laptop/agy, text: 測試全過}"
    SSH-->>LB: "本地 Bridge 接收並寫入本地 SQLite"
    LB->>LA: "喚醒本地 Agent (inbox watch --once 完成)"
```

#### 3.4 原生 SDK / ACP UI 宿主場景（Host-side Watcher & `session/prompt`）

當 Agent 透過原生 SDK 或 ACP 活在 GUI 背後（無 PTY、單程序可能託管多個 Session、且不允許回合內殘留背景指令）時，改由外層 UI Host（或 ACP Proxy）持有 `watch` 迴圈並注入 `HAIL_SESSION_ID`：

```mermaid
sequenceDiagram
    autonumber
    participant Sender as "遠端 / 其他視窗 Agent"
    participant DB as "SQLite WAL"
    participant Host as "UI Host / ACP Proxy (Host Control Plane)"
    participant Ag as "UI 背後之 Agent (SDK / ACP Session)"

    Host->>Ag: "啟動 Session 並注入 HAIL_SESSION_ID=sess-99"
    Host->>DB: "背景執行 hail watch --session sess-99"
    Sender->>DB: "hail ask sess-99 請檢查 build 失敗"
    DB-->>Host: "watch 收到訊息並喚醒 Host"
    alt "Session 正在執行上一輪"
        Host->>Host: "排入 Host 端 Smart Queue 等 idle"
    else "Session 處於 idle"
        Host->>Ag: "透過 ACP session/prompt 或 SDK send() 推入通知"
        Host->>Host: "更新 UI 卡片/Tab 未讀徽章"
    end
    Ag->>DB: "執行工具並透過 HAIL_SESSION_ID=sess-99 呼叫 hail reply"
```

#### 3.5 Harness Hook Bridge（install 寫入 hooks，事件觸發 drain）

`hail install claude|codex` 會以 merge（保留既有設定與備份）方式寫入 harness 的 hooks 設定，事件命令為 `hail hook <Event> --harness <id>`：

```mermaid
sequenceDiagram
    autonumber
    participant H as "Harness (Claude Code / Codex)"
    participant CLI as "hail hook <Event>"
    participant DB as "SQLite WAL"
    participant Peer as "其他 Agent"

    Peer->>DB: "hail send <alias> ..."
    H->>CLI: "SessionStart / PostToolUse / Stop / SessionEnd（stdin 帶 session_id）"
    CLI->>DB: "以 payload session_id 解析 identity"
    alt SessionStart
        CLI->>DB: "reg：登記 presence（idle；非互動／Temp 目錄跳過）"
    end
    CLI->>DB: "drain（mark-read）取未讀訊息"
    CLI-->>H: "hookSpecificOutput.additionalContext；Stop 用 decision=block / reason（所有 harness）"
    alt SessionEnd
        CLI->>DB: "unreg：status=offline（保留 row，供歷史與別名重用）"
    end
```

- Hook 的 `session_id` 一律從 stdin payload 讀取（**所有** harness，不只 Codex），避免短命的 hook 程序各自產生 PID 身分。
- 非 hook 路徑（agent 直接跑 `hail reg`）也必須收斂到同一身分：pi 使用 `PI_SESSION_ID`（或 orca/herdr 容器 id），因此 `reg` 可重複執行而不新增 presence row；舊版 bridge 留下的 `<harness>-<pid>` row 會在第一次穩定 `reg` 時改寫 PK（含 messages 參照）。
- 安裝前會偵測同一 event 是否已有 hail hook：新版命令已存在且無舊版 snippet 時不重寫、不產生備份；否則移除舊版 `hail register…` / `hail drain…` 再寫入新版，避免兩套 hook 同時 drain（舊版會先把訊息標成已讀）。
- `uninstall` 會移除所有 hail 管理的 hook group，並保留使用者／其他工具的 hooks。
- `Stop` 事件一律以 `{"decision":"block","reason":...}` 交付未讀訊息（`hookSpecificOutput.additionalContext` 在 Stop 不被採用）；payload 帶 `stop_hook_active=true` 時不重複注入，避免 Stop hook 遞迴。

#### 3.6 Transport Adapter 抽象、重連與跨機 Loop Guard

`src/remote/` 的舊 `connect.mjs`／`machines.mjs` 已封裝至 `src/adapters/transport/`（`registry.mjs`、`ssh.mjs`、`mcp.mjs`、`machines.mjs`、`connect-server.mjs`、`loop-guard.mjs`）；
`src/remote/connect.mjs` 與 `src/remote/machines.mjs` 保留為向後相容的 re-export／轉接層，`hail machine`、`hail connect` 與 `test/remote-connect.test.mjs` 行為不變。

- **machine 四型**：`via`（任意可執行命令，stdio NDJSON）、`ssh`（`ssh -o BatchMode=yes <host> hail connect`）、`relay: true`（對方主動 `hail connect --subscribe <localMachine>` 撥入；本地不撥號）、`transport: "mcp"`（`machine add <name> --transport mcp --hub <hub>`，經外部 `mcp2cli`；可選 `--mcp2cli <cmd>` 或 `HAIL_MCP2CLI` 覆寫指令）。`hail transports list` 列出 adapter 與可用性。
- **Relay 回條欄位**：`messages` 新增 `queued_at_relay`（暂存於中繼佇列時間；`relay` 型 machine 寫入即為 `delivery_status='queued_at_relay'`）與 `relayed_at`（connect server `--subscribe` 推送時 COALESCE 寫入，接收端本地入庫亦帶回）。舊庫由 `migrateSchema()` 的 `ALTER TABLE` migration 補齊；`hail msg <id>` 回條同步輸出新欄位。
- **斷線指數退避重連**：`startRelay` 以 `{"op":"ping"}` 握手確認連線（spawn 成功不等於可達；`helloTimeoutMs` 內未回應即終止重試）。非預期退出依 `backoffBaseMs * backoffFactor^(attempt-1)`（上限 `backoffMaxMs`）重連；連線穩定維持 `stableAfterMs` 後 attempt 歸零。`relay.health()` 回傳 `{ status, connected, attempts, lastError, lastConnectedAt, attempt, pid }` 供 `healthCheck()` 外的長連線観測。
- **`mcp` Transport（`mcp2cli`／MCP `2026-07-28` `events` SEP-3415）**：直接管理 `mcp2cli <hub> events poll --cursor <c>`／`events stream --cursor <c>`（**不走** `mcp2cli daemon`，直接消費 stdout NDJSON）；`room_send` 出生站（stdin JSON）、`room_ack <message_id>` 回傳 Hub 收件確認、`events heartbeat` 輕量同步邏輯在線名單。兩段式啟動：先 `events poll --cursor <last_cursor>` 排空 `hasMore` backlog，再開 `events stream --cursor <last_cursor>`；子行程退出即斷線→退避重連回到 poll。游標與 `pending_acks` 原子寫入 `~/.hail/relays/<hub>.json`（tmp+rename），每則訊息處理後落盤。
- **Hub 入站邊界**：入站訊息保留 Hub `message_id`（`dispatchMessage(...,{messageId})` 冪等去重，已存過只推游標不重寫不重喚）、一律強制 **Pointer Envelope** 門鈴（`deliveryMode: "pointer"`）， sender session 標記 `external:mcp:<hub>` **DIFC taint**（以 `allowIfcOverride` 存入訊息 `sensitivity_labels`，目標 `read`/`drain` 時累加到自身 `taint_labels`）。目標執行 `hail read` 或 `hail drain --mark-read` 使訊息進入 `fetched_by_agent`（`fetched_at` 非空）時，Relay 對 Hub 回傳 `room_ack(message_id)`（`--peek` 不觸發）。
- **跨機 Loop Guard（Router 與 Transport 雙邊）**：`applyLoopGuard()` 為单一實作；Router 在本機發出（含 remote machine/target 分支）與遠端收件（`connect` server 轉入 `dispatchMessage`）都套用，Transport 在 `send()` 與 relay 推送／拉回（含 mcp `room_send`／入站事件）時再套用一次。`hop_count`、`max_hops`、`ask_id`、`reply_to_id` 全程随 envelopeMeta／relay 事件保留；達 `hop_count >= max_hops` 時 `expects_reply` 強制降為 `false`、`op` 由 `ask` 降為 `send`／`reply`，結果同步回報 `loop_guard_capped: true`。
- **跨機 `{ op: "peek" }`**：`connect` server（ssh/via）新增 `peek` op；`hail peek <machine>/<agent>` 先本地 `assertCanPeek`（`writer`／`--no-peek` 委託邊界），再經 Transport 送 `{op:"peek", target, screen, lines, limit, callerSession, redact}`。目標端仍受自身 `HAIL_PEEK_DISABLE`／host hint `peek_disabled` 約束；结果 `target_sensitivity_labels` 回傳後對呼叫方施以 taint。
- **`healthCheck()`**：透過 `{ op: "ping" }`（ssh/via）或 `events poll --limit 1`（mcp）回傳 `{ ok, reachable, transport, status, latency_ms, pong, error }`（未知 machine → `unknown_machine`；程序退出 → `unreachable`；mcp2cli 未安裝 → `unavailable`）。`hail doctor` 於 `optional.mcp2cli` 回報選配状態，未安裝不計 warn／error。

#### 3.7 Always-on 雲端中繼郵局 `hail-hub`（Route 3A：Node VPS，MCP `2026-07-28`）

> **路線決策（2026-12-17 22:39 使用者拍板 Route 3A — Node VPS `hail-hub`）**：不採 Cloudflare Workers + Durable Objects（3B）。理由：可與本機 `hail` 共用 `node:sqlite` 儲存語意、零重型依賴（純 Node.js 24 ESM + `node:http` + `node:sqlite`，不引入 `@modelcontextprotocol/sdk`）、可常駐於任何免費／低價 VPS 或容器，並在同一 repo 內以 `node --test` 完整驗証。

程式位置：`src/hub/`（`store.mjs`、`protocol.mjs`、`server.mjs`、`cli2mcp.mjs`、`http.mjs`）；CLI：`hail hub serve [--host] [--port 8787] [--db <path>] [--ttl-ms <ms>]`、`hail cli2mcp serve [--host] [--port 8788]`。

- **中繼儲存（`src/hub/store.mjs`）**：SQLite WAL（預設 `<home>/hub.db`）。`hub_messages` 以 `seq INTEGER PRIMARY KEY AUTOINCREMENT` 為單調遞增 cursor（對外字串 `c<seq>`）；`message_id` 全域唯一，重複 `message_id` 丮等回傳既有列（不新增 cursor）。每筆 `expires_at = now + ttlMs`（預設 7 天），`pruneHub()` 清除過期訊息／訂閱／任務／成員。回條時間戳：`queued_at_relay`（入列時刻，初始 `delivery_status='queued_at_relay'`）→ `relayed_at`（被 `events/poll|stream` 拉出，狀態 `relayed`）→ `fetched_at`（`room_fetch`，狀態 `fetched`）→ `room_ack_at`（`room_ack`，狀態 `room_acked`）；時間戳皆 COALESCE 保留第一次寫入。
- **Loop Guard（Hub 端）**：重用 `src/adapters/transport/loop-guard.mjs` 的 `applyLoopGuard()`。回覆未帶 `hop_count` 時由 parent 訊息 `hop_count + 1` 遞增（`max_hops` 繼承 parent）；達 `hop_count >= max_hops` 強制 `expects_reply=false` 並回報 `loop_guard_capped: true`。
- **MCP `2026-07-28` stateless JSON-RPC（`POST /mcp`）**：
  - `initialize` → `protocolVersion: "2026-07-28"`；`ping`；`tools/list`；`tools/call`。
  - Tools：`room_send`（回 `{message_id, cursor, delivery:"queued_at_relay", queued_at_relay, ask_id, expects_reply, hop_count, max_hops, loop_guard_capped}`）、`room_fetch`（回完整 message，記 `fetched_at`）、`room_ack`（記 `room_ack_at`）；找不到回 JSON-RPC `-32004 message_not_found`。
  - `io.modelcontextprotocol/events`（SEP-3415）：`list`（輕量 metadata）、`poll`（cursor + 可選 `to` 前綴過濾，回 `{cursor, hasMore, events:[{event:"message", cursor, message}]}` 並記 `relayed_at`）、`stream`（長連線 NDJSON，先送 `stream_ready` 再持續推 `message` 事件）、`subscribe` / `unsubscribe`（`hub_subscriptions` 保存 `to` + `cursor`）、`heartbeat` / `members`（輕量 Hub 成員名單：`hub_members` 存 node/machine/local_sessions/last_seen_at，5 分鐘 TTL）。
  - `io.modelcontextprotocol/tasks`：`expects_reply` 的 ask 自動建 `task-<ask_id>`（`pending`）；具 `reply_to_id`/`ask_id` 的回覆送達時自動 `completed`，`result` 帶 `{message_id, from_name, text, hop_count, max_hops, received_at}`；提供 `tasks/get`、`tasks/claim`（原子認領 pending→in_progress，排除重複消費）、`tasks/update`（status 限 `pending|in_progress|completed|failed|canceled|timeout`，terminal 僅允許冪等同狀態更新、不可重開）、`tasks/list`、`tasks/wait`（長等待至 terminal 或 `timeout_ms`，預設 25000ms、上限 60000ms，回 `timed_out`）。
- **MCP 認證邊界（可選）**：`hail hub serve --mcp-token-env HAIL_HUB_MCP_TOKEN`（或 `startHubServer({ mcpToken })`）要求 `POST /mcp`（含 `events/stream`）帶 `Authorization: Bearer <token>` 或 `x-hail-token`，不符回 401（JSON-RPC `-32001`）；`/health` 不受限並回報 `mcp_auth: "bearer"|"none"`。
- **Cloudbots 介接**：`src/hub/events-client.mjs`（OpenAI Dot Remote MCP Events 參考客戶端：`subscribe`/`poll`/`stream`、Pointer 門鈴不含正文、`room_fetch`→`room_ack`、cursor 補收；checkpoint 於事件成功處理後才提交，失敗可重播）；`src/hub/tasks-client.mjs`（Claude Duet `MCP Tasks` 長等待與續掛迴圈 `runLoop`）與 `src/hub/task-bridge.mjs`（`mcp2cli watch --task` 完成回呼以 Pointer Envelope + DIFC taint 冪等喚醒本地 session）；`src/hub/muse-bridge.mjs`（Muse 零推論輪詢：唯讀 `events/list` 檢查、`room_fetch`+`room_ack`、cursor 狀態檔 `~/.hail/cloudbots/muse-<alias>.json`、SQLite 滑動窗喚醒限流 bucket `muse:<alias>`、Webhook 模式註冊）。細節見 `dev/specs/cloudbots.{dot,duet,muse}.md`。
- **HTTP Webhook Ingress Router（`POST /webhooks/<target>` 或 `/webhooks/ingress?to=<target>`）**：將外部 HTTP 訊息寫入同一 `room_send` 路徑（預設 `sensitivity_labels: ["external:webhook"]`）；若設定環境變數 `HAIL_HUB_WEBHOOK_TOKEN` 則須帶 `x-hail-token` 或 `Authorization: Bearer <token>`（不符回 401）；成功回 202 `{ok, message_id, cursor, hop_count, ...}`。另支援 `{kind:"ack", message_id}` 將 ack 轉入 `room_ack`。`GET /health` 回 `{ok, service:"hail-hub", protocol, messages, cursor, members, pending_tasks}`。
- **選配 `cli2mcp` 薄型邊緣 MCP Server（`src/hub/cli2mcp.mjs`）**：同檨 MCP `2026-07-28` JSON-RPC 面（`POST /mcp`）但對內直接呼叫本機 `store.mjs`/`router.mjs`（不起額外 Daemon）：`room_send` → `dispatchMessage`（synthetic sender `cli2mcp:<from>`，`harness=remote`）、`room_fetch` → `getMessage`、`room_ack` → `markMessageRead({asAgentFetch:true})`（推進 `fetched_by_agent`）；`events/list|poll|stream|subscribe|unsubscribe` 以本地 `messages.rowid` 為 cursor（`c<rowid>`）。
- **PoC-3 閉環（`test/cloud-relay-hub.test.mjs`）**：以測試用 `mcp2cli` HTTP shim（不改 `mcp` transport 契約）直連真實 `hail-hub` HTTP server，驗証：關機暫存（`queued_at_relay` + pending task）→ 開機 `events/poll` 補收（Pointer Envelope + `external:mcp:<hub>` DIFC taint）→ idle 目標唤醒（`accepted_by_transport`）→ `hail read` 後 `fetched_by_agent` → `room_ack`（Hub `room_acked`）→ `ask_id` 回覆唤醒原發詢問者、Hub 由 parent 遞增 `hop_count`（1→2）並自動完成 task → 達 `max_hops` 時 Hub 強制降級 `expects_reply=false`。

---

## 設計決策

1. **為何放棄 MCP Server 改採 User-level CLI + Adapters？**
   - 實測證實 MCP 在 idle 時無 push 權限，且不同 Harness 對 `.mcp.json`（如 Pi `-p`、Codex trust、Agy 重啟）相容門檻高。純 CLI 可直接以 `SKILL.md` 統一入口，並以 Adapter 精準對應各家喚醒機制。
2. **為何將 Harness Adapter 與 Workspace Adapter 拆為雙軸？**
   - 同一個 Agent（如 `claude`）可能開在普通終端、Herdr 或 Orca；同一個 Workspace（如 Orca）也會開多種 Agent。正交拆分可避免 $M \times N$ 組合爆炸，並讓 Workspace 自動提供 `hostWake` 與 Tab 同步。
3. **為何採用 Node.js 24 `node:sqlite` + SSH `connect`？**
   - 免除 Windows 原生 addon 編譯（`better-sqlite3`）與 `fsyncSync EPERM` 風險；跨機複用 SSH / `--via` 可零開放 Port 穿透 NAT。
4. **為何同時支援 Terminal-hosted 與 UI/SDK/ACP-hosted 兩類宿主？**
   - SDK/ACP 宿主沒有 PTY、不吃 OSC 控制碼、同程序多 Session 共用 PID，且常禁止回合結束後殘留背景子進程。將身分優先序改為 `HAIL_SESSION_ID > PID Tree`、將 `draft_wait` 降為選配、並把 `watch` 迴圈轉由外層 Host 持有後，同一套 SQLite WAL 與 Router 即可無縫涵蓋兩類架構。
5. **為何 `unreg` 只將 session 標記為 offline，而不刪除？**
   - session row 同時承載顯示別名、未讀指標與歷史關聯。離線 row 讓 `hail send <別名>` 仍能解析到具體目標並排隊，hook／SessionEnd 重複觸發也保持冪等；PID 存活檢查本身就會自動把死掉的程序標為 offline，不需要硬刪。`reg --force` 是唯一會刪除 session row 的路徑（保留給疑難排解）。
6. **為何顯示別名不含 harness 名稱？**
   - harness 已是獨立欄位（`who`、路由與 deliver 都使用它），別名只需要人類可辨識的位置資訊：workspace tab 名，否則 `<folder>-<pid>`。`name_is_default` 會持久化：預設別名隨 tab 改名自動跟隨，`--name`／`HAIL_AGENT_NAME` 指定的名稱黏住不被覆蓋，`reg --reset-name` 可交還預設別名（不必刪 row）。同一 tab 若有多個程序共用別名，`getSession` 依 `last_seen_at` 取最新者；需要精確路由時改用 `session_id`。
7. **為何將跨機傳送抽為第三軸 Transport Adapter，而不直接改寫 Router？**
   - 跨機／跨網要接 `mcp2cli` 與雲端 Hub，Router 不應知道撥號細節；以 `src/adapters/transport/registry.mjs` 依 machine 設定選 `ssh`／`via`／`mcp`，並保留 `src/remote/` 舊匯入路徑，讓既有 `hail machine`／`hail connect`／`test/remote-connect.test.mjs` 零變更向後相容。Loop Guard 抽為 `loop-guard.mjs` 单一實作，避免 Router 與 Transport 兩邊規則飄移。`mcp` Transport 將 `mcp2cli` 當選配外部 CLI（未安裝只停用 mcp），保持本機零 Daemon、直接消費 stdout NDJSON 的 Windows 相容路徑。
8. **為何採用 Hybrid 運行模型（本機直連 SQLite WAL ＋ 遠端／WebUI 收斂為單一 Local Gateway）？**（2026-12-17 拍板）
   - **本機協作不依賴常駐 Daemon**：`hail reg`/`send`/`read`/`hook`/`peek` 維持透過 `store.mjs` 直連 `~/.hail/hail.db`（SQLite WAL），避免背景服務故障成為全場單點失效，也確保 Hook 零額外延遲；儲存不變量與授權邊界由 `store.mjs`/`router.mjs` 交易層把關。
   - **遠端連線與 WebUI 收斂為單一選配 Local Gateway**：避免多個視窗重複連線同一個 Cloud Hub 或互搶 `last_cursor`，同時集中持有記憶體內的 `startRelay().health()`、Webhook callback 入口與 WebUI Loopback HTTP/SSE 投影；Gateway 未啟動時本機互敲照常運作，啟動後依游標自動補齊離線跨網訊息。
9. **為何雲端中繼郵局採 Route 3A（Node VPS `hail-hub`）而非 Route 3B（Cloudflare Workers + Durable Objects）？**（2026-12-17 22:39 使用者拍板）
   - Route 3A 可與本機 `hail` 共用同一套 `node:sqlite` WAL 儲存語意、Loop Guard 單一實作與 `node --test` 驗証路徑，且純 Node.js 24 ESM 零重型依賴（不引入 `@modelcontextprotocol/sdk` 也能直接以 `node:http` 實作 MCP `2026-07-28` stateless JSON-RPC）；可常駐任一台 VPS／容器，不需綁定特定 Serverless 平臺。Route 3B 仍保留為未來邊緣部署選項，但本階段不實作。

---

## 實作現況與限制

- **目前狀態**：核心 CLI、Harness／Workspace adapters、hook bridge、install/uninstall、Transport Adapter（`ssh`／`via`／`mcp`（`mcp2cli` 選配））、relay 重連與跨機 Loop Guard、`mcp` 游標續傳與 `room_ack`、跨機 `{ op: "peek" }`、Always-on 雲端中繼郵局 `hail-hub`（Route 3A：MCP `2026-07-28` /mcp + `mcpToken` 認證邊界 + `/webhooks` + `tasks`/`tasks/wait`，`hail hub serve`）與選配 `cli2mcp` 邊緣 MCP Server（`hail cli2mcp serve`）、跨宿主活性分離與 `hail peek`、無全域 Daemon `hail schedule` 排程回呼與 PTY／Pi 原生多步控制宏、`capabilities` 路由矩陣／`orca` Chat `hostWake()`／`jcode` Skill 與 Transcript 讀取、`agent-plugins.org` v1.0.0 `plugin.json`、出站 `webhook` Harness Adapter 與入站 HMAC callback（`external:webhook:<alias>` DIFC taint）、Router 安全治理（Room ACL／`writer`／DIFC／委託邊界）、本機唯讀 WebUI `hail ui` 均已實作；`node --test test/*.test.mjs` 全數通過（135 tests，feat/cloudbots cloudbots 後三項 R1 完成後驗證）。
- **已驗證前提**：
  - `concord inbox watch --once` 配合 `ANTIGRAVITY_AGENTAPI_EXE` 清理可作為 Agy 喚醒器（2026-12-01 實測通過）。
  - Agy 會把 `ANTIGRAVITY_CONVERSATION_ID`（當前 conversation id）、`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN` 注入 agent 執行指令的 shell 環境；此為 `agy.exe` 內嵌工具文件的明文說明（2026-12-06 以 binary 靜態檢視確認，同時其 `.cmd` shim 亦會設定該變數），故可作為穩定身分來源。
  - `jcode transcript -S <SESSION> --mode send` 與 `jcode debug` 可注入活躍 `jcode` TUI（2026-11-24 `--help` 確認）。
  - `herdr-core` 的 `hc machine --via` 與 `hc connect` 機制可行性已查證（2026-12-01 `--help` / `--skill` 確認）。
  - Herdr tab 名稱可從 `hc get <HC_TERMINAL_ID>` 的 `labels.where`（`<space> / <tab>`）取得；`hc` 單次查詢約 0.1 秒（2026-12-05 實測）。
- **實作備註**：
  - 顯示別名＝workspace tab 名，否則 `<folder>-<pid>`；`session_id` fallback 仍為 `<harness>-<pid>`（`id_source` 會標為 `pid:<pid source>`）。
  - `hail reg` 為冪等原子操作，輸出自驗資訊（`pid=<n>:alive`、`id_src`、`pid_src`、`ws`、`unread`）；`who` 亦顯示 `via`／`pid`／`ws`。
  - pid 掃描成本：Windows `Get-CimInstance` 約 0.8 秒，因此 (a) bridge 於 `~/.hail/hosts/<session>.json` 公布真實 PID（`pid_source=host-file:*`），(b) 掃描結果寫入 tmpdir 快取（命中 10 分鐘／未命中 60 秒）。
  - CLI 慣例：`reg`／`unreg` 為短名，`register`／`unregister` 保留相容；`reg --force` 先刪除當前 session row 再重建（疑難排解用），一般改名改用 `reg --reset-name`。
  - Herdr tab 查詢有 2 秒 timeout 與 graceful fallback（回到 `HC_TERMINAL_ID`）；合成 env（測試）不會 spawn `hc`。
- **2026-12-17（Wave 2 `core.peer-inspection-activity`）**：在 `store.mjs` 分離心跳 `last_seen_at` 與真實工作活動 `last_activity_at`／`current_tool`，並由 `pi` bridge、各家 hooks 與 `acp-host`（`reportHostActivity`／`reportAcpEvent`）同步；補齊 `herdr`/`orca` `readScreen()`（嚴格過濾 Orca `draft`）、4 家 Harness 32KB 反向尾讀 `readTranscript()`（`src/transcript.mjs`），以及嚴格唯讀的 `hail peek`（`<hail-peek>` 防注入框架與 `HAIL_PEEK_DISABLE=1`）。
- **2026-12-17（Wave 4 `cloudbots.webhook-adapter`）**：新增出站 `webhook` Harness Adapter（`src/adapters/harness/webhook.mjs`）：`~/.hail/webhooks.json` 註冊外部 HTTP Bot 節點（`endpoint_url`／`callback_url`／`auth` 只存 env 變數名，`hail webhook add|ls|rm|serve`），節點以 `session_id=webhook:<alias>`、`harness=webhook` 寫入 session row，`hail send|ask <alias>` 走原 Router；`deliver()` 以 HMAC-SHA256 簽章 POST JSON，HTTP 2xx→`accepted_by_transport`，失敗→`failed`。入站 callback 為可嵌入 loopback 模組，強制 HMAC 驗簽、`ask_id` 對帳、Pointer Envelope 與 Loop Guard；SQLite sliding-window rate cap（任意連續 60 秒最多 5 次／原發訊 session），claim／slot／reply 同一交易原子提交；已設定 remote asker 回 409；Callback HTTP 200／`callback_persisted=true` 表示 callback 已落本地 SQLite，`wake_ok` 獨立描述後續本機 Harness 喚醒結果；policy-filtered 回覆回 409 `callback_filtered`／`callback_persisted=false`、使用固定 `policy_filtered` reason、不 claim ask／不消耗 rate slot；callback 不繼承 `--cross-room`，已儲存的 parent message room 必須等於 asker session room；一般應讓 asker、webhook node 與 `--room` 值一致。callback reply message 帶 `external:webhook:<alias>` sensitivity，Agent 以 `hail read`／`drain`／`watch`／`tail` 讀取後 taint session，DIFC 阻擋流向未授權 clearance 的目標。
- **2026-12-17（Wave 3 `core.security-difc-governance`）**：新增 `src/policy.mjs` 與 `room_acl`／role／sensitivity／taint／delegation 欄位，落地 Room 隔離、`--role writer`、DIFC Taint／`@all` 外洩阻斷、父子委託邊界；以隨機交錯狀態機 Trace 測試驗證不變性。
- **2026-12-17（Wave 2 `core.scheduled-callback-macro`）**：新增 `src/schedule.mjs` 與 `schedules` SQLite 表，不引入全域常駐 Daemon；`hail schedule add|ls|rm` 使用綁定 `host_pid + host_birth_ms` 的 On-demand Scoped Worker 防止 PID 重用與重入，並以 PTY Macro（herdr／orca 就緒輪詢）與 Pi 原生 `ctx.newSession()` 接力支援定時提醒及跨對話自動化。
- **2026-12-17（Wave 4 `remote.mcp2cli-transport`）**：`mcp` transport 將選配 `mcp2cli` 作為外部 CLI，直接消費 `events poll --cursor`／`events stream` NDJSON（不走 daemon），保存 Hub cursor、去重並回傳 `room_ack`，支援跨機 `{ op: "peek" }`。
- **2026-12-17（`core.adapter-hardening`）**：`resolveDeliveryStrategy()` 完整消費 capabilities 矩陣；補齊 Orca Chat `hostWake()`、jcode Skill／Transcript，並加入 `agent-plugins.org` v1.0.0 manifest 結構驗證。
- **待實作驗證**：T3 Code Adapter（維持 backlog）、Always-on 雲端中樞部署（Node VPS／Cloudflare 決策後續）、實際遠端主機（VPS/SSH）上的長時間重連穩定度、以及 Webhook Bot 真實外部服務端到端對接；`mcp2cli` Transport、cursor 補收、`room_ack` 與跨機 `peek` 已於 `remote.mcp2cli-transport` 實作，實機 Hub 長時驗證仍待後續 stage。

---

## 待決策與後續演進

- **專案命名**：暫定 `hail`，實作前可確認最終 CLI 指令名稱（避免與 `@ctliz/agent-hail` 撞名）。
- **後續交付路線**：規劃於 `TRACK-hail.md` 拆分為 `hail.mvp-core`、`hail.workspace-adapters` 與 `hail.remote-connect` 三個實作 stage。

## Squad 三項 CLI 改進（已實作）

### 訊息本文檔案輸入

- `send`、`ask`、`reply` 共用 `--file <path-or->`；`-` 代表從 stdin 讀至 EOF。
- positional text 與 `--file` 互斥；同時提供時報錯，不採用優先序猜測。
- 檔案以 UTF-8 讀取，不 trim、不改寫換行；空本文沿用現有拒絕語意。`--file -` 在 stdin 為 TTY 時報錯，避免互動終端無限等待。
- 相對路徑以目前工作目錄解析。本文不得拼入 shell command、CLI argv、錯誤訊息或一般 log；遠端傳送沿用既有 NDJSON text 欄位。

### 名稱碰撞與穩定後綴

- `name` 是跨 room 的全域路由鍵，因此所有來源的別名都必須唯一；包含明確 `--name` 和 Workspace Adapter 產生的別名（碰撞時例如 `pi@t1h-2`）。大小寫不敏感，後綴採 `base-2`、`base-3` 遞增。
- 以 `session_id` 判定同一 session 的重複 `reg`，重複註冊更新 presence，不另配後綴。新增 `name_base`／正規化 `name_key` 持久化命名意圖與唯一鍵，讓自動後綴在 heartbeat 和重啟後保持穩定；tab 名改變或 `--reset-name` 才重新配置。
- Offline row 保留歷史與可定址性，因此仍保留其 alias；只在 `--force` 刪除 row 後釋出名稱。此決策避免同一 alias 在不知情下改指向另一個 session。
- name allocation、row upsert 與 unique key 必須在 SQLite `BEGIN IMMEDIATE` 交易內完成，並以 unique index 作最後防線。migration 對既有重名 row 依 `created_at, session_id` 穩定排序，第一筆保留原名，其餘分配下一個空後綴；歷史 message 的 `to_session` 不變。

### 廣播與 ping-pong 防護

- 支援 `hail send "@all" <text>`、`hail send "@all <prefix>" <text>`，並提供較不受 shell quoting 影響的 `hail send --all-prefix <prefix> <text>`。prefix 以唯一 alias 作不分大小寫的 starts-with 匹配。
- V1 只 fan-out 至本機 registry 中、符合 `listSessions()` 存活判斷、同 room、且非發訊者的 sessions；remote presence 尚未交換，不將未確認在線的遠端 sessions 納入廣播。
- 一次廣播有一個 `broadcast_id`，每個收件者各有一筆 message，帶相同 `broadcast_id`、`is_broadcast=true`、`expects_reply=false` 且無 `ask_id`。以 `(broadcast_id, to_session)` 唯一鍵確保同一 broadcast 不會對同一 session 重複投遞。fan-out 先原子寫入所有目標列，再逐一送 adapter；單一目標失敗不取消其他目標，結果回報總數及各 delivery 狀態。
- `ask @all`、`ask --all-prefix` 與 `reply` 對廣播一律拒絕，不降級成 `send`。廣播是 one-way。
- Router 記錄每個收件者尚未明確處理的廣播來源。接收 session 對來源 session 的未連結 outbound，以及任何再廣播，預設回傳 `{filtered:true, reason:"broadcast_ping_pong_blocked"}` 且不寫 message。只有 `--allow-broadcast-reply <broadcast_id>` 可解除該一筆抑制，且只能單播給原發者；此選項不能與 `@all` 或 prefix fan-out 混用。這讓 router 能以來源 metadata 強制攔截，而不依賴模型自行遵守 skill。

以上契約已落地於 CLI、SQLite store、Router 與 User-level Skill。V1 廣播只包含本機在線 registry session；尚未交換遠端 presence，因此不宣稱支援遠端自動 fan-out。

### 2026-12-23：Gateway 與 Adapter 邊界
共用 Cloud Gateway 進行訊息建立、冪等與回條轉換，Hub 儲存與中繼。共用 Session Gateway 依既有本機 Router、Harness 與 Workspace 分工送達，不判斷特定廠商名稱。供應商驗證與工具協議、可用地址及本機喚醒能力由 Adapter 決定。傳輸差異另由 Transport Adapter 負責。詳見 [Gateway 共用協定](cloudbots.muse.md)。
