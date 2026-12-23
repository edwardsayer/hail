# agent-bus 兩案對比：MustaphaSteph 與 TadMSTR

> 撰寫：Muse（麻糬），2026-12-24，應 Hsieh 要求。
> 對象：[MustaphaSteph/agent-bus](https://github.com/MustaphaSteph/agent-bus)（MIT，TypeScript，CLI 0.51.0，約 174 commits、6 stars）與 [TadMSTR/agent-bus](https://github.com/TadMSTR/agent-bus)（MIT，Python FastMCP，v0.9.1，約 57 commits、1 star）。
> 姊妹篇：[agent-bus-mcp-comparison.md](agent-bus-mcp-comparison.md)（ParaProServices 案）。三案加上 hail，剛好是四種哲學。
> 證據邊界：兩案皆來自 README 公開文件，未實際安裝運行；hail 側來自 2026-12-23 MCP 1.2.0 實測。

## 一句話定位

- **MustaphaSteph/agent-bus**：本機團隊協作產品。Slack 式共享匯流排，65 個 MCP 工具、單一 SQLite 檔、無 daemon、無 auth、無雲端。每個 session 自帶 MCP server process 共讀寫同一 WAL 檔案，名字即地址。
- **TadMSTR/agent-bus**：可稽核事件帳本。不是訊息匯流排，只有 5 個工具（log_event / query_events / get_event / get_status / verify_chain），事件寫 JSONL、SHA-256 hash chain 防竄改，可選聯邦到 NATS JetStream。它不負責投遞或喚醒，負責「發生過什麼可查證」。

## MustaphaSteph：協作語意深度

亮點：

- **完整協作原語**：fire-and-forget、channel 廣播、ask 阻塞等答、task 嚴格狀態機 + at-least-once delivery、thread 跨重啟可定址。
- **capability / role 路由**：`ask_best(capability=…)` 不需知道接收者名字；agent 可宣告真實能力標籤（`tool:websearch`、`mcp:supabase`、`skill:…`），role 分 pm/worker/verifier/reviewer/listener，路由可依 role 與權重。
- **分層 scope**：project（由 repo 推導）/ area（`.agent-bus.json`）/ team，whois、recent、tasks、ask_best 預設 scoped，明確要求才 global。
- **持久團隊記憶**：decisions、handoffs、risks、todos、session brief；register 時回傳 scope teaser（未結交接、風險、開放任務、近期決策）。
- **work attempt 語意**：指派只是排隊、不代表 session 已開工；holder 開始有時限的 attempt 並記錄結果；session 消失時下一位 holder 先查證實際發生什麼再重試。
- **path reservation**：並行編輯前宣告會過期的 advisory reservation，查衝突、事後釋放；明確標示這是協調訊號、不是 file lock。
- **cockpit UI**：chat、plans、task board、Git tracking、knowledge、memory overview 一體；human 可隨時 watch 並介入。
- **誠實標註文化**：反覆強調 assignment 不是 running session、citation 不證明 merge/deploy、operator attribution 不是 authenticated human identity、歷史通過不是即時就緒。receiver_check 以無害 challenge 驗證接收路徑，回傳 reply/ack 證據與 stale binding。

弱點：

- 無 auth，本機信任模型；65 工具表面積與學習成本高。
- 功能蔓延：knowledge recall（embedding）、autonomy、memory proposals、goal status 都塞進同一產品，邊界模糊。
- cloud 版是 hosted workspace，與本機版分叉；本機版不解決跨機。

## TadMSTR：稽核嚴謹度

亮點：

- **簽章與新鮮度**：ed25519 簽章 + per-source key registry，warn/enforce 分級；replay 防護誠實分析——簽章證明作者不證明新鮮度、nonce cache 是 per-process、跨 process 保證只有 ±SIG_MAX_AGE 秒的 freshness window。
- **hash chain 帳本**：單一 append path（flock + prev_hash + fsync），verify_chain 可查插入/刪除/竄改。
- **事件詞彙治理**：vocab 單一定義、server 與 client 共用防漂移；未宣告事件型別強制路由到 cross-agent 並報告，不靜默歸檔到安靜的檔案；strict vocab 分 off/warn/enforce，政策變數打錯字不靜默停用。
- **reconciler 漏帳掃描**：定期掃 artifacts 目錄，抓「有產物沒事件」的漏帳；.reconcile-ignore marker 有深度與身分規則。
- **producer outbox**：非 MCP 程序以檔案契約安全寫入，drainer 不受 producer 操控，outbox 事件標示 display-only 的信任等級。
- **聯邦與通知**：NATS JetStream cursor gap-fill 聯邦（flock 選舉單一執行者）、ntfy 高優先推播、webhook；三者皆可選，JSONL 權威。
- **供應鏈紀律**：reproducible wheel、hash-pinned build constraints、build provenance attestation、每版本新 venv。

弱點：

- 不解決通訊本身：無 inbox、無 ack、無喚醒，agent 仍需別的通道協調。
- 強綁個人生態（task-queue-mcp、dispatcher、forge 部署、PM2/cron），vocab 表大半是自家系統事件。
- 安裝儀式重，未上 PyPI。

## 四方光譜

| | 核心問題 | 強項 | 缺口 |
|---|---|---|---|
| ParaProServices/agent-bus-mcp | 本機匯流排如何安全治理 | facade、credential 拒寫、dark-reader | 純本機、不能注入喚醒 |
| MustaphaSteph/agent-bus | agent 團隊如何協作 | task/role/capability/記憶/UI | 無 auth、功能蔓延 |
| TadMSTR/agent-bus | 發生過什麼如何證明 | 簽章、hash chain、vocab、reconcile | 不投遞、不喚醒 |
| hail | 訊息如何到達並喚醒 | 跨機 relay、真的注入 session | 治理/任務語意/稽核都薄 |

## 對 hail 的新增啟發（姊妹篇七項之外）

1. **receiver_check 式接收路徑驗證**（MustaphaSteph）：presence 說 online 不等於能收到；送無害 challenge 拿 reply/ack 證據，區分歷史通過與即時就緒。
2. **capability / role 路由**（MustaphaSteph）：雲端 agent 不必知道地端 session 名字，按能力路由即可；這也是 vaxora-main 無地址問題的另一種解法——不必逐一註冊，按能力找人。
3. **work attempt 語意**（MustaphaSteph）：指派、開工、完成分開，session 消失先查證再重試；可與 track stage 的 doing/checkpoint 對接。
4. **事件詞彙單一定義 + 未宣告型別強制曝光**（TadMSTR）：hail 之後若做 track 事件詞彙（proposal/review/wait），詞彙表應單一來源，未知型別不靜默吞掉。
5. **hash chain 事件帳本**（TadMSTR）：relay 端訊息加 prev_hash 鏈，跨機協作稽核性立刻不同等級；成本只是每則多一個欄位。
6. **reconciler 漏帳掃描**（TadMSTR）：定期比對 git/PR 產物與 hail 事件，抓「做了事沒敲門」——分散式協作最容易漏的一環。

## 不建議照搬

- MustaphaSteph 的 65 工具全家桶與 knowledge/autonomy 擴張：hail 應保持傳輸與喚醒的窄邊界，協作語意交給 trackman。
- TadMSTR 的個人生態 vocab 與 PM2/cron 部署儀式：借原則（單一定義、漏帳掃描），不借形制。
- 兩案的本機信任假設：hail 已跨雲，auth 與 scope 必須按姊妹篇的 facade 方向補。
