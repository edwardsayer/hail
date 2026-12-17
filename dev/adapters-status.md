# hail Adapter 支援狀態

> 最後更新：2026-12-17（**依程式碼逐檔核對**，含 Transport adapters、`webhook` adapter 與 `readScreen`/`readTranscript`，非依文件推測）
> 對應版本：`package.json` 0.1.0
> 重新驗證：`node --test test/*.test.mjs`、`node bin/hail.mjs adapters list`、`node bin/hail.mjs workspaces list`

本文件是「現在到底支援到哪」的單一入口。架構與設計理由見 `dev/specs/hail.architecture.md`；本文件只描述**實作現況與缺口**。

---

## 1. Harness adapters（Agent 端）

### 1.1 身分與存在感

| adapter | 偵測 marker | session id 來源鏈（前 3 順位） | host PID 來源 | capabilities | presence 由誰維持 |
|---|---|---|---|---|---|
| `pi` | `PI_SESSION_ID` / `PI_SESSION_FILE` / `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT=true` | `--session` > `HAIL_SESSION_ID` > `PI_SESSION_ID` | bridge 公布 `~/.hail/hosts/<sid>.json` → 否則祖先掃描 `pi(.exe)`/`pi-bolt(.exe)` | watch, idle-wake, steer, native-session-control | bridge extension 每 ~250ms `watch --once` |
| `claude-code` | `CLAUDE_CODE_SESSION_ID` / `CLAUDE_PID` / `CLAUDE_CODE_ENTRYPOINT` / `CLAUDECODE` | `--session` > `HAIL_SESSION_ID` > `CLAUDE_CODE_SESSION_ID` | `CLAUDE_PID`（hook 注入） | hook-drain, idle-wake, watch | `SessionStart` hook |
| `codex` | `CODEX_THREAD_ID` / `CODEX_SESSION_ID` / `CODEX_SANDBOX` | `--session` > `HAIL_SESSION_ID` > `CODEX_THREAD_ID` | 祖先掃描 `codex*(.exe)`（掃不到 → pid 0，靠 staleness） | hook-drain, watch, idle-wake, queue-while-busy | `SessionStart` hook |
| `jcode` | `JCODE_SESSION_ID` / `JCODE_SESSION` / `JCODE_SOCKET` | `--session` > `HAIL_SESSION_ID` > `JCODE_SESSION` > `JCODE_SESSION_ID` | 祖先掃描 `jcode(.exe/.cmd)` | watch, idle-wake, steer | agent 自行跑 `hail watch` |
| `antigravity` | `ANTIGRAVITY_AGENTAPI_EXE`（且無其他 harness marker） | `--session` > `HAIL_SESSION_ID` > `ANTIGRAVITY_CONVERSATION_ID` | `host-file:antigravity`（`hail reg` 寫入）→ 否則祖先掃描 `agy(.exe)`/`antigravity*(.exe)` | agentapi-push, hook-drain, idle-wake, queue-while-busy, watch | `SessionStart` hook 自動註冊 + `hail reg` 寫入 `~/.hail/hosts/<sid>.json` 升級直投 |
| `webhook` | 無（不參與 env 偵測；由 `hail webhook add` 依 `~/.hail/webhooks.json` 註冊） | `webhook:<alias>`（`hail webhook add` 寫入） | `pid=0` → virtual（TTL 型存活，無心跳） | http-webhook, queue-while-busy | `hail webhook add` 寫入 session row；`hail webhook rm` 標記 offline |

五者共同的後段鏈：`ORCA_AGENT_SESSION_ID` > `ORCA_TAB_ID` > `ORCA_TERMINAL_HANDLE` > `HC_TERMINAL_ID` > `pid:<pid source>`。
`webhook` 節點不走此鏈：由 `hail webhook add` 直接以 `session_id = webhook:<alias>`、`harness = webhook` 寫入 session row（`id_source = config:webhooks.json`）。
pid 鏈：`--pid` > `host-file:<harness>` > `ancestor:<exe>` > `self`（`self` 不可信，改靠 90 秒心跳 TTL 判存活）。

### 1.2 喚醒與安裝

| adapter | `deliver()` 回傳 | 實際喚醒手段 | install 產物 | uninstall | 狀態 |
|---|---|---|---|---|---|
| `pi` | `woken` | watch 取回訊息 → `pi.sendMessage{triggerTurn}`，**真插話**；並支援僅限同源 `[hail:pi-control]` 的原生 `ctx.newSession()` 接力；`agent_start`/`tool_execution_*`/`agent_end` 同步 `status`/`current_tool`/`last_activity_at` 與 `transcript_path` | `~/.pi/agent/extensions/hail-bridge.ts` | 刪 extension | ✅ 可用（新 bridge 需重啟 pi 才生效） |
| `claude-code` | `woken`（有活躍 `rewake` waiter，不提前標已讀）/ `queued` | `Stop` hook 雙軌：同步 `hail hook Stop` 補收 ＋ 背景 `hail rewake`（`asyncRewake: true`）於 idle 時以 exit code 2 喚醒，並以 `~/.hail/rewake/<hash>.waiter` owner-token 防競態取代；無 waiter 時退回 `PostToolUse`/`Stop` 或 workspace `hostWake`；`UserPromptSubmit`/`PreToolUse`/`PostToolUse`/`Stop` 同步活動與 `transcript_path` | `~/.claude/skills/hail/SKILL.md` + `settings.json` hooks（SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop[hook+rewake]/SessionEnd） | 刪 skill + hooks | ⚠️ 可用（2026-12-17 以真實 `claude.exe 2.1.346` 隔離探針驗證：`--settings` 接受 `asyncRewake: true`、`SessionEnd` hook 收取 396B stdin 並 exit 0、`-p` 模式自動設定 `CLAUDE_CODE_ENTRYPOINT=sdk-cli` 由 `shouldSkipClaudeRewake` 正確放行；因本機 OAuth expired 未能進入模型 turn 觸發 `Stop` 續接） |
| `codex` | `queued`（`inline` 模式 CLI 接受）或 `accepted_by_transport`（`pointer` 模式 CLI 接受，留待 `hail read` / hook 推進為 `fetched_by_agent`） | Codex CLI `queue --thread`；投遞中以 `dispatching` 暫時隱藏 Hail 副本，`inline` 接受後標為已讀、`pointer` 接受後記為 `accepted_by_transport`；CLI 錯誤時釋回 hook / workspace fallback；`UserPromptSubmit`/`PreToolUse`/`PostToolUse`/`Stop` 同步活動狀態 | `~/.codex/hooks.json`（SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop/SessionEnd） | 刪 hooks | ⚠️ idle、active-turn queue、server 停止後延遲處理 PoC 通過（Codex CLI 0.174.0）；queue/hook race、失敗 fallback 與 pointer 分層回條已有自動驗收，詳見 [backlog](backlog.md) |
| `jcode` | `woken`（成功）/ `queued`（拿不到 jcode session key） | `jcode transcript -S <sid> --mode send`，**真插話** | `~/.jcode/skills/hail/SKILL.md`（`hail install jcode` 寫入） | 刪 skill（`hail uninstall jcode`） | ✅ 可用（Skill 安裝／移除與 `readTranscript()` 已落地；presence 仍依 agent 執行 `hail reg` / `watch`，無自動 hook 掛載） |
| `antigravity` | `woken`（`inline` 成功並 `consumeInbox`）/ `accepted_by_transport`（`pointer` 成功，留待 `hail read` / hook 推進為 `fetched_by_agent`）/ `queued`（無 endpoint 或失敗） | `agy.exe agentapi send-message --title=… <sid> <envelope>`（免 background job 即時喚醒）；`PreInvocation`/`Stop` hook 保底補收並同步 `working`/`idle` 活動 | `~/.agents/skills/hail/SKILL.md` + `~/.gemini/config/hooks.json`（`hail`: SessionStart/PreInvocation/Stop） | 刪 skill + hooks | ✅ 可用（已實測完全 `idle` 外部喚醒與 hook 環境） |
| `webhook` | `accepted_by_transport`（HTTP 2xx，寫 `accepted_at`）／`failed`（非 2xx、逾時、網路錯誤、缺設定或密鑰 env；`receipt_detail` 保留 `[http_500]` 與 `retryable=`） | 無本機視窗：對外部 Bot 端點發 HTTP POST `deliver()`；回覆由 Bot 以 HMAC 簽章 POST 入站 callback（見 §1.4） | 無（`hail webhook add` 寫 `~/.hail/webhooks.json` + session row） | `hail webhook rm`（移設定並標 offline） | ✅ 可用（PoC-1 模擬 HTTP Webhook Bot 自動化測試；真實外部 Bot 待實機） |

### 1.3 Transcript 尾讀（`readTranscript()`）

| adapter | transcript 路徑來源 | `readTranscript()` 狀態 |
|---|---|---|
| `pi` | `~/.hail/hosts/<sid>.json` 內 `transcript_path`（由 bridge `getSessionFile()` / `PI_SESSION_FILE` 寫入；`HAIL_PEEK_DISABLE=1` 抑制） | ✅ 32KB 反向尾讀（`src/transcript.mjs`） |
| `claude-code` | `~/.hail/hosts/<sid>.json` 內 `transcript_path`（由 hook payload `transcript_path` 寫入） | ✅ 32KB 反向尾讀 |
| `codex` | `hosts/<sid>.json` 或 `$CODEX_HOME/sessions/**/rollout-...-<sid>.jsonl` | ✅ 32KB 反向尾讀 |
| `antigravity` | `hosts/<sid>.json` 或 `$ANTIGRAVITY_HOME/brain/<sid>/.system_generated/logs/transcript.jsonl` | ✅ 32KB 反向尾讀 |
| `jcode` | `hosts/<sid>.json` 內 `transcript_path` 或 `~/.jcode/sessions/<sid>.json`（支援純文字與區塊陣列 `content`） | ✅ 已支援（JSON session 讀取與 `HAIL_PEEK_DISABLE=1` 遵守；`src/adapters/harness/jcode.mjs`） |

### 1.4 Webhook Bot 節點與入站 callback

- **程式位置**：`src/adapters/harness/webhook.mjs`（出站 adapter、session 註冊、`deliver()`）、`src/adapters/webhook/`（`config.mjs` 設定與憑證解析、`signature.mjs` HMAC 簽章單一實作、`callback-server.mjs` 可嵌入 HTTP handler／loopback server）。
- **設定檔**：`~/.hail/webhooks.json`（以 alias 為 key 的 map）；auth 只存環境變數名稱（`secret_env`／`token_env`），**不落明文 secret/token**；`hail webhook ls`／`add --json`／`hail msg` 均不輸出密鑰值。
  - `auth.type`：`hmac`（`secret_env`）、`header`（`header_name` + `prefix` + `token_env`，預設 `Authorization: Bearer <token>`）、`none`。
- **CLI**：`hail webhook add <alias> --url <endpoint> (--hmac-secret-env <ENV> | --token-env <ENV> [--header-name N --header-prefix P] | --no-auth) [--callback-url <url>] [--timeout-ms 10000] [--room <room>]`、`hail webhook ls`、`hail webhook rm <alias>`、`hail webhook serve [--port 8787 --host 127.0.0.1]`。`add` 同步以 `session_id=webhook:<alias>`、`harness=webhook` 註冊可定址 session（alias 被其他 session 佔用時拒絕 `alias_conflict`），因此 `hail send|ask <alias>` 走與其他 Harness 相同的 Router 路徑。
- **出站 `deliver()`**：POST JSON（`message_id`、`ask_id`、`reply_to_id`、`from`、`text`、`expects_reply`、`hop_count`、`max_hops`、`envelope`、`callback_url`），標頭 `x-hail-webhook`／`x-hail-timestamp`（Unix ms）／`x-hail-message-id`／`x-hail-ask-id`／`x-hail-signature: sha256=<hex>`，其中 `hex = HMAC-SHA256(secret, "<timestamp>.<rawBody>")`。`redirect: "manual"`（不跟隨轉址，避免簽章被帶往未設定主機）；timeout 預設 10 秒。
  - HTTP 2xx → `accepted_by_transport`（寫入 `accepted_at`；只代表傳輸層收件，非 agent 已讀；inline 與 pointer 模式皆同）。
  - 非 2xx／逾時／網路錯誤／缺設定或密鑰 env → `failed`（`hail msg <id>` 的 `receipt_detail` 保留 `[http_500]`、`[timeout]`、`[network_error]`、`[secret_missing]` 與 `retryable=true|false`；錯誤字串經 `redactWebhookText()` 遮罩密鑰與 URL query）。
- **入站 callback**（可嵌入模組，對齊 Hybrid Local Gateway 決策 #8；`hail webhook serve` 只是它內建的 loopback 載體）：
  - `POST http://127.0.0.1:8787/hail/webhook/callback[/<alias>]`，別名取自 `x-hail-webhook` 標頭或路徑尾段；只接受 `auth.type=hmac` 節點（否則 `401 webhook_callback_requires_hmac_auth`）。
  - 驗簽同出站契約 + 時間戳容忍窗（預設 5 分鐘，`401 invalid_signature`）；body 上限 256KB（`413 payload_too_large`）；缺／錯 `ask_id` → `404 unknown_ask`；`ask_id` 非發往該節點 → `403 ask_target_mismatch`；若原始 asker 是已設定 machine 的 remote session，回 `409 remote_asker_unsupported`（callback 僅支援本機原發訊 session）。Callback reply 不繼承 `--cross-room`：已儲存的 parent message room 必須等於 asker session room；一般請讓 asker、webhook node 與 `--room` 值一致。政策過濾回 `409 callback_filtered`／`callback_persisted=false`、不 claim、不消耗 rate slot，response 僅用固定 `policy_filtered` reason。
  - 入站一律以 **Pointer Envelope** 寫入本地 SQLite 並以 `dispatchMessage()` 喚醒原發訊本機 Agent（走原 Harness `deliver()`／workspace `hostWake()` 路徑）。
  - **DIFC taint**：每個 Bot 訊息以 `external:webhook:<alias>` 標記 sensitivity；callback direct ingress 在 `dispatchMessage()` 使用系統授權 override 寫入標籤，Agent 執行 `hail read`／`drain`／`watch`／`tail` 後 session 會累積相同 taint。Webhook session 同時將來源標籤列為 clearance，只允許回流至同一 Bot；流向其他未授權目標會由 IFC policy 阻擋。
  - Loop Guard：`hop_count` 由 `parent.hop_count + 1` 推導，外部聲稱更低一律不採信（只取較大值）；`max_hops` 沿用 parent（外部不可放寬）；達 `max_hops` 時 Router 強制 `expects_reply=false` 並回報 `loop_guard_capped: true`。
  - **Wake-rate cap**：同一原發訊 session 所有 webhook 節點合計預設最多 5 次 callback／任意連續 60 秒（SQLite 滑動視窗）；callback ask claim、rate slot 與 reply row 在同一 `BEGIN IMMEDIATE` 交易提交，跨 process／Gateway 重啟均原子生效。超限回 `429 wake_rate_limited` 並帶 `Retry-After`／`retry_after_ms`；同一 `ask_id` 重複回呼回 `409 ask_already_replied`，不會重複寫入訊息或喚醒。回覆已提交後，即使後續本機 Harness 喚醒失敗，rate slot 仍保留（fail-closed）；閒置超過視窗的限流 row 會在後續請求時清理。經驗簽並持久化的 callback 固定回 HTTP 200、`ok=true`、`callback_persisted=true`，另以 `wake_ok`／`delivery` 表示本機喚醒結果；`wake_ok=false` 不代表 callback 未落盤，外部 Bot 不應以同一 ask 重試。若本機 Room／IFC／delegation policy 過濾 callback 時回 `409 callback_filtered`、`callback_persisted=false`、固定 `policy_filtered` reason，不 claim ask、不消耗 rate slot。
- **測試**：`test/webhook-adapter.test.mjs`（簽章、設定／CLI、HTTP 回應映射、secret 不洩漏、callback 驗簽／remote asker 拒絕／policy filter 409 不落盤、DIFC taint 與外流阻擋、sliding-window rate cap、atomic duplicate claim、persisted-vs-wake receipt、PoC-1）。

## 2. Workspace adapters（宿主端）

| adapter | 偵測 | 別名（tab name）來源 | 未讀 / 標題 | `hostWake()` | `readScreen()` | `supportsDraftWait` / `supportsPtyMacro` |
|---|---|---|---|---|---|---|
| `herdr` | `HC_TERMINAL_ID` / `HERDR_ENV` | `hc get <id>` → `labels.where` 取 `"<space> / <tab>"` 的 tab 段（2s timeout） | `hc label <id> hail_title=… hail_unread=…` | ✅ `hc send [--if idle] <target> <envelope>` | ✅ `hc read <target> --lines N --json`（合成 env 禁 spawn） | draftWait=true, ptyMacro=true（`sendPtyInput` 走 `hc send`） |
| `orca` | `ORCA_TAB_ID` / `ORCA_PANE_KEY` / `ORCA_TERMINAL_HANDLE` / `ORCA_AGENT_SESSION_ID` | `ORCA_TAB_NAME` → 原生 `orca` CLI（`terminal list --include-visual-layouts` 取 `visualLayouts` tab title，或 `agent list` 取 chat `title`） | OSC title | ⚠️ Orca Chat 支援 `orca agent send [--now]`；Terminal Pane 預設拒絕非預期 PTY 注入（僅顯式 `allowTerminalPtyWake: true` 時於 `idle && !user_draft_present` 走 `sendPtyInput()`） | ✅ `orca terminal read --screen`（動態解析 connected `handle`，嚴格過濾 `draft` 並僅記 `user_draft_present`）＋ Chat UI `orca agent read` | draftWait=false, ptyMacro=true（僅限 terminal pane，`orca terminal send --enter`；chat-only 拒絕） |
| `acp-host` | `HAIL_HOST_MODE=acp\|sdk` / `ACP_SESSION_ID` | `HAIL_TAB_NAME` | 宿主自行處理 | ⚠️ 由 `startHostWatcher()` 在 host 進程輪詢＋注入 | ❌ 無 PTY（回報 `unavailable`；由 `reportHostActivity()`／`reportAcpEvent()` 同步 `status`/`current_tool`） | draftWait=false, ptyMacro=false（建立時顯式拒絶） |
| `osc` | `TERM_PROGRAM` / `WT_SESSION` / stdout isTTY | — | OSC title | ❌ 未實作 | ❌ 無 PTY 控制面（回報 `unavailable`） | draftWait=false, ptyMacro=false（建立時顯式拒絕） |

> AGENTS.md 提到的 **T3 Code** 目前**沒有**對應 adapter（`workspaces list` 只有上表四個）。

## 2.5 Transport adapters（跨機／跨網，第三軸）

| adapter | 適用 machine | 契約能力 | 實作現況與缺口 |
|---|---|---|---|
| `ssh` | `machine add <name> --ssh <host>` | send / relay / health | ✅ `rpcOverStdio`（`hail connect` stdio NDJSON）、指數退避重連（ping 握手確認）與 `healthCheck()`；`syncSince` 不支援（即時串流） |
| `via` | `machine add <name> --via <command>` | send / relay / health | ✅ 同上（本機子行程測試補齊覆蓋） |
| `mcp` | `machine add <name> --transport mcp --hub <hub>`（可選 `--mcp2cli <cmd>` 或 `HAIL_MCP2CLI`） | send / relay / sync / health | ✅ `mcp2cli` 選配外部 CLI：`events poll --cursor` 離線補收 + `events stream` 常駐（不走 daemon）、`room_send`、`room_ack`（`fetched_by_agent` 後回傳）、`events heartbeat`；`~/.hail/relays/<hub>.json` 保存 `last_cursor`／`pending_acks`；未安裝時僅停用 mcp；`hail doctor` 於 `optional.mcp2cli` 回報選配狀態 |
| `relay`（machine 屬性 `relay: true`） | `machine add <name> --relay` | （不撥號） | ✅ `dispatchMessage` 寫入本地 `queued_at_relay` 佇列，等對方 `hail connect --subscribe <name>` 取走（推送時記 `relayed_at`） |

- 程式位置：`src/adapters/transport/`（`registry.mjs`、`ssh.mjs`、`mcp.mjs`、`machines.mjs`、`connect-server.mjs`、`loop-guard.mjs`）；`src/remote/connect.mjs` 與 `src/remote/machines.mjs` 保留為向後相容層。
- `hail transports list` 列出 adapter 與可用性；`hail machine ls` 顯示 relay／mcp 型 machine。
- 跨機唯讀觀測：`hail peek <machine>/<agent>` 經 ssh/via `{ op: "peek" }`（mcp transport 尚未提供 peek）；Hub 入站訊息強制 Pointer Envelope 門鈴 + `external:mcp:<hub>` DIFC taint。
- 遠端仍**不交換 presence**（缺口 #6）；`mcp` 以 `events heartbeat` 推送輕量邏輯在線名單，`who` 仍只列本機 session。

## 3. 實際喚醒結果（harness × workspace）

`dispatchMessage()` 的順序是：先 `registry.deliver()`（harness），**只有回傳非 `woken`** 才往 `workspace.hostWake()` 退。

| 目標 | 在 herdr 內呼叫 `hail send` | 實際結果 |
|---|---|---|
| `pi` | harness 回 `woken` | ✅ 立即（bridge 插話） |
| `claude-code` | 有活躍 `rewake` waiter 回 `woken`；否則 `queued` → herdr `hc send` | ✅ 立即（`asyncRewake` 喚醒或退回 `hc send`）；`PostToolUse` / `Stop` hook 補收 |
  | `codex` | 同上；queue 接受時由 Codex 稍後處理，不一定立即開 turn | ✅ queue 接受會抑制 workspace 重送；CLI 錯誤才 fallback |
| `jcode` | harness 回 `woken` 或 `queued` | ✅ 有 `JCODE_SESSION` / `JCODE_SESSION_ID` 時直投 TUI；否則退 `hc send` |
| `antigravity` | `agentapi` 成功回 `woken`（並消耗 inbox）；失敗退 `queued` → herdr `hc send` | ✅ 立即（優先直投 `agentapi`，不需背景 `hail watch`；失敗才退 `hc send`） |

在 orca / osc / 無 workspace 的環境，`pi`、`jcode`、`antigravity` 及具備活躍 `asyncRewake` waiter 的 `claude-code` 具備推送喚醒能力。

## 4. 已知缺口（依影響排序）

1. **Orca Terminal / `osc` 刻意不啟用預設背景 `hostWake`（Orca Chat 已補齊）**：Orca Chat 現已支援 `orca agent send <id> <envelope> [--now] --json` 作為 `hostWake()`；Orca Terminal Pane 預設保留保守政策（不把訊息直接鍵入人類互動式 shell／TUI），僅允許經顯式 `allowTerminalPtyWake: true`（或 `hail schedule --steps` 檢查 `idle && !user_draft_present`）操作；`osc` 無控制面。
2. **Claude Code `asyncRewake` 實機驗證狀態（2026-12-17 `claude.exe 2.1.346` 隔離探針）**：已於隔離暫存設定實測 `claude.exe 2.1.346` 載入 `asyncRewake: true` `Stop` hook 與 `SessionEnd` hook（零設定錯誤、`SessionEnd` 收取 396B stdin 並 exit 0、`-p` 自動帶入 `CLAUDE_CODE_ENTRYPOINT=sdk-cli`）；因該環境 OAuth token 過期（`OAuth session expired`）未進入實際模型 turn，真實 `Stop` idle 喚醒 turn 續接尚待已登入互動視窗補測（自動化測試完整覆蓋 `rewake` exit 2 與 `SessionEnd` 取代）。Codex queue 亦已有自動驗收與 PoC。
3. **（已收斂）`capabilities` 完整路由矩陣**：`router.mjs` `resolveDeliveryStrategy()` 現已完整消費 `http-webhook`、`agentapi-push`、`steer`、`idle-wake`、`queue-while-busy` 與 `hook-drain`（`hook-drain` 忙碌時不再誤呼 `deliver()`／`hostWake()`；忙碌目標與 `http-webhook` 不誤觸 PTY `hostWake()`，且不於 `awaiting_human` 狀態硬切 `steer`）。
4. **`formatEnvelope()` 已強制要求持久化 `message_id`**：`hail` 本體發出的所有 `inline` 與 `pointer` envelope 皆具完整 DB 來源；唯外部宿主若繞過 `hail` 自行注入純文字，仍不在本機 DB 對帳範圍內。
5. **`jcode` Skill 安裝與 `readTranscript()` 已補齊（無 daemon hook 事件）**：`hail install/uninstall jcode` 現寫入／清理 `~/.jcode/skills/hail/SKILL.md` 並支援 `--dry-run`，`readTranscript()` 可讀取 `~/.jcode/sessions/<sid>.json`；實測 `jcode --help` 確認其 CLI 為 `transcript -S <sid> --mode send` 與 `debug` socket 模型（未提供外部 hook event 設定檔），故維持 `hail reg` + `watch` / `jcode transcript` 路由。
6. **遠端 presence 尚未全面交換**：`mcp2cli` Hub heartbeat 只提供輕量邏輯在線名單；`who` 仍不列一般 SSH/via/relay remote session（transport abstraction、relay 佇列與 mcp2cli 已落地）。
7. **pi bridge 換版需重啟 pi 才生效**；bridge 內嵌的 node 路徑已改為 fnm `aliases/default`（避免 `fnm_multishells/*` 被清理後失效）。
8. **Webhook Bot 節點尚無真實外部 Bot 實機驗證**：PoC-1 以模擬 HTTP Webhook Bot 完成「`hail ask` → 簽章 POST → 簽章 callback → 原發訊者被喚醒」閉環自動測試；真實外部服務（Grok Bot／Muse 等）待後續 stage（`cloudbots.muse-bot-bridge` 等）實機對接。callback 端點目前只綁 loopback（`hail webhook serve` 或未來 Local Gateway 掛載）；已實作本機 callback 的 SQLite sliding-window wake-rate cap、同交易 duplicate ask claim／reply、remote asker 拒絕及 `callback_persisted`／`wake_ok` 分流；仍無簽章 nonce cache（同一未回覆 ask 可在 5 分鐘簽章時間窗內重送，但受 rate cap 限制）。`hail webhook serve` 無常駐 Supervisor，重啟需人工／Local Gateway 負責。
9. **插件打包標準（`agent-plugins.org` v1.0.0）**：根目錄已提供 [plugin.json](../plugin.json) 與 [plugin-manifest.mjs](../src/plugin-manifest.mjs) 結構驗證（CLI 核心仍保持無打包器依賴、`node bin/hail.mjs` 與 `hail install` 為預設分發路徑）。

## 5. 身分 / 別名 / 存活規則（速查）

- `hail reg` 是冪等原子操作：一次解析 id + host pid + workspace，並輸出自驗行
  `Registered <name> (<sid>) [harness] status=idle pid=<n>:<alive|ttl-only> id_src=… pid_src=… ws=… unread=…`。
- 舊版 bridge 留下的 `<harness>-<pid>` row，會在第一次穩定 `reg` 時被**收編**（改寫 PK + messages 參照，保留別名與未讀）。
- `name`：預設別名（workspace tab 名，否則 `<folder>-<pid>`）會跟隨 tab 改名更新；`--name` / `HAIL_AGENT_NAME` 會釘住不被覆蓋；`hail reg --reset-name` 交還預設別名。`--force` 只在疑難排解使用（會刪 row）。
- 存活判定：pid 來自 `--pid` / `host-file` / `ancestor` 才做即時存活檢查；`self` 或無來源時改用 `last_seen_at` 90 秒 TTL；`harness=remote` 或 `pid<=0` 不做檢查。

## 6. 環境限制（驗證時務必注意）

- **agy 已實測端到端直投（2026-12-08）**：`ANTIGRAVITY_CONVERSATION_ID`、`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN`、`ANTIGRAVITY_AGENTAPI_EXE` 均已在執行期驗證；外部行程僅需 `LS_ADDRESS` + `CSRF_TOKEN` 即可透過 `agy.exe agentapi send-message` 在完全 `idle` 狀態即時喚醒目標對話。
- **orca chat** 沒有 terminal handle，身分用 `ORCA_AGENT_SESSION_ID`、名稱需 `orca chat rename`；`ORCA_TERMINAL_HANDLE` 在 Orca 重開後可能是舊值。
- **herdr** 需 `hc` 可用（`labels.where` 單次查詢約 0.1 秒）；合成 env（測試）不會 spawn `hc`。
- Windows 上祖先程序掃描需啟動 powershell（`Get-CimInstance` 約 0.8 秒），因此有 host-file 提示與 tmpdir 快取（命中 10 分鐘 / 未命中 60 秒）兩層節流。

## 7. 維護規則

- 本文件以**程式碼**為準；表格每一列都要能對回 `src/adapters/harness/*.mjs` 或 `src/adapters/workspace/*.mjs`。
- 改動 adapter 行為時同步更新對應列，並執行 `node --test test/*.test.mjs`。
- 目前測試涵蓋：身分鏈（pi / orca / pid fallback / jcode / agy）、host-file 提示、別名語意、TTL 存活、legacy 收編、`reg` 冪等、SQLite WAL 併發開庫與 migration、Claude Code `asyncRewake` 與 owner-token 取代、Wave 1 pointer/receipt/`whoami`/`doctor`、`last_activity_at`/`current_tool` 活性分離、`herdr`/`orca` `readScreen()`、5 家（含 `jcode`）`readTranscript()` 讀檔及 `hail peek` 防注入與 `HAIL_PEEK_DISABLE=1`、external webhook callback Pointer ingress／`external:webhook:<alias>` taint on read/drain/watch/tail／IFC egress block, sliding-window rate cap／atomic duplicate claim／persisted-vs-wake receipt（`test/webhook-adapter.test.mjs`）、Room 隔離／`writer` 角色／DIFC Taint／委託邊界與隨機 Trace 不變性測試（`test/security-difc-trace.test.mjs`）、無全域 Daemon `schedules` Scoped Worker（PID + birthTime 防重用）、PTY 多步控制宏與 Pi 原生 `ctx.newSession()` 接力測試（`test/scheduled-callback-macro.test.mjs`），以及 `capabilities` 全路徑矩陣、`orca` Chat `hostWake()`、`jcode` skill 安裝／移除與 `agent-plugins.org` v1.0.0 manifest 驗證（`test/adapter-hardening.test.mjs`）。
