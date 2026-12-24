---
schema_version: 2
track: remote
stage: vps-native-session
status: done
tags: [hail, remote, gateway, cloudbots]
specs: [specs/hail.architecture.md, specs/cloudbots.muse.md]
depends_on: [remote.gateway-lifecycle]
history:
  - "2026-12-23: 依三端穩定化路線立案"
  - "2026-12-24: 接手，本機側實機通過，待 Muse 往返"
  - "2026-12-24: Muse 往返通過，待決併入方式"
  - "2026-12-24: 盲審三輪後通過、併入並歸檔"
---
# Stage: remote.vps-native-session — Yoda 持續性 Agent Session

## 1. 現況摘要
- 已完成：master b11b8eb。選用模式，併入不會自動啟用。本機 Gateway 已重啟並連上。
- Yoda：隔離實例已停用（接收程式與測試 Codex 皆停）；Muse 服務保留 `hail-yoda-session` 別名，狀態 offline。原 Worker 未更動。
- 重開實例：`hc run --bg --no-parent --name hail-session --cwd ~/hail-r3/work ~/hail-r3/start-codex.sh resume <threadId>`，`session-runner.mjs bind`，再開 `~/hail-r3/start-runner.sh`。重開前先接受下列已知風險。
- 撤除 Muse 別名：`~/hail-e2e-1223/before-r3/muse-mcp.mjs` 覆蓋回 `src/hub/`，刪 drop-in `r3-session-peer.conf`，`daemon-reload` 後重啟。
- 待使用者：接受或處理「金鑰與 Codex 同一使用者」「兩來源同一信任等級」兩項已知限制。
- 下一步：無（已結案）。

## 2. 目標與範圍
R3 原生投遞。依據本次使用者同意以 /track-plan 推進前三端穩定化。Dot、Duet 留待 cloudbots 軌，維持 Web UI 既有邊界。故障測試使用隔離實例，避免中斷現用服務。

- [hail.architecture — 去中心化跨 Harness CLI 對講機系統架構與規格](../../specs/hail.architecture.md)
- [Muse Bot 介接規格 § Gateway 共用協定 1.2](../../specs/cloudbots.muse.md)

## 3. 工項清單
- [x] 以隔離別名接入 hc 託管的持續性 Codex Thread，沿用共用 Gateway，保留獨立推論模式。
- [x] 由本機及 Muse 各往返兩輪，以首輪隨機標記驗證次輪上下文，核對 reply_to_id。
- [x] 斷開 SSH 並重連，驗證相同 Thread 恢復、舊信歸屬及切回原 Worker。

## 4. DoD 出口標準
保存去識別化的 Thread、訊息與回覆關聯。兩個來源都能延續上下文，重連無雙重消費，原 Worker 可恢復。 執行 node --test test/*.test.mjs，記錄實測環境、版本、失敗與複驗結果。

## 5. 輪次記錄

### R1（2026-12-24）

- 授權依據：使用者 2026-12-23 同意 R1～R4 以 /track-plan 推進（立案 80a7f89）；使用者 2026-12-24 指示「派下一項」，hail-main 通知 msg_2dbf90d19add。限制：隔離別名與實例、不中斷現用服務、保留原 Worker、替換或重啟現用服務與併入／push 另行判斷。
- 做了什麼：共用 Gateway 加開來源別的 channel 與接收程式、兩個工具的受限 MCP、Muse MCP 可選別名；Yoda 隔離實例做本機兩輪、斷線、恢復 Thread、重啟接收程式、切回原 Worker。
- 決策與發現：Yoda 的 Codex 沙箱跑不了 shell（bwrap），改為關閉 shell、只掛 `hail_read`／`hail_reply`，不開不設限沙箱。一個回合耗時 5 分 08 秒。
- 回合結果：product
- 回合出口：external_blocker
- 證據：diff: repo=hail base=adb67de head=063e7ab（branch feat/vps-native-session）
- 證據：command: node --test test/*.test.mjs → PASS 154/154
- 證據：report: hail-wt-vps-native-session/dev/tests/remote/remote.vps-native-session-R1/report.md
- 證據：blocker: Muse 只能寄給固定別名，加開別名需重啟現用 hail-test-muse.service，且往返需使用者操作 Muse
- Spec：已同步（specs/cloudbots.muse.md「VPS 持續性 Session（選用）」，在分支上）。
- 核准證據：live:user:restart_muse｜rev: 063e7ab｜ref: 使用者 2026-12-24 於 hail-remote「甲：核准重啟」
- 續接：分支乾淨於 063e7ab，未併入。Muse 服務已替換重啟（active；hail_who 列出三個別名，hail_presence 顯示 hail-yoda-session ready），接收程式已啟動。待使用者操作 Muse。
- 解除條件：user: 完成 Muse 兩輪往返
- 待決摘要：[Muse 實測] 服務已重啟，需使用者在 Muse 重新整理工具後做兩輪往返｜選項：甲、依步驟操作並回報；乙、改列未驗並移交後續 stage｜建議：甲
- 下一步：使用者操作 Muse 後核對 reply_to_id 與上下文。
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R2（2026-12-24）

- 授權依據：使用者 2026-12-24「甲：核准重啟」，並完成 Muse 操作後回報。
- 做了什麼：重啟加開別名的 Muse 服務；使用者操作兩輪；以 Hub 與本地資料庫核對。
- 發現：部分回合約 5 分鐘，Codex 日誌有串流中斷重試紀錄，投遞段本身正常。
- 回合結果：validation
- 回合出口：external_blocker
- 證據：report: hail-wt-vps-native-session/dev/tests/remote/remote.vps-native-session-R1/report.md
- 證據：blocker: master 被現用本機 Gateway 直接執行，併入即上線
- Spec：無影響。
- 續接：分支未併入、未 push；Yoda 隔離實例與 Muse 別名保持啟用。
- 解除條件：user: 決定併入方式與是否 push
- 待決摘要：[併入上線] 三項工項實機通過，分支 154/154；併入 master 後本機 Gateway 下次重啟即用新碼｜選項：甲、先獨立盲審，通過後併入、重啟本機 Gateway 核對、finalize；乙、不盲審直接併入並 finalize；丙、暫留分支｜建議：甲，新增了讓外部信件進入常駐對話的路徑與受限工具
- 下一步：使用者選定後併入並 finalize。
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R3（2026-12-24）

- 授權依據：使用者 2026-12-24 於 hail-main 回覆「甲」、接著「push」，由 hail-main 轉達（msg_8abd90edaccd、msg_463fabd42287）。push 範圍：finalize 後的 master 到 origin，先合併 origin/master，不含 tag／release／force。
- 核准證據：merge:user:plan_a｜rev: d6cb039｜ref: msg_8abd90edaccd（轉達原話「甲」）
- 核准證據：push:user:master｜rev: d6cb039｜ref: msg_463fabd42287（轉達原話「push」）
- 做了什麼：送審前補驗 Codex 實際工具清單，進行獨立盲審。
- 回合結果：checkpoint
- 回合出口：continue
- 證據：instruction: msg_8abd90edaccd、msg_463fabd42287
- 證據：checkpoint: planning/STAGE-remote.vps-native-session.md#R3
- 續接：分支 d6cb039 未併入；盲審進行中。
- Spec：無影響。
- 下一步：盲審通過後併入。
<!-- track-next:1 -->
<!-- track-exit:1 -->

### R4（2026-12-24）

- 授權依據：使用者甲案（見 R3）。
- 做了什麼：盲審三輪（FAIL P1-1 → FAIL P1-2 → PASS），併入 master、重啟本機 Gateway 核對、停用 Yoda 隔離實例、歸檔。
- 決策與發現：`--disable multi_agent` 在 codex 0.153.4 無效，須用 `agents.enabled=false`。push 只有 hail-main 轉達的同意，公開推送不可回收，改由使用者在本 session 直接確認。
- 回合結果：product
- 回合出口：complete
- 審查：PASS｜report: tests/remote/remote.vps-native-session-R2/review.md
- 漂移清單：none (compared: 5eff8bd..b11b8eb，src／bin／test 無差異)
- 證據：diff: repo=hail base=06efb95 head=b11b8eb
- 證據：command: node --test test/*.test.mjs（併入後 master）→ 166 pass、1 skip（Linux 限定）
- 證據：command: Yoda 上 session-runner＋muse-mcp＋gateway-lifecycle → 31/31（5eff8bd，Node v22.22.3）
- 證據：report: tests/remote/remote.vps-native-session-R1/report.md
- Spec：已同步（specs/cloudbots.muse.md「VPS 持續性 Session（選用）」）。
- 遺留（接受與否待使用者）：金鑰與 Codex 同一使用者；兩來源同一信任等級；`bind` 只擋常見放寬旗標。
- 移交（未立案）：P2-7 空正文信件會堵住同來源後續信件至過期，基線既有，建議另立項目。
- 續接：無。worktree hail-wt-vps-native-session 與分支保留。
- 下一步：無（已結案）。push 待使用者確認；remote.delivery-observability 依賴已滿足，待另行派工。
<!-- track-next:1 -->
<!-- track-exit:1 -->
