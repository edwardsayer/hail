# 盲審：remote.gateway-lifecycle（commit e71df6e）

- gate-verdict: PASS
- gate-reviewed-rev: e71df6e0a62d0fe3a4a5283c8266e7e147400387

## 範圍
- 受審差异：`317cd240512108c2eea278bacfa44579d2e76d18..e71df6e0a62d0fe3a4a5283c8266e7e147400387`（複審）。首輪 `80a7f89..317cd24` 判 FAIL。
- 對照契約：`dev/specs/cloudbots.muse.md`（受限的 Muse MCP 入口與自動回覆、Gateway 共用協定 1.2、故障恢復與收件一致性）、`dev/specs/hail.architecture.md`、`dev/planning/STAGE-remote.gateway-lifecycle.md` 的工項與 DoD
- 明確不在範圍：實機（真實 Codex Thread、SSH、Yoda VPS、Muse 帳號）；現用 `Hail-Local-Gateway`、18942 轉送與 `~/.hail`（未連線、未寫入、未讀資料庫）

### 本輪實測
- Windows 11 Pro 26300、Node v24.15.0：worktree 內清除 harness／workspace 環境變數、`HAIL_HOME` 指向暫存目錄，`node --test test/*.test.mjs` 三次皆 150/150。
- Linux（本機 WSL2 Ubuntu、Node v22.23.3）：`gateway-lifecycle` 與 `muse-mcp` 14/14。這不是 VPS，也不是 Node 24。
- 以隨機埠隔離 Hub 重跑首輪反例，升級案使用 80a7f89 的真實舊碼產生中斷狀態；另測回退到 80a7f89 與 317cd24。暫存實驗檔已刪除。
- `repro-two-workers.mjs` 可執行，輸出與留存紀錄一致（`turns: 2`、`Session dispatch failed` 兩次）。
- 變異測試：取得鎖後立即釋放、移除釋回、缺信仍轉送回覆、缺信項目照舊刪除、缺信 route 標為已確認，均被測試抓到。釋回移到 `flush()` 之後仍 9/9（P2-7）。

## Review（逐項）
| 項目 | 結論 | 證據 |
|---|---|---|
| Correct（正確性） | 通過 | P1-1 三個反例與 P2-1 兩個重現皆已解除。回退到 80a7f89 有一項限制（P2-6） |
| Security（安全邊界） | 通過 | 無新增對外介面。釋回限定 `from_session` 為 Muse peer 且狀態為 `dispatching`，不設 `read_at`，不觸發 ACK |
| Tests（測試充分性） | 通過，小缺口 | C4b、改寫後的 C6、擴充後的 C8 對上列變異有效。「釋回早於 Hub 呼叫」未被固定（P2-7） |
| Contract（與 spec／DoD 一致） | 大致一致 | spec 敘述與程式行為相符。逐案紀錄仍缺少部分欄位（P2-5） |

## Findings

- P1-1: **已修**。`releaseInterrupted()` 在每輪 `poll` 的 `flush()` 之前只改本機。實測：舊版遺留（位於 `routes`）釋回後 Hook 取得 1 封、Hub 轉為 `room_acked`；時鐘加 8 天、Hub 不可達兩案皆釋回為 `queued`，喚醒 0 次。殘餘：Windows 入口 `bin/hail-gateway.mjs` 仍在 SSH 取得憑證後才呼叫 `runWorker`，VPS 或 SSH 不通期間重啟，副本要等連線恢復才釋回；屬暫時性。
- P2-1: **已修**。缺信項目保留到過期並重試。實測：暫時指到空 Hub 再換回，投遞成功；中斷副本缺信期間回覆留本機，資料回來後轉送並 `room_acked`。行為改變評估：已讀待確認者的回覆不再送進缺少原信的 Hub，屬保守選擇，可接受。代價是原信永久遺失時，route 到期移除後回覆停在本機 `queued`，`receipt_detail` 為空，Muse 收不到，本機也沒有原因說明。建議到期移除時寫入該回覆的回條。
- P2-2: **已修**。檢查點對應項記 `missing`。殘餘：該紀錄隨到期移除一起消失，移除當下沒有日誌；Windows 仍不保存 stderr。
- P2-3: **已修**。C8 以子行程執行 `runWorker`（`fetch` 替身）並斷言 `WORKER_LOCKED`；「取得後立即釋放」的變異會失敗。
- P2-4: **已修**。C6 涵蓋缺信期間回覆留本機、資料回來後確認與轉送；相關三種變異皆失敗。
- P2-5: **部分修正**。C4 喚醒次數、C7 欄位、C8 診斷與重現腳本已補。仍缺：C4b 沒有 `record()`（無 ID、游標、收件端、回條紀錄）；C6 資料恢復後的狀態未紀錄；R2 目錄只有 log，沒有記載 OS 與 Node 版本的報告。 → 補 C4b 與恢復後的 `record()`，R2 報告寫明環境與首輪失敗。
- P2-6: 回退到 80a7f89 時，檢查點內若留有缺信項目，舊版整輪 `poll` 丟 `message_not_found`，之後的新訊息也不投遞，最長持續到該項過期（預設 7 天）。實測 `waiting` 與 `routes` 兩種皆如此；回退到 317cd24 不受影響。舊版對缺信本來就會卡住，但本次改為保留項目後，回退時會繼承它。僅在 Hub 曾遺失紀錄時發生。 → 在回退步驟註明：停下 Worker 後，先移除 `muse-worker.json` 內帶 `missing` 的項目。
- P2-7: 沒有測試固定「釋回早於任何 Hub 呼叫」。把 `releaseInterrupted()` 移到 `await flush()` 之後仍 9/9，因為 C4b 的 Hub 不可達案中 `flush()` 沒有需要呼叫 Hub 的工作。 → 在該案加入一筆已讀未確認的 route，讓 `flush()` 先失敗。

## 風險與殘餘
- 殘餘風險：
  - 釋回的副本若 Codex 其實已收到指標，Hook 補收的內容不帶「曾中斷」提示，仍有重複處理可能；依 spec 先查 `hail msg <id>`。
  - 舊版 Worker 不認鎖，升級與回退前須先停止另一版（spec 已寫明）。
  - Linux VPS 上尚未以 Node 24 在目標檔案系統驗證鎖。
  - 實機未驗。
  - `dispatchMessage` 其他呼叫端的同類中斷（R1 報告已列）未在本次查驗。
- 建議動作：PASS。P2-6 建議在任何回退前補進步驟；P2-5、P2-7 可隨下一次提交處理。
