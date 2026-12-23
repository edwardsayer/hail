---
schema_version: 2
track: cloudbots
stage: mcp-12
status: doing
tags: [hail, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: [cloudbots.gateway-reliability]
branch: feat/cloudbots-gateway
worktree: D:/GitDev/cortex/hail-gateway
history:
  - "2026-12-23: 依核准的首批工作建立"
---
# Stage: cloudbots.mcp-12 — 雲端協定與 Muse 回歸

## 1. 現況摘要
- 當前焦點：雲端協定與 Muse 回歸
- 最後更新：2026-12-23（R1）

## 2. 目標與範圍
通訊共用層保留路由、收件與續傳。供應商、Agent、Workspace 的行為由各自 Adapter 負責。

## 3. 工項清單
- [ ] 冪等重試、Ask、未確認分頁、活動時間、結構化錯誤及公網驗收。

## 4. DoD 出口標準
冪等重試、Ask、未確認分頁、活動時間、結構化錯誤及公網驗收。 全量測試與獨立審查。

## 5. 輪次記錄
### R1（2026-12-23）
- 授權依據：使用者同意依九項計畫推進，先執行第一批。
- 證據：diff: becf209..HEAD
- Spec：待同步 specs/cloudbots.muse.md
