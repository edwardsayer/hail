---
schema_version: 2
track: remote
stage: gateway-lifecycle
status: todo
tags: [hail, remote, gateway, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: []
history:
  - "2026-12-23: 依三端穩定化路線立案"
---
# Stage: remote.gateway-lifecycle — Gateway 故障恢復與收件一致性

## 1. 現況摘要
- 基線：master 8bec53c，已歸檔 cloudbots.gateway-reliability。
- 前置：無。下一步：在隔離 Hub 建立重啟前後的訊息與游標快照。
- 位置：規劃沿用 TRACK 主倉。產品變更前核對寫者，從最新主線建立或更新隔離 worktree 並記錄分支。

## 2. 目標與範圍
R1 盤點與故障測試、R2 修復與複驗。依據本次使用者同意以 /track-plan 推進前三端穩定化。Dot、Duet 留待 cloudbots 軌，維持 Web UI 既有邊界。故障測試使用隔離實例，避免中斷現用服務。

- [hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格](../specs/hail.architecture.md)
- [Muse Bot 介接規格 § Gateway 共用協定 1.2](../specs/cloudbots.muse.md)

## 3. 工項清單
- [ ] 模擬本機 Gateway 離線時 Muse 寄信、VPS 離線時本機寄信，恢復後逐筆核對。
- [ ] 在 Hub 入列、投遞成功但未讀、已讀未確認時分別重啟，核對重播與 ACK。
- [ ] 競爭啟動兩個 Worker，交錯換綁、舊 Thread 結束與重送，確認舊信歸屬。
- [ ] 針對可重現缺口修復並補回歸，列出無法確認是否執行的狀態與恢復方式。

## 4. DoD 出口標準
逐案保存 ID、游標、收件 Thread、喚醒次數和回條。已收信可追回，無錯投或重複執行，未讀不可提前 ACK。模擬與實機分列。 執行 node --test test/*.test.mjs，記錄實測環境、版本、失敗與複驗結果。

## 5. 輪次記錄

立案基線（2026-12-23）：node --test test/muse-mcp.test.mjs test/cloud-relay-hub.test.mjs 通過 9/9。此數據僅涵蓋現有測試，故障矩陣待驗。
