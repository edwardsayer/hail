---
status: proposal
tags: [hail, proposal, schedule, callback, macro, pty, daemonless]
history:
  - "2026-12-16: 針對 hail 排程自我回呼及 `/new` + `/track-ingest` 序列執行需求，完成無全域 Daemon 與雙通道架構分析並建立本提案"
---
# 需求提案：Hail 無全域 Daemon 排程回呼與多步控制宏（`hail schedule`）

> 本文件為架構演進與需求提案（Proposal），回答「`hail` 是否需要轉為常駐 Daemon 才能支援排程自我回呼（例如定時送給自己 `/new` 後接著 `/track-ingest ...`）」，並提出保留 `hail` 零常駐優勢的雙通道分層作法。現行已實作規格請以 [hail.architecture.md](../hail.architecture.md) 與 [adapters-status.md](../../adapters-status.md) 為準。

---

## 一、緣起與問題陳述

### 1.1 使用情境與需求動機
在長時運行或自動化巡邏（如 `track-autopilot`、定期 context 輪替 `rotate`、或延後自我喚醒）中，Agent 需要對自己排定一個未來或週期性的觸發，常見有兩種形式：
1. **同 Session 提醒續做**：例如「15 分鐘後提醒我檢查某軌送達狀況」。
2. **跨 Session 控制序列**：例如 context 快滿或週期輪替時，定時送給自己一串指令：
   ```text
   /new
   /track-ingest ...
   ```

### 1.2 核心疑問：必須把 `hail` 改寫成常駐 Daemon 嗎？
直覺上容易以為「只要有定時回呼，就得把 `hail` 轉為常駐背景服務（Daemon）」。但若重走常駐 Daemon 老路，等於把當初刻意避開的 `@ctliz/agent-intercom` 痛點引回來（Windows `fsyncSync EPERM`、殘留殭屍行程、版本升級卡鎖、跨工作區搶 DB）。

更關鍵的是：**這個問題其實包含兩件本質截然不同的事**：
1. **定時器與喚醒生命週期（Timer Lifecycle）**：何時觸發？
2. **指令語意通道（Control Channel）**：`/new` 與普通對話訊息根本不走同一條路！

---

## 二、設計概念與核心思考

### 2.1 為什麼「排程」不需要把 `hail` 轉為全域常駐 Daemon？
參考 `D:\GitDev\trackman\skills\track-autopilot\scripts\scheduler.py` 在 Windows Codex 的成功經驗，只需要 **On-demand Scoped Worker（按需啟動、綁定宿主生命週期的短命計時器）**：
* 排程資料持久存在 `hail.db` 的 `schedules` 表。
* 只有當使用者／Agent 呼叫 `hail schedule` 且目前沒有活躍 worker 時，才 spawn 一個無閃窗背景 worker（`windowsHide: true`）。
* 此 worker 綁定發起者的 **`host pid + process birthTime`**（或 `session_id`）：當排程全部結束，或偵測到原宿主行程已退出，worker **自動退出**，不在系統殘留無主常駐 Daemon。
* （註：只有「原視窗已完全關閉，仍要求關機重開後由 OS 拉起全新視窗」才屬於 OS 排程器如 Task Scheduler／cron 或雲端 Relay 的職責，不應因此改變 `hail` 本機核心模型。）

### 2.2 為什麼 `/new` + `/track-ingest ...` 不能靠一般 `hail send` 解決？
即使有了完美的定時器，若只是把 `"/new\n/track-ingest ..."` 當成普通 `hail send` 訊息投遞給自己，在各家 Harness 上都會失敗或變形：
1. **Agent 訊息通道 ≠ UI Slash Command 通道**：
   * `claude-code`（`asyncRewake` / `PostToolUse`）、`codex`（`codex queue --thread`）、`antigravity`（`agentapi send-message`）與 `pi`（`pi.sendMessage`）都是把訊息送給**同一個對話中的模型／回合佇列**，**不會**觸發前端 TUI 的 `/new` 重開對話指令。
2. **多行文字不能一口氣塞進輸入框**：
   * 在 TUI 裡直接貼入兩行會變成單一多行 prompt；如 `orca-agentctl.mjs` 的 `slash` / `rotate` 實踐所示，必須「等 `idle` 且輸入框無草稿 → 輸入 `/new` 確認 palette 命中並送 Enter → 等新 session 重置完成 → 再送下一句 `/track-ingest ...`」。
3. **`/new` 會更換 `session_id`**：
   * 重開對話後，`PI_SESSION_ID`、`CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`、`ANTIGRAVITY_CONVERSATION_ID` **全部會換成新值**，唯獨外層 **Workspace Tab / Pane（`ORCA_TAB_ID`、`HC_TERMINAL_ID`）** 保持不變。因此第二步的投遞必須錨定 Workspace target 或由 Harness 內部接力，不能再綁死舊 `session_id`。

---

## 三、架構總覽

依目標與環境能力，將排程回呼拆為三條明確路徑（共用同一套 `schedules` 表與 On-demand Scoped Worker）：

```mermaid
flowchart TB
    Add["hail schedule add ..."] --> DB[("SQLite WAL: schedules 表")]
    DB --> Worker["On-demand Scoped Worker<br/>(綁定 host pid + birthTime，無排程或宿主死即退)"]
    Worker -->|情境 A: 同 session 文字回呼| MsgRoute["router.dispatchMessage()<br/>(codex queue / claude rewake / pi / agy)"]
    Worker -->|情境 B: PTY 多步控制宏 /new → cmd| WSMacro["Workspace Macro Runner<br/>herdr (hc read/send) / orca (terminal read/send)"]
    Worker -->|情境 C: 原生 Session API| PiNative["Harness Native Control<br/>(例如 pi extension ctx.newSession)"]
```

---

## 四、演進路線

1. **階段一：同 Session 排程提醒（Scenario A — 全 Harness 通用）**
   * 新增 `schedules` 表、`hail schedule add|ls|rm` 與綁定 `pid + birthTime` 的 On-demand Scoped Worker。
   * 支援 `--in <duration>`（單次延遲）與 `--every <duration>`（週期）、`--if-idle`、以及 `expects_reply="false"` 的純回呼信封。
   * **效益**：立刻解決 `track-autopilot` 類「同 session 定期自我巡邏／跟催提醒」，並通用於 Pi、Claude、Codex、Agy、jcode。
2. **階段二：Workspace PTY 多步控制宏（Scenario B — Herdr / Orca）**
   * 實作 `--steps` 序列（或 `--macro`），依序執行「等 `idle` 且無 `draft` → 送文字＋Enter → 等條件成立（例如出現新提示符／context 重置）→ 送下一步」。
   * **效益**：支援 `/new` → `/track-ingest ...` 等需跨重開對話的多步自動化，且自動處理換 `session_id` 後的延續問題。
3. **階段三：Harness 原生控制接力（Scenario C — Pi Extension 等）**
   * 為 `pi` 的 `hail-bridge.ts` 增加控制動作（如接收特殊內部指令先呼叫 `ctx.newSession()` 再送入下一段 user prompt），免去 PTY 刮畫面。

---

## 五、各特性建議作法

### 5.1 `schedules` 資料表與 Scoped Worker 生命週期
* **SQLite Schema**：
  * `schedule_id`, `owner_session`, `host_pid`, `host_birth_ms`（防 PID 重用誤判）, `workspace_type`, `workspace_target`, `mode`（`message` | `pty-macro`）, `payload_json`, `next_run_at`, `interval_ms`（null 代表一次性）, `if_idle`, `status`（`active` | `paused` | `completed` | `cancelled`）, `last_error`, `created_at`。
* **Scoped Worker 守衛**：
  * 每 10～15 秒（或依最近一筆 `next_run_at` 計算 sleep 上限）醒來一次，使用 `isPidAlive` + 進程啟動時間比對；只要宿主消失即標記該宿主僅限本 session 的排程為 `cancelled` 並退出。
  * 以 file lock / SQLite `BEGIN IMMEDIATE` 領取到期任務，確保即使同時有兩個 worker 被喚起也不會重複發送同一筆回呼。

### 5.2 Scenario B（PTY 多步控制宏）安全守則
針對 `/new` → `/track-ingest ...` 這類具破壞性或跨對話指令，必須借鑑 `scheduler.py` 與 `orca-agentctl.mjs` 的防呆規則：
1. **確認身分與輸入框潔淨**：送出任何一步前，必須確認目標 `workspace_target` 仍存在且連線可寫（`connected && writable`），透過 `readScreen()` 檢查**目前為 `idle` 且無 `draft`（人類沒有正在打字）**；否則延後（defer）而不是硬插隊。
2. **步驟間顯式就緒等待（不盲猜 `sleep 2s`）**：
   * 第一步送出 `/new` 後，應輪詢 `readScreen()`（有界 timeout，如 30s）直到偵測到新對話就緒訊號（例如 `New session started`、context 歸零或輸入提示框重置），再送第二步 `/track-ingest ...`。
   * 若第一步失敗或逾時，**中止後續步驟並記為失敗**，絕不把 `/track-ingest ...` 誤送進尚未重置的舊對話。
3. **明確宣告能力邊界**：若執行 `hail schedule --steps ...` 時目標位於 `osc`（普通終端）或 `acp-host`（無 PTY），CLI 應在建立排程當下就拒絕並明確報錯（`workspace does not support PTY macro delivery`），不假裝成功。

---

## 六、風險與參考資料

### 風險與限制
1. **PID 重用風險**：Windows 上進程結束後 PID 可能被系統回收，因此 Scoped Worker 必須比對進程啟動時間（`birthTime`）或結合 `SessionEnd` 明確清理。
2. **TUI 介面改版脆弱性**：PTY 多步宏偵測「`/new` 是否完成」依賴終端畫面特徵；未來若有原生 API（如 Pi Extension 或 ACP `session/new`）應優先採用原生 API，PTY 宏只作跨 CLI 通用兜底。

### 參考資料
* `D:\GitDev\trackman\skills\track-autopilot\scripts\scheduler.py`（Codex 綁定宿主 PID＋birth、檢查 `composer_empty` 與 `draft`、單一 in-flight token 驗證）
* `D:\GitDev\trackman\skills\orca-collaboration\scripts\orca-agentctl.mjs`（`slash` / `rotate` 驗證 palette 與等待 `/new` 重置完成）
* `hail` 無 daemon 決策脈絡：[origin-journey.md](../../origin-journey.md)
* 關聯提案：[peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md)、[trackman-coordination-parity-proposal.md](trackman-coordination-parity-proposal.md)
