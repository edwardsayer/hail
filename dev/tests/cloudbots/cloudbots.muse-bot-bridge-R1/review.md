# 審查 cloudbots.muse-bot-bridge R1（commit 5945461）

- gate-verdict: PASS
- gate-reviewed-rev: 5945461d67d321073e1a071d4ad309fb034f4dd5

## 範圍

- 受審差異：產品 commit `5945461`（相對 `ba13e04`）：`src/hub/muse-bridge.mjs`、`bin/hail.mjs`（`hail muse check|pull`）、`dev/specs/cloudbots.muse.md`、`test/cloudbots-muse.test.mjs`。
- 對照契約：`dev/specs/cloudbots.muse.md`、Stage `cloudbots.muse-bot-bridge` DoD、TRACK-cloudbots 限制。
- 不在範圍：真實 Muse Bot 端點（形式未實機確認）；其他 stage 檔案。

## Review（逐項）

| 項目 | 結論 | 證據 |
|---|---|---|
| Correct（正確性） | PASS | `node --test test/cloudbots-muse.test.mjs` 2/2 通過：無新訊息 `check()`/`pollOnce` 零喚醒、`events/list` metadata 不含正文且不改回條狀態；有新訊息才 `room_fetch`+`room_ack`、cursor 落盤 `~/.hail/cloudbots/muse-<alias>.json` 並可續傳；`reply` 經 `room_send` 自動完成 task。 |
| Security（安全邊界） | PASS | SQLite 滑動窗喚醒限流（bucket `muse:<alias>`，預設 5/60s）：超限不取件、不 ack、不推進 cursor 並回 `retry_after_ms`；`hop_count` 達 `max_hops` 時 Hub 與本機皆降級 `expects_reply=false`；本機寫入採 Pointer Envelope + `external:mcp:<hub>` DIFC taint；webhook 模式憑證只存 env 變數名（`MUSE_WEBHOOK_SECRET`）。 |
| Tests（測試充分性） | PASS | 覆蓋零推論檢查、不重複喚醒、限流超限與注入時鐘窗過放行、Loop Guard 上限、本機 pointer/taint 喚醒、`hail muse check|pull` CLI、webhook 模式註冊；全量 135/135 通過（19 檔）。 |
| Contract（與 spec／DoD 一致） | PASS | 外層輪詢／Webhook 雙模、`room_ack` 回條、喚醒限流與 `hop_count` 防護與 `dev/specs/cloudbots.muse.md` 一致；無明文憑證入 repo。 |

## Findings

無阻断 finding。

## 風險與殘餘

- Muse Bot 實際介接端點形式未實機確認；預設採外層輪詢 Hub cursor 契約（`hail muse check|pull`），Webhook 模式沿用既有 webhook adapter 註冊（已於 `dev/specs/cloudbots.muse.md` §5 記錄）。
- CLI `hail muse pull` 於本地 store 做限流（需可寫 `HAIL_HOME` DB）；純唯讀環境需以模組方式自帶 store 或停用限流。
- 建議動作：PASS
