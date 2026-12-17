---
status: proposal
tags: [hail, proposal, security, difc, delegation, t3-code, doctor, testing, plugins]
history:
  - "2026-12-16: 彙整 block/buzz (v0.5.30) 與 concord-mcp (v0.27–v0.29) 架構評析中可借鑑之安全邊界、診斷與插件標準，建立本提案"
---
# 需求提案：Hail 安全防洩漏邊界、T3 Code 喚醒整合與診斷／品質基礎設施

> 本文件為架構演進與需求提案（Proposal），彙整從 `block/buzz`（`v0.5.30`、`buzz-relay`、`ifc-core`、`NIP-OA`、`buzz-conformance`）、`Get-Concord-AI/concord-mcp`（`v0.27.0`–`v0.29.0`）以及 `agent-plugins.org` v1.0.0 提煉出的治理、安全邊界、診斷與測試基礎設施改進建議。（跨機中繼與 Fetch-by-ID 另見 [cloud-relay-and-mcp-federation-proposal.md](cloud-relay-and-mcp-federation-proposal.md)。）

---

## 一、緣起與問題陳述

隨著 `hail` 從本機單純傳字升級為支援 `@all` 廣播、規劃 `hail peek` 跨視窗讀取（[peer-inspection-and-activity-proposal.md](peer-inspection-and-activity-proposal.md)）、準備承接 `trackman` 多軌協作並規劃納入 T3 Code，三個系統級隱憂逐漸浮現：
1. **跨視窗資訊流洩漏（Prompt Injection → 廣播外洩）**：一旦 Agent A 讀取高敏 Room 訊息或 `peek` 完含有敏感憑證的 Agent B，若受外部文本誘導執行 `hail send @all` 或外發到公開頻道，目前 Router 層沒有阻斷機制。
2. **Room 隔離與權限粒度過粗**：目前 [router.mjs](../../../src/router.mjs) 的 `drainInbox()` 只依 `to_session` / `to_name` 撈取、所有註冊者預設權限完全對等（缺乏「只准發通知、不可回讀」的唯寫角色，也缺乏父子 Agent 委託邊界）。
3. **跨環境運維與併發品質盲區**：當使用者問「為什麼對方沒收到？」時，目前缺單一診斷工具檢查 `pi` bridge 版本漂移、`agy` endpoint 是否就緒、`claude` `rewake` 心跳是否正常；另外多工位併發狀態機（`dispatching`/`rewake`/`broadcast_suppressions`）也需要超越單點案例的驗證手段。

---

## 二、設計概念與核心思考

### 2.1 借鑑 `block/buzz`，但嚴守 `hail` 輕量邊界
* **不搬的東西**：`buzz-relay` 的 Postgres 17 + Redis 7 + S3 + Docker 伺服器堆疊、Git Forge 與 Voice Huddles 屬於重型團隊平台，與 `hail` 零依賴本機哲學相違。
* **要吸收的精髓**：
  1. **Router 層強制防禦，不靠模型自律**（延續 `hail` 現有的 `broadcast_ping_pong_blocked` 思路）：引入 `buzz` `ifc-core` 的輕量單向資訊流標籤（DIFC）、Room 硬隔離與 `Writer`（唯寫不讀）角色。
  2. **身分與委託分離**（`NIP-OA` 啟發）：保留子 Agent／遠端節點自己的 `session_id`，但由 `parent_session` 限制其可達範圍（`room`、`max_hops`、是否允許 `peek`）。
  3. **狀態機不變性回放驗證**（`buzz-conformance` 啟發）：用隨機交錯操作 + 不變性斷言抓出併發競態。

### 2.2 吸收 `concord-mcp` v0.29.0 實戰經驗（T3 Code + Doctor）
* **T3 Code 喚醒護欄**：參考 `concord-mcp` `#510`（`t3-thread.ts` + `wake-limit.ts`），喚醒休眠中的 T3 thread 必須：(a) 避開 `archived`/`settled`/`snoozed`，(b) 實作無鎖跨行程原子限流（防夜間喚醒迴圈），(c) 注入固定安全提示詞而非原話（防 T3 把他端訊息當成使用者指令）。
* **可達性診斷**：參考 `concord-mcp` `#508`（`session-diagnostics.ts`），診斷不能只看檔案在不在，而要看**目前活著的 Session 到底能不能收到訊息**。

---

## 三、架構總覽

```mermaid
flowchart TB
    Caller["發訊 / 讀取呼叫"] --> Policy["Router Policy Gate<br/>1. Room 隔離 & write-only 檢查<br/>2. DIFC Taint 檢查 (阻斷 @all 外洩)<br/>3. Parent Delegation 邊界檢查"]
    Policy --> Store[("SQLite WAL Store<br/>sessions + room_acl + taint_labels")]
    Policy --> WA["Workspace: T3 Code Adapter<br/>t3 thread show/send + wx 原子限流 + 固定 WAKE_TEXT"]
    Doctor["hail doctor"] --> Health["全面體檢:<br/>DB WAL / Hook 版本與舊殘留 / Pi Bridge 版本漂移<br/>Agy endpoint / Claude rewake .live / Workspace hostWake"]
```

---

## 四、演進路線

1. **階段一：可維運性優先 — `hail doctor`（對應 Backlog）**
   * 新增 `hail doctor [--json]`，解決當前最常見的實戰排查痛點（`pi` bridge 忘記重啟、`agy` 沒跑 `hail reg` 缺 endpoint、`claude` 無 `rewake` waiter 等）。
2. **階段二：T3 Code Workspace Adapter（對應 Backlog）**
   * 落地 `src/adapters/workspace/t3-code.mjs`，補齊 [AGENTS.md](../../../AGENTS.md) 與 [hail.architecture.md](../hail.architecture.md) 預留多年的第 5 個 Workspace Adapter。
3. **階段三：Router 安全治理（Room 隔離 / `Writer` / DIFC / 委託邊界）與 Trace 不變性測試**
   * 導入嚴格 Room 邊界、`--role writer`、輕量 DIFC taint 標籤防 `peek`/敏感訊息透過 `@all` 外洩，並為核心狀態機加上隨機交錯 Trace 驗證。
4. **階段四（按需）：對齊 `agent-plugins.org` v1.0.0 跨工具打包**
   * 若未來將 `hail` 的 Skill + Hooks 打包分發給其他支援插件標準的客戶端，直接採用 `agent-plugins.org` v1.0.0（根目錄 `plugin.json`、`skills/`、自訂擴充放入 `extensions["dev.hail"]`），不採 `buzz` 舊版頂層欄位寫法。

---

## 五、各特性建議作法

### 5.1 `hail doctor` Session 可達性與版本漂移診斷
* **版本標記**：由 `package.json` 取得目前 CLI 版本，讓 `pi` extension（寫入 `hosts/<sid>.json` 的 `bridge_version`）與各家 hooks 記錄版本。
* **檢查清單**：
  1. **本機基礎**：`hail.db` WAL 模式、可寫性與未讀數一致性。
  2. **各家設定檔健康度**：檢查 `~/.claude/settings.json`、`~/.codex/hooks.json`、`~/.gemini/config/hooks.json` 是否存在舊版 `hail register/drain` 殘留或語法異常。
  3. **在線 Session 逐一可達性報告**：
     * `pi`：檢查 `bridge_version` 是否落後目前 CLI（提示重啟 `pi`）。
     * `antigravity`：檢查 `~/.hail/hosts/<sid>.json` 是否有 `ls_address` / `csrf_token`（區分「僅 hook 保底」vs「已升級 `agentapi` 即時直投」）。
     * `claude-code`：檢查 `rewake/<hash>.waiter.live` 心跳是否在線或宿主是否具備 `herdr` `hostWake`。
     * `codex`：檢查 `codex` CLI 可執行性。
     * `jcode`：提醒若無 `JCODE_SESSION` 則需人工維持 `hail watch`。

### 5.2 T3 Code Workspace Adapter（`t3-code.mjs`）
* **偵測與讀狀態**：支援 `T3_THREAD_ID` / `T3CODE_HOME`；`hostWake()` 前先執行 `t3 thread show <threadId> --json --messages 0`，若 `archived || settled || snoozed` 直接回 `queued` 不打擾；若 `activeRunId !== null || pendingRequestCount > 0` 視為 `busy` 等待。
* **跨行程原子限流（`~/.hail/wake-limits/<hash>/`）**：
  * 使用遞增編號檔 `fs.writeFileSync(path, "", { flag: "wx", mode: 0o600 })` 達成無鎖跨行程互斥，強制限制同目標最小喚醒間隔（例如 60 秒）與每小時上限（例如 6 次），超過則回絕喚醒。
* **安全提示詞邊界**：送進 `t3 thread send <threadId> <notice>` 的文字永遠為固定提示（例如 `Automatic notice from hail: another agent sent a message to this session. Run hail drain --mark-read.`），絕不把對端原始文字當成 T3 使用者輸入送入。

### 5.3 Room 隔離、`Writer` 角色與輕量 DIFC（`ifc-core` 啟發）
* **嚴格 Room 隔離**：`drainInbox()` 與 `dispatchMessage()` 預設加上 `room` 匹配驗證（可選 `--cross-room` 顯式跨房或維持 `global` 向後相容）。
* **`Writer`（唯寫）角色**：`hail reg --role writer` 註冊的 session 只能 `send`（可用於 CI／建置監控腳本），在 Router 與 CLI 層直接拒絕其呼叫 `drain`、`tail` 與 `peek`。
* **輕量 DIFC Taint 保護**：
  * 若一個 Room 或 Session 標記了機密標籤（例如 `confidentiality: "restricted"` 或 `scope: "project-a"`），當某個 Session 透過 `drain` 或 `peek` 讀取了該來源內容後，Router 在該 Session 記錄對應的 `taint_labels`。
  * 當帶有任何 `taint_labels` 的 Session 嘗試執行 **`hail send "@all"`** 或把訊息發給**不含該允許標籤的公開／跨專案對象**時，Router 直接攔截回傳 `{ filtered: true, reason: "ifc_flow_blocked" }`（需顯式人工授權旗標才可放行）。

### 5.4 委託邊界（`NIP-OA` 啟發）與 Trace 不變性測試
* **子 Session 委託約束**：支援 `hail reg --parent <sid> --allow-rooms <r> --max-hops <n> [--no-peek]`，寫入 `sessions` 的 `delegation_json`，由 Router 強制執行（特別適用於未來遠端 `connect` 或多代理子任務派工）。
* **狀態機 Trace 測試（`buzz-conformance` 啟發）**：在 `test/` 新增隨機序列測試，交錯呼叫 `dispatchMessage`、`hook`、`rewake`、`SessionEnd`、`resetAgent` 與 `markMessageRead`，並在每步之後斷言全域不變性（例如：`unread_count` 恆等於實質未讀筆數、已讀訊息絕不重複被 hook 與 queue 兩次消費、被取代的 `rewake` waiter 絕不吃掉訊息、別名大小寫正規鍵永不重複）。

---

## 六、風險與參考資料

### 風險與注意事項
1. **向後相容性**：`hail` 現有使用者多跑在預設 `global` room；Room 硬隔離與 DIFC 標籤應設計為「對未標記 `global` 維持現行無痛體驗、對顯式標記 `restricted`／專屬 room 啟用嚴格檢查」，避免破壞現有工作流。
2. **T3 Code CLI 版本依賴**：需以實際本機可取得的 `t3` CLI 輸出驗證 `t3 thread show --json` 欄位，未安裝 `t3` 時應優雅降級。

### 參考資料
* **Buzz (`block/buzz`)**：`D:\GitDev\agent-coder\docs\buzz-notes.md`（基於 `v0.5.30`、`1736819`；含 `crates/ifc-core`、`docs/nips/NIP-OA.md`、`crates/buzz-conformance`、`VISION_REMOTE_AGENTS.md`）
* **Concord (`Get-Concord-AI/concord-mcp`)**：`v0.27.0`–`v0.29.0`（`#510` `src/cloud/t3-thread.ts` & `wake-limit.ts`、`#508` `src/config/session-diagnostics.ts`）
* **Agent Plugins 規範**：`agent-plugins.org` v1.0.0（由 `ac-main` 彙整於 `orca` 對話記錄）
* **Hail 既有待辦與規格**：[backlog.md](../../backlog.md)、[adapters-status.md](../../adapters-status.md)、[cloud-relay-and-mcp-federation-proposal.md](cloud-relay-and-mcp-federation-proposal.md)
