# 盲審 cloudbots.webhook-adapter（commit 7ecf5b5）

- gate-verdict: PASS
- gate-reviewed-rev: 7ecf5b5

## 範圍

受審 revision：`7ecf5b5f67d381599b4774d5734da81ac1e545f1`（`feat/cloudbots`，worktree `D:\GitDev\hail-wt-cloudbots`）。唯讀審查；審查期間 worktree 狀態未變。依據 TRACK-cloudbots §限制、Stage DoD、proposal §5.3、architecture 決策 #8 與 Wave 4 實作現況。

- 完整差異 `c4e1f5d..7ecf5b5`：15 files, +2450/-16；R4 增量 `8a4e262..7ecf5b5`：9 files, +282/-48。
- 逐行檢查 `src/store.mjs`、`src/router.mjs`、`src/adapters/webhook/callback-server.mjs`、`test/webhook-adapter.test.mjs` 與文件；另核對 Store migration、reply mark、`dispatchMessage` remote／relay／local 分支及 transport 接縫。
- Git HEAD 與受審 rev 一致；`8a4e262`、`c4e1f5d` 是其祖先，`b7a15cc` 尚未整合進 feature 分支。
- 獨立驗證：`HAIL_HOME=<temp> node --test test/webhook-adapter.test.mjs` → **11/11 PASS**（Node v24.15.0）。全量 85/85 由 supervisor 執行；R5 後全量再由 supervisor 執行 87/87。

## Correct / Security / Tests / Contract

| 項目 | 結果 | 證據 |
|---|---|---|
| Correct | Callback parent claim、sliding-window rate slot、reply row insert 位於同一 `BEGIN IMMEDIATE`；重播 conditional update 失敗會在消耗 slot 前 rollback。 | `src/router.mjs:436, 447-513`；自跑 3 個 OS process 競爭：1 成功、2 `ask_already_replied`，reply row 1 筆、rate hit 1 次。 |
| Correct | Sliding window 以逐次命中時間判定，任意半開 60 秒窗最多 5 次；429 `retryAfterMs` 以最舊有效命中計算。 | `src/store.mjs:696-712`；4330 次壓測任一 60 秒窗 max 5；邊界及 cleanup 測試。 |
| Correct | 交易內失敗會一起 rollback claim／slot／reply；commit 後本機 wake 失敗則保留已落盤 callback 與 slot（fail-closed），文件有說明。 | `src/router.mjs:447-513, 519`；R5 另補 HTTP response 語意測試與文件。 |
| Correct | 閒置 limiter row 隨請求清理；legacy 固定窗 schema migration 對舊 hit count 以 `updated_at` 保守重建 timestamp。 | `src/store.mjs:678-689`；`PRAGMA`／`ALTER TABLE` 在 `BEGIN IMMEDIATE` migration 交易內；legacy migration test。 |
| Security | Rate key 取自 parent 的本機落盤 `from_session`；未簽章／過期／unknown ask 不消耗 slot。429／409 不回傳 secret。 | `callback-server.mjs:73-118, 249-291`；`store.mjs:672` fail-closed。 |
| Tests | 11/11 webhook tests pass；涵蓋滑動窗邊界、legacy migration、跨 connection claim、reopen、429/Retry-After、duplicate ask、並行請求與 PoC-1。 | `test/webhook-adapter.test.mjs`；獨立隔離 temp home 測試。 |
| Contract | TRACK 強制 wake-rate cap 已於本機 callback 路徑落實；proposal §5.3 與 Loop Guard／Pointer Envelope 未回歸；decision #8 的可嵌入 handler／loopback 模型保留，限流可經 module API 設定，沒有新增常駐 Daemon。 | `TRACK-cloudbots.md:34`；proposal §5.3；architecture decision #8；11/11 測試。 |
| Contract | R4 文件同步一致，R5 再補 remote asker 明確拒絕及 HTTP `callback_persisted`／`wake_ok` 分離語意。 | `dev/adapters-status.md`、architecture、origin-journey、SKILL files。 |

## R3 finding 追蹤

### P1-1 — 已修並關閉

R2 指出雙向 Bot 缺 wake-rate cap；R3 加入 SQLite cap，R4 進一步將 claim、rate slot 與 reply insert 合併為原子交易。三個 OS process 同時對同 ask 發送時只提交一筆，另外兩筆得到 `ask_already_replied`，不會多扣 slot 或重複喚醒。

## P2 findings

### P2-1 — 已設定 remote machine 的 asker 會走 Router remote／relay 分支，早於 local transaction

若 parent `from_session` 形如 `<machine>/<session>`，且 machine 已設定，`dispatchMessage` 會走 remote／relay 早退分支，繞過 local atomic claim 與 callback rate limit。該 route 對原始本機 agent 的喚醒語意不成立，但可能建立多筆 relay reply。

最小修正：此 stage 的 callback 僅支援本機原發訊 session；已設定 remote machine 的 asker 明確拒絕（R5 實作為 HTTP 409 `remote_asker_unsupported`），避免繞過限流及原子 claim。

### P2-2 — HTTP 200 與 body `ok:false` 的 downstream wake failure 語意不夠清楚

callback reply 已持久化但本機 Harness delivery 失敗時，`dispatchMessage` 回 `ok:false`，handler 仍回 HTTP 200，外部 bot 可能把 HTTP 成功誤認為已喚醒。

最小修正：HTTP 200 body 將 callback persistence 與 wake outcome 分開回報（R5 加 `callback_persisted: true`、`wake_ok`，並不把內部 `delivery_detail` 傳給外部）。

## 風險與殘餘

- 全量測試 85/85 由 supervisor 執行；R5 後 supervisor 全量 87/87 PASS。
- Sliding window 採半開區間 `(t-60s, t]`；恰在端點 t 與 t+60s 命中的相鄰窗可各有一個端點命中。自跑壓測仍確認不會有 fixed-window 2× burst，語意已於文件說明任意連續 60 秒上限。
- 已驗簽且 reply row 已 commit 後，本機 Harness wake failure 仍保留 slot（fail-closed）。
- 未實作簽章 nonce cache；同一未回覆 ask 可於 5 分鐘簽章時間窗內重送，但受 sliding rate cap 保護；首次 reply 後回 409。
- 真實外部 Bot 尚未實機驗證；`hail webhook serve` 無常駐 Supervisor。詳見 `dev/adapters-status.md` 缺口 #8。
- 限流 row 閒置時不會自行背景刪除，下一個 callback request 會清除過期 row；每個近期活躍的 target 僅一列。

## R5 處置

P2-1 已以本機 asker 邊界拒絕 remote callback；P2-2 已以 HTTP 200 `callback_persisted` 與 `wake_ok` 欄位區分 callback 落盤和本機喚醒，且不將內部 delivery detail 暴露給外部。這兩項已在 R5 產品差異與測試中驗證。

- Merge verdict：**PASS**（R3 P1-1 關閉，R3 的 P2-1～P2-4 收斂；R4 兩項 P2 已在 R5 修正並驗證，未引入 regression）
