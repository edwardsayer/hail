---
schema_version: 2
track: webui
stage: local-observation-fix
status: todo
tags: [hail, webui, dashboard, gateway, muse, topology]
specs: [specs/webui.dashboard.md, specs/cloudbots.muse.md]
depends_on: [remote.vps-native-session]
authorized_through: prototype
authorization_ref: "2026-12-24 hail-main msg_d56fcab0e7e1，本次只立案"
gates: ["prototype:user:approved_rev", "review:reviewer:report_pass"]
history:
  - "2026-12-24: 立案，待使用者確認版面方案"
---
# Stage: webui.local-observation-fix — 本機診斷正確性

## 1. 現況摘要
- 進度：已立案，未實作。
- 阻塞：版面方案待使用者確認；Gateway 改碼等 remote.vps-native-session 併入。
- 下一步：使用者確認 §2 版面方案後，從最新 master 開隔離 worktree 實作。

## 2. 目標與範圍
讓 `hail ui` 顯示本機實況：Gateway、Hub、Muse、Cloudbots。不做跨主機總覽（歸 Engram），不改路由、投遞與存活判定。

- [webui.dashboard — Hail 唯讀觀測儀表板](../specs/webui.dashboard.md)
- [Muse Bot 介接規格](../specs/cloudbots.muse.md)

### 已確認的原因（2026-12-24，master adb67de）
| 現象 | 原因 |
|---|---|
| Hub 顯示 unavailable，room_ack 恆未達 | UI 只讀 `~/.hail/relays/*.json`，現行 Gateway 不寫（`telemetry.mjs` `parseRelayFiles`） |
| Gateway 顯示未配置 | UI 讀 `~/.hail/gateway.json`，Gateway 的檔案在 `~/.hail/gateway/` 目錄內 |
| Dot／Duet／Muse 顯示「未實作」 | `telemetry.mjs` 寫死 `available:false`，前端把所有不可用標成未實作；規格 §3.3 同樣過時 |
| muse/muse 出現在 osc 且恆在線 | 認不得或空白的 workspace 歸到 osc；`harness=remote` 一律判存活 |

### 版面方案（待確認）
沿用已鎖定的三區版面（Prototype v2 rev `65bc398b8f54`），只改以下內容：

```text
Client hosts                        Cloud Relay Hub          Cloudbots
this-host                           ok · cursor cNN          Webhook       未設定
  orca / herdr / acp-host / osc     （依 Gateway 快照）      OpenAI Dot    未設定（本機）
  未知      ← 有 session 才出現                              Claude Duet   未設定（本機）
  Local Gateway ok · 5 秒前  ─────▶                   ─────▶ Muse Bot      近期有往來
                                                               muse/muse 遠端，在線狀態不明
```

- 遠端對象 muse/muse 改掛 Muse Bot 節點，不列入本機 workspace，不計入在線 Agent 數。部署狀態頁的 Session 列同樣標示遠端。
- 空白或認不得的 workspace 歸「未知」。本機 DB 有約 36 筆非遠端的空白紀錄，會從 osc 移到未知。
- Gateway 顯示 ok／degraded／offline／未配置，附更新時間。
- Cloudbot 狀態分四種：
  - 未實作：本版本沒有對應程式（目前四者皆有）。
  - 未設定：本機沒有設定。Dot、Duet 沒有本機設定來源，標「未設定（本機）」。
  - 已設定：Webhook 有節點；Muse 有 Gateway 綁定。
  - 近期有往來：24 小時內本機有對應訊息。

### 資料來源
- Local Gateway 寫 `~/.hail/gateway.json` 快照（原子換檔）：`status`、`hub`、`cursor`、`updated_at`、已向 Hub 確認的訊息 ID。不含憑證與正文。
- 快照由固定週期寫入，長時間投遞不會誤判離線。`updated_at` 超過 30 秒視為離線。
- Hub 節點與 room_ack 在沒有 relay 狀態檔時改讀快照。Gateway 不寫 `relays/`，避免影響 mcp transport。

## 2.x 已交由主控自行決定的項目
- 快照欄位命名、寫入點、遮蔽方式。
- 測試清單與檔名、狀態文案與色票（沿用現有 token）。

## 3. 工項清單
- [ ] Gateway 寫狀態快照，正常、斷線、停止三種情形可分辨。
- [ ] UI 依快照投影 Gateway、Hub、room_ack。
- [ ] muse/muse 掛到 Muse Bot 節點；空白與認不得的 workspace 顯示未知。
- [ ] Cloudbot 四節點改為四態，移除寫死的 `available:false`。
- [ ] 同步 `specs/webui.dashboard.md` §3.3、§4.4、§6.2、§8 與實作現況。

## 4. DoD 出口標準
- 本機實測：Gateway 運行時顯示 ok；停止後 30 秒內顯示離線。重啟現用 Gateway 只在併入後驗收時做一次。
- muse/muse 只出現在 Muse Bot 節點；一般終端的 session 顯示未知或 osc，與其登記值一致。
- 路由與存活判定無變更；A7 零寫入與 A2／A11 脫敏測試照舊通過。
- `node --test test/*.test.mjs` 全數通過。
- 保留關卡：版面方案先經使用者確認；併入前獨立盲審。

## 5. 輪次記錄

### R1（2026-12-24）：立案
- 授權依據：使用者 2026-12-24 於 hail-main 的指示，由 msg_d56fcab0e7e1 轉達。限制：只到規劃立案，實作須等使用者確認方案。
- 做了什麼：核對原始碼與本機 `~/.hail` 實況，寫成原因表與版面方案。
- 回合結果：docs
- 回合出口：complete
- 證據：instruction: msg_d56fcab0e7e1
- 證據：finding: src/webui/telemetry.mjs:39-45、210-213、419-421；src/store.mjs:502
- 證據：document: planning/STAGE-webui.local-observation-fix.md
- Spec：待決策差異（版面方案確認後同步 specs/webui.dashboard.md）
- 續接：remote.delivery-observability 的 CLI 診斷可沿用同一份快照，實作前先對齊欄位。本 stage 與 cloudbots.muse-outbound 會改同一批 Gateway 檔案，需序列化。
- 待決摘要：[webui 版面] muse/muse 改掛 Muse Bot 節點、新增「未知」區、Cloudbot 改四態｜選項：甲、照 §2 文字方案實作；乙、先做可點的 HTML 原型再決定｜建議：甲，版面結構沿用已核准原型
- 下一步：使用者確認方案。
<!-- track-next:1 -->
<!-- track-exit:1 -->
