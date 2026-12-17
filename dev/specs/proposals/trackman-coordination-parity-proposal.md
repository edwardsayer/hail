---
status: proposal
tags: [hail, proposal, trackman, coordination, whoami, liveness, receipt]
history:
  - "2026-12-16: 盤點 D:/GitDev/trackman/skills/track-* 所有 Orca 依賴觸點後，建立以 hail 全面承接的調整提案"
---
# 需求提案：以 Hail 全面取代 Trackman 中的 Orca 跨軌協作依賴

> 本文件為架構演進與需求提案（Proposal），紀錄對 `D:\GitDev\trackman\skills\track-*` 全量盤點後，若要在 `trackman` 中完全以 `hail` 取代 `orca` / `orca-collaboration`，`hail` 必須補強的能力契約與雙方責任邊界。現行已實作規格請以 [hail.architecture.md](../hail.architecture.md) 與 [adapters-status.md](../../adapters-status.md) 為準。

---

## 一、緣起與問題陳述

### 1.1 `trackman` 現況與跨宿主受限
目前 `D:\GitDev\trackman\skills\track-*` 在跨軌身分識別、owner 判定、活性投影與訊息協調上深度依賴 `orca.exe` 與 `orca-collaboration`（`orca-send.mjs`、`orca-list.mjs`、`orca-agentctl.mjs`）。這導致整套 `track-*` 工作流被綁定在 Windows Orca 桌面應用內，無法同等順暢地運行於 Herdr、普通終端、WSL 或跨主機環境。

### 1.2 `track-*` Skills 中所有 Orca 依賴盤點
經逐檔檢視 `D:\GitDev\trackman\skills\track-*`（包含 `track-system`、`track-master`、`track-autopilot`、`track-ingest`），共識別出 **6 類觸點**：

| 觸點 | `trackman` 原始檔案與呼叫方式 | `hail` 現況落差 |
|---|---|---|
| **1. 自身 Tab 身份** | `tab_track.py`（`ORCA_TAB_ID` → `orca terminal list`）與 `track-master`（`orca-send.mjs whoami`） | `hail reg` 會寫庫並更新別名，缺少**嚴格唯讀**的 `hail whoami --json` |
| **2. 全場清點與單一 Owner** | `pickup_reconcile.py --orca-owner`（合併 `orca-list.mjs` + `chats` 驗 `<prefix>-<track>`、`connected && writable`、排除同名多開 `conflict`） | `hail who --json` 會自動去重為 `<base>-2`，且未區分 `name_base` 與 `alive`/`is_default_name` |
| **3. 跨軌活性投影** | `track_liveness.py`（`orca agent list` 的 `state`/`updatedAt` ＋ `terminal list` 的 `lastOutputAt`） | `hail` 的 `last_seen_at` 是心跳時間而非活動時間，且 `status` 少有更新 |
| **4. 協調收發、防乒乓與送達階梯** | `track-master` / `coordination.md` / `track-autopilot`：`orca-send.mjs send --body-file`、`orchestration check`、`verify`（`sent` → `seen` → `accepted`）、`ACK <id> recorded` | `hail` 的 `--file`、`drain --mark-read` 與 `expects_reply="false"` **已優於 Orca**；但缺單筆查訊指令 `hail msg <id>`、誠實 `delivered_at`/`read_at` 分離與結構化 `--json` 錯誤 |
| **5. 跟催前探測** | `coordination.md` / `track-autopilot`：`orca-agentctl.mjs probe` / `stall` 確認對方真閒置且無卡點 | 需對應 [peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md) 之 `hail peek` 與細粒度 `status` |
| **6. Codex Autopilot 定時回呼** | `track-autopilot/scripts/scheduler.py`：`ORCA_TAB_ID`/`ORCA_PANE_KEY`/`orcaSessionId` 綁定 + `composer_empty` 刮字 + `orca terminal send` | 需對應 [scheduled-callback-and-macro-proposal.md](scheduled-callback-and-macro-proposal.md) 的安全排程回呼 |

---

## 二、設計概念與核心思考

### 2.1 `hail` 的優勢與轉換槓桿
以 `hail` 取代 Orca 的協作面，不只是「一對一平替」，而是能直接消滅 `trackman` 目前三類複雜度：
1. **消除人造防乒乓規約**：`coordination.md` 目前必須要求 Master 收到 `[track-plan 通知]` 時人工回一句 `ACK <id> recorded` 來擋無限循環；改走 `hail send`（`expects_reply="false"`）＋ Router 層 `hop_count` / `broadcast_ping_pong_blocked` 後，從傳輸協議層即保證不會乒乓。
2. **消除 `chat` vs `terminal` 兩套對齊補丁**：`orca-send.mjs` 必須辛苦維護 `terminals` 與 `chats` (`orca_session_id:`) 兩套查詢、`verify` 邏輯；在 `hail` 裡，Terminal 與 Chat UI / ACP 全部抽象為同一張 `sessions` 表，收發 API 完全一致。
3. **跨宿主與跨機通用**：`trackman` 只要改接 `hail`，即可同時支援 Orca、Herdr、普通終端與 `hail connect` 遠端開發機。

### 2.2 必須畫清的系統邊界
**`hail` 是通訊、狀態與觀測總線，不是視窗／Worktree 管理器。**
* 「開啟新分頁、建立 Git Worktree、控管未註冊 `hail` 的純 shell/dev-server 視窗」仍屬於外層宿主（Orca / Herdr / 人類操作）的責任。
* 本提案聚焦於讓 `hail` **100% 承接 `track-*` 所需的所有多 Agent 協調、身份、活性與送達驗證契約**。

---

## 三、架構總覽

```mermaid
flowchart TB
    subgraph Trackman["trackman Skills (去 Orca 化介面層)"]
        TT["tab_track.py<br/>hail whoami --json"]
        PR["pickup_reconcile.py<br/>hail who --all --json"]
        TL["track_liveness.py<br/>hail who --json (last_activity_at)"]
        TM["track-master / autopilot<br/>hail send/ask/msg/peek/drain"]
    end

    subgraph HailEnhancements["Hail 需補強之契約能力"]
        WHOAMI["唯讀 hail whoami"]
        WHOMETA["who 暴露 name_base / alive / is_default_name"]
        MSGAPI["hail msg &lt;id&gt; + 分階段時間戳"]
        JSONERR["--json 結構化錯誤碼"]
        ACT["last_activity_at + peek"]
    end

    TT --> WHOAMI
    PR --> WHOMETA
    TL --> ACT
    TM --> MSGAPI & JSONERR & ACT
```

---

## 四、演進路線

1. **階段一（P0 — 身分、查信與錯誤契約對齊）**：
   * 實作 `hail whoami --json`（嚴格唯讀）、`hail who --json` 補齊 `name_base`／`alive`／`is_default_name`、實作 `hail msg <id> [--json]` 與多階段送達時間戳、補齊 `--json` 結構化錯誤。
   * **里程碑效果**：`tab_track.py`、`pickup_reconcile.py`、`track-master` 發信/收信/對帳可開始切換至 `hail`。
2. **階段二（P1 — 真實活性與現場探測對齊）**：
   * 落地 `last_activity_at` 與 Hook/Bridge 狀態更新（見 [peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md)）及 `hail peek`。
   * **里程碑效果**：`track_liveness.py` 與 `track-master` 跟催前 `probe`/`stall` 檢查可完全脫離 `orca.exe` 與 `orca-agentctl.mjs`。
3. **階段三（P2 — 排程回呼整合）**：
   * 落地輕量排程回呼機制（見 [scheduled-callback-and-macro-proposal.md](scheduled-callback-and-macro-proposal.md)），讓 `track-autopilot` 跨 Harness（不再僅限 Windows Orca Codex）運作。

---

## 五、各特性建議作法

### 5.1 嚴格唯讀的 `hail whoami [--json]`
* **目的**：取代 `orca-send.mjs whoami` 與 `tab_track.py` 的 `ORCA_TAB_ID` 反查。
* **作法**：
  * 僅呼叫 `resolveIdentity()` 並查詢既有 `sessions` row（若已存在則帶出實際已分配的 `name` 與 `name_base`，否則帶出解析建議名），**禁止寫入或建立 SQLite row**。
  * 輸出欄位：`session_id`、`name`、`name_base`、`name_is_default`、`harness`、`workspace_type`、`workspace_target`、`id_source`、`pid`、`pid_source`、`registered: boolean`。
  * **注意**：即使目前環境沒有 `hail.db`（尚未註冊過），在非 `--home` 隔離測試下仍能正確讀取宿主 tab 名供 `tab_track.py` 推導 `<prefix>-<track>`。

### 5.2 `hail who [--all] --json` 補齊 Owner 判定欄位
* **解決別名碰撞遮蔽衝突問題**：
  * `hail` 為了讓 `hail send` 不撞名，會在第二個同名分頁自動加上 `-2`（例如 `moly-layout-2`）。但對 `pickup_reconcile.py` 來說，開了兩個都叫 `moly-layout` 的正式分頁**正是需要回報 `conflict` 的危險訊號**。
  * **作法**：`who --json` 每筆必須同時輸出 **`name_base`**（未加後綴的原始預設/設定名）與 **`name`**（唯一路由別名），以及 **`name_is_default`**、**`alive`（boolean）**、**`liveness_source`**（`pid` | `ttl` | `offline`）。
  * `pickup_reconcile.py` 即可用 `name_base == f"{prefix}-{track}"` 且 `alive == true` 精準判定 `self` / `active` / `conflict`，行為與 Orca 版完全一致。

### 5.3 `hail msg <message_id_or_ask_id> [--json]` 與誠實送達狀態
* **對應 `coordination.md` 五階梯**：
  * `track-master` 發完信（`sent`）後，會在 `followup` 或下次巡邏確認訊息有沒有進入對端（`seen`）或被回覆（`replied`）。
  * 如 [message-envelope-and-receipt-proposal.md](message-envelope-and-receipt-proposal.md)（Wave 1 核心契約）所定義，將「投遞給中介／宿主（`accepted_at`：`codex queue` 受理、`hc send` 送出、`agy agentapi` 推送）」與「目標 Agent 實際讀走（`fetched_at` / `read_at`：`hail read`、`drain --mark-read`、`rewake`）」語意分層。
  * `hail msg <id> --json` 回傳單筆（或同 `ask_id` / `broadcast_id` 關聯列）的完整狀態與時間戳，取代 `orca-send.mjs verify`。

### 5.4 `--json` 結構化錯誤輸出（安全不重送契約）
* `trackman` 的核心鐵律是：**`submission_unknown` 絕不重送，`failed_before_send` 才可重試或修正**。
* **作法**：在 [bin/hail.mjs](../../../bin/hail.mjs) 當 `values.json === true` 且發生錯誤時，捕捉例外並輸出標準 JSON：
  ```json
  {
    "ok": false,
    "code": "target_not_found | broadcast_ping_pong_blocked | invalid_args | unknown_error",
    "retryable": false,
    "error": "..."
  }
  ```
  讓 `track-autopilot`／`track-master` 脚本不需用脆弱的字串比對判斷是否可重送。

### 5.5 活性欄位整合（對接 `track_liveness.py`）
* 搭配 [peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md) 的 `last_activity_at`、`status`（`working`/`tool`/`awaiting_human`/`idle`）與 `current_tool`，`who --json` 一併輸出這些欄位後，`track_liveness.py` 即可新增 `--source hail`（或直接以 `hail who --json` 取代 `orca agent list` + `orca terminal list` 兩階段 join）。

---

## 六、風險與參考資料

### 風險與遷移注意事項
1. **未註冊視窗的盲區**：若某軌主控終端開著卻從未執行 `hail reg`（也未安裝 `SessionStart` hook），`hail who` 會看不到它；需在 `track-ingest` / `track-master` 前置檢查或透過全域 `SessionStart` hook 確保每個會話自動註冊。
2. **`agy` / `codex` `consumeInbox` 語意落差**：在 `agy agentapi` 直投與 `codex queue` 下，CLI 受理成功不絕對等於模型已完成該輪；`coordination.md` 的 `accepted` 判定仍應保持現有原則（以磁碟 `STAGE` 新輪次或實際回覆／commit 為準）。

### 參考資料
* `D:\GitDev\trackman\skills\track-system\scripts\tab_track.py`
* `D:\GitDev\trackman\skills\track-system\scripts\pickup_reconcile.py`
* `D:\GitDev\trackman\skills\track-system\scripts\track_liveness.py`
* `D:\GitDev\trackman\skills\track-master\SKILL.md` 與 `reference\coordination.md`
* `D:\GitDev\trackman\skills\track-autopilot\SKILL.md` 與 `scripts\scheduler.py`
* 關聯提案：[cloud-relay-and-mcp-federation-proposal.md](cloud-relay-and-mcp-federation-proposal.md)、[peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md)、[scheduled-callback-and-macro-proposal.md](scheduled-callback-and-macro-proposal.md)
