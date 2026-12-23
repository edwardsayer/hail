// dev/prototypes/webui-dashboard/views/messages.js
// 視圖三：訊息傳輸狀態（Message Flow & Receipts）— spec §6.3

import { useState, useMemo, useEffect } from "preact/hooks";
import { html, Chip, Dot, Icon, Empty, Banner, deliveryToken, DELIVERY_LABEL, fmtTime, fmtDateTime, fmtAgo, shortId } from "../ui.js";

const TABS = [
  { id: "all", label: "全部" },
  { id: "ask", label: "Ask" },
  { id: "broadcast", label: "廣播" },
  { id: "pointer", label: "Pointer" },
  { id: "exhausted", label: "斷路" },
];

const STATUS_ORDER = [
  "replied",
  "fetched_by_agent",
  "read",
  "accepted_by_transport",
  "woken",
  "queued_at_relay",
  "queued",
  "sent",
  "dispatching",
  "failed",
];

const CURRENT_STAGE = {
  sent: "sent",
  queued: "queued",
  queued_at_relay: "queued_at_relay",
  woken: "accepted",
  dispatching: "accepted",
  accepted_by_transport: "accepted",
  read: "fetched",
  fetched_by_agent: "fetched",
  replied: "replied",
  failed: null,
};

function threadKey(m) {
  return m.is_broadcast && m.broadcast_id ? `bc:${m.broadcast_id}` : `m:${m.message_id}`;
}

function buildThreads(items) {
  const map = new Map();
  for (const m of items) {
    const key = threadKey(m);
    if (m.is_broadcast && m.broadcast_id) {
      let t = map.get(key);
      if (!t) {
        t = {
          key,
          kind: "broadcast",
          broadcast_id: m.broadcast_id,
          created_at: m.created_at,
          from_name: m.from_name,
          from_session: m.from_session,
          room: m.room,
          items: [],
        };
        map.set(key, t);
      }
      t.items.push(m);
      t.created_at = Math.max(t.created_at, m.created_at);
    } else {
      map.set(key, { key, kind: "message", item: m, created_at: m.created_at });
    }
  }
  return [...map.values()].sort((a, b) => b.created_at - a.created_at);
}

function countStatuses(items) {
  const counts = {};
  for (const m of items) counts[m.delivery_status] = (counts[m.delivery_status] || 0) + 1;
  return counts;
}

function matchesThread(t, tab, q) {
  const items = t.kind === "broadcast" ? t.items : [t.item];
  if (tab === "broadcast" && t.kind !== "broadcast") return false;
  if (tab === "ask" && !items.some((m) => m.ask_id)) return false;
  if (tab === "pointer" && !items.some((m) => m.envelope_mode === "pointer")) return false;
  if (tab === "exhausted" && !items.some((m) => m.loop_guard_budget === "exhausted")) return false;
  if (!q) return true;
  const hay =
    t.kind === "broadcast"
      ? [t.broadcast_id, t.from_name, ...items.map((m) => m.to_name)].join(" ")
      : [t.item.message_id, t.item.ask_id || "", t.item.broadcast_id || "", t.item.from_name, t.item.to_name].join(" ");
  return hay.toLowerCase().includes(q);
}

function ThreadRow({ t, selected, now, onSelect }) {
  if (t.kind === "broadcast") {
    const total = t.items.length;
    const counts = countStatuses(t.items);
    const first = t.items[0];
    return html`<button class=${`msg-row${selected ? " is-selected" : ""}`} onClick=${onSelect}>
      <div class="msg-row-top">
        <span class="tag tag-brand"><${Icon} name="broadcast" size=${11} /> 廣播</span>
        <span class="route">${t.from_name} → ${total} 位收件者</span>
        <span class="when">${fmtAgo(t.created_at, now)}</span>
      </div>
      <div class="msg-excerpt">
        ${first.text_withheld ? "內文已隱藏（受限房）" : first.text_excerpt}
      </div>
      <div class="msg-row-meta">
        ${STATUS_ORDER.filter((s) => counts[s]).map(
          (s) => html`<${Chip} token=${deliveryToken(s)}>${DELIVERY_LABEL[s] || s} ${counts[s]}</${Chip}>`
        )}
      </div>
    </button>`;
  }
  const m = t.item;
  const token = deliveryToken(m.delivery_status);
  return html`<button class=${`msg-row${selected ? " is-selected" : ""}`} onClick=${onSelect}>
    <div class="msg-row-top">
      <${Dot} token=${token} />
      <span class="route">${m.from_name} → ${m.to_name}</span>
      <span class="when">${fmtAgo(m.created_at, now)}</span>
    </div>
    <div class="msg-excerpt">
      ${m.text_withheld
        ? html`<${Icon} name="lock" size=${11} /> 內文已隱藏（受限房）`
        : m.text_excerpt}
    </div>
    <div class="msg-row-meta">
      <${Chip} token=${token}>${DELIVERY_LABEL[m.delivery_status] || m.delivery_status}</${Chip}>
      <span class="tag tag-mono">${m.envelope_mode}</span>
      ${m.expects_reply && html`<span class="tag tag-brand">ask</span>`}
      <span class="tag tag-mono">hop ${m.hop_count}/${m.max_hops}</span>
    </div>
  </button>`;
}

function buildTimeline(m) {
  const relayed = m.relayed_at != null;
  return [
    { key: "sent", name: "sent", label: "已寫入", at: m.created_at, reached: m.created_at != null },
    { key: "queued", name: "queued", label: "排隊", at: null, reached: m.delivery_status === "queued" || m.delivery_status === "queued_at_relay" },
    { key: "queued_at_relay", name: "queued_at_relay", label: "中繼暫存", at: m.queued_at_relay ?? null, reached: m.queued_at_relay != null },
    { key: "relayed_at", name: "relayed_at", label: "已中繼", at: m.relayed_at ?? null, reached: relayed },
    { key: "accepted", name: "accepted_by_transport", label: "已受理", at: m.accepted_at, reached: m.accepted_at != null },
    { key: "fetched", name: "fetched_by_agent", label: "已取用", at: m.fetched_at, reached: m.fetched_at != null },
    { key: "room_ack", name: "room_ack", label: "room_ack（推導）", at: null, reached: m.room_ack_reached === true },
    { key: "replied", name: "replied", label: "已回覆", at: m.replied_at, reached: m.replied_at != null },
  ];
}

function Timeline({ m }) {
  const stages = buildTimeline(m);
  const current = CURRENT_STAGE[m.delivery_status] ?? null;
  return html`<div class="timeline">
    ${stages.map((s, i) => {
      const nextReached = stages[i + 1]?.reached;
      const cls = [
        "tl-step",
        s.reached ? "reached" : "",
        s.key === "queued" && s.reached ? "is-queued" : "",
        s.reached && nextReached ? "reached-line" : "",
        current === s.key ? "is-current" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return html`<div key=${s.key} class=${cls}>
        <span class="tl-dot"></span>
        <span class="tl-name">${s.name}</span>
        <span class="tl-label">${s.label}</span>
        <span class="tl-time">${s.at != null ? fmtTime(s.at) : "—"}</span>
      </div>`;
    })}
  </div>`;
}

function HopMeter({ m }) {
  const hops = Math.max(0, Number(m.hop_count) || 0);
  const max = Math.max(1, Number(m.max_hops) || 1);
  const exhausted = m.loop_guard_budget === "exhausted";
  return html`<span class=${`hop-meter${exhausted ? " is-exhausted" : ""}`} title=${`hop ${hops}/${max}`}>
    ${Array.from({ length: max }, (_, i) => html`<span key=${i} class=${`hop-seg${i < hops ? " on" : ""}`}></span>`)}
  </span>`;
}

function MetaItem({ k, children }) {
  return html`<div class="meta-item">
    <span class="meta-key">${k}</span>
    <span class="meta-val">${children}</span>
  </div>`;
}

function MessageDetail({ m, now }) {
  const token = deliveryToken(m.delivery_status);
  const restricted = m.room !== "global" || m.text_withheld;
  const [textMode, setTextMode] = useState("summary");
  const [bodyText, setBodyText] = useState(m.text ?? null);
  const [bodyLoading, setBodyLoading] = useState(false);
  const [bodyError, setBodyError] = useState("");

  useEffect(() => {
    setBodyText(m.text ?? null);
    setBodyError("");
  }, [m.message_id, m.text]);

  useEffect(() => {
    if (textMode !== "body" || restricted || bodyText !== null) return undefined;
    let active = true;
    setBodyLoading(true);
    fetch(`/api/v1/messages/${encodeURIComponent(m.message_id)}?include=body`, { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || payload.ok === false) throw new Error(payload.message || "全文讀取失敗");
        return payload.receipt?.text ?? null;
      })
      .then((text) => {
        if (!active) return;
        setBodyText(text);
        if (text === null) setBodyError("此訊息沒有可顯示的全文。");
      })
      .catch((error) => {
        if (active) setBodyError(error?.message || "全文讀取失敗。");
      })
      .finally(() => {
        if (active) setBodyLoading(false);
      });
    return () => { active = false; };
  }, [textMode, restricted, bodyText, m.message_id]);

  return html`<div>
    <div class="detail-head">
      <${Chip} token=${token}>${DELIVERY_LABEL[m.delivery_status] || m.delivery_status}</${Chip}>
      <span class="tag tag-mono">${m.envelope_mode}</span>
      ${m.room !== "global" && html`<span class="tag tag-brand"><${Icon} name="lock" size=${11} /> ${m.room}（受限房）</span>`}
      ${m.expects_reply && html`<span class="tag tag-brand">expects_reply</span>`}
      <span class="detail-id">${m.message_id}</span>
    </div>
    <div class="route-line">
      <span>${m.from_name}</span>
      <span class="route-arrow"><${Icon} name="arrow" size=${14} /></span>
      <span>${m.to_name}</span>
      <span class="small muted">· ${fmtDateTime(m.created_at)}（${fmtAgo(m.created_at, now)}）</span>
    </div>

    <div class="text-head">
      <span class="label">內文</span>
      ${!restricted &&
      html`<span class="spacer"></span>
        <div class="mini-toggle" role="group" aria-label="內文模式">
          <button class=${textMode === "summary" ? "is-active" : ""} onClick=${() => setTextMode("summary")}>摘要</button>
          <button class=${textMode === "body" ? "is-active" : ""} onClick=${() => setTextMode("body")}>全文</button>
        </div>`}
    </div>
    ${restricted
      ? html`<div class="text-block is-withheld">
          <${Icon} name="lock" size=${14} />
          <span>受限房：僅顯示 metadata（text_withheld=true；即使 include=body 亦不回內文）。</span>
        </div>`
      : html`<div class="text-block">
          ${textMode === "body"
            ? bodyLoading
              ? "正在讀取全文…"
              : bodyError || bodyText || m.text_excerpt || "—"
            : m.text_excerpt ?? "—"}
        </div>`}

    <div class="section-label">回條時間軸（跨網八階）</div>
    <${Timeline} m=${m} />

    <div class="section-label">Hop 預算（Loop Guard）</div>
    <div class="hop-box">
      <${HopMeter} m=${m} />
      <span class="mono small">hop ${m.hop_count} / ${m.max_hops}</span>
      <span class="small muted">expects_reply=${m.expects_reply ? "true" : "false"}</span>
    </div>
    ${m.loop_guard_budget === "exhausted" &&
    html`<div class="callout callout-warn">
      <span class="callout-icon"><${Icon} name="alert" size=${14} /></span>
      <div>Loop Guard：已達 hop 上限（${m.hop_count}/${m.max_hops}），expects_reply 已強制為 false，不再自動回覆。</div>
    </div>`}

    <div class="section-label">回條 metadata</div>
    <div class="meta-grid">
      <${MetaItem} k="ask_id"><span class="mono">${m.ask_id || "—"}</span></${MetaItem}>
      <${MetaItem} k="reply_to_id"><span class="mono">${m.reply_to_id || "—"}</span></${MetaItem}>
      <${MetaItem} k="broadcast_id"><span class="mono">${m.broadcast_id || "—"}</span></${MetaItem}>
      <${MetaItem} k="room">${m.room}</${MetaItem}>
      <${MetaItem} k="created_at"><span class="mono">${fmtDateTime(m.created_at)}</span></${MetaItem}>
      <${MetaItem} k="read_at"><span class="mono">${fmtTime(m.read_at)}</span></${MetaItem}>
      <${MetaItem} k="queued_at_relay"><span class="mono">${fmtTime(m.queued_at_relay)}</span></${MetaItem}>
      <${MetaItem} k="relayed_at"><span class="mono">${fmtTime(m.relayed_at)}</span></${MetaItem}>
      <${MetaItem} k="room_ack_reached"><span class="mono">${m.room_ack_reached ? "true" : "false"}</span></${MetaItem}>
      <${MetaItem} k="attachment_count"><span class="mono">${m.attachment_count}</span></${MetaItem}>
      <${MetaItem} k="receipt_detail"><span class="mono">${m.receipt_detail || "—"}</span></${MetaItem}>
    </div>
    ${m.delivery_status === "failed" &&
    html`<div class="callout callout-warn">
      <span class="callout-icon"><${Icon} name="alert" size=${14} /></span>
      <div>投遞失敗：${m.receipt_detail || "failed"}（訊息仍保留在 store，供後續對帳）。</div>
    </div>`}
  </div>`;
}

function BroadcastDetail({ thread, now, loopGuard, onSelectRecipient }) {
  const items = thread.items;
  const total = items.length;
  const counts = countStatuses(items);
  const segments = STATUS_ORDER.filter((s) => counts[s]).map((s) => ({
    status: s,
    n: counts[s],
    token: deliveryToken(s),
  }));
  const supps = loopGuard.suppressions.filter((s) => s.broadcast_id === thread.broadcast_id);
  return html`<div>
    <div class="detail-head">
      <span class="tag tag-brand"><${Icon} name="broadcast" size=${11} /> 廣播</span>
      <span class="tag tag-mono">hop 1</span>
      <span class="tag">${thread.room || "global"}</span>
      <span class="detail-id">${thread.broadcast_id}</span>
    </div>
    <div class="route-line">
      <span>${thread.from_name}</span>
      <span class="small muted">→ ${total} 位收件者</span>
      <span class="small muted">· ${fmtDateTime(thread.created_at)}（${fmtAgo(thread.created_at, now)}）</span>
    </div>

    <div class="section-label">展開狀態分布</div>
    <div class="bc-bar">
      ${segments.map(
        (s) =>
          html`<div
            key=${s.status}
            class=${`bc-seg-${s.token}`}
            style=${{ width: `${(s.n / total) * 100}%` }}
            title=${`${DELIVERY_LABEL[s.status] || s.status} × ${s.n}`}
          ></div>`
      )}
    </div>
    <div class="bc-legend">
      ${segments.map(
        (s) =>
          html`<span key=${s.status} class="legend-item">
            <${Dot} token=${s.token} />${DELIVERY_LABEL[s.status] || s.status} × ${s.n}
          </span>`
      )}
    </div>

    <div class="section-label">收件者（${total}）</div>
    <table class="table">
      <thead>
        <tr>
          <th>收件者</th>
          <th>狀態</th>
          <th>已受理</th>
          <th>已取用</th>
          <th>已回覆</th>
        </tr>
      </thead>
      <tbody>
        ${items.map(
          (r) =>
            html`<tr
              key=${r.message_id}
              class="recipient-row"
              onClick=${() => onSelectRecipient(r.message_id)}
              title="點擊檢視該收件者回條"
            >
              <td class="cell-strong">${r.to_name}</td>
              <td>
                <${Chip} token=${deliveryToken(r.delivery_status)}>${DELIVERY_LABEL[r.delivery_status] || r.delivery_status}</${Chip}>
              </td>
              <td class="mono small">${fmtTime(r.accepted_at)}</td>
              <td class="mono small">${fmtTime(r.fetched_at)}</td>
              <td class="mono small">${fmtTime(r.replied_at)}</td>
            </tr>`
        )}
      </tbody>
    </table>
    ${supps.length > 0 &&
    html`<div class="callout callout-info">
      <span class="callout-icon"><${Icon} name="lock" size=${14} /></span>
      <div>此廣播有 ${supps.length} 筆回覆抑制紀錄（詳見右側 Loop Guard 面板）。</div>
    </div>`}
  </div>`;
}

function GuardPanel({ items, loopGuard, now, onSelectMessage }) {
  const supps = loopGuard.suppressions;
  const exhausted = items.filter((m) => m.loop_guard_budget === "exhausted");
  return html`<section class="card guard-panel">
    <header class="card-head">
      <div>
        <h2>Loop Guard</h2>
        <p class="card-sub">廣播回覆抑制與 hop 預算</p>
      </div>
      <div class="card-right"><span class="tag">${supps.length} 抑制</span></div>
    </header>
    <div class="card-body">
      <div class="section-label" style=${{ marginTop: 0 }}>回覆抑制（broadcast_suppressions）</div>
      ${supps.length === 0
        ? html`<div class="small muted">目前沒有抑制紀錄。</div>`
        : supps.map(
            (s, i) =>
              html`<div key=${i} class="guard-item">
                <div class="guard-route">${s.sender_name} → ${s.recipient_name}</div>
                <div class="guard-meta">
                  <span class="mono">${shortId(s.broadcast_id)}</span>
                  <span>${fmtAgo(s.created_at, now)}</span>
                </div>
                <div class="guard-meta">
                  ${s.reply_used_at == null
                    ? html`<${Chip} token="warn">抑制中・待允許回覆</${Chip}>`
                    : html`<${Chip} token="ok">已放行回覆（${fmtAgo(s.reply_used_at, now)}）</${Chip}>`}
                </div>
              </div>`
          )}

      <div class="section-label">Hop 預算已耗盡（${exhausted.length}）</div>
      ${exhausted.length === 0
        ? html`<div class="small muted">沒有訊息達到 hop 上限。</div>`
        : exhausted.map(
            (m) =>
              html`<button key=${m.message_id} class="guard-item" onClick=${() => onSelectMessage(m.message_id)}>
                <div class="guard-route">${m.from_name} → ${m.to_name}</div>
                <div class="guard-meta">
                  <span class="tag tag-mono">hop ${m.hop_count}/${m.max_hops}</span>
                  <span class="mono">${shortId(m.message_id)}</span>
                </div>
              </button>`
          )}

      <p class="guard-foot">
        即時攔截事件（<code>ask @all</code>、reply 廣播被 <code>broadcast_ping_pong_blocked</code> 拒絕）不落盤；MVP
        僅呈現 suppression 現況與 hop 預算（spec §3.6）。
      </p>
    </div>
  </section>`;
}

export function useMessagesState() {
  const initialParams = useMemo(() => new URLSearchParams(location.search), []);
  const [tab, setTab] = useState(
    TABS.some((t) => t.id === initialParams.get("tab")) ? initialParams.get("tab") : "all"
  );
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState(initialParams.get("select") || null);
  return {
    tab, setTab,
    query, setQuery,
    selectedKey, setSelectedKey,
  };
}

export function MessagesView({ state, data, now }) {
  const { messages, loopGuard, health } = data;
  const items = messages.items;
  const {
    tab, setTab,
    query, setQuery,
    selectedKey, setSelectedKey,
  } = state;

  const threads = useMemo(() => buildThreads(items), [items]);
  const visible = useMemo(
    () => threads.filter((t) => matchesThread(t, tab, query.trim().toLowerCase())),
    [threads, tab, query]
  );
  const selected = visible.find((t) => t.key === selectedKey) || visible[0] || null;

  const selectMessage = (message_id) => {
    setTab("all");
    setSelectedKey(`m:${message_id}`);
  };

  return html`<div class="messages-view">
    <div class="view-head">
      <div>
        <h2>訊息傳輸狀態</h2>
        <p>訊息生命週期回條（sent → accepted_by_transport → fetched_by_agent → replied）、廣播展開與 Loop Guard 檢視</p>
      </div>
      <span class="tag tag-mono" style=${{ marginLeft: "auto" }}>generated_at ${messages.generated_at}</span>
    </div>

    ${!health.store_exists
      ? html`<${Banner} token="warn">
          <span class="banner-icon"><${Icon} name="alert" size=${16} /></span>
          <div><strong>HAIL_HOME 尚未初始化</strong>：messages 與 suppression 表不存在，以下為空狀態。</div>
        </${Banner}>`
      : null}

    <div class="msg-layout">
      <section class="card msg-list-card">
        <div class="msg-controls">
          <div class="search-box">
            <${Icon} name="search" size=${14} />
            <input
              type="search"
              placeholder="搜尋 message_id／ask_id／名稱…"
              value=${query}
              onInput=${(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <div class="tab-row">
            ${TABS.map(
              (t) =>
                html`<button class=${`tab${tab === t.id ? " is-active" : ""}`} onClick=${() => setTab(t.id)}>
                  ${t.label}
                </button>`
            )}
          </div>
        </div>
        <div class="msg-list">
          ${visible.length === 0
            ? html`<div style=${{ padding: "18px 14px" }}>
                <${Empty} title="沒有符合的訊息">調整篩選或搜尋條件。</${Empty}>
              </div>`
            : visible.map(
                (t) =>
                  html`<${ThreadRow}
                    key=${t.key}
                    t=${t}
                    selected=${selected?.key === t.key}
                    now=${now}
                    onSelect=${() => setSelectedKey(t.key)}
                  />`
              )}
        </div>
      </section>

      <section class="card msg-detail">
        <header class="card-head">
          <div>
            <h2>${selected?.kind === "broadcast" ? "廣播回條" : "訊息回條"}</h2>
            <p class="card-sub">message_id／ask_id／broadcast_id 查詢結果（唯讀）</p>
          </div>
        </header>
        <div class="card-body">
          ${!selected
            ? html`<${Empty} title="尚無訊息">store 為空，或目前篩選沒有結果。</${Empty}>`
            : selected.kind === "broadcast"
              ? html`<${BroadcastDetail}
                  thread=${selected}
                  now=${now}
                  loopGuard=${loopGuard}
                  onSelectRecipient=${selectMessage}
                />`
              : html`<${MessageDetail} key=${selected.item.message_id} m=${selected.item} now=${now} />`}
        </div>
      </section>

      <${GuardPanel} items=${items} loopGuard=${loopGuard} now=${now} onSelectMessage=${selectMessage} />
    </div>
  </div>`;
}
