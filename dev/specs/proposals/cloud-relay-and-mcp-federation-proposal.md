---
status: proposal
tags: [hail, proposal, remote, mcp, mcp2cli, relay, webhook, architecture]
history:
  - "2026-12-15: 依據跨平台多 Agent 協作實戰案例與 mcp2cli (MCP 2026-07-28) 調研，建立雲端中繼與聯邦式傳輸演進提案"
  - "2026-12-16: 重構範圍：將純本機的「通知與原文邊界」、「Provenance 對帳」與「本機多階段送達回條」抽離至 Wave 1（message-envelope-and-receipt-proposal.md），本文件聚焦 Wave 4 跨網聯邦傳輸、雲端 Hub 與 Webhook Bot 整合"
  - "2026-12-17: 採納 Hybrid Local Gateway 邊界：本機協作維持無 Daemon 直連 SQLite WAL；對外 Transport 連線池（ssh/via/mcp2cli）、Webhook callback 與 WebUI 狀態投影收斂為單一選配 Local Gateway"
---
# 需求提案：Hail 跨網聯邦傳輸、雲端中繼郵局與 MCP Hub 整合路線（Wave 4）

> 本文件為架構演進與需求提案（Proposal），聚焦 **Wave 4（跨網聯邦傳輸、離線中繼暫存與雲端 Agent 互通）**。純本機的「通知與原文分離（Fetch-by-ID）」、「Provenance 對帳」與「本機多階段送達回條狀態機」已抽離為前置基線，詳見 **[message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)（Wave 1）**；現行已實作規格與支援狀態請以 [hail.architecture.md](../hail.architecture.md) 與 [adapters-status.md](../../adapters-status.md) 為準。

---

## 一、緣起與問題陳述

### 1.1 外部觸發案例
近期社群實戰案例（OpenAB Room 改跑於 Cloudflare Worker / Durable Objects + SQLite，並結合 Cairn 共享系統）展示了將 6 種異質 AI 串聯協作的實務模式：
* **雲端對話／工具型 Agent**：ChatGPT（Dot，透過 `MCP Events` 訂閱通知並依編號讀取原文）、Duet（透過 `MCP Tasks` 在雲端長等信件，收完再掛下一輪）、Grok Bot（透過 Webhook 主動喚醒）、Muse（外層程序每分鐘檢查一次，有事才喚醒模型）。
* **本機 Coding Agent**：Codex、Claude Code 跑在個人電腦上；關機時訊息先暫存於雲端，開機後再補收。

### 1.2 `hail` 現況與前置基線對照（跨網階段真實缺口）
`hail` 在**本機多視窗即時喚醒**（`pi` bridge `triggerTurn`、`antigravity` `agentapi` 直投、`claude-code` `asyncRewake`、`codex queue --thread`、`jcode transcript`、`herdr hc send --if idle`）已經成熟；通知與原文邊界及本機送達回條分層亦已獨立規劃於 [message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)（Wave 1）。一旦場景跨出「單台長期開機的電腦」，對照現有實作（[connect.mjs](../../../src/remote/connect.mjs)、[machines.mjs](../../../src/remote/machines.mjs)、[router.mjs](../../../src/router.mjs)、[store.mjs](../../../src/store.mjs)）仍有三個屬於 **Wave 4 跨網／雲端** 的結構性缺口：

| 面向 | 現況實作限制 | 影響 |
|---|---|---|
| **跨機離線暫存** | `dispatchMessage` 遇到已知遠端 `machine/target` 時走同步 `callRemoteConnect`（8s timeout）；`startRemoteRelay` 亦假設遠端常駐開機且尚缺斷線重連機制 | 雙端不同時在線或筆電關機休眠時，發訊直接回 `unreachable` 失敗 |
| **雲端 Agent 互通** | `src/adapters/harness/` 全為本機 CLI/TUI Agent，缺乏 Webhook / HTTP Bot 或遠端 MCP 節點的抽象 | 本機 Coding Agent 無法透過 `hail send/ask` 統一呼叫雲端 Bot 或網頁端 AI |
| **跨機傳輸單一化** | `src/remote/` 綁定 `--ssh` 或 `--via` 啟動遠端 `hail connect` stdio NDJSON | 無法透過統一抽象擴充至 HTTP/WebSocket Relay 或 MCP `2026-07-28` 中樞 |

> 注：本機的「通知與原文邊界（Fetch-by-ID）」與「多階段送達回條（`accepted_at` / `fetched_at`）」已抽為 Wave 1 前置依賴，由本提案直接複用並延伸至遠端 `queued_at_relay` / `relayed_at` / `room_ack`。

---

## 二、設計概念與核心思考

### 2.1 為什麼本機不改走 MCP，但雲端中樞應採用 MCP `2026-07-28`？
關鍵在於釐清**「MCP Server」與「MCP Client」在系統中的真實角色**：
* **雲端中樞側**：對於 ChatGPT / Dot、Duet 這類跑在廠商雲端服務內的 Agent，開發者無法安裝本機 CLI 或操作本機檔案系統；**Remote MCP（尤其是 2026-07-28 無狀態核心搭配 `io.modelcontextprotocol/events` 與 `io.modelcontextprotocol/tasks`）是目前唯一能讓外部系統主動「叫醒」這類雲端 Agent 的標準門鈴**。因此，中樞對雲端開放標準 MCP Server 是必要且正確的選擇。
* **本機 Coding Agent 側**：`hail` 在 [origin-journey.md](../../origin-journey.md) 已驗證純 CLI + SQLite WAL + 原生 Harness Adapter 遠勝於在本機每個工具裡塞 `.mcp.json`（零 schema token 浪費、零專案污染、避開 `pi -p` 不載入 MCP 或各家 trust 門檻）。
* **銜接橋樑（`mcp2cli` 的角色）**：經實查 `mcp2cli`（commit `9b0e3fe`，[docs/features/mcp-extensions.md](https://github.com/mcp2cli/source-code/blob/9b0e3fe05b96aeb7841a12a4994066be6e788acf/docs/features/mcp-extensions.md)），它已實作 **MCP `2026-07-28` stateless core**、**`MCP Events`（SEP-3415：`events list/poll/stream/subscribe/unsubscribe`）**、**`MCP Tasks`（`--background` / `jobs`）** 與 **`subscriptions/listen`（`watch`）**，且輸出為原生 **NDJSON**。雖然 `mcp2cli` 本身只是 Client（不能把自己變成 MCP Server），但只要雲端中樞實作為 MCP Server，`hail` 就能透過 `mcp2cli` 以「純外部 CLI transport」無痛接入同一張訊息網，**完全不強迫本機 Agent 改用 MCP**。

### 2.2 為什麼選擇「聯邦式 Transport Adapter + Always-on Hub」而非純 P2P 或從頭重寫？
* **不採純無中心 P2P**：個人開發機常在 NAT 後且會關機休眠，雲端 Agent 也只會主動連向公網 HTTPS Endpoint；純無中心 P2P 無法處理雙端離線或雲端收發。
* **不採從頭重建**：`hail` 的 `ask_id`、`hop_count` Loop Guard、廣播抑制（`broadcast_ping_pong_blocked`）、別名唯一性與 5 家 Harness 原生喚醒鏈是核心資產，應演進複用而非重造兩套不相容的系統。
* **正確抽象**：將現有的雙軸模型擴充為**三軸正交設計**——`Harness Adapter`（管本機/Bot 喚醒）× `Workspace Adapter`（管宿主控制面）× **`Transport Adapter`（管跨機/跨網傳送）**。在此模型下，**Always-on 雲端中樞（MCP Hub）只是眾多 Peer／Transport 中的一個常駐郵局節點**，本機互敲依然不需經過雲端。

---

## 三、架構總覽

### 3.1 目標系統拓撲

```mermaid
flowchart TB
    subgraph LocalAgents["本機 Coding Agents (零 MCP 污染)"]
        Pi["Pi / Claude / Codex / Agy / jcode"]
    end

    subgraph HailNode["本機 Hail Node (~/.hail)"]
        CLI["Hail CLI & Router (Loop Guard / Receipt / Fetch-by-ID)"]
        DB[("SQLite WAL Store")]
        HA["Harness Adapters (+ Webhook Bot Adapter)"]
        WA["Workspace Adapters (Herdr / Orca / ACP)"]
        TA["Transport Adapter Registry (ssh | via | mcp)"]
    end

    subgraph RemoteLocal["其他本機 / VPS (選配)"]
        Peer["遠端主機 (hail connect / hail-hub)"]
    end

    subgraph CloudHub["Always-on 雲端訊息交換中樞 (MCP Server 2026-07-28)"]
        MCP["MCP Endpoint (Tools + Events SEP-3415 + Tasks)"]
        HubStore[("Hub Store (SQLite / DO) + Cursor Backlog + Receipt")]
        WH["Webhook Router"]
    end

    subgraph CloudAgents["雲端 / 外部 Agents"]
        Dot["Dot / ChatGPT (MCP Events)"]
        Duet["Duet (MCP Tasks)"]
        Grok["Grok Bot / 外部 Bot (Webhook)"]
    end

    LocalAgents <-->|"CLI / Hook / 原生喚醒"| CLI
    CLI <--> DB
    CLI --> HA
    CLI --> WA
    CLI <--> TA

    TA <-->|"ssh / via (stdio NDJSON)"| Peer
    TA <-->|"mcp2cli (room_send / events stream / events poll)"| MCP

    MCP <--> HubStore
    WH <--> HubStore
    Dot <-->|"Remote MCP Events"| MCP
    Duet <-->|"Remote MCP Tasks"| MCP
    Grok <-->|"HTTP Webhook"| WH
```

### 3.2 跨雲端即時收信與離線續傳循序圖

```mermaid
sequenceDiagram
    autonumber
    participant Cloud as "雲端 Agent (Dot / Duet)"
    participant Hub as "雲端 MCP Hub (2026-07-28)"
    participant Relay as "本機 Hail Transport (mcp2cli)"
    participant LocalDB as "本機 SQLite WAL"
    participant HA as "本機 Harness / Workspace"
    participant Ag as "本機 Agent (Agy / Claude / Pi)"

    Note over Cloud,Hub: "情境 A：本機在線，即時推播 + Fetch-by-ID"
    Cloud->>Hub: "room_send(to=laptop/agy, ask_id=ask-88, text=...)"
    Hub->>Hub: "寫入訊息 (status=queued_at_relay) & 產生 cursor=c102"
    Hub-->>Relay: "events/stream 推送 NDJSON 通知 (含 message_id, cursor=c102)"
    Relay->>Hub: "room_fetch(message_id) + 回報 accepted_by_transport"
    Relay->>LocalDB: "寫入本地 messages & 記錄 cursor=c102"
    Relay->>HA: "deliver() 送出輕量門鈴通知 (含 message_id)"
    HA->>Ag: "喚醒 idle Agent (agy agentapi / asyncRewake / triggerTurn)"
    Ag->>LocalDB: "hail read <message_id> 或 hail drain --mark-read"
    LocalDB-->>Relay: "標記 fetched_by_agent (選配回傳 Hub 回條)"

    Note over Hub,Relay: "情境 B：筆電關機離線 → 開機補收"
    Cloud->>Hub: "發送訊息 (cursor=c103, c104 暫存於 Hub)"
    Note right of Relay: "筆電重新開機並啟動 Relay"
    Relay->>Hub: "mcp2cli events poll --cursor c102"
    Hub-->>Relay: "回傳 c103, c104 (hasMore=false)"
    Relay->>LocalDB: "依 message_id 去重寫入並喚醒目標，接回 events stream --cursor c104"
```

---

## 四、演進路線與選項評估

### 4.1 四種中樞建置選項對比

| 方案選項 | 核心作法 | 評估結論 |
|---|---|---|
| **A. 完全從頭重建雲端版 + MCP** | 另開全新規格與協定重寫雲端與客戶端 | 浪費 `hail` 既有 Loop Guard、別名與喚醒資產，且容易產生兩套語意飄移；**不採納** |
| **B. Based on `hail` 做雲端版 + MCP** | 抽出 `hail` core（`store` + `router` 規則）跑在常駐 Node VPS，對外掛 MCP 介面 | 程式碼複用最高、行為與本機完全一致；**推薦作為自管 VPS 部署形態** |
| **C. 強化 `hail` + 實作 `cli2mcp`** | 本機/常駐機提供薄型 MCP Server 包住 `hail` CLI/DB | 單獨跑在筆電無法解關機暫存；**合併入選項 B，作為常駐 Hub 的對外協定層** |
| **D. 改良 `hail` 為聯邦網路 + Transport Adapter** | `src/remote/` 抽象為 `ssh`/`via`/`mcp` 可插拔傳輸層，雲端 Hub 視為其中一個 Relay Peer | 與 `hail` 雙軸架構最契合，兼顧本地直連與跨網擴充；**採納作為整體演進骨架** |

### 4.2 前置依賴與 Wave 4 三階段交付路線

**前置依賴**：開始本文件前，Wave 1 需已完成 [message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)（Pointer Envelope / `hail read <id>`、`accepted_at`/`fetched_at` 回條），且 Wave 3 需已備妥 [security-governance-and-diagnostics-proposal.md](security-governance-and-diagnostics-proposal.md) 的 Room／DIFC／委託邊界。

1. **階段一：出站 Webhook Adapter 與 Transport 介面抽離**
   * 目標：新增出站 `webhook` Harness Adapter（呼叫外部 HTTP Bot），並將 `src/remote/` 重構為 `Transport Adapter`（保留既有 `ssh`/`via`，預留 `mcp` transport 與 `queued_at_relay` / `relayed_at` 回條擴充）。
   * 驗收：現有本機 5 家 Harness 與 4 家 Workspace 行為向後相容，並可從本機 `hail ask` 呼叫外部 HTTP Webhook Bot。
2. **階段二：`mcp2cli` Transport 整合與離線游標續傳**
   * 目標：實作 `mcp` transport，以 `mcp2cli` 串接 `events stream`、`events poll --cursor` 離線補收與 `room_send` 出站轉發，並把 Wave 1 的 `fetched_by_agent` 回傳為 Hub `room_ack`。
   * 驗收：對接任意支援 MCP `2026-07-28` + `events` 的原型／測試 Server，完成「雲端發訊 → 本機秒醒」與「關機離線 → 開機補收不漏不重」驗證。
3. **階段三：Always-on 雲端訊息交換中樞落地（路線二選一）**
   * **路線 3A（Node VPS 快速落地 — 選項 B+C 合流）**：抽出 `hail` core 為 `hail-hub`，在常駐主機／容器上提供 `MCP 2026-07-28`（Tools + `io.modelcontextprotocol/events` + `tasks`）與 Webhook 端點。
   * **路線 3B（Cloudflare Serverless — 契約移植版）**：若確定採用 Cloudflare Workers + Durable Objects + SQLite 免維運架構，則嚴格沿用 Wave 1 與本提案定義之資料契約、回條狀態機與 Loop Guard 規則實作該 MCP Server；本機端階段二的 `mcp` Transport 無需修改即可直連。

---

## 五、各特性建議作法

### 5.1 Always-on 中繼郵局（支援關機暫存與 Cursor 續傳）
* **中繼佇列與游標**：中樞為每筆訊息分配單調遞增 `cursor`（或序列號）與全域唯一 `message_id`，保留未確認訊息直至過期 TTL 或目標機器完成 sync。
* **本機 Relay 狀態持久化**：在本機 `~/.hail/relays/<hub>.json` 保存最後已落盤的 `last_cursor`。
* **兩段式啟動流程**：本機 Relay 啟動（或休眠喚醒重連）時，先執行 `events poll --cursor <last_cursor>` 排空 `hasMore` backlog，寫入本地 SQLite（以 `message_id` 做 `INSERT OR IGNORE` 冪等去重），再開啟常駐 `events stream --cursor <last_cursor>` 等待即時推播。
* **單向／雙向路由規則**：當 `dispatchMessage()` 遇到 `machine/target` 且該 machine 無法直連或屬於 `relay` 類型時，改由指定 Hub 代收暫存，不再直接失敗退回 `unreachable`。

### 5.2 複用 Wave 1 門鈴機制與遠端 `room_ack` 延伸
* 本機端的 **Pointer Envelope（門鈴模式）**、`hail read <message_id>` 與多階段回條狀態機已定義於 [message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)。
* 在 Wave 4 聯邦場景中，跨網中繼僅需在其上補齊三個延伸接點：
  1. **遠端事件預設採 Pointer Envelope**：從雲端 Hub 或不可信外部 Webhook 收進來的訊息，本機 Relay 寫入本地 SQLite 後一律走門鈴通知，確保原文先落本機庫並受 DIFC／大小邊界管制。
  2. **Hub 狀態延伸**：在 Wave 1 狀態機前端／中段補入 `queued_at_relay`（暫存於 Hub）與 `relayed_at`（本機 Relay 拉回時間戳）。
  3. **回條回傳（`room_ack`）**：當雲端發來的訊息在本機從 `accepted_by_transport` 推進到 `fetched_by_agent`（目標執行 `hail read`／`drain`）時，Relay 呼叫 Hub 的 `room_ack(message_id)`，讓雲端發訊方也能確認本機已確實收件。

### 5.3 Webhook / 雲端 Bot Adapter 與 `mcp2cli` / `cli2mcp` 雙向介接
* **出站 `webhook` Harness Adapter**：
  * 允許註冊靜態或半靜態雲端節點（設定 `endpoint_url`、認證 Header／HMAC 簽章、`expects_reply` 對應的 `callback_url` 或 Hub room）。
  * 本機 Agent 一樣執行 `hail send` / `ask`；`deliver()` 發出 HTTP POST 並根據 HTTP 回應決定進入 `accepted_by_transport` 或 `failed`。
* **透過 `mcp2cli` 對接遠端 MCP Server（Client 側建議）**：
  * **不可走 `mcp2cli daemon`**：依據 `mcp2cli` 規格限制，`watch` 與 `events stream` 必須直連伺服器，不能穿過執行中的 `mcp2cli daemon`；Relay 應直接管理 `mcp2cli <hub> events stream ...` 子行程並於異常退出後指數退避重連。
  * **Windows 相容傳輸**：`mcp2cli` 的 `local_socket_path` 偏向 Unix socket，在 Windows 上應由 `hail` 直接讀取 `mcp2cli events stream` 的 **stdout NDJSON**（或使用 `events.command` / 本地 HTTP callback），避免跨平台 socket 坑。
  * **MCP Tasks 備援路徑**：若對端支援 `MCP Tasks`（如 Duet 模式）而非 `MCP Events`，可透過 `mcp2cli` 的 `--background` / `watch --task <id> --limit 1` + `events.command` 在 Task 完成時呼叫本機 `hail send` 轉接喚醒。
* **選配 `cli2mcp`（Server 側邊緣橋接）**：
  * 當需要把現有 `hail` 暴露給只懂 MCP 的客戶端時，獨立實作一層薄的 MCP Server（Node.js + `@modelcontextprotocol/sdk`），對內呼叫 `hail` store/router，對外提供 `room_send`、`room_fetch`、`room_ack` 與 `io.modelcontextprotocol/events`（`events/list`、`events/poll`、`events/stream`、`events/subscribe`）。

### 5.4 （已抽離至 Wave 1；此處僅列遠端延伸）
本機的 `sent` → `queued` → `accepted_by_transport` → `fetched_by_agent` → `replied` 狀態機與 `accepted_at`/`fetched_at` 欄位已完整定義於 [message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md#三架構總覽)。Wave 4 僅額外新增 `queued_at_relay` 狀態與 `relayed_at` 欄位以追蹤跨網中繼暫存。

### 5.5 Transport Adapter 抽象與跨機 Loop Guard 延伸
* **目錄與介面建議**：將 `src/remote/` 調整為對齊 `src/adapters/` 的介面契約（`src/adapters/transport/registry.mjs`、`ssh.mjs`、`mcp.mjs`），每個 Transport 提供 `send(target, envelopeMeta)`、`startRelay(onInbound)`、`syncSince(cursor)`、`healthCheck()`。
* **Loop Guard 跨網穿透**：所有經由 Transport / Hub 往返的訊息，必須保留 `ask_id`、`reply_to_id`、`hop_count` 與 `max_hops`；中樞與本機 Router 雙方均應在 `hop_count >= max_hops` 時強制將 `expects_reply` 降為 `false`，防止本機 Agent 與雲端 Agent 夜間互敲無限迴圈（可沿用 [backlog.md](../../backlog.md) 提到的跨行程限流原則）。

---

## 六、風險、待驗證事項與驗收基準

### 6.1 已知風險與限制
1. **雲端協議成熟度差異**：雖然 `mcp2cli` 已支援 MCP `2026-07-28` 與 `SEP-3415`，但外部第三方平台或既有開源 Room（如現行版 `openab-sb`）可能仍跑在 `2025-11-25` 或自訂 HTTP API，導入階段二時需確認目標端確實支援 `events/stream` 或保留 `events poll` 降級模式。
2. **外部二進位依賴管理**：`mcp2cli` 為獨立 Rust 二進位，應設計為 `hail` 的**選配 Transport**；未安裝 `mcp2cli` 時僅停用 `mcp` transport，不影響本機 SQLite 與 `ssh` transport。
3. **跨機 Presence 邊界**：[adapters-status.md](../../adapters-status.md) 缺口 #6 指出遠端目前不交換 presence；在雲端中樞模式下，建議僅讓連上 Hub 的節點定期發送輕量心跳或由 Hub 維護邏輯上的「Room 成員名單」，避免把本機高頻 status 變更全部打向雲端。

### 6.2 階段性 PoC 驗收準則
* **PoC-1（出站 Webhook + Transport 抽象）**：從本機 `hail ask` 呼叫外部模擬 HTTP Webhook Bot 並接回回覆，同時驗證既有 `ssh`/`via` `connect` 測試無迴歸。
* **PoC-2（`mcp2cli` Transport 互通）**：在 Windows 環境實測 `hail` 以子行程啟動 `mcp2cli events stream` 並寫入 SQLite 透過 Wave 1 門鈴喚醒 idle `agy` / `claude-code`，以及斷線後透過 `events poll --cursor` 補收不重不漏。
* **PoC-3（跨雲端閉環）**：從本機 `hail ask` 透過 Hub 傳訊至雲端 Agent，收到回覆後依 `ask_id` 成功喚醒原發訊視窗、回傳 `room_ack` 並正確遞增 `hop_count`。

---

## 七、參考資料

### 本專案內部文件
* 前置基礎契約（Wave 1）：[message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)
* 安全邊界與診斷（Wave 3）：[security-governance-and-diagnostics-proposal.md](security-governance-and-diagnostics-proposal.md)
* 系統架構與設計決策：[hail.architecture.md](../hail.architecture.md)
* 現況支援矩陣與已知缺口：[adapters-status.md](../../adapters-status.md)
* 專案緣起與設計演進：[origin-journey.md](../../origin-journey.md)
* 已驗收改進與待辦提案：[backlog.md](../../backlog.md)
* 核心模組原始碼：[router.mjs](../../../src/router.mjs)、[store.mjs](../../../src/store.mjs)、[connect.mjs](../../../src/remote/connect.mjs)、[machines.mjs](../../../src/remote/machines.mjs)

### 外部專案與協定參考
* **OpenAB / OpenAB Switchboard**：[openabdev/openab](https://github.com/openabdev/openab)、[openabdev/openab-sb](https://github.com/openabdev/openab-sb)（Room v2 `room_send` / `room_fetch` / `room_poll` 跨 Agent 訊息室概念）
* **Cairn Memory**：[Cairn-ink/cairn-memory](https://github.com/Cairn-ink/cairn-memory)（Remote MCP HTTP 端點與收據概念）
* **mcp2cli**：[mcp2cli.dev](https://mcp2cli.dev)、[mcp2cli/source-code](https://github.com/mcp2cli/source-code)（commit `9b0e3fe`：[docs/files/llms.txt](https://github.com/mcp2cli/source-code/blob/9b0e3fe05b96aeb7841a12a4994066be6e788acf/docs/files/llms.txt)、`docs/features/mcp-extensions.md`）
* **Model Context Protocol 2026-07-28 擴充規格**：
  * MCP Events（`io.modelcontextprotocol/events`，SEP-3415：`events/list`、`events/poll`、`events/stream`、`events/subscribe`）
  * MCP Tasks（`io.modelcontextprotocol/tasks`：`tasks/get`、`tasks/update`）
