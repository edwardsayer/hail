# 審查 cloudbots.claude-duet-mcp-tasks R1（commit ba13e04）

- gate-verdict: PASS
- gate-reviewed-rev: ba13e047d9d024685573e4af3246175b3affc1c0

## 範圍

- 受審差異：產品 commit `ba13e04`（相對 `72563ac`）：`src/hub/protocol.mjs`（`tasks/wait`、status 驗證）、`src/hub/tasks-client.mjs`、`src/hub/task-bridge.mjs`、`src/adapters/transport/mcp.mjs`（`watchTaskViaMcp2cli`）、`dev/specs/cloudbots.duet.md`、`test/cloudbots-duet.test.mjs`。
- 對照契約：`dev/specs/cloudbots.duet.md`、Stage `cloudbots.claude-duet-mcp-tasks` DoD、TRACK-cloudbots 限制。
- 不在範圍：真實 Claude Duet 服務端連線（無憑證）；其他 stage 檔案。

## Review（逐項）

| 項目 | 結論 | 證據 |
|---|---|---|
| Correct（正確性） | PASS | `node --test test/cloudbots-duet.test.mjs` 2/2 通過：`tasks/wait` 長等待（terminal 立即回、無進展逾時 `timed_out=true`）、`tasks/update` 非法 status 拒絕、`runLoop` 認領→取件→完成→`room_ack`、已完成 task 不重複消費、`reply` 經 `room_send` 自動 completed、`hop_count` 遞增與上限降級。 |
| Security（安全邊界） | PASS | 完成回呼以 `dispatchMessage` 寫入本機：sender `harness=remote`、taint `external:mcp:<hub>`、強制 Pointer Envelope、`messageId` 冪等去重；重跑 `watchTaskAndWakeLocal` 不重複喚醒；tainted session 外流被 DIFC `ifc_flow_blocked` 攔下。 |
| Tests（測試充分性） | PASS | 覆蓋長等待／逾時／續掛迴圈／重複通知去重／`reply`／Loop Guard 上限／`mcp2cli watch --task` mock 閉環與 DIFC；全量 135/135 通過（19 檔）。 |
| Contract（與 spec／DoD 一致） | PASS | `task-<ask_id>` 對應、terminal status、`tasks/wait`、`watch --task` 完成回呼橋接與 `dev/specs/cloudbots.duet.md` 一致；無明文憑證入 repo。 |

## Findings

無阻断 finding。

## 風險與殘餘

- 真實 Claude Duet 服務端未實機連線（已於 `dev/specs/cloudbots.duet.md` §6 記錄，以參考客戶端 + mock `mcp2cli watch --task` shim 模擬閉環替代）。
- `tasks/wait` 以 server-side 輪詢（預設 50ms）實作長等待，單一 HTTP 請求最長 60s；高併發部署需注意連線數，已於規格記錄參數。
- 建議動作：PASS
