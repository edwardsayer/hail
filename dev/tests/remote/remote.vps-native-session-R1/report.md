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

## 未驗

- Muse 往返兩輪（需重啟現用 Muse MCP 服務並由使用者操作 Muse）。
- 本機 Gateway（`local/codex`）到本機真實 Codex Thread 的投遞：本次本機端只當寄件者。
- 切斷現用 Gateway 的通道、VPS 重啟、長時間離線。
- Codex 版本升級後的相容性（啟動時出現更新提示，需選 Skip；本次未升級）。
