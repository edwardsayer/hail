---
status: proposal
tags: [hail, proposal, envelope, fetch-by-id, receipt, provenance, wave-1]
history:
  - "2026-12-16: 自 cloud-relay-and-mcp-federation-proposal.md 抽出純本機核心契約，並整合 trackman-parity 的查信與結構化錯誤需求，建立本 Wave 1 基礎提案"
---
# 需求提案：Hail 通知與原文邊界、Provenance 對帳與多階段送達回條（Wave 1 核心契約）

> 本文件為架構演進與需求提案（Proposal），定義 **Wave 1（不依賴雲端中樞、MCP 或 Webhook）** 的純本機基礎訊息契約：將「通知門鈴」與「訊息原文」分離、確保所有宿主注入具備 `message_id` provenance，並誠實區分「已交給對端佇列／宿主（`accepted_by_transport`）」與「對端 Agent 真的讀走（`fetched_by_agent`）」。現行已實作規格請以 [hail.architecture.md](../hail.architecture.md) 與 [adapters-status.md](../../adapters-status.md) 為準。

---

## 一、緣起與問題陳述

### 1.1 目前本機訊息契約的三個結構性缺口
1. **長文內聯注入風險與字元截斷**：
   - `formatEnvelope()` 預設將完整 `msg.text` 直接內聯注入 `hc send`、`codex queue` 或 `agy agentapi` 命令列參數。在 Windows 上容易撞到命令列長度上限或特殊字元轉義問題，也提高了未經邊界隔離的 Prompt Injection 風險。
2. **非 Store 來源注入缺乏 Provenance（[adapters-status.md](../../adapters-status.md#L66) 缺口 #4）**：
   - 由宿主直接注入的 `<hail>` 信封若未強制綁定 store 的 `message_id`，會出現「對話裡收到 `<hail>`，但本地 DB `messages` 卻查無紀錄、`drain`/`tail` 無法對帳」的幽靈訊息現象。
3. **「佇列受理」與「實際已讀」語意混雜**：
   - 目前 `messages` 表的 `read_at` 與 `delivery_status` 無法誠實區分四種完全不同的狀態：
     - `codex queue` 成功回傳時設定 `consumeInbox: true`，在 CLI 受理當下就標記已讀，但 Codex 可能尚未恢復該 thread 或還沒開始跑該 turn。
     - `agy agentapi` 推送成功時同樣立即標記已讀，無法追認「對端 CLI 收下」與「模型真的取用原文」。
     - `trackman`（見 [trackman-coordination-parity-proposal.md](trackman-coordination-parity-proposal.md)）必須區分 `sent`、`seen`（已取用）與 `replied`，而且目前缺少單筆查詢 `message_id` 狀態的指令與 `--json` 結構化錯誤碼。

---

## 二、設計概念與核心思考

### 2.1 「門鈴與原文分離（Fetch-by-ID）」為什麼同時解決三個問題？
若將過長、含多行或跨信任邊界的訊息，在 `deliver()` 時改為推入**固定格式的輕量 Pointer Envelope（門鈴通知）**，再讓被喚醒的 Agent 執行 `hail read <message_id>`（或 `hail drain --mark-read`）回本地 SQLite 拉取原文：
1. **安全與字元免疫**：注入終端／CLI argv 的文字永遠只有極短、可預測的單行通知模板，完全免疫長文與 shell 特殊字元問題。
2. **強制 Provenance**：每一則門鈴都綁定真實存在於 SQLite 的 `message_id`，徹底消滅無從對帳的幽靈信封。
3. **天然分開 `accepted` 與 `fetched`**：門鈴推進去時只記 **`accepted_by_transport`（`accepted_at`）**，**不設 `consumeInbox: true`**；直到目標 Agent 醒來執行 `hail read <id>` 或 `drain --mark-read` 時，才推進為 **`fetched_by_agent`（`fetched_at`）**！

### 2.2 讀原文（`hail read`）vs. 查回條（`hail msg`）的命令邊界
為避免發信追蹤與收信消費混用同一指令，明確切割兩者的職責：
* **`hail read <message_id> [--mark-read] [--json]`**（收信面）：單筆精準版 `drain`，供接收端依門鈴上的 `message_id` 拉取完整原文並推進至 `fetched_by_agent`。
* **`hail msg <message_id_or_ask_id> [--json]`**（發信／追蹤面）：唯讀查詢該筆訊息（或同 `ask_id`/`broadcast_id`）目前的投遞狀態、各階段時間戳與詳情，**不消費訊息**。

---

## 三、架構總覽

### 3.1 本機多階段送達回條狀態機（Wave 1 核心）

```mermaid
stateDiagram-v2
    [*] --> sent: "發訊端寫入本地 SQLite (messages)"
    sent --> queued: "目標離線 / 忙碌不可排隊"
    sent --> accepted_by_transport: "codex queue / hc send / agy agentapi 門鈴送出 (accepted_at)"
    queued --> accepted_by_transport: "目標恢復可投遞並送出門鈴"
    accepted_by_transport --> fetched_by_agent: "目標執行 hail read / drain --mark-read / rewake 消費 (fetched_at)"
    queued --> fetched_by_agent: "目標透過 hook / watch 主動 drain 取走"
    fetched_by_agent --> replied: "關聯 reply 寫入 (replied_at)"
```

> 註：未來 Wave 4 接入跨網雲端中樞（[cloud-relay-and-mcp-federation-proposal.md](cloud-relay-and-mcp-federation-proposal.md)）時，只需在此狀態機上擴充 `queued_at_relay` 與 `relayed_at`，本機狀態無須推翻重寫。

### 3.2 分級注入（Inline vs. Pointer Envelope）流程

```mermaid
sequenceDiagram
    autonumber
    participant Sender as "發訊端 Agent"
    participant Router as "Hail Router & Store"
    participant Adapter as "Harness / Workspace Adapter"
    participant Target as "接收端 Agent"

    Sender->>Router: "hail ask target --file body.md"
    Router->>Router: "寫入 messages (status=sent, id=msg-123)"
    alt "短訊且單行（Inline 相容模式）"
        Router->>Adapter: "deliver(完整 <hail> 信封)"
    else "長文 / 多行 / 跨信任邊界（Pointer 門鈴模式）"
        Router->>Adapter: "deliver([hail notice] ... hail read msg-123)"
        Note over Router,Adapter: "不設 consumeInbox，僅標記 accepted_by_transport (accepted_at)"
    end
    Adapter->>Target: "喚醒目標 (agentapi / codex queue / asyncRewake / hc send)"
    Target->>Router: "hail read msg-123 --mark-read (或 hail drain --mark-read)"
    Router-->>Target: "回傳完整原文並標記 fetched_by_agent (fetched_at)"
```

---

## 四、演進路線（Wave 1 內部順序）

1. **Step 1：Schema 擴充與 Provenance 強制對齊**
   * 在 [store.mjs](../../../src/store.mjs) 的 `migrateSchema()`（`BEGIN IMMEDIATE`）為 `messages` 新增 `accepted_at`、`fetched_at`、`receipt_detail` 與 `envelope_mode`（`inline` | `pointer`），並維持 `read_at` 與既有 `delivery_status` 向後相容。
   * 強制所有宿主／Harness 注入路徑帶上 `message_id`（拒絕無 id 的匿名注入進入可追蹤路徑）。
2. **Step 2：`hail read`、`hail msg` 與 `--json` 結構化錯誤**
   * 實作 `hail read <message_id>`（預設標記已讀或搭配 `--mark-read`）與唯讀 `hail msg <id>`。
   * 實作 [bin/hail.mjs](../../../bin/hail.mjs) 在 `--json` 模式下的結構化錯誤輸出（`{ ok: false, code, retryable, error }`）。
3. **Step 3：Pointer Envelope 門鈴模式與 `SKILL.md` 同步**
   * 在 [router.mjs](../../../src/router.mjs) 加入 `--delivery-mode auto|inline|pointer`（`auto` 依字元數或換行閾值自動切換門鈴），於門鈴路徑停用 `agy`/`codex` 的提前 `consumeInbox`，並在各 Harness `SKILL.md` 教導收到 `[hail notice]` 時執行 `hail read <id>`。

---

## 五、各特性建議作法

### 5.1 Pointer Envelope 格式與自動切換門檻
* **模板格式**（單行、無換行、不含使用者原始內文）：
  ```text
  [hail notice from=<from_name> id=<message_id> ask=<ask_id_or_none> expects_reply=<true|false>] Run: hail read <message_id> --mark-read
  ```
* **切換規則（`auto`）**：
  * `text.length <= 240 && !text.includes("\n") && room === "global"`：維持 `inline`（保留極短提示一句話直達的零延遲體驗）。
  * 其餘長文、多行、`--file` 輸入、或非對等信任邊界（例如未來跨機／受限 room）：自動切換為 `pointer` 門鈴，徹底避開 PTY／CLI argv 長度與跳脫字元問題。
* **關於 `consumeInbox` 矛盾的修正**：
  * 當走 `pointer` 模式時，`agy`（`agentapi send-message`）與 `codex`（`codex queue`）只傳送門鈴文字，**不得**提前把訊息標為 `fetched_by_agent`；僅記為 `accepted_by_transport`（`accepted_at = now`），留待被喚醒的 Agent 真正跑 `hail read <id>` 或 `drain --mark-read` 後才寫入 `fetched_at` 與 `read_at`。
  * 注意防重複機制：門鈴已發出（`delivery_status = 'accepted_by_transport'`）的訊息，在目標進行中的 `PostToolUse`／`Stop` hook 若觸發 `drain`，應一併取得（防止門鈴失效漏收），但 `drain` 取走後即正式進入 `fetched_by_agent`，後續就不會再重複送出。

### 5.2 `hail read <message_id>` 與 `hail msg <id>` 契約
* **`hail read <message_id> [--peek] [--json]`**：
  * 依 `message_id`（支援前綴唯一匹配）查詢；預設標記 `fetched_at` / `read_at` 並更新目標 `unread_count` 與 Workspace 未讀徽章（加 `--peek` 則只讀不標已讀）。
  * 權限守衛：驗證呼叫者身分為該訊息的 `to_session`／`to_name`（或顯式具備讀取權），不可隨意跨帳號讀取他人私訊。
* **`hail msg <id> [--json]`**：
  * 嚴格唯讀；支援傳入 `message_id`、`ask_id` 或 `broadcast_id`（群播回傳摘要＋各收件者狀態陣列）。
  * 回傳：`message_id`, `ask_id`, `from_name`, `to_name`, `envelope_mode`, `delivery_status`, `created_at`, `accepted_at`, `fetched_at`, `replied_at`, `receipt_detail`。

### 5.3 `--json` 結構化錯誤碼
* 在 [bin/hail.mjs](../../../bin/hail.mjs) 最外層 `.catch()` 檢查 `--json` 旗標：
  * `target_not_found`（`retryable: false`）
  * `broadcast_ping_pong_blocked`（`retryable: false`）
  * `invalid_args`（`retryable: false`）
  * `sqlite_busy`（`retryable: true`）
  * `delivery_failed` / `unknown_error`（視情況標註 `retryable`）
* 讓 `trackman` 等自動化腳本可直接依 `ok === false && retryable === false` 決定不重送，對應 Orca 的 `failed_before_send` vs `submission_unknown` 紀律。

---

## 六、風險、驗收準則與參考資料

### 風險與注意事項
1. **模型多一跳 CLI 成本**：`pointer` 模式會讓接收端收到門鈴後多跑一次 `hail read <id>`（約 0.1s）；因此採 `auto` 閾值分級，短單行仍保留直達，長文／高敏才走門鈴。
2. **向後相容**：舊版只認識 `<hail ...>` 的 Agent 若尚未更新 `SKILL.md` 仍會看到明確的 `Run: hail read <message_id> --mark-read` 指令文字，可即時理解並執行。

### 驗收準則
* **Test-1（回條分層）**：`codex queue` 與 `agy agentapi` 在 `pointer` 模式下投遞後，`hail msg <id> --json` 顯示 `delivery_status = "accepted_by_transport"`、`accepted_at != null` 且 `fetched_at == null`；目標執行 `hail read <id>` 後才推進為 `fetched_by_agent`。
* **Test-2（長文邊界）**：以 `send --file` 發送含換行、反引號與 >2KB 內文的訊息時，Adapter 收到的僅為單行 `[hail notice ...]` 門鈴，目標 `hail read` 取回一字不差的 UTF-8 原文。
* **Test-3（結構化錯誤）**：`hail send missing-target hi --json` 回傳 `{ ok: false, code: "target_not_found", retryable: false }` 並以非零結束碼退出。

### 參考資料
* 現行架構與缺口：[hail.architecture.md](../hail.architecture.md)、[adapters-status.md](../../adapters-status.md#L66)
* 上游聯邦提案（Wave 4）：[cloud-relay-and-mcp-federation-proposal.md](cloud-relay-and-mcp-federation-proposal.md)
* `trackman` 對接需求（Wave 1/2）：[trackman-coordination-parity-proposal.md](trackman-coordination-parity-proposal.md)
