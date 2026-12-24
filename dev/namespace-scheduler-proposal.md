# Proposal：Namespace Scheduler——routine handler 作為 automation 基礎設施

> 撰寫：Muse（麻糬），2026-12-24，應 Hsieh 要求。
> 背景：[namespace-event-bus-proposal.md](namespace-event-bus-proposal.md) 的延伸。Hsieh 指出 namespace routine handler 圍繞 everything-CLI 概念，可作為 automation 平台基礎設施；本文以 scheduler 為例探討整合方式。
> 狀態：proposal，未實作。依賴 namespace event-bus 的信封、命名階層、handler manifest 與帳本。

## 核心主張

Scheduler 在此平台裡不是一個服務，而是一種 **routine handler 的宣告模式**：時間只是另一種事件來源。Automation 平台的基礎設施是 namespace、信封、帳本、handler manifest 四件套；排程、webhook、檔案監看、git hook 都只是不同的事件生產者。

Scheduler 同時考驗三件事：時間觸發、冪等、失敗恢復。因此它是最好的 routine handler 試金石。

## 三段拆分：宣告、觸發、執行

### 宣告：排程本身是事件與資源

```
hail://local/schedule/declared    {id, cron|at|every, target_ns, payload_ref, misfire_policy}
hail://local/schedule/cancelled   {id}
hail://local/schedule/fired       {id, scheduled_at, fired_at, run_id}
hail://local/schedule/completed   {id, run_id, outcome, result_ref}
hail://local/schedule/missed      {id, scheduled_at, reason}
```

- 排程定義不存進 scheduler 私有資料庫，而是以事件寫進匯流排帳本。hash chain 天然可稽核「誰在什麼時候排了什麼、改了什麼」。
- Scheduler routine 訂閱 `hail://*/schedule/**`，由事件投影重建排程表。重啟後 replay 帳本即可恢復，不需要額外持久化格式（event sourcing）。
- 取消與修改都是新事件，不改寫歷史。

### 觸發：scheduler 是 routine，不是 agent

- Manifest：訂閱 `schedule/declared|cancelled`、不喚醒模型、fail-open 但觸發必須冪等。
- 到期時不直接執行工作，而是 **publish 到目標 namespace**：

```
schedule/declared {cron: "0 9 * * 1", target_ns: "hail://local/track/review.weekly"}
        ↓ 到期
publish hail://local/track/review.weekly {run_id, scheduled_at, payload_ref}
        ↓
訂閱該 namespace 的 agent seat 被喚醒，或 routine 直接處理
```

- Scheduler 與執行者完全解耦：同一排程可先由 routine 處理、之後換成 agent，宣告不用改；執行者不需要知道自己是被排程、被事件還是被人類觸發。

### 執行：回到一般 handler 語意

- 執行結果以 `schedule/completed`（outcome + result_ref）或目標 namespace 的 complete 事件回帳本，區別 ack（收到）與 done（做完）。
- 執行失敗走 dead-letter 或 retry，依目標 namespace 的投遞語意分級，不由 scheduler 特別處理。

## Everything CLI 接法

每個 CLI 工具天然是一個 namespace handler，宣告方式統一：

```bash
hail routine register --ns 'hail://local/git/**' --exec 'git -C {payload_ref.repo} fetch'
hail schedule add --cron '0 9 * * 1' --publish hail://local/track/review.weekly
hail schedule ls          # 讀帳本投影，不問 scheduler 程序
hail schedule run <id>    # 手動觸發 = publish 一次 fired
hail schedule cancel <id> # publish schedule/cancelled
```

- CLI 是宣告與觀察的介面，匯流排是真相。
- `hail schedule ls` 讀事件投影：scheduler 程序掛了，排程表還在、還查得到。這是與傳統 crontab 最大的差別——crontab 的真相在單機檔案，排程器死亡即全盲。

## 三個必須先定的語意

1. **Misfire policy**：機器睡著錯過觸發怎麼辦——`skip`（跳過）、`fire-once`（醒來補一次）、`fire-all`（逐次補）。預設 `fire-once`，宣告時可覆寫。錯過必須發 `schedule/missed` 事件，不能靜默。
2. **冪等鍵**：`run_id = schedule_id + scheduled_at`。重啟補觸發或雙 scheduler 並行時，消費端以 run_id 去重（沿用 MCP 1.2.0 冪等鍵語意）。
3. **單一觸發者選舉**：多台機器都跑 scheduler routine 時，以 flock/lease 選 leader（借 TadMSTR/agent-bus federation loop 做法），其餘 standby；leader 死亡 standby 接手，靠 run_id 冪等兜底。

## 與現有生態的關係

- **系統 cron/launchd**：取代不了開機前、匯流排未啟動時的任務；scheduler routine 本身可用一條系統排程保活。分工是 OS 保活、hail 宣告與稽核。
- **trackman**：stage 定期巡檢、review 提醒變成 schedule 宣告，結果以事件回帳本，track-master 不必自己輪詢。
- **cloud relay**：`hail://cloud/schedule/**` 可在雲端觸發、地端執行，或反之；scope 決定哪邊的 scheduler 有權觸發，gate 把關跨 scope 宣告。
- **其他事件生產者**：webhook receiver、檔案監看、git hook 以同一模式接入——宣告 namespace、publish 信封、由 handler 消費。Scheduler 只是第一個範例。

## 落地與驗收

依賴 namespace event-bus Phase 1（信封 + publish/subscribe）後，scheduler 作為第一個 routine handler 範例實作：

1. schedule 詞彙註冊（declared/cancelled/fired/completed/missed）與投影重建。
2. cron/at/every 三種觸發、misfire 三策略、run_id 冪等。
3. leader 選舉與 standby 接手。
4. CLI：add/ls/run/cancel。

驗收（比照 1.1.0/1.2.0 真實客戶端模式）：宣告後到期觸發延遲、重啟 replay 恢復、misfire 補觸發只補一次、雙 scheduler 不重複執行、取消後不再觸發、missed 事件誠實發出。

## 風險與克制

- **不要長成 workflow engine**：scheduler 只負責時間觸發與 publish，步驟編排、條件分支交給訂閱端 handler 或 trackman，不在排程宣告裡塞 DAG。
- **時區與時鐘**：宣告必須帶時區；scheduled_at 以宣告時區計算、帳本存 UTC；時鐘回撥時以 run_id 去重兜底。
- **喚醒成本**：排程觸發 agent seat 是模型 turn 成本，宣告時應可見預估頻率；高頻排程預設只能 publish 到 routine namespace，喚醒模型需 gate 放行。
