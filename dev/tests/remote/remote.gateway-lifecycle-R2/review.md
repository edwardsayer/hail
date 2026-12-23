# 盲審：remote.gateway-lifecycle（commit 317cd24）

- gate-verdict: FAIL
- gate-reviewed-rev: 317cd240512108c2eea278bacfa44579d2e76d18

## 範圍
- 受審差异：`80a7f89..317cd240512108c2eea278bacfa44579d2e76d18`（產品變更在 `b424e31`）
- 對照契約：`dev/specs/cloudbots.muse.md`（受限的 Muse MCP 入口與自動回覆、Gateway 共用協定 1.2、故障恢復與收件一致性）、`dev/specs/hail.architecture.md`、`dev/planning/STAGE-remote.gateway-lifecycle.md` 的工項與 DoD
- 明確不在範圍：實機（真實 Codex Thread、SSH、Yoda VPS、Muse 帳號）；現用 `Hail-Local-Gateway`、18942 轉送與 `~/.hail`（只以 netstat 與目錄列表觀察，未連線、未寫入、未讀資料庫）

### 本次實測
- Windows 11 Pro 26300、Node v24.15.0：在 worktree 以清除 harness／workspace 環境變數、`HAIL_HOME` 指向暫存目錄的方式執行 `node --test test/*.test.mjs`。首次 148/149（`test/webui.test.mjs` SSE client 釋放斷言 `1 !== 0`），之後兩次 149/149；`webui.test.mjs` 單跑 6 次皆 12/12。該檔不在本次差異內，判為負載下的時序不穩。
- Linux（本機 WSL2 Ubuntu、kernel 6.6.87.2、Node v22.23.3）：`gateway-lifecycle` 與 `muse-mcp` 13/13。這不是 VPS，也不是 Node 24。
- 以修前的 `session-gateway.mjs` 跑新測試：C4、C6 失敗，與 R1 報告一致。
- 強制 GC 下執行 `runWorker("yoda/codex")`（`fetch` 換成必定失敗的替身，無網路連線）：迴圈期間持續 `WORKER_LOCKED`，SIGKILL 後可立即取得鎖。
- 故障實驗使用隨機埠隔離 Hub 與暫存 store，實驗檔已刪除。

## Review（逐項）
| 項目 | 結論 | 證據 |
|---|---|---|
| Correct（正確性） | 不通過 | 中斷副本的釋回只在特定路徑執行，三個反例停在 `dispatching`（P1-1）。`-32004` 改為永久移除，有回覆遺漏與誤刪情境（P2-1）。單一 Worker 鎖經 Windows 與 WSL 驗證有效。狀態檔格式未變，回退相容 |
| Security（安全邊界） | 通過 | 無新增對外介面或權限。鎖檔不含資料。新增日誌只記訊息 ID 與錯誤碼。釋回的副本走既有 Hook 補收路徑，未改信任標籤 |
| Tests（測試充分性） | 有缺口 | 移除釋回邏輯時 C4 會失敗。鎖的生命週期與「回覆照常轉送」兩項在變異後仍 8/8 通過（P2-3、P2-4）。C5 是單一 Worker 依序重啟，並行只由 C8 的鎖覆蓋 |
| Contract（與 spec／DoD 一致） | 部分不符 | DoD「已收信可追回」有反例（P1-1）。spec「下次輪詢釋回未讀」未列前提條件。逐案紀錄不完整（P2-5） |

## Findings

- P1-1: 中斷投遞的副本在三種情況下仍停在 `dispatching`，Hook 取得 0 封，未讀清單也排除它。位置：`src/hub/session-gateway.mjs:80-99`。釋回寫在 `state.waiting` 迴圈內，位於 `flush()`、`collect()` 與到期刪除之後。
  - (a) 升級：舊版（80a7f89，即主倉現行程式）在 queue 途中被終止後，重啟時因去重把該筆從 `waiting` 移到 `routes`，狀態仍是 `dispatching`。換成 HEAD 後輪詢兩次，狀態仍是 `dispatching`、Hook `[]`、Hub `fetched`。HEAD 永遠不會處理它。
  - (b) 停機超過訊息有效期：`:90-93` 先刪除 `waiting`，`:97` 不會執行。以時鐘加 8 天重現，本機副本永久停在 `dispatching`。本機已有全文，卻不可見。
  - (c) 重啟時 Hub 不可達：`flush()` 或 `collect()` 先丟錯，釋回不執行。重現：`fetch failed`、狀態 `dispatching`、Hook `[]`。Hub 恢復後可追回，屬暫時性。正式入口另需 SSH 成功才會呼叫 `runWorker`。
  - 影響：違反「已收信可追回」。觸發需在 codex queue 的最長 8 秒窗口內被終止，機率低；(a)、(b) 發生後不會自行恢復，只能靠已知 ID 執行 `hail read <id>`。
  - → 建議修法：持鎖啟動時做一次純本機修復，涵蓋 `state.waiting` 與 `state.routes` 的所有 ID，把 `dispatching` 改為 `queued`，放在任何 Hub 呼叫與到期刪除之前（最好也在 SSH 連線之前）。補 (a)(b)(c) 三個回歸。
- P2-1: Hub 回 `message_not_found` 時，未投遞項直接從 `waiting` 刪除（`src/hub/session-gateway.mjs:105-111`），游標已越過，不會再取。
  - 重現一（回覆遺漏）：queue 中斷的副本，其 Hub 紀錄消失後不建立 `routes`。使用者 `hail read` 後回覆，回覆永遠停在本機 `queued`，沒有任何提示。
  - 重現二（行為退步）：輪詢暫時指到空的 Hub 資料庫（模擬 VPS 以錯誤目錄啟動）。修前版丟 `message_not_found` 並保留佇列，換回正確 Hub 後投遞成功。HEAD 則清掉佇列，換回後 Hub 仍是 `queued_at_relay`、喚醒 0 次、本機無副本。
  - → 本機已有副本時仍建立 route；未有副本時改為標記略過並保留到 `expires`，或限次重試後才移除。
- P2-2: 移出佇列的事件只走 `console.warn`，Windows 登入工作不保存 stderr，正式環境沒有任何紀錄（spec 已承認）。與程式註解「留下紀錄後移出佇列」及 DoD 的可追查要求不符。位置：`session-gateway.mjs:38,108`。 → 注入 log 回呼寫入 `gateway.log`，或在狀態檔保留被移除的 ID。
- P2-3: C8 沒有驗證 `runWorker` 在生命週期內持鎖。把 `const release = acquireWorkerLock()` 改成取得後立即釋放，8/8 仍通過。測試中的鎖由子行程直接呼叫 `acquireWorkerLock` 持有。現行程式本身經實測正確。 → 加一案：子行程執行 `runWorker`（`fetch` 用替身），父行程斷言 `WORKER_LOCKED`。
- P2-4: spec「已讀待確認者視為無可確認，回覆照常轉送」沒有測試。把 flush 的 catch 改成 ack 失敗後 `continue`（不轉送回覆），8/8 仍通過；C6 從未送回覆。 → C6 增加對已遺失原件回覆並斷言 Muse 收到。
- P2-5: 逐案證據不足。C4 紀錄 `wakes: 0`，但子行程實際呼叫過一次投遞（只計父行程替身）；C7 沒有收件端與回條欄位，C8 沒有任何紀錄；C8 修前重現腳本未留存，無法複驗。依據：`after-fix.log`、`test/gateway-lifecycle.test.mjs:190-211`。 → 標明 C4 的首次嘗試次數，補齊欄位，保留重現腳本。

## 風險與殘餘
- 殘餘風險：
  - 併入前建議在本機以唯讀方式確認沒有舊版遺留列：`SELECT message_id FROM messages WHERE delivery_status='dispatching' AND from_session='external:muse:local';`。本次依限制未讀取 `~/.hail`。
  - 釋回的副本若 Codex 其實已收到指標，Hook 補收的內容不帶「曾中斷」提示，Agent 需依 spec 先查 `hail msg <id>`，仍有重複處理可能。
  - 舊版 Worker 不認鎖。新舊並存時，新版可能把舊版投遞中的副本釋回，升級與回退都要先停掉另一版（spec 只寫了升級）。
  - Linux VPS 上的獨立 Worker 尚未以 Node 24 在目標檔案系統驗證鎖。
  - `dispatchMessage` 其他呼叫端的同類中斷（R1 報告已列）未在本次查驗。
- 建議動作：修正後複審（至少處理 P1-1；P2-3、P2-4 的測試成本低，建議一併補上）
