# 審查 cloudbots.openai-dot-mcp-events R1（commit 72563ac）

- gate-verdict: PASS
- gate-reviewed-rev: 72563acaa59ed4f5f07aee8539597ba4c27263ab

## 範圍

- 受審差異：`ba13e04` 之前的產品 commit `72563ac`（相對基線 `72eba4b`）：`src/hub/events-client.mjs`、`src/hub/server.mjs`（mcpToken）、`src/hub/protocol.mjs`、`bin/hail.mjs`、`dev/specs/cloudbots.dot.md`、`test/cloudbots-dot.test.mjs`。
- 對照契約：`dev/specs/cloudbots.dot.md`、Stage `cloudbots.openai-dot-mcp-events` DoD、TRACK-cloudbots 限制。
- 不在範圍：真實 ChatGPT/Dot 遠端 MCP 連線（無可用憑證／帳號）；其他 stage 檔案。

## Review（逐項）

| 項目 | 結論 | 證據 |
|---|---|---|
| Correct（正確性） | PASS | `node --test test/cloudbots-dot.test.mjs` 2/2 通過：subscribe/poll 門鈴只含 metadata、`room_fetch` → `room_ack` 推進回條、`reply_to_id`/`ask_id` 回覆使 `task-ask-dot-1` completed、`hop_count` 遞增 1→2、cursor 補收不重不漏。 |
| Security（安全邊界） | PASS | `/mcp` 可選 `mcpToken`（`Authorization: Bearer` 或 `x-hail-token`）未帶／錯誤回 401；`/health` 不受限且只回報 `mcp_auth` 模式；憑證只經 env（`HAIL_HUB_MCP_TOKEN`／`--mcp-token-env`）；Dot 主動發訊經 mcp relay 入本機強制 Pointer Envelope 與 `external:mcp:<hub>` DIFC taint，tainted session 外流被 `ifc_flow_blocked` 攔下。 |
| Tests（測試充分性） | PASS | 認證邊界、門鈴不含正文、fetch/ack、task 完成、Loop Guard 上限降級、離線補收、本機喚醒與 taint 均有斷言；全量 135/135 通過（19 檔）。 |
| Contract（與 spec／DoD 一致） | PASS | Pointer Envelope → `room_fetch` → `room_ack` → `room_send` 生命週期、`hop_count` Loop Guard 與 `dev/specs/cloudbots.dot.md` 一致；無明文憑證入 repo。 |

## Findings

無阻断 finding。

## 風險與殘餘

- 真實 ChatGPT/Dot Remote MCP 端點未實機連線（已於 `dev/specs/cloudbots.dot.md` §5 記錄，以模擬 MCP Events Client + 本機 mcp relay 端到端測試替代）。
- `mcpToken` 為可選（預設未設定時 `/mcp` 開放），正式部署須設定 `HAIL_HUB_MCP_TOKEN`；已在規格與 `/health` 明示。
- 建議動作：PASS
