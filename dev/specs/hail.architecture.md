---
status: draft
tags: [hail, cli, adapters, workspace, remote, architecture]
superseded_by: []
history:
  - "2026-12-01: 建立產品規格與系統架構草案（含架構圖與循序圖）"
  - "2026-12-02: 補充原生 SDK / ACP UI 宿主場景（Host Control Plane、Session Token、Host-side Watcher）"
---
# hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格

## 範圍與權威

本文件為 `hail` 領域之架構與介面契約權威，涵蓋：
1. User-level Agent Skill 與零 MCP 的純 CLI 核心設計。
2. 本地 SQLite WAL 狀態與信封路由規格（含 Loop Guard 與 Smart Queuing）。
3. 雙正交擴充軸：**Harness Adapter**（Agent 身分識別與喚醒）與 **Workspace Adapter**（Herdr / Orca / T3 Code 之 Tab 同步與終端補位喚醒）。
4. 跨主機傳訊機制（借鑑 `herdr-core` 的 `machine --via` 與 `connect` 雙向 stdio 管道）。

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
        RBridge["Remote Machine & Connect Bridge (machines.toml / stdio NDJSON)"]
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
| **CLI Core** | 提供 `register`、`who`、`send`、`ask`、`reply`、`drain`、`watch`、`tail`、`machine`、`connect`。 | 純 CLI、啟動快速、無 Telemetry、Windows 原生優先。 |
| **SQLite WAL Store** | 儲存 `sessions`、`messages`、`rooms`、`outbox_remote`。 | 使用 Node.js 24 內建 `node:sqlite`，避開原生編譯與 `fsyncSync EPERM`。 |
| **Router & Loop Guard** | 管理房間/標籤路由、Busy 排隊、`askId` 配對與 `hop_count` 斷路器。 | `expects_reply: false` 或達 `max_hops` 禁止自動回覆。 |
| **Harness Adapter Registry** | 可插拔之 Agent 適配層，宣告 `capabilities`（`watch`, `hook-drain`, `steer`, `idle-wake`）。 | 身分優先序：**`HAIL_SESSION_ID`（宿主注入） > PID Tree**，同時避免同程序多 SDK Session 撞車與祖先環境變數滲透。 |
| **Workspace Adapter Registry** | 可插拔之宿主控制面（Host Control Plane），同步 Tab/卡片名稱、未讀狀態與宿主層喚醒。 | Terminal 宿主支援 `PTY send` + `draft_wait`（選配）；SDK/ACP 宿主無 PTY，`draft_wait` 降為選配，改由外層 Host 驅動 `session/prompt` 或 SDK `send()`。 |
| **Remote Machine & Connect Bridge** | 管理 `~/.config/hail/machines.toml`，透過 `--via` / SSH 連接遠端 `hail connect`。 | 零開放 Port、無需遠端認證服務、可穿透 NAT 雙向通訊。 |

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
    HA->>HA: "依 PID Tree + Session Token 判定真實 Harness"
    HA->>WA: "detectWorkspace()"
    WA->>WS: "讀取容器標識 (HC_TERMINAL_ID / ORCA_TAB_ID / Title)"
    WS-->>WA: "回傳 {workspace: orca, tabName: auth-api}"
    WA-->>HA: "建議預設別名: claude@auth-api"
    HA->>DB: "註冊 session (name=claude@auth-api, status=idle)"
    WA->>WS: "syncTabTitle(claude@auth-api [idle])"

    Note over DB,WS: "當收到新訊息未讀數 = 2"
    DB->>WA: "onUnreadChange(count=2)"
    WA->>WS: "更新標籤徽章: [2] claude@auth-api"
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

---

## 實作現況與限制

- **目前狀態**：僅完成規格與架構設計（`draft`），尚未開始實作產品程式碼。
- **已驗證前提**：
  - `concord inbox watch --once` 配合 `ANTIGRAVITY_AGENTAPI_EXE` 清理可作為 Agy 喚醒器（2026-12-01 實測通過）。
  - `jcode transcript -S <SESSION> --mode send` 與 `jcode debug` 可注入活躍 `jcode` TUI（2026-11-24 `--help` 確認）。
  - `herdr-core` 的 `hc machine --via` 與 `hc connect` 機制可行性已查證（2026-12-01 `--help` / `--skill` 確認）。
- **待實作驗證**：Orca Terminal / T3 Code 的具體 Tab 命名 API 與跨機 `connect` 斷線重連細節，將於後續實作 stage 驗證後回填此節。

---

## 待決策與後續演進

- **專案命名**：暫定 `hail`，實作前可確認最終 CLI 指令名稱（避免與 `@ctliz/agent-hail` 撞名）。
- **後續交付路線**：規劃於 `TRACK-hail.md` 拆分為 `hail.mvp-core`、`hail.workspace-adapters` 與 `hail.remote-connect` 三個實作 stage。
