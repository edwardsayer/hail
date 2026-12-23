---
schema_version: 2
track: remote
stage: vps-native-session
status: todo
tags: [hail, remote, gateway, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: [remote.gateway-lifecycle]
history:
  - "2026-12-23: 依三端穩定化路線立案"
---
# Stage: remote.vps-native-session — Yoda 持續性 Agent Session

## 1. 現況摘要
- 基線：master 8bec53c，已歸檔 cloudbots.gateway-reliability。
- 前置：remote.gateway-lifecycle。下一步：盤點 yoda 的 hc 託管、Thread 身分及現行 Worker 回退方式。
- 位置：規劃沿用 TRACK 主倉。產品變更前核對寫者，從最新主線建立或更新隔離 worktree 並記錄分支。

## 2. 目標與範圍
R3 原生投遞。依據本次使用者同意以 /track-plan 推進前三端穩定化。Dot、Duet 留待 cloudbots 軌，維持 Web UI 既有邊界。故障測試使用隔離實例，避免中斷現用服務。

- [hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格](../specs/hail.architecture.md)
- [Muse Bot 介接規格 § Gateway 共用協定 1.2](../specs/cloudbots.muse.md)

## 3. 工項清單
- [ ] 以隔離別名接入 hc 託管的持續性 Codex Thread，沿用共用 Gateway，保留獨立推論模式。
- [ ] 由本機及 Muse 各往返兩輪，以首輪隨機標記驗證次輪上下文，核對 reply_to_id。
- [ ] 斷開 SSH 並重連，驗證相同 Thread 恢復、舊信歸屬及切回原 Worker。

## 4. DoD 出口標準
保存去識別化的 Thread、訊息與回覆關聯。兩個來源都能延續上下文，重連無雙重消費，原 Worker 可恢復。 執行 node --test test/*.test.mjs，記錄實測環境、版本、失敗與複驗結果。

## 5. 輪次記錄
