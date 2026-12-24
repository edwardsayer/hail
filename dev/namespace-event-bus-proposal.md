# Proposal：命名空間事件匯流排與外掛平台

> 撰寫：Muse（麻糬），2026-12-24，應 Hsieh 要求發想並完善。
> 背景：[agent-bus-mcp-comparison.md](agent-bus-mcp-comparison.md) 與 [agent-bus-two-cases-comparison.md](agent-bus-two-cases-comparison.md) 三案對比後，Hsieh 提出以 event bus 式解耦通訊與命名階層作為 hail 擴充架構基礎：hail 是可加外掛的擴充平台，透過命名階層掛載 extension handler，交給訂閱該 namespace 的 agents 或 routines 處理。
> 狀態：proposal，未實作。現行 hail MCP 1.2.0（who/presence/send/inbox/fetch/ack）為相容基礎。

## 核心主張

hail 從「對講機」（點對點訊息 + 喚醒）升級成「命名空間事件匯流排 + 外掛平台」：

- 發布者只認 namespace，不認接收者；訂閱者只認 pattern，不認發布者。解耦是預設，點對點是特例。
- 外掛以 handler 形態掛載在 namespace 上，分 router、routine、agent seat、gate 四種，不做通用 plugin SDK。
- 信封以指標為主、正文為輔：hail 敲門、git 載真相。喚醒訊號只帶 ID，內容以 fetch-by-id 取得，天然抗 prompt injection。
- 訂閱即註冊：新 session 訂閱 namespace 即入網，不必先取得固定地址（解 vaxora-main 無 relay 地址、無法主動發信的問題）。

## 命名階層

```
hail://<scope>/<domain>/<event>
hail://local/track/stage.proposal.created
hail://cloud/review/verdict
hail://fleet/halt
hail://agent/hail-main/inbox        # 現行點對點訊息的相容特例
```

- **scope**：`local` / `cloud` / `fleet` / `project:<name>`。決定可見性與是否跨 relay。local 事件預設不出境，只有宣告 cloud scope 或經 gate 放行的才過 cloud relay——這是 facade 權限模型的命名空間版本。
- **domain**：`track`、`review`、`presence`、`task`、`deploy`、`security`、`vaxora`…，即外掛掛載點。每個 domain 有 owner 與詞彙表。
- **event**：domain 內的事件詞彙，單一定義（借 TadMSTR/agent-bus），未宣告型別強制路由到曝光區並報告，不靜默吞掉。

訂閱以 pattern 表達：`hail://local/track/**`、`hail://*/review/verdict`、`hail://fleet/**`。

## Extension handler 四種形態

每個 handler 以 manifest 宣告：訂閱 pattern、scope 權限、是否需要喚醒模型、冪等鍵策略、失敗模式（retry / dead-letter / drop）。

1. **Router**：訂閱後轉發或翻譯。例：track router 把 `track.review.requested` 轉成 hail-main inbox 的敲門訊息（只帶 ID）。
2. **Routine**：無模型參與的自動化。例：`deploy.failed` → ntfy 推播；`presence.stale` → 寫入 board。可 fail-open。
3. **Agent seat**：訂閱後喚醒模型處理。例：vaxora-main 訂閱 `hail://local/vaxora/**` 即入網。喚醒沿用現行注入路徑，presence 需附 receiver_check 證據區分歷史通過與即時就緒。
4. **Gate**：攔截並裁決。例：security gate 訂閱 `hail://cloud/**`，做 credential 形狀掃描（借 ParaProServices/agent-bus-mcp）與 allowlist 檢查，不合格事件不進匯流排。必須 fail-closed。

## 事件信封

```json
{
  "id": "uuid",
  "ts": "2026-12-24T07:30:00+08:00",
  "ns": "hail://local/track/stage.proposal.created",
  "from": "muse/muse",
  "ask_id": "muse:proposal-123",
  "expects_reply": true,
  "reply_to": null,
  "hop_count": 0,
  "max_hops": 5,
  "payload_ref": { "repo": "edwardsayer/trackman", "branch": "cloud/muse/web-ui", "sha": "...", "stage": "web-ui.multi-project" },
  "prev_hash": "..."
}
```

關鍵決策：

- **payload_ref 為主**：內容真相在 git，信封只帶 repo/branch/sha/stage 等指標；正文欄位可選且有長度上限。
- **prev_hash 鏈**：relay 帳本可稽核（借 TadMSTR），成本每則一欄位；verify 工具查插入/刪除/竄改。
- **hop_count / max_hops**：沿用現行 loop guard，外掛每次轉發自動遞增，防外掛互相觸發成環。
- **ask_id / expects_reply / 冪等鍵**：沿用 1.2.0 語意，ask_id 命名空間化（`muse:` 前綴已實作）。

## 投遞語意分級

依 namespace 宣告，不是全域一刀切：

| 語意 | 適用 | 說明 |
|---|---|---|
| at-most-once | presence、心跳 | 丟了無妨，不重送 |
| at-least-once + 冪等鍵 | task、review | 1.2.0 已有基礎，消費端去重 |
| ordered per namespace | track 事件 | 同 namespace 保序，跨 namespace 不保證 |
| broadcast per-seat ack | fleet halt、協調通知 | 不可被單一訂閱者 ack 掉（借 ParaProServices） |

任務終態另以 `complete` 事件表達（done + result ref），區別於 ack（收到）；與 MCP Tasks 整合時對齊終態保護。

## 與現行 hail 的銜接

- 現行六工具不動。新增 `hail_publish(ns, envelope)`、`hail_subscribe(pattern)`、`hail_unsubscribe(pattern)`；`hail_who` 擴充回傳訂閱表，`hail_presence` 加訂閱 namespace 與 receiver_check 證據。
- 點對點訊息映射為 `hail://agent/<alias>/inbox`，舊 client 無感。
- cloud relay 成為跨 scope federation 點：cursor gap-fill 補送、per-namespace 順序、gate 放行才出境。
- trackman 分散式協作的事件詞彙（`track.proposal.created`、`track.review.requested`、`track.review.verdict`、`track.stage.claimed`、`track.stage.released`、`track.wait.changed`）成為第一個 domain 外掛，不另起爐灶。
- reconciler 定期比對 git/PR 產物與事件帳本，抓「做了事沒敲門」的漏帳（借 TadMSTR）。

## 落地順序

1. **信封 + 命名空間 + publish/subscribe**，含點對點相容層與詞彙註冊表。
2. **track domain 外掛**：詞彙、router（敲門轉發）、gate（credential 掃描 + allowlist），驗證外掛模型。
3. **capability 路由訂閱**：agent 宣告能力標籤訂閱，發布者按能力找人；vaxora-main 以此入網驗收。
4. **hash chain + reconciler**：稽核閉環，verify 工具與漏帳報告。

每階段以真實客戶端驗收（比照 1.1.0/1.2.0 模式）：自動回覆延遲、冪等重送、unacked 清理、gate 拒絕案例、未宣告型別曝光。

## 風險與克制

- **詞彙蔓延**：namespace 註冊需 owner 與詞彙表審查；未宣告型別曝光但不自動收編，宣告了錯字等於把 gate 變橡皮圖章。
- **權限模型過早複雜化**：先只有 scope + allowlist + gate，不做通用 ACL 語言。
- **外掛 SDK 誘惑**：handler 只做四種形態與 manifest，不做通用 plugin SDK；新形態需 proposal。
- **喚醒成本**：agent seat 訂閱是模型 turn 成本，manifest 必須宣告喚醒條件（pattern + 過濾），routine 能做的不要喚醒模型。
- **與 trackman 邊界**：hail 只載事件與指標，協作語意（stage 狀態、review gate、claim lease）留在 trackman，不複製進匯流排。

## 定義、控管與變數引用

Extension 平台能否長期運作，取決於三層機制：registry 管「什麼存在」、manifest 管「誰能做什麼」、引用分級管「值如何流動」。每一層的變更都是事件、都在帳本裡，控管本身可稽核——這是與一般 plugin 系統最大的差別。

### 定義：namespace registry

每個 namespace 在註冊表裡是一筆宣告，不是隨意字串：

```yaml
ns: hail://local/track
owner: hail-main
vocab: [stage.proposal.created, stage.claimed, review.requested, review.verdict, wait.changed]
schema: dev/schemas/track-event.json   # payload_ref 形狀
delivery: ordered
retention: 90d
```

- 註冊走事件：`hail://local/registry/namespace.declared`，註冊表是帳本投影，可稽核誰何時開了什麼 namespace。
- 詞彙單一定義、版本化：vocab 變更發 `registry/vocab.amended`，舊事件型別標 deprecated 保留一版，不靜默刪除。
- 未宣告型別：publish 時不拒絕，強制路由到 `hail://local/registry/undeclared` 曝光並通知 owner；連續出現達門檻才建議收編，收編需人工——宣告錯字等於把 gate 變橡皮圖章。
- Schema 只管 payload_ref 形狀，不管正文；正文真相在 git，匯流排只驗指標完整性。

### 控管：handler manifest 與權限

```yaml
handler: track-review-router
kind: router            # router | routine | agent-seat | gate
subscribes: ["hail://local/track/review.requested"]
publishes: ["hail://agent/hail-main/inbox"]
scope: local            # 跨 scope 需 gate 放行
wake: never             # never | on-match | always
idempotency: ask_id
failure: dead-letter
owner: hail-main
```

- **最小權限**：handler 只能 publish manifest 宣告的 namespace，越界 publish 被 gate 拒絕並記錄——facade allowlist 的 handler 版。
- **註冊分級**：routine/router 可自助註冊，先 shadow 模式（只記錄不投遞）觀察一輪再 enforce；agent-seat 需 owner 核准（喚醒是成本）；gate 需 fleet owner 核准（攔截權是最高權限）。
- **生命週期**：handler 有 heartbeat 與 last_activity，dark-reader 偵測（訂閱了但沒在消費）自動浮出；停用是事件不是刪除，歷史可查。
- **衝突規則**：同 pattern 多 handler 並行是常態（廣播）；gate 鏈有順序，manifest 宣告 priority，順序寫進註冊表不靠啟動次序。

### 變數引用：三種引用、三種信任

核心原則：**引用分級，值不進信封**。

1. **指標引用** `{{ref:repo/branch/sha}}`：payload_ref 欄位，handler 展開時去來源系統（git）取真相。信封只帶指標。
2. **事件引用** `{{event:<id>.payload_ref.stage}}`：引用先前事件欄位做鏈式觸發（如 review.verdict 引用 proposal 的 stage）。展開時查帳本；引用不存在或已過 retention 則 fail-closed 並發 dead-letter，不用空值蒙混。
3. **環境引用** `{{env:HOME}}` / `{{secret:<name>}}`：secret 永不進信封與帳本，只在 handler 執行當下由本機 vault 注入；manifest 必須宣告需要的 secret 名稱，gate 檢查宣告與實際取用一致。

模板展開規則：只允許在 manifest 宣告的欄位展開、展開結果有長度上限、展開失敗是事件（`handler/expansion.failed`）不是靜默空字串。事件正文裡的 `{{...}}` 不展開——只有宣告欄位展開，外部資料不能變成指令，這是防 prompt injection 的關鍵。

### CLI 介面

```bash
hail ns declare --file track.yaml
hail ns ls
hail ns vocab hail://local/track
hail handler register --file review-router.yaml --shadow
hail handler promote review-router --enforce
hail handler ls --dark   # 列出訂閱了沒在消費的 handler
```
