# webui.local-dashboard-mvp — R1 驗證報告

日期：2026-12-17（worktree `D:\GitDev\hail-wt-webui`，branch `feat/webui`）

## 交付

- `src/webui/telemetry.mjs`：唯讀遙測投影（health / deployment / topology / messages / messages/{id} / loop-guard / schedules / relays / SSE snapshot），含秘密遮蔽、sensitive body withheld、SSE 差異指紋、`runDoctor()` 5s 快取。
- `src/webui/server.mjs`：Node 24 `node:http` GET/HEAD-only server；Host loopback 白名單（421）、同源 Origin（403）、CSP + nosniff + no-store；8 條 SSE 上限（503 `stream_limit_reached`）；靜態資源僅從 `src/webui/public/` 服務。
- `src/webui/public/`：正式三視圖（deployment / topology / messages）+ Topbar Tabs + SSE EventSource 前端；vendored preact 10.25.4 / htm 3.1.1；無原型情境切換器。
- `bin/hail.mjs ui [--port <n>] [--host <loopback>] [--interval <ms>] [--open] [--home] [--json]`。
- `test/webui.test.mjs`：10 tests（未初始化 HAIL_HOME 唯讀與空狀態、脫敏/受限與 labeled body 隱藏/零寫入 session 不變、schedules/relays metadata feature-detect、Host/Origin/method/CSP 護欄、SSE 初始快照與連線釋放、第 9 條 SSE 503、CLI `ui --port 0 --json`）。

## 驗證命令與結果

| 命令 | 結果 |
|---|---|
| `node --test test/webui.test.mjs` | PASS（10/10） |
| `node --test test/*.test.mjs` | PASS（117/117，16 檔） |
| `node --check` 全部新增/修改 JS（src/webui、bin/hail.mjs、test/webui.test.mjs） | PASS |
| CDP headless Chrome（live `hail ui`，3 視圖 + empty store） | PASS：標題 `hail ui — 觀測儀表板`、app 有內容、0 console errors |
| `hail ui --home <nonexistent> --port 0 --json` | PASS：啟動成功、各 API 200、`store_exists:false`、目錄與 hail.db 未建立 |
| `hail ui` 實機（seeded home）：`/api/v1/*`、`/`、`/app.js` | PASS：200、`read_only:true`、SSE 連線顯示「即時連線」 |

## 已知限制（與 spec 一致）

- `hub.available=false`、`cloudbots[].available=false`：`cloudbots.*` / `remote.cloud-relay-hub` 尚未實作。
- `machines.json` 的 raw `via` / `remoteCmd` 不輸出；MVP direct edge 僅 `unavailable` 虛線（無 live tunnel presence）。
- `schedules` 表與 `~/.hail/relays/*.json` 未建立時回 `available:false + reason`；存在時僅回 metadata 投影。
- `include=body` 僅在 `global`、room policy 非 restricted、無 `sensitivity_labels` 時回全文；其餘一律 `text_withheld:true`。
- `runDoctor()` 5 秒快取；SSE 以 1s 預設輪詢差異推播。

## 後續

1. 在送盲審前把最新 master 同步進 `feat/webui`（使受審 rev ≡ 待合併 HEAD）。
2. 獨立 reviewer 盲審（`dev/tests/webui/local-dashboard-mvp-R1/review.md`），記錄 `漂移清單：none (compared: 65bc398b8f54..<rev>)`。
3. 向 `hail-main` 申請序列化 master 合併時段，合入後跑全量測試並 finalize 歸檔。
