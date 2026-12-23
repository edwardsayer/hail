---
schema_version: 2
track: remote
stage: delivery-observability
status: todo
tags: [hail, remote, gateway, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: [remote.vps-native-session]
history:
  - "2026-12-23: 依三端穩定化路線立案"
---
# Stage: remote.delivery-observability — 跨主機投遞與延遲診斷

## 1. 現況摘要
- 基線：master 8bec53c，已歸檔 cloudbots.gateway-reliability。
- 前置：remote.vps-native-session。下一步：對照 Muse 1.2 的 2.0／23.5／35.7 秒累計時間與既有回條欄位。
- 位置：規劃沿用 TRACK 主倉。產品變更前核對寫者，從最新主線建立或更新隔離 worktree 並記錄分支。

## 2. 目標與範圍
R4 三端聯測。依據本次使用者同意以 /track-plan 推進前三端穩定化。Dot、Duet 留待 cloudbots 軌，維持 Web UI 既有邊界。故障測試使用隔離實例，避免中斷現用服務。

- [hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格](../specs/hail.architecture.md)
- [Muse Bot 介接規格 § Gateway 共用協定 1.2](../specs/cloudbots.muse.md)

## 3. 工項清單
- [ ] 依訊息 ID 串起入列、取件、投遞、喚醒、讀取、確認、回覆及雲端收件。未知值留空，跨主機時鐘偏差另標。
- [ ] 沿用 CLI 診斷入口呈現同步、待投遞、未確認、重試、最後錯誤與綁定，不記正文或憑證。
- [ ] 用 Muse、本機與 Yoda 三端多輪實測，包含離線補收及回覆終止，對照基線找出耗時區段。

## 4. DoD 出口標準
附成功與失敗追蹤樣本、分段時間及證據限制。能辨識停滯位置，不混淆心跳、ACK 和回答，無循環或重覆回覆。 執行 node --test test/*.test.mjs，記錄實測環境、版本、失敗與複驗結果。

## 5. 輪次記錄
