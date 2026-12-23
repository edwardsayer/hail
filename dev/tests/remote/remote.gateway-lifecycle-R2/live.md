# remote.gateway-lifecycle — 實機部署與核對

- 日期：2026-12-23
- 授權：使用者同日指示「合併方式：甲」、「Yoda 部署和 push -- 皆同意」
- 版本：master 6dfd15d（merge `feat/gateway-lifecycle` bdcdbcd）

## Yoda 部署前（獨立目錄 candidate-lifecycle，隔離 Hub）

Linux 6.8.0、Node v22.22.3：`gateway-lifecycle` 與 `muse-mcp` 14/14 通過。

## 本機 Windows（Node v24.15.0）

| 項目 | 結果 |
|---|---|
| 重啟 `Hail-Local-Gateway` | Running；15:22:09Z `connected 61076` |
| 同狀態目錄啟動第二個 Worker | `WORKER_LOCKED` |
| Hub 上 `local/codex` 心跳 | 不到 1 秒前；state `offline`（綁定的 Codex Thread 未開啟） |
| 重啟前檢查點 | cursor c43、waiting 0、routes 5、pending 無 |

## Yoda

| 項目 | 結果 |
|---|---|
| 部署檔案 | `muse-worker.mjs`、`session-gateway.mjs`，與 master 雜湊一致 |
| Worker | herdr `hail-inbox`（t8）pid 3343566，持有 muse-worker.lock |
| 第二個 Worker | `WORKER_LOCKED` |
| 端到端 | `488b2d97-e849-4bf7-b5fe-6c3858b1846d`（c45）送 `PING life1`，回覆 c46 `PONG life1 [yoda/codex bridge]`，原信 `room_acked`（564 ms），測試回覆已確認 |

## 未驗

- 本機 Gateway 到真實 Codex Thread 的投遞與 queue 途中終止（綁定 Thread 未開啟，未送實測信以免之後喚醒它）。
- 實際切斷 SSH 通道、VPS 重啟、公開 Muse MCP 入口。
- Yoda 的非 PING 模型回合。

## 回退

- 本機：`git revert -m 1 6dfd15d`；停止工作，刪除 muse-worker.json 中帶 `missing` 的項目後重啟。重啟前的檢查點備份在 `~/.hail/gateway/before-lifecycle-202612232321/`。
- Yoda：`~/hail-e2e-1223/before-lifecycle/` 的兩個檔案覆蓋回 `src/hub/`，`hc kill t8` 後以同一指令重開 `hail-inbox`。
