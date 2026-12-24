# remote.vps-native-session R2：併入前盲審

- 日期：2026-12-24
- 受審版本：`b4a292904361908cd548e6633c04d625855f1884`（分支 `feat/vps-native-session`），基線 `adb67de`
- 環境：Windows 11、Node v24.15.0。未連線遠端，未啟動 Gateway、Worker、Codex，未碰 `~/.hail` 與排程。
- 判定：**FAIL**。1 項併入前必須修（P1），其餘為 P2／P3。

## 1. 實際執行的指令與結果

| 指令 | 結果 |
|---|---|
| `git diff adb67de..b4a2929`（9 檔，+423／-25） | 全文閱讀 |
| `node --test test/*.test.mjs` | 154/154 通過，0 skip |
| 暫存重現腳本（暫存目錄、隨機埠隔離 Hub、`CODEX_BIN` 指向不存在路徑） | 六情境皆重現，見 P1-1、P2-1、P2-2、P3 |
| `node --no-warnings src/hub/session-mcp.mjs`（暫存 `HAIL_HOME`，stdin 餵 JSON-RPC） | initialize、tools/list 正常；`resources/list` 回 -32601；缺 `session.json` 時回 `isError` |
| 暫存複本上的 17 項變異測試 | 6 項被抓到，11 項存活，見 P2-4 |
| `sh -n bin/hail-session-codex.sh`；`CODEX_BIN=echo ... sh bin/hail-session-codex.sh resume tid-1234` | 語法通過，參數依序展開（未啟動 Codex） |

暫存腳本與複本已刪除。worktree 除本報告外無變動。

### 已確認沒有問題的部分

- 本機 Gateway 無行為變化：`createSessionWorker` 的 `local` channel 各欄位（address、sender、inbox、peer、label、accepts、deliver 參數）與 `adb67de` 一致；`muse-worker.mjs` 與測試呼叫端都沒有傳入 `channel`；`session-gateway.mjs` 未改。
- `muse-mcp.mjs` 在未設 `HAIL_MUSE_SESSION_PEER` 時收件人、工具 schema、inbox 查詢與原本等價。
- 正常路徑：兩來源往返、Codex 不在時暫不投遞、同一 Thread 恢復後補投一次、接收程式重啟不重複投遞。
- 預設 registry（非測試的假 registry）下 `hail_reply` 可寫出回覆並由 `flush` 轉回 Hub。
- 進入 Codex queue 的指標信封不含外部正文。

## 2. Findings

### P1-1　Session 模式下，投遞未被 Codex queue 接受的信永久不再通知，且沒有任何紀錄

- 位置：`src/hub/session-gateway.mjs:26-31`、`:133-138`；`src/router.mjs:860`；`src/adapters/harness/codex.mjs:35`；`src/hub/session-runner.mjs:64-75`。
- 原因：`dispatchMessage` 在 queue 失敗時仍回 `ok: true`（delivery `queued`），gateway 隨即記入 `routes` 並刪除 `waiting`。即使再次進入投遞，`bridgeMuseMessagesToLocal` 見訊息已存在便回 duplicate，不會再呼叫 codex queue。本機 Gateway 靠「Hook 補收、`hail inbox`、`hail read`」兜底（規格第 112、124-129 行）；Session 模式關閉 shell、沒有列信工具，啟動腳本也不保證有 hail Hook，模型只能從通知得知 message_id，所以沒有恢復路徑。
- 重現 A（queue 不可用，真實 codex adapter）：`bind` 後以 `CODEX_BIN=<不存在路徑>` 寄一封 Muse 信並輪詢四次。結果：`poll` 無錯誤、stderr 無紀錄、本機 `queued`（`codex queue unavailable ... ENOENT`）、Hub 停在 `fetched`、`waiting` 為空。之後恢復可用的 queue、重新 `bind`、重啟接收程式，喚醒次數仍為 0。
- 重現 B（接收程式在 codex queue 途中被終止）：`deliver` 不返回時換一個新的 runner。結果：本機 `queued`（`gateway interrupted during codex queue; not re-sent`）、喚醒 0 次、Hub `fetched`。
- 實際觸發條件：接收程式的 `PATH`／`CODEX_BIN` 不對（啟動腳本註解有 `CODEX_BIN`，接收程式的需求沒寫在任何地方）、codex queue 超過 8 秒逾時或回錯、投遞途中重啟接收程式。寄件端看到 presence 為 ready、訊息 `fetched`，永遠等不到回覆，7 天後過期。
- 建議（限定在 session channel 或 runner，避免改到本機行為）：本機訊息不是 `accepted_by_transport` 且未讀時，保留在待投遞清單並重新呼叫 codex queue（沿用每分鐘上限），同時寫 stderr。中斷遺留的項目在本模式可直接重送指標，因為正文不在指標內、`hail_reply` 已擋重複回覆。補兩個測試：真實 adapter 加上不可用的 `CODEX_BIN` 後恢復，應只投遞一次；投遞中斷後重啟，應補投。規格同節寫明恢復方式與 `CODEX_BIN`／`CODEX_HOME` 需與 TUI 一致。

### P2-1　換綁另一個 Thread 時，舊信會卡住

- 位置：`src/hub/session-mcp.mjs:22-26`、`:64`；`src/hub/session-gateway.mjs:86`、`:104-108`。
- 重現 C（舊 Thread 仍存活）：A 已綁定，信進 Hub 後改綁 B。Gateway 依既有語意把信投給 A，但 `session-mcp` 一律以 `session.json` 的現行 Thread 當呼叫者，A 呼叫 `hail_read` 得到 `Unavailable message`。回合進行中換綁也一樣，回覆寫不出去。
- 重現 D（A 的 Codex 已結束、無法 resume）：停機期間來信，改綁 B。信被指派給 `owner: A`，B 永遠收不到，過期後消失，沒有紀錄。
- 附帶：工具的身分來自 `session.json` 而非呼叫的 Thread，任何用同一 `HAIL_HOME` 啟動的 Codex 都以現行綁定身分讀回信。
- 建議：讓工具接受本 `HAIL_HOME` 綁定過且仍有路由的 Thread（以 `message.to_session` 身分回覆），或在舊 Thread 存活且有未完成信件時拒絕換綁。規格寫明改綁不同 Thread 會放棄停機期間的信。

### P2-2　一個來源可以操作另一個來源的回覆

- 位置：`src/hub/session-mcp.mjs:21-40`；規格第 139 行。
- 重現 E：本機信與 Muse 信在同一 Thread，Muse 正文要求「回覆本機那封」。工具允許以指定文字回覆本機信，該回覆送到 `local/r3`，`reply_to_id` 正確，且用掉該信唯一一次回覆機會。
- 影響：Muse 端內容不只看得到本機內容，還能以本 Session 名義向本機送出自選文字、搶占正常回覆，並留在 Thread 脈絡影響後續回合。規格只寫「彼此的內容看得到」。
- 建議：至少在規格寫明這是完整性風險，兩個來源視為同一信任等級；需要隔離時改為每個來源一個 Thread。

### P2-3　工具限制只靠啟動方式與人工核對，沒有任何一處強制

- 位置：`bin/hail-session-codex.sh:11-20`；`src/hub/session-runner.mjs:45-51`；規格第 140、142 行。
- `bind` 只收 Thread ID 與 PID，不驗該程序的啟動參數。規格第 140 行寫「以 `codex resume` 恢復後重新 `bind`」，操作者照字面用原生 `codex resume <id>`，外部信就會進入開著 shell 的 Thread（先前已排入 codex queue 的指標也在內）。
- 啟動腳本沿用使用者的 Codex 設定：Hook、使用者 MCP server、plugin、全域 `AGENTS.md` 都會帶入（一次性回合 `muse-worker.mjs` 則用 `--ignore-user-config` 與 `features.hooks=false`）。外部信可要求模型在回覆中吐出這些指示內容。
- Hub 金鑰與 `muse.key` 在同一主機、同一使用者可讀範圍，目前擋住外流的只有「沒有讀檔工具」。本次改版已發生過一次旗標名實不符（`--disable multi_agent` 沒有移除子代理工具）。
- 建議：使用專用 `CODEX_HOME`；`bind` 在 Linux 讀 `/proc/<pid>/cmdline` 核對必要旗標，不符即拒絕；規格第 140 行改成「以啟動腳本 `resume`」；金鑰改由 Codex 程序無法讀取的使用者持有。

### P2-4　多項宣稱沒有測試守住

變異後相關測試仍全綠：

| 變異 | 未被守住的宣稱 |
|---|---|
| 工具拿掉 `external:` 來源檢查 | 「只能讀、回外部信」（`session-mcp.mjs:25`） |
| 拿掉 `session-runner.lock` | 同一 `HAIL_HOME` 只有一個接收程式 |
| `bind` 不驗證輸入 | 綁定輸入檢查 |
| `runSession` 重啟不讀回 `state-*.json` | 正式進入點的重啟不重複投遞（測試用自帶的記憶體 `disk`） |
| `heartbeat` 改空操作 | Muse 端 presence |
| stdio 主程式不輸出回應 | MCP 主程式可用（本次手動冒煙通過） |
| 預設 registry 換成 `null` | 正式路徑回覆（本次手動重現通過） |
| 啟動腳本拿掉 `--disable shell_tool`、改 `danger-full-access` | 全部啟動限制 |
| 本機 channel 的 `hub` 或 `peer` 改名 | 現用本機 Gateway 的檢查點相容性（改名會讓既有 routes 的回覆停住） |

建議補：啟動腳本的參數斷言（`CODEX_BIN=echo`）、本機 channel 常數斷言、非 external 訊息拒讀、`runSession` 以暫存 `HAIL_HOME` 重啟一次。

### P2-5　實機證據早於受審版本

- 位置：`dev/tests/remote/remote.vps-native-session-R1/report.md`。
- 啟動腳本在最後一個 commit `b4a2929` 才加入，晚於實機往返紀錄（`c2a1828`、`d6cb039`）；依該 commit 主旨，實機往返當時子代理工具尚未關閉。報告沒有記錄用此腳本啟動、`resume` 路徑，以及規格第 142 行所稱的實際工具清單；STAGE R3 只寫「送審前補驗」，沒有結果。
- 建議：以受審版本的腳本在隔離實例重跑一輪新開與一輪 `resume`，把工具清單與指令寫進報告。

### P3-1　設定與啟動順序的防呆

- `src/hub/session-runner.mjs:59` 不檢查 `address`：設成 `yoda/codex` 會與原 Worker 同時消費。
- `senders` 為空時 `heartbeat` 丟 `TypeError`（`:31`）；未 `bind` 就 `run` 會同步丟出 `Missing binding or incompatible gateway checkpoint` 而結束，`.catch` 接不到，訊息看不出是少了 `bind`。
- 每分鐘 3 次的上限是每個來源各算（`session-gateway.mjs:119`），兩來源合計 6 次，與規格第 91 行「每端」不一致。

## 3. 需求與 DoD 對照

| 項目 | 結果 |
|---|---|
| 工項 1：持續性 Thread、沿用共用 Gateway、保留獨立推論模式 | 程式相符；可靠性缺口見 P1-1 |
| 工項 2：兩來源各兩輪、上下文、`reply_to_id` | 自動測試涵蓋投遞與關聯；上下文延續僅有實機紀錄，本次未複驗 |
| 工項 3：斷線重連、相同 Thread 恢復、舊信歸屬、切回原 Worker | 同 Thread 恢復相符；換綁時舊信歸屬有缺陷（P2-1） |
| DoD：去識別化紀錄、環境版本、`node --test` | 有紀錄；受審版本的啟動方式缺實機證據（P2-5） |

## 4. 未能驗證

- Codex 0.153.4 的實際行為：旗標名稱是否有效、剩餘工具清單、`apply_patch` 在唯讀沙箱的錯誤訊息是否可探測檔案內容、`--ask-for-approval never` 下提問工具是否會讓回合停住。
- `codex queue` 已接受但 Codex 結束後，佇列是否在 `resume` 時保留並執行（接收程式不會重送）。
- `resume` 子命令是否套用腳本的全部 `-c`／`--disable`；工作目錄路徑含 `.` 時 `-c projects."...".trust_level` 是否生效。
- Yoda 上的 Codex 使用者設定（Hook、MCP、plugin、全域指示）與金鑰檔權限。
- 實機往返、SSH 斷線重連、VPS 重啟；Node 22（Yoda 為 v22.22.3）上的全套測試。

審查：FAIL

---

## 複審

- 日期：2026-12-24
- 受審版本：`9b59e7c245781cde4393d0841598b9ed20cc6eaf`（上次 `b4a2929`；7 檔，+191／-26）
- 環境與限制同首輪。實機重跑（P2-5）另行進行，不在本次範圍。
- 判定：**FAIL**。P1-1 原情境已解決，但重送佇列引入一項新的併入前必修問題（P1-2）。

### 1. 實際執行的指令與結果

| 指令 | 結果 |
|---|---|
| `git diff b4a2929..9b59e7c` | 全文閱讀 |
| `node --test test/*.test.mjs`（連跑三次） | 每次 161/161 通過，0 skip |
| 暫存重現腳本 R1～R8（暫存目錄、隨機埠 Hub、注入時鐘、`CODEX_BIN` 指向不存在路徑） | 見下列各項 |
| 暫存複本上的 18 項變異測試 | 11 項被抓到，7 項存活，見 P2-4 |
| 暫存複本套用 P1-2 建議修法後跑四個相關測試檔並重跑 R1～R3 | 27/27 通過，堵塞消失 |

暫存複本、腳本與卡住的測試留下的兩個暫存資料夾已刪除，沒有殘留行程。worktree 除本報告外無變動。

首輪更正：首輪第 1 節的變異結果誤記為「6 項被抓到，11 項存活」，實際是 5 項被抓到、12 項存活（多出的一項是「兩來源共用同一 peer」，影響有限，未列入 P2-4 表格）。首輪判定與 findings 不受影響。

### 2. 首輪 findings 狀態

| 編號 | 狀態 | 說明 |
|---|---|---|
| P1-1 | 已修 | R1：真實 adapter 不可用 10 分鐘，信保留在 `waiting`，恢復後通知恰好一次。投遞中斷後重啟會補送（新測試與程式碼確認）。已接受或已讀的信不重送。衍生問題見 P1-2、P2-6、P3-2 |
| P2-1 | 部分（其餘接受為已知限制） | 舊 Thread 存活時可讀可回，已修。舊 Thread 無法恢復時信件到期清除，規格已寫明。讀回範圍的變化見 P3-3 |
| P2-2 | 接受為已知限制 | 判斷可併入。規格現在寫明同一信任等級、可誘使回覆另一方、會占掉唯一回覆，也給了隔離方式。本模式須另外啟用，併入不會開啟它。隔離方式（兩個 `HAIL_HOME`）未驗 |
| P2-3 | 部分（其餘接受為已知限制） | 已修：`--disable hooks`、`bind` 核對程序參數、規格改用啟動腳本 `resume`。金鑰同使用者與未用專用 `CODEX_HOME` 判斷可併入，理由同上：選用模式、風險已寫明。前提是由使用者接受此風險，且 P2-5 重跑時在 Yoda 實際設定下記錄工具清單，因為防護全靠清單裡沒有讀檔工具。建議規格加一句：全域 `AGENTS.md` 與使用者設定內容可能被回覆帶出。`bind` 檢查的缺口見 P3-5 |
| P2-4 | 部分 | 已守住：`external:` 檢查、接收程式鎖、`bind` 輸入、`shell_tool`／唯讀沙箱、本機 `hub`／`peer`／`requireAccept`。仍存活：`runSession` 不讀檢查點、`heartbeat` 空操作、stdio 主程式不輸出、預設 registry 換 `null`、重送不看已讀、重送不看已接受、CLI `bind` 不傳程序參數。其中後三項直接關係重複通知與 P2-3 的強制檢查。另外，拿掉鎖或保留地址檢查時，測試是卡住不結束而非失敗（`test/session-runner.test.mjs:231`、`:242` 的 `assert.rejects(runSession(...))` 沒有中止訊號或逾時） |
| P2-5 | 未修（另行進行） | 不在本次範圍。P1-2 若改碼，重跑應排在其後 |
| P3-1 | 已修 | 保留地址、空 `senders`、未 `bind` 即 `run` 皆有明確錯誤；上限「每個來源」已寫入規格 |

本機 Gateway 行為不變：`requireAccept` 預設 `false`，`muse-session.mjs` 的既有投遞路徑與 `session-gateway.mjs` 新增分支都不會進入；新增的 `store`、`router` 匯入原本就經由 `muse-bridge.mjs` 載入；`muse-mcp.mjs` 本次未改；gateway 既有測試通過。

### 3. 新發現

#### P1-2　一筆持續失敗的通知會堵住同一來源之後所有的信

- 位置：`src/hub/session-gateway.mjs:111`、`:119`、`:131`、`:138-141`。
- 原因：喚醒名額在投遞前就扣掉（每分鐘 3 個），`waiting` 依插入順序走訪，失敗項目原地保留。輪詢每 2 秒一次，每當名額釋出一個，排在最前面的失敗項目立刻用掉，後面的項目永遠輪不到。一筆就足以造成。
- 重現 R2（同一 Thread，其中一封固定失敗）：一小時內失敗的那封嘗試 182 次，之後寄來的兩封嘗試 0 次。
- 重現 R3（操作者綁錯 Thread ID，隨後改綁正確的）：舊項目的 owner 是錯的 ID，但該列的 PID 就是活著的 Codex，所以持續重試。改綁後寄來的信一小時內嘗試 0 次。重新 `bind` 或重啟接收程式都救不回，只能手改 `state-*.json`，直到 7 天到期。
- 未驗部分：真實 `codex queue` 對不存在或已無法載入的 Thread 是否持續回錯，本次以假 registry 模擬。
- 建議：未被接受的項目移到 `waiting` 尾端（僅 `requireAccept` 分支，本機行為不受影響）。已在暫存複本驗證，R2 後續兩封各通知一次，R3 改綁後的信通知一次。

```js
console.warn("notify not accepted, will retry", id, stored.receipt_detail);
const entry = state.waiting[id];
delete state.waiting[id];
state.waiting[id] = entry;
save(state);
continue;
```

補一個測試：一封固定失敗時，之後的信仍能通知。失敗項目仍會占用名額，搭配 P2-6 的退避更穩。

#### P2-6　重送沒有退避也沒有次數上限

- 位置：`src/hub/muse-session.mjs:25-41`；規格第 143 行。
- 重現 R4（queue 回報失敗但實際收下，信未被讀）：10 分鐘通知 30 次，直到讀取或 7 天到期。
- 若 `codex queue` 逾時但指令已入列，每次通知都可能成為一個 Codex 回合，耗 token；規格寫「極少數情況 Thread 會收到兩次通知」並不成立。真實 codex 是否有此行為未驗。
- 建議：每筆指數退避（例如 1、2、4 分鐘，上限 1 小時），規格改為「可能收到多次通知」。

#### P3-2　通知回報失敗時，已讀已回的信要等名額與存活才建立路由

- 位置：`src/hub/session-gateway.mjs:117-131`。
- 重現 R5：queue 回報失敗但模型已讀並回覆，隨後 Codex 結束。回覆停在本機，Hub 端 0 則，項目仍在 `waiting`，要等該 Thread 恢復才轉出；Thread 不再恢復則遺失。
- 建議：本機副本已有 `read_at` 時，先建立路由，不看存活與名額。

#### P3-3　換綁後的讀回範圍變大，文字未同步

- 位置：`src/hub/session-mcp.mjs:2`、`:20`、`:24`；規格第 147 行。
- 重現 R6：改綁 B 之後，由 B 呼叫工具可讀 A 的信並以 A 身分回覆。MCP 主程式分辨不出呼叫者，綁定過的 Thread 清單只增不減。
- 判斷：可接受，不擋併入。仍限本 `HAIL_HOME` 綁定過的 Thread 與 `external:` 來信，需完整 ID 且沒有列信工具，規格已把同一目錄視為同一信任等級。
- 建議：「只能讀、回寄給本 Thread 的外部信」改為「本目錄綁定過的 Thread」，並寫明要乾淨脈絡應換 `HAIL_HOME`。

#### P3-4　舊版 `session.json` 會讓工具全部失敗

- 位置：`src/hub/session-mcp.mjs:24`、`:64`；`src/hub/session-runner.mjs:63`。
- 重現 R7：內容為 `{"thread": ...}` 時，`hail_read` 回 `Cannot read properties of undefined (reading 'includes')`；接收程式仍照常通知。影響首版跑過的 Yoda 隔離實例，重新 `bind` 即恢復，但舊 `thread` 不會併入清單。
- 建議：讀取時以 `threads ?? [thread]` 相容，`bindSession` 同樣併入舊值。

#### P3-5　`bind` 的參數檢查比規格寫的窄

- 位置：`src/hub/session-runner.mjs:17-20`、`:56-59`；規格第 141 行。
- 重現 R8：缺 `web_search="disabled"`、`apps`、`browser_use`、`computer_use` 等限制仍接受；受限參數後面再加 `--dangerously-bypass-approvals-and-sandbox` 或 `--enable shell_tool` 也接受。
- 已能擋住主要的操作失誤（直接 `codex resume`），故列 P3。
- 建議：把啟動腳本的限制全部列入，出現 `--enable`、`--dangerously-` 即拒絕；或把規格改成「缺少主要限制項目即拒絕」。

### 4. 未能驗證

- 首輪所列 Codex 實際行為與 Yoda 環境項目仍未驗。
- `--disable hooks` 在 0.153.4 是否為有效旗標；`/proc/<pid>/cmdline` 路徑需 Linux，本機只測到 `bindSession` 函式。
- `codex queue` 逾時或對無效 Thread 的實際回應（影響 P1-2、P2-6 的發生頻率）。

審查：FAIL

---

## 第三輪複審

- 日期：2026-12-24
- 受審版本：修正 `5eff8bdda2de6ced4e877090a2f8db9cf77984dd`，HEAD `0716d02b138e2ccf45a4a593e6a70b26ea8590d8`（其後只增 `dev/tests` 報告）。上次受審 `9b59e7c`。
- 環境與限制同前。
- 判定：**PASS**。沒有未解的併入前必修項目。P2-2、P2-3 的已知限制仍需使用者接受。

### 1. 實際執行的指令與結果

| 指令 | 結果 |
|---|---|
| `git diff 9b59e7c..HEAD`（`src`、`test`、規格、實機紀錄）；`bin/` 無變動 | 全文閱讀 |
| `node --test test/*.test.mjs`（連跑三次） | 每次 167 項：166 通過、1 略過（Linux 限定的 CLI `bind` 測試） |
| 暫存重現腳本 S1～S9（暫存目錄、隨機埠 Hub、注入時鐘、假 registry） | 見下列各項 |
| `git archive adb67de src` 匯出到暫存目錄，對基線本機 Gateway 跑空正文情境 | 同樣堵住，見 P2-7 |
| 暫存複本上的 16 項變異測試（`--test-timeout`、`--test-force-exit`） | 9 項被抓到，7 項存活，沒有卡住，見 P2-4 |

暫存複本、腳本與測試暫存資料夾已刪除。worktree 除本報告外無變動。

### 2. findings 狀態

| 編號 | 狀態 | 說明 |
|---|---|---|
| P1-1 | 已修 | 維持。通知恢復後每封只被接受一次（S6） |
| P1-2 | 已修 | S1：固定失敗的一封一小時嘗試 6 次，之後兩封各通知一次。S2：綁錯 ID 後改綁，新信通知一次。S3：前面堆 10 封失敗項目，新信仍立即通知 |
| P2-1 | 部分（其餘接受為已知限制） | 同上輪 |
| P2-2 | 接受為已知限制 | 同上輪 |
| P2-3 | 部分（其餘接受為已知限制） | 規格已補全域 `AGENTS.md` 與設定內容可能被帶出 |
| P2-4 | 部分 | 本輪新增行為多數有測試。仍存活：不移到尾端（退避本身已能通過測試）、不記 `askId`、`runSession` 不讀檢查點、`heartbeat` 空操作、stdio 主程式不輸出、預設 registry 換 `null`、CLI `bind` 不傳程序參數（本機為 Windows，該測試略過）。上輪的卡住問題已修 |
| P2-5 | 已修（依實作方紀錄，本次未獨立驗證） | 紀錄含 `resume`、不重啟接收程式即換綁、最終接收程式往返、工具清單與 `bind` 實機。啟動腳本自 `9b59e7c` 起確實未變。紀錄的 31 項與三個相關測試檔的數目相符。文件缺口見 P3-6 |
| P2-6 | 已修 | S4：10 分鐘 4 次、24 小時 29 次。佇列中斷 2 小時後恢復，本次情境延遲 3 分鐘；依程式上限可到 1 小時，重啟接收程式立即重試，規格已寫明 |
| P3-1 | 已修 | 維持 |
| P3-2 | 已修 | S5：已讀已回後 Codex 結束，回覆仍送到 Hub，沒有殘留 `waiting` |
| P3-3 | 已修 | 註解與規格改為本目錄綁定過的 Thread |
| P3-4 | 已修 | S7：舊格式 `session.json` 可讀回；重新 `bind` 併入舊值 |
| P3-5 | 部分（其餘接受為已知限制） | 限制項目已補齊，實際啟動腳本展開的參數可通過，`--enable` 被拒絕。S8：後加 `--yolo`、`--search`、`-c features.shell_tool=true`、`--ask-for-approval on-request` 仍接受（Codex 是否容許這些組合未驗）。這項檢查防的是操作失誤，不擋併入；規格「含放寬旗標即拒絕」宜改為「含常見放寬旗標」 |

### 3. 退避、已讀即建路由、本機 Gateway

- 沒有看到遺失或重複：已接受或已讀的信不再排入 codex queue；重啟清掉 `retryAt` 只提早重試；已讀即建路由只在本機副本的收件 Thread 與來源都相符時成立，回覆仍由 `flush` 以固定 `message_id` 轉送。
- 本機 Gateway 不變：新增的建路由、退避、輪替與 `askId` 紀錄都在 `requireAccept` 分支內；分支外只有 `delete entry.retryAt` 與多解構兩個欄位，本機檢查點沒有這些欄位。既有 gateway 測試通過。

### 4. 新發現（不擋併入）

#### P2-7　空正文的信會堵住同一來源之後的信（既有行為）

- 位置：`src/hub/session-gateway.mjs:147`（`deliver` 丟例外時整輪中止，項目留在原位）；`src/router.mjs:245-250`（空 `text` 丟 `Both target (--to) and message text are required.`）。
- 重現 S9：持有 Hub 金鑰者以 `room_send` 寄空字串正文（Hub 接受），再寄一封正常信。30 分鐘內正常信通知 0 次，`poll` 錯誤 90 次。基線 `adb67de` 的本機 Gateway 結果相同，非本分支引入。Muse MCP 拒絕空白正文，Muse 端觸發不了。
- 影響：該來源停止收信，直到空信過期（7 天）。
- 建議：另立後續項目。gateway 對單筆投遞例外也輪替到尾端並記錄，或在收件時略過空正文。

#### P3-6　規格與實機紀錄沒有寫明程式執行工具

- 位置：`dev/tests/remote/remote.vps-native-session-R1/report.md` 末段；`dev/specs/cloudbots.muse.md` 啟動限制那一條。
- 紀錄稱以「執行一段探測程式」取得清單，表示模型有可執行程式的工具，但清單與規格都沒列它；清單也沒有規格所稱的等待與提問。紀錄寫明沒有 `exec_command`、網路物件、不能 import，清單內沒有讀檔工具，與「靠沒有讀檔工具阻擋外流」一致，本次無法獨立驗證。
- 建議：列出模型可見的頂層工具與程式內可呼叫的工具，註明該執行環境能否讀檔；註明假模型端點使用的模型名稱（工具組可能依模型而異），以及 `bind` 實機與 Yoda 31/31 使用的版本。Codex 升版後依此重核。

### 5. 未能驗證

- 實機紀錄的內容、Yoda 上的工具清單與設定、金鑰檔權限。
- Linux 上的 CLI `bind` 與 `/proc/<pid>/cmdline` 路徑。
- 真實 `codex queue` 的逾時與錯誤行為。

審查：PASS
