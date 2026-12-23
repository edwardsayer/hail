---
schema_version: 2
track: cloudbots
stage: gateway-reliability
status: doing
tags: [hail, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: []
branch: feat/cloudbots-gateway
worktree: D:/GitDev/cortex/hail-gateway
history:
  - "2026-12-23: 依核准的首批工作建立"
---
# Stage: cloudbots.gateway-reliability — 跨主機收發可靠性

## 1. 現況摘要
- 當前焦點：跨主機收發可靠性
- 最後更新：2026-12-23（R1）

## 2. 目標與範圍
通訊共用層保留路由、收件與續傳。供應商、Agent、Workspace 的行為由各自 Adapter 負責。

## 3. 工項清單
- [ ] Queue 成功後 Hook 不再取同一指標；失敗可補收；離線與換綁保留原收件者；SSH 重啟可續傳。

## 4. DoD 出口標準
Queue 成功後 Hook 不再取同一指標；失敗可補收；離線與換綁保留原收件者；SSH 重啟可續傳。 全量測試與獨立審查。

## 5. 輪次記錄
### R1（2026-12-23）
- 授權依據：使用者同意依九項計畫推進，先執行第一批。
- 證據：diff: becf209..HEAD
- Spec：待同步 specs/cloudbots.muse.md
