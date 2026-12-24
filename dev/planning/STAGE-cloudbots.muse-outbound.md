---
schema_version: 2
track: cloudbots
stage: muse-outbound
status: todo
tags: [hail, cloudbots, muse, gateway]
specs: [specs/cloudbots.muse.md, specs/hail.architecture.md]
depends_on: [remote.vps-native-session]
authorized_through: prototype
authorization_ref: "2026-12-24 hail-main msg_d56fcab0e7e1，本次只立案與評估"
gates: ["prototype:user:approved_rev", "review:reviewer:report_pass"]
history:
  - "2026-12-24: 立案與可行性評估，待使用者決定"
---
# Stage: cloudbots.muse-outbound — 寄不出去明確回報與主動寄信 Muse

## 1. 現況摘要
- 進度：已立案並完成評估，未實作。
- 阻塞：是否開放主動寄信待使用者決定；Gateway 改碼等 remote.vps-native-session 併入。
- 下一步：使用者選定 §2 方案後實作。第一部分（明確回報）與方案無關。

## 2. 目標與範圍
使用者 2026-12-24 原話：「本機 agent 要不要能主動寄信給 Muse？--需要具備發信給遠端 Muse 的能力，但先做成需人工明確指示或授權，如果現階段不好做，可先依你建議先不開放」

- [Muse Bot 介接規格](../specs/cloudbots.muse.md)
- [hail.architecture](../specs/hail.architecture.md)

### 現況（2026-12-24，master adb67de）
- Gateway 只轉送「綁定 Thread 回覆 Muse 來信」的訊息（`session-gateway.mjs` `flush`）。
- 其他寄給 muse/muse 的訊息停在 `queued`，receipt 為 `no deliver adapter`，永不送達。實例：vaxora-main 2026-12-23 20:49 的 `0fb9efa7`。
- 回覆若帶其他敏感標籤、超過 hop 上限或原信已過期，Gateway 也是無聲略過。

### 第一部分：明確回報（不論是否開放）
- 寄件當下就能判定送不出的（非綁定回覆、標籤不符、超過 hop），回 `failed` 與原因，CLI 非零退出，不回 `queued`。
- Gateway 轉送階段才發現的，把該訊息標為 `failed` 並記原因。
- 合法回覆但 Gateway 未運行：維持排隊，回應中註明 Gateway 離線。
- `@all` 廣播不再把 muse/muse 列為收件人。

### 第二部分：可行性評估
技術上可做，VPS 端不必改。以下由程式碼判讀，尚未實機驗證。

| 項目 | 結果 |
|---|---|
| Hub 與 Muse MCP | `hail_inbox` 列出 `local/codex` 寄給 `muse` 的任何訊息，不要求 `reply_to_id`；Muse 可用 `hail_send` 回覆 |
| 本機 Gateway | 需新增寄出路徑與回覆對應表 |
| 寄件身分 | Muse 一律看到 `local/codex`（hail-main）；原寄件 Session 名稱寫進正文開頭 |
| 回覆歸屬 | 現行程式會投到綁定 Thread 且丟掉關聯；建議改依 `reply_to_id` 回給原寄件者，不分 harness，沿用指標投遞與外部標籤 |
| Muse 何時看到 | Muse 是輪詢端，時間無法保證；以 Hub 的取件與確認回條回報，未知就顯示未知 |
| 資訊流 | 帶其他敏感標籤的內容照舊拒絕寄出 |

授權方式的限制：同一帳號的 agent 有 shell。它能用 `orca terminal send` 操作另一個有 TTY 的終端，也能用現有 SSH 金鑰讀 VPS 上的 `hub.key` 後直接寫 Hub（`bin/hail-gateway.mjs` 就是這樣取憑證，今天已是如此）。所以任何本機做法都只能防誤寄、留紀錄，不能擋刻意繞過。要做到強制，需要把憑證與核准移到 agent 碰不到的帳號或裝置，不在本 stage 範圍。

| 方案 | 做法 | 取捨 |
|---|---|---|
| 甲 不開放 | 只做第一部分 | 最小；沒有寄信能力 |
| 乙 草稿加本人核准（建議） | agent 執行 `hail muse send` 只產生草稿；使用者在自己的終端執行核准指令，看全文並輸入確認碼（要求互動 TTY）後寄出 | 寄出前本人看得到實際內容；多一步操作 |
| 丙 口頭指示直接寄 | agent 依使用者指示寄出，指令需附授權原話供稽核 | 最順手；授權全靠 agent 自律，外部來信中的指令較容易誘發誤寄 |

Web UI 不放核准按鈕（唯讀且凍結）。

## 2.x 已交由主控自行決定的項目
- 指令與狀態檔形狀、草稿有效期、錯誤碼。
- 測試清單與檔名。

## 3. 工項清單
- [ ] 送不出的 Muse 訊息明確回報 `failed`，廣播排除 muse/muse。
- [ ] 依使用者選定方案實作寄出路徑與授權步驟（選甲則移除本項）。
- [ ] 回覆依原信回給原寄件者，保留 `reply_to_id` 與 hop 上限（選甲則移除本項）。
- [ ] 同步 `specs/cloudbots.muse.md`、hail skill 說明與 `dev/adapters-status.md`。

## 4. DoD 出口標準
- 非綁定寄件、標籤不符、超過 hop、Gateway 停止四種情形都有明確結果，不出現永久 `queued`。
- 開放時：未核准的草稿不會出現在 Hub；以 Muse 實機往返一輪，回覆到達原寄件者。
- 既有綁定回覆行為不變；`node --test test/*.test.mjs` 全數通過。
- 保留關卡：方案由使用者決定；併入前獨立盲審；重啟現用 Gateway 只在併入後驗收時做一次。

## 5. 輪次記錄

### R1（2026-12-24）：立案與可行性評估
- 授權依據：使用者 2026-12-24 於 hail-main 的指示，由 msg_d56fcab0e7e1 轉達。限制：只到規劃立案，實作須等使用者確認方案。
- 做了什麼：讀 Gateway、Hub 入口與路由程式，查本機回條 metadata，寫成評估與三個方案。
- 回合結果：investigation
- 回合出口：complete
- 證據：instruction: msg_d56fcab0e7e1
- 證據：finding: src/hub/session-gateway.mjs:41-75；src/hub/muse-mcp.mjs:72-88；src/router.mjs:798-891；bin/hail-gateway.mjs:55-57
- Spec：待決策差異（方案確認後同步 specs/cloudbots.muse.md）
- 續接：與 webui.local-observation-fix 會改同一批 Gateway 檔案，需序列化。`0fb9efa7` 未改動，寄件者可能仍不知未送達。
- 待決摘要：[主動寄信 Muse] 本機 agent 能否主動寄信；本機做法只能防誤寄，不能擋刻意繞過｜選項：甲、不開放，只做失敗回報；乙、agent 起草、本人在終端看全文核准；丙、agent 依口頭指示直接寄｜建議：乙，改動小且寄出前看得到內容
- 下一步：使用者選定方案。
<!-- track-next:1 -->
<!-- track-exit:1 -->
