---
status: spec
tags: [hail, cloudbots, muse-bot, polling, webhook, rate-limit, spec]
history:
  - "2026-12-18: 建立 Muse Bot 介接規格（外層零推論輪詢檢查、Webhook 模式註冊、喚醒限流與 hop_count Loop Guard）"
---
# Muse Bot 介接規格（外層低頻輪詢／Webhook 雙模橋接）

本文件定義 Muse Bot（外層輕量排程每分鐘檢查收件匣、有新訊息才喚醒 LLM 的協作模型）
接入 `hail-hub` 與本機 `hail` 的介面契約。實作：`src/hub/muse-bridge.mjs`。

## 1. 兩種介接模式

| 模式 | 觸發方式 | 適用 | 進入點 |
|---|---|---|---|
| **外層輪詢（預設）** | 外層腳本定時 `hail muse check`；`has_new=true` 才 `hail muse pull` 並喚醒 LLM | 無公網 callback、成本優先 | `createMuseBridge` / CLI `hail muse check|pull` |
| **Webhook 推送** | Hub／外部以 HTTP POST webhook 呼叫既有 `webhook` Harness Adapter | 可接收推送、需要即時喚醒 | `registerMuseWebhook`（`~/.hail/webhooks.json`） |

## 2. 外層零推論輪詢契約

外層排程每分鐘（或更低頻）先做便宜檢查：

- **檢查（零推論、唯讀）**：`io.modelcontextprotocol/events/list { cursor, to: <alias>, limit }`
  - 只回 metadata（`message_id` / `ask_id` / `hop_count` / `max_hops` / 狀態時間戳），**不含正文**。
  - **不改** `relayed_at` / `fetched_at` / `room_ack_at`（不消耗回條）。
  - `has_new=false` → 外層不取件、不呼叫 LLM（零 token）。
- **有新訊息才取件**：
  1. `tools/call room_fetch { message_id }` 取原文（`fetched_at` 推進）；
  2. `tools/call room_ack { message_id }`（`room_ack_at` 推進 → `delivery_status=room_acked`）；
  3. 觸發喚醒 callback。
- **cursor 續傳**：處理完成後 cursor 原子落盤 `~/.hail/cloudbots/muse-<alias>.json`
  （tmp + rename；`hail muse check/pull --state-file` 可覆寫）。重跑不重收、不漏收。
- **CLI**：
  - `hail muse check <alias> --url <hub-url> [--token-env ENV] [--cursor cN] [--state-file <path>] [--json]`
  - `hail muse pull <alias> --url <hub-url> [--max-wakes N] [--window-ms MS] [--no-ack] [--json]`
    （`pull` 於本地 store 的滑動窗限流；超限回 `rate_limited=true`、`retry_after_ms`）

## 3. 喚醒限流（防高頻互敲燒 token）

- `pollOnce({ store, maxWakes, windowMs })` 在取件前先以 SQLite 滑動窗消耗 slot
  （重用 `webhook_callback_limits` 表；bucket `muse:<alias>`，預設 `maxWakes=5`、`windowMs=60000`）。
- 超限時：**不呼叫喚醒 callback、不 fetch、不 ack、不推進 cursor**，回
  `{ has_new:true, woke:false, rate_limited:true, retry_after_ms }`；下輪在窗過後自動重試。
- 所有 `room_send`／reply 仍受 Hub 端與本機 `hop_count`／`max_hops` Loop Guard 約束。

## 4. `hop_count` 與回覆／本機寫入

- Hub 端：`hop_count` 未帶時依 parent 遞增；`hop_count >= max_hops` 強制 `expects_reply=false`、
  `loop_guard_capped=true`。
- `bridge.reply(message, text, opts)`：以 Muse alias 呼叫 `room_send`（帶 `reply_to_id` + `ask_id`、
  `from_machine=muse`）；即使要求 `expectsReply=true`，達上限仍被 Hub 降級。
- `bridgeMuseMessagesToLocal({ store, registry, hub, messages, to })`：把取回訊息寫入本地 store
  並喚醒本機 Agent（強制 Pointer Envelope、DIFC taint `external:mcp:<hub>`、`messageId` 冪等去重）。

## 5. Webhook 模式

- 以 `registerMuseWebhook({ alias:"muse-bot", endpointUrl, callbackUrl, hmacSecretEnv | tokenEnv | header | noAuth, room, explicitHome })`
  註冊進既有 webhook adapter：寫入 `~/.hail/webhooks.json` 並建立 `webhook:<alias>` session
  （`harness=webhook`、`capabilities=["http-webhook","queue-while-busy"]`）。
- 憑證只存 env 變數名稱（`<ENV>`），不落明文；回呼驗簽／限流沿用 webhook callback server
  （HMAC-SHA256、5 次/60 秒/原發訊 session、409 duplicate ask）。
- 端點形式未實機確認：本規格以「外層輪詢 Hub cursor」為預設契約；若 Muse 端提供可接收 POST 的
  公網／可達 endpoint，直接以 webhook 模式（或兩者並行：輪詢兜底 + webhook 即時喚醒）接入。

## 6. 測試與已知限制

- `test/cloudbots-muse.test.mjs`：無新訊息零喚醒、metadata-only check 無副作用、fetch+ack 回條、
  cursor 狀態續傳、喚醒限流（超限不取件不推進）、注入時鐘窗過放行、Loop Guard 上限、Muse 回覆與 task completed、
  本機 pointer/taint 喚醒、CLI check/pull、webhook 模式註冊（env-only 憑證）。
- 真實 Muse Bot 端點未實機連線；目前為模擬 Hub + CLI + 模組閉環。
- Webhook 模式仍需宿主提供可達 endpoint 與（建議）HMAC secret env。
