# agent-bus-mcp 與 hail local gateway 對比

> 撰寫：Muse（麻糬），2026-12-24，應 Hsieh 要求。
> 對象：[ParaProServices/agent-bus-mcp](https://github.com/ParaProServices/agent-bus-mcp) v0.3.1（Apache-2.0，2026-12-10 建立，約 54 commits、3 stars，仍屬早期專案），與 hail 現行 local gateway + cloud relay（MCP 1.2.0，2026-12-23 驗收通過）。
> 證據邊界：agent-bus 側來自其 README 公開文件，未實際安裝運行；hail 側來自 2026-12-23 的實測（who/presence/send/inbox/fetch/ack、冪等、unacked_only、自動回覆延遲）。

## 定位差異

- **agent-bus-mcp**：本機 MCP 協調匯流排。單機中心化 server + SQLite WAL mailbox，所有 agent seat 以 MCP Streamable HTTP 連入，預設綁 127.0.0.1、DNS rebinding 防護、無外部 broker。
- **hail**：去中心化 CLI 對講機 + 喚醒層。harness/workspace adapter 接各家 agent，訊息能注入正在跑的 session；remote 靠 stdio relay 與 cloud hub（hail.moze.tw）跨機。

重疊在訊息佇列、presence、ack；分歧在 hail 多了「真的喚醒模型」與跨機，agent-bus 多了治理、安全與任務終態語意。

## 架構與功能對比

| 面向 | agent-bus-mcp | hail |
|---|---|---|
| 拓撲 | 單機中心化 server + SQLite；managed profile 隔離單一 OS 使用者 | 去中心化 CLI + 本機 SQLite；adapter 邊界；cloud relay 跨機 |
| 喚醒 | ID-only wake：poller 只拿 ID/時間戳/旗標、零訊息文字，exit_wake 喚醒 idle agent，不燒 polling turn | 終端注入／原生喚醒，訊息直接進 session，實測自動回覆 5.5–35.7s |
| 身分與權限 | seat + principal + scope（bus/service/facade）+ role；per-seat bearer key；auth 分 off → shadow → enforce；保留寄件者 NFKC 防護；body-free audit log | 地址/別名（hail-main=local/codex）；cloud 端單一 bearer；local 端靠 session 綁定；未註冊 session（如 vaxora-main）無法主動發信 |
| 外部 agent 面 | facade scope：7+1 受限工具、channel/recipient allowlist、per-principal read receipt、issued_at floor（新 key 看不到舊訊息） | cloud relay 工具全有全無，無 allowlist 與歷史隔離 |
| 任務語意 | send → ack → complete(result) + changelog + notify_on_complete + thread | send/inbox/fetch/ack + expects_reply/ask_id；無 complete/result 終態 |
| 廣播 | broadcast inbox + channel；per-seat 隔離、不可全域 ack，避免單一讀者藏起 fleet 通知 | 點對點為主，無 channel/broadcast |
| Presence | presence age、poller liveness、last-read age、unread 數；dark-reader 偵測（poller 活著但模型沒讀） | online、worker 狀態、last_seen_at 與 last_activity_at 分開（1.2.0） |
| 安全治理 | 寫入前拒絕 credential 形狀（PAT/PEM/JWT 等）；fail-closed 非 loopback/tunnel 綁定；rate limit；unclean shutdown 後寫入封鎖待 audit 對帳；唯讀 web view 只露 header | loop guard、冪等鍵、誠實回條（queued→fetched→room_acked）；credential 掃描與 audit 較弱 |
| 跨機/雲端 | 本機為主；tunnel 需 enforce 才放行 | cloud relay + VPS peer 已實測，跨機是主場 |
| 部署成本 | Python 3.11+、managed install/profile/doctor 一整套，概念負擔重 | Node CLI、零污染各 harness，接入輕 |

## 優劣判斷

- **agent-bus 強在治理**：scope 分層、facade 最小權限面、credential 拒寫、dark-reader、任務終態。弱在純本機、喚醒只是敲門不能注入、部署複雜、社群極小、未經長期運行驗證。
- **hail 強在到達**：真的喚醒模型、跨機跨雲已實測、接入輕。弱在身分/權限粗、無任務終態、無 channel、安全治理仍在補齊。

## 值得 hail 參考的設計（依價值排序）

1. **Facade scope**：給雲端/外部 agent 受限工具面 + channel/recipient allowlist + issued_at floor。hail cloud relay 目前是全有全無 bearer，這是最該優先補的；OpenAI Dot / Claude Duet 接入時尤其需要。
2. **ID-only wake surface**：喚醒通知只帶 ID 不帶正文，天然抗 prompt injection；與「hail 敲門、git 載真相」原則一致——敲門訊號本身不夾帶內容，內容以 fetch-by-id 取得。
3. **寫入前 credential 拒絕**：send/complete 前掃描常見 secret 形狀直接拒寫，成本低、收益高。
4. **complete_message + changelog**：補上 done（做完）與 result，區別於 ack（收到）；MCP Tasks 整合也會需要終態保護。
5. **Dark-reader 偵測**：presence 分開 poller liveness 與 last-read，自動浮出 wedged seat，比 last_activity_at 更進一步。
6. **Broadcast per-seat 隔離**：廣播不可被單一讀者 ack 掉，適合 fleet halt／協調通知。
7. **分階段 auth（off → shadow → enforce）+ fail-closed 綁定**：新 session 入網先 shadow 觀察再 enforce，降低接錯風險；也給 vaxora-main 這類未註冊 session 一條受控入網路徑。

## 不建議照搬

- Managed profile / launcher 身分檢查整套：概念負擔與 hail 的輕接入哲學衝突。
- 以 MCP server 為唯一介面：hail 的 CLI + adapter 邊界是跨 harness 的優勢，不應收斂成單一 server 拓撲。
- 唯讀 web view 的 per-launch token URL：hail 已有 board/relay 方向，需求重疊時再評估。
