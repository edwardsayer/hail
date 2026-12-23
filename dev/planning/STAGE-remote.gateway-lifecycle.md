---
schema_version: 2
track: remote
stage: gateway-lifecycle
status: doing
tags: [hail, remote, gateway, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: []
history:
  - "2026-12-23: 依三端穩定化路線立案"
  - "2026-12-23: R1 故障矩陣與修復完成，待決合併"
wait_on: user
wait_kind: decision
wait_release_condition: user: 決定 feat/gateway-lifecycle 併入 master 的方式
wait_summary: [Gateway 修復上線方式] b424e31 已通過 149/149；現用 Gateway 直接執行主倉，併入 master 即上線。甲：盲審後併入並重啟做實機核對（建議）；乙：直接併入；丙：暫留分支
wait_since: 2026-12-23
---
# Stage: remote.gateway-lifecycle — Gateway 故障恢復與收件一致性

## 1. 現況摘要
- 進度：R1、R2 已在分支完成並提交 `b424e31`，尚未併入 master，未做實機。
- 位置：產品 worktree `D:\GitDev\cortex\hail-wt-gateway-lifecycle`，分支 `feat/gateway-lifecycle`（自 80a7f89）。規劃仍在主倉。
- 注意：現用 `Hail-Local-Gateway` 直接執行主倉 `bin/hail-gateway.mjs`，併入 master 後下次重啟即上線。
- 下一步：依使用者對合併方式的決定續做。

## 2. 目標與範圍
R1 盤點與故障測試、R2 修復與複驗。依據本次使用者同意以 /track-plan 推進前三端穩定化。Dot、Duet 留待 cloudbots 軌，維持 Web UI 既有邊界。故障測試使用隔離實例，避免中斷現用服務。

- [hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格](../specs/hail.architecture.md)
- [Muse Bot 介接規格 § Gateway 共用協定 1.2](../specs/cloudbots.muse.md)

## 3. 工項清單
- [x] 模擬本機 Gateway 離線時 Muse 寄信、VPS 離線時本機寄信，恢復後逐筆核對。
- [x] 在 Hub 入列、投遞成功但未讀、已讀未確認時分別重啟，核對重播與 ACK。
- [x] 競爭啟動兩個 Worker，交錯換綁、舊 Thread 結束與重送，確認舊信歸屬。
- [x] 針對可重現缺口修復並補回歸，列出無法確認是否執行的狀態與恢復方式。

## 4. DoD 出口標準
逐案保存 ID、游標、收件 Thread、喚醒次數和回條。已收信可追回，無錯投或重複執行，未讀不可提前 ACK。模擬與實機分列。 執行 node --test test/*.test.mjs，記錄實測環境、版本、失敗與複驗結果。

## 5. 輪次記錄

立案基線（2026-12-23）：node --test test/muse-mcp.test.mjs test/cloud-relay-hub.test.mjs 通過 9/9。此數據僅涵蓋現有測試，故障矩陣待驗。

### R1（2026-12-23）

- 授權依據：使用者 2026-12-23 同意 R1～R4 以 /track-plan 推進（立案 80a7f89），hail-main 協調通知 msg_180664dc758c。限制：隔離實例、不中斷現用服務、保留 Yoda 獨立 Worker 回退、push／tag／發布另行授權。
- 做了什麼：建立隔離 Hub 故障矩陣 C1～C8，修復三個缺口（中斷投遞的副本停在 `dispatching`；Hub 遺失單筆卡住整輪；第二個 Worker 造成重複回合與換綁衝突）。
- 發現：兩個 Worker 以同一綁定覆寫游標不會掉回覆，重播加去重即恢復。
- 回合結果：product
- 回合出口：external_blocker
- 證據：diff: repo=hail base=80a7f89 head=b424e31（branch feat/gateway-lifecycle）
- 證據：command: node --test test/*.test.mjs → PASS 149/149
- 證據：command: node --test test/gateway-lifecycle.test.mjs → 修前 C4、C6 失敗，修後 8/8
- 證據：report: hail-wt-gateway-lifecycle/dev/tests/remote/remote.gateway-lifecycle-R1/report.md
- 證據：blocker: 現用排程工作 Hail-Local-Gateway 執行主倉 bin/hail-gateway.mjs，併入 master 即為上線
- Spec：已同步（specs/cloudbots.muse.md「故障恢復與收件一致性」，在分支上）。
- 續接：產品分支乾淨於 b424e31，未併入 master；主倉他人未提交文件保持原狀。選定合併方式後做主線整合與 finalize。
- 未驗：實機（真實 Codex Thread、SSH、Yoda、Muse）與 Linux 鎖行為；未做獨立審查。
- 解除條件：user: 決定 feat/gateway-lifecycle 併入 master 的方式
- 待決摘要：[Gateway 修復上線方式] 分支 b424e31 已通過 149/149，但現用 Gateway 直接執行主倉，併入 master 後下次重啟即上線｜選項：甲、先做一次獨立盲審，通過後併入並重啟 Hail-Local-Gateway 做實機核對（收件短暫中斷）；乙、直接併入，下次重啟自然生效；丙、暫留分支｜建議：甲，這次改到收件狀態與啟動鎖，前一輪 Gateway 盲審也抓到過交接窗口問題
- 下一步：使用者選定後併入並完成 finalize；選丙則保留分支。
<!-- track-next:1 -->
<!-- track-exit:1 -->
