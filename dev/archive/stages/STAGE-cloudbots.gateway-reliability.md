---
schema_version: 2
track: cloudbots
stage: gateway-reliability
status: done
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
- 已完成：跨主機收發可靠性
- 最後更新：2026-12-23（R1）

## 2. 目標與範圍
通訊共用層保留路由、收件與續傳。供應商、Agent、Workspace 的行為由各自 Adapter 負責。

## 3. 工項清單
- [x] Queue 成功後 Hook 不再取同一指標；失敗可補收；離線與換綁保留原收件者；SSH 重啟可續傳。

## 4. DoD 出口標準
Queue 成功後 Hook 不再取同一指標；失敗可補收；離線與換綁保留原收件者；SSH 重啟可續傳。 全量測試與獨立審查。

## 5. 輪次記錄
### R1（2026-12-23）
- 授權依據：使用者同意依九項計畫推進，先執行第一批。
- 證據：diff: becf209..HEAD
- Spec：已同步（specs/cloudbots.muse.md，Gateway 共用協定 1.2）

- 做了什麼：完成共用 Gateway、協定 1.2 與雙端部署，修復盲審指出的交接窗口與跳數限制。
- 證據：command: node --test "test/*.test.mjs" → 141/141，Yoda 上 test/muse-mcp.test.mjs → 5/5
- 證據：diff: becf209..69611e1，獨立複審 PASS，master 已快轉整合
- 實機：SSH 12:31:06 UTC 斷開，12:31:15 UTC 重連，保留 c34。公開 MCP 測試 83531692-a87f-4f4e-0780-d0beba568144 重送同鍵只收到一則 PONG，ACK 後未確認查詢排除該筆。
- 限制：測試客戶端驗收通過，尚待外部 Muse 網頁實際複測。
- 漂移清單：none (compared: becf209..69611e1)
- 回合結果：validation
- 回合出口：complete
- 續接：外部連接器複測與 Dot、Duet 帳號接入。
- 下一步：等待 Muse 網頁複測與 Dot、Duet 接入資訊。<!-- track-next:1 -->
