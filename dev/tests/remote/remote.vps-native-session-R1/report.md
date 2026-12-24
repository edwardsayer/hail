# remote.vps-native-session R1 — 持續性 Codex Session（本機側）

- 日期：2026-12-24
- 版本：分支 `feat/vps-native-session`（基線 adb67de）
- 全套測試：Windows、Node v24.15.0，`node --test test/*.test.mjs` 154/154。

## 實機環境

Yoda（Linux、Node v22.22.3、codex-cli 0.153.4、gpt-5.6-luna）。隔離目錄 `~/hail-r3`、隔離收件地址 `yoda/session`、本機寄件身分 `local/r3`，共用現用 Hub（127.0.0.1:18941）與其金鑰。現用 Worker、Gateway、Muse 服務未更動。

Yoda 的 Codex 沙箱無法執行 shell（`bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`），`hail read`／`hail reply` 不可用。未改用不設限沙箱，改為關閉 shell 與其他工具，只掛 `hail_read`、`hail_reply`。

## 實機結果（Thread 01a2a5a8…）

本機端每次寄送與取回各開一條自己的 SSH 通道（18952），結束即關閉。

| 案例 | 原信 → 回覆（游標） | 結果 |
|---|---|---|
| 第一輪：給隨機代號 | 4455315c (c47) → 2ce0c1ee (c48) | 回「已記住」，原信 `room_acked` |
| 第二輪：寄出後通道關閉，45 秒後重連 | f320d74c (c49) → 7c1562e2 (c50) | 回出同一代號；該回合耗時 5 分 08 秒 |
| Codex 程序關閉期間寄信，`codex resume` 同一 Thread 後 `bind` | 9d96626e (c51) → 0af542e0 (c52) | 關閉期間檢查點停在 c49、未投遞；恢復後回出同一代號 |
| 重啟接收程式 | — | 畫面上 `[hail]` 通知仍 3 次；3 封原信各 1 則回覆 |
| 停掉接收程式，改由原 Worker | c53 → c54 | `yoda/codex` 回 `PONG r3back`，原 Worker PID 未變 |

`reply_to_id` 四次皆等於原信完整 ID。

## Muse 往返（使用者核准重啟服務後操作）

`hail-test-muse.service` 換上本分支的 `muse-mcp.mjs`，以 drop-in 設 `HAIL_MUSE_SESSION_PEER=hail-yoda-session=yoda/session` 後重啟。下列取自 Hub 與隔離實例的資料庫，時間為 UTC，與 Muse 端回報一致。

| 輪次 | 原信 → 回覆（游標） | 結果 |
|---|---|---|
| 第一輪：給代號 MUSE-2718225790 | e5930a34 (c55, 02:17:38) → 99d60aff (c56, 02:17:47) | 回「已記住」 |
| 第二輪：另送新訊息詢問 | 3d376f56 (c57, 02:18:10) → fcb9215e (c58, 02:23:26) | 回出同一代號 |

兩則原信與兩則回覆皆 `room_acked`，`reply_to_id` 等於原信完整 ID，進同一個 Thread（01a2a5a8…）。

## 回合延遲

兩個回合約 5 分鐘才完成：本機第二輪（5 分 08 秒）與 Muse 第二輪（畫面顯示 5 分 06 秒）。Codex 日誌在這兩個回合結束前各有一筆 `stream disconnected - retrying sampling request (1/5)`（01:34:37、02:23:20），02:23:20 重試後 6 秒回覆建立。另一筆（02:17:40）出現在 9 秒就完成的回合，所以重試本身不一定造成延遲。推測慢回合是串流停住、到閒置逾時才重試，屬 Codex 0.153.4 與模型服務之間，不在 Hail 投遞段；未進一步驗證。

## 未驗

- 本機 Gateway（`local/codex`）到本機真實 Codex Thread 的投遞：本次本機端只當寄件者。
- 切斷現用 Gateway 的通道、VPS 重啟、長時間離線。
- Codex 版本升級後的相容性（啟動時出現更新提示，需選 Skip；本次未升級）。

## 受審版本重跑（盲審 P2-5）

上列往返跑於加入啟動腳本之前，當時子代理工具尚未關閉。以下改用 `bin/hail-session-codex.sh`（自 9b59e7c 起內容未變）在 Yoda 實際使用者設定下重跑。

工具清單以本機假模型端點攔下請求並要求 Codex 執行一段探測程式取得，不使用模型。模型端工具為 `exec`（JavaScript 執行環境）、`wait`、提問工具；`exec` 內可呼叫的工具：`apply_patch`、`list_mcp_resource_templates`、`list_mcp_resources`、`read_mcp_resource`、`mcp__hail__hail_read`、`mcp__hail__hail_reply`。實測寫檔被唯讀沙箱拒絕；沒有 `exec_command`、子代理工具；探測 `fetch`、`require`、`process`、`XMLHttpRequest`、`WebSocket`、`Deno` 皆不存在，不能 import，未發現讀檔途徑（未窮舉其他全域物件）。未加 `agents.enabled=false` 時可開子代理。

| 案例 | 版本 | 原信 → 回覆（游標） | 結果 |
|---|---|---|---|
| `resume` 既有 Thread | 9b59e7c | 2f7dd4d3 (c59) → 571cef7e (c60) | 回出先前代號 |
| 全新 Thread（01a2a63f…），接收程式未重啟即換綁 | 9b59e7c | 825b1424 (c61) → 4d5fb7f5 (c62) | 往返成功 |
| 最終接收程式 | 5eff8bd | 35268be7 (c63) → a95c28c0 (c64) | 往返成功 |

`bind` 實機：接受受限啟動的 Codex 程序；對一般 shell 程序拒絕並列出缺少項目。相關測試在 Yoda（Node v22.22.3）31/31。

