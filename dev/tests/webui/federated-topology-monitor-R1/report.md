# 測試與 DoD 證據報告 — webui.federated-topology-monitor（R1）

- 日期：2026-12-17
- Branch／worktree：`feat/webui` @ `D:\GitDev\hail-wt-webui`
- 基底：master `5d154b2`（已含 `remote.mcp2cli-transport`、`remote.cloud-relay-hub`、`cloudbots.webhook-adapter`）
- 授權：2026-12-17 22:39 使用者指令「cloudbots，webui -- 續作」（`authorized_through: local_integration`）

## 做了什麼

1. `src/webui/telemetry.mjs`
   - `parseRelayFiles()` 改為內部完整解析（保留 `pending_acks` id set 供 `room_ack` 推導，不進 API）；公開投影 `{hub, machine, last_cursor, updated_at, age_ms, pending_ack_count}`，`hub`／`machine` 套 `redactText`；`pending_acks` 清單不外洩。
   - `buildTopology()`：`hub` 由 relay 狀態檔 feature-detect 推導（`available`／`status`／`cursor`=最新 `last_cursor`／`updated_at`／`age_ms`／`reason`；無狀態檔時 reason 依 mcp 機器設定區分）；遠端 host 加 `hub`（mcp）、配對 `relay`、`reachable`，gateway 只讀 `gateway.json` 的 `hosts[<id>]`／`<id>` 條目（remote 不繼承 root 設定），狀態推導 `online`／`offline`／`configured`；`cloudbot:webhook` 依 harness registry `webhook` adapter 與 `listWebhooks()` 投影 `available`／`configured_count`／`aliases`（不含 endpoint／auth env），其餘三 cloudbot `available:false` 附對應 stage reason，`rate_limit:null`；edges 依 host gateway／relay 狀態推導 `active`／`offline`／`unavailable`；`sources.cloudbots` 依 cloudbot.available 推導。
   - `mapReceipt()` 新增 `room_ack_reached`（由 relay `pending_acks` 反推：relayed＋fetched＋relay 可讀＋id 不在任一 pending 中）；`timelineFor()` 擴為固定八階（sent／queued／queued_at_relay／relayed_at／accepted_by_transport／fetched_by_agent／room_ack／replied）；列表與單筆皆套用。
   - `relays()` 端點僅輸出公開投影，不外洩 `pending_acks`。
2. `src/webui/public/views/topology.js`、`ui.js`
   - HubBox 文案改為動態（`cursor … · ok` vs `unavailable`／`尚未觀測 relay cursor`）；CloudbotBox 顯示 `configured_count`；HostHeader 支援 `mcp · hub` 與 relay cursor 摘要；drawer 顯示 host 的 `hub`／`reachable`／`relay`、hub 的 `status`／`updated_at`、cloudbot 的 `configured_count`／`aliases`／`rate_limit`；表格與欄標題文字改為「可用／未連線（hub）／未實作（cloudbot）」；移除「MVP 未實作」等誤導文案。
3. `src/webui/public/views/messages.js`、`theme.css`
   - 八階時間軸（新增 `queued_at_relay`／`relayed_at`／`room_ack`），`CURRENT_STAGE` 對齊；metadata 新增 `room_ack_reached`；時間軸 CSS 改 4 欄 × 2 列（8 階段），於第 4n 階截斷連接線。
4. `dev/specs/webui.dashboard.md`
   - §3.3（hub／hosts／relay／cloudbots／edges／sources）、§3.4（`room_ack_reached`）、§3.5（八階 timeline＋room_ack 推導）、§3.7（relays 投影）、§4.4（relay／webhook 脫敏邊界）、§6.2／§6.3（drawer／時間軸 UI）、§8（A8／A10 更新、新增 A13）、實作現況與限制同步。
5. `dev/origin-journey.md` 里程碑與測試基線更新。
6. `test/webui.test.mjs` 更新既有斷言並新增 1 個整合測試（federated topology／relays／hub／cloudbots／八階 timeline／room_ack 推導／秘密不外洩）。

## 驗證結果

| 指令 | 結果 |
|---|---|
| `node --test test/webui.test.mjs` | PASS（12/12） |
| `node --test test/*.test.mjs` | PASS（123/123，17 檔） |
| `node --check src/webui/telemetry.mjs`（及修改之 public JS） | PASS |
| `node dev/prototypes/webui-dashboard/selfcheck.mjs` | PASS（160/0，REV `65bc398b8f54` 未變） |

## DoD 對照

- **遠端節點或 Hub 斷線時，UI 誠實呈現降級／離線狀態而不阻塞本機面板**：gateway 快照 `offline` → host `status:"offline"`、relay edge `offline`（label `queued_at_relay ×N`）、direct edge `offline`；無 relay 狀態檔 → hub `available:false`＋`reason`、edges 仍完整 `unavailable` 虛線；WebUI 不主動 spawn ssh／mcp2cli 探測，請求不阻塞。
- **`node --test test/*.test.mjs` 全數通過**：123/123 PASS。

## 已知限制／後續

- `room_ack` 無本機時戳，僅由 relay `pending_acks` 推導（relay 狀態檔缺失時退回 false）。
- `cloudbots.openai-dot-mcp-events`／`claude-duet-mcp-tasks`／`muse-bot-bridge` 仍未實作，節點維持 `available:false`；`rate_limit` 無資料來源固定 `null`。
- 本階段可見文字與時間軸階段數相對鎖定原型 v2 有 spec 授權的演進（federated 階段需求），待盲審與 drift 記錄。

## R2（2026-12-17）：盲審修正

初審（rev `eb1fed3`）結果 PASS-with-risk：1 P1＋4 P2。已修正：
- **P1**：`server.mjs` `semanticPayload` 差異指紋遞迴忽略時變欄位 `age_ms`（事件 payload 仍帶最新值），relay 狀態存在時 SSE 不再每 tick 重送 `topology`；新增測試鎖住；spec §3.8 補述。
- **P2**：`configured_count` 改用 `listWebhooks(homeDir).length`（不再因 alias 缺失漏算）；`cloudbot:webhook` 之 `available` 需 adapter 註冊且 `configured_count > 0`（未配置時 available:false、`serves` edge unavailable、`sources.cloudbots:"unavailable"`，誠實空狀態），spec §3.3/§8 A10 同步；UI host drawer relay age null-safe、cloudbot aliases 空清單顯示「—」；deployment 延伸來源 relays 文案「未實作」→「未連線」；`room_ack` 階段標籤改「room_ack（推導）」；spec §3.3 範例補齊 duet/muse 欄位、§6.3 補八階 4×2 欄說明。
- 修正後：`test/webui.test.mjs` 12/12 PASS；全量 123/123 PASS；報告與 STAGE 同步。
