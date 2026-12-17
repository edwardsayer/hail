// dev/prototypes/webui-dashboard/ui.js
// 共用小型元件、格式化與狀態語意（對齊 dev/specs/webui.dashboard.md §5）。

import { h } from "preact";
import htm from "htm";

export const html = htm.bind(h);

/* ---------- 格式化 ---------- */

const pad = (n) => String(n).padStart(2, "0");

export function fmtTime(ms) {
  if (ms == null) return "—";
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtDateTime(ms) {
  if (ms == null) return "—";
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtAgo(ms, now) {
  if (ms == null) return "—";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "剛剛";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分鐘前`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} 小時前`;
  const d = Math.round(hr / 24);
  return `${d} 天前`;
}

export function shortId(id) {
  if (!id) return "—";
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/* ---------- 狀態語意（spec §5） ---------- */

export const TOKEN_LABEL = {
  ok: "正常",
  info: "進行中",
  warn: "注意",
  error: "錯誤",
  offline: "離線",
};

export function doctorToken(status) {
  switch (status) {
    case "ok":
      return "ok";
    case "warn":
      return "warn";
    case "invalid_json":
      return "error";
    case "missing":
      return "offline";
    default:
      return "offline";
  }
}

export function deliveryToken(status) {
  switch (status) {
    case "replied":
    case "fetched_by_agent":
    case "read":
      return "ok";
    case "accepted_by_transport":
    case "woken":
    case "queued":
    case "queued_at_relay":
    case "sent":
    case "dispatching":
      return "info";
    case "failed":
      return "error";
    default:
      return "offline";
  }
}

export const DELIVERY_LABEL = {
  sent: "已寫入",
  queued: "排隊中",
  queued_at_relay: "中繼暫存",
  woken: "已喚醒",
  dispatching: "投遞中",
  accepted_by_transport: "已受理",
  read: "已讀",
  fetched_by_agent: "已取用",
  replied: "已回覆",
  failed: "失敗",
};

export const VERDICT_LABEL = {
  push: "即時喚醒",
  queue: "排隊稍後",
  hook_drain: "hook 補收",
  pull_only: "僅輪詢",
};

export function verdictToken(v) {
  switch (v) {
    case "push":
      return "ok";
    case "queue":
      return "info";
    case "hook_drain":
      return "warn";
    default:
      return "offline";
  }
}

export function nodeToken(node) {
  if (!node) return "offline";
  if (node.kind === "session") {
    if (node.status === "offline") return "offline";
    return node.status === "busy" ? "info" : "ok";
  }
  if (node.kind === "machine") return "info";
  if (node.kind === "hub" || node.kind === "cloudbot") return node.available ? "ok" : "offline";
  return node.status === "unavailable" ? "offline" : node.status === "warn" ? "warn" : "ok";
}

export function nodeStatusLabel(node) {
  if (!node) return "—";
  if (node.kind === "session") {
    if (node.status === "offline") return "離線";
    return node.status === "busy" ? "忙碌" : "在線";
  }
  if (node.kind === "machine") return "已配置";
  if (node.kind === "hub") return node.available ? "可用" : "未連線";
  if (node.kind === "cloudbot") return node.available ? "可用" : "未實作";
  return "可用";
}

/* ---------- 基礎元件 ---------- */

export function Dot({ token = "offline", pulse = false }) {
  return html`<span class=${`dot dot-${token}${pulse ? " pulse" : ""}`} aria-hidden="true"></span>`;
}

export function Chip({ token = "offline", children, title }) {
  return html`<span class=${`chip chip-${token}`} title=${title}><${Dot} token=${token} />${children}</span>`;
}

export function Card({ title, sub, right, children, className = "" }) {
  return html`<section class=${`card ${className}`}>
    ${
      title || right
        ? html`<header class="card-head">
            <div>
              <h2>${title}</h2>
              ${sub && html`<p class="card-sub">${sub}</p>`}
            </div>
            ${right && html`<div class="card-right">${right}</div>`}
          </header>`
        : null
    }
    <div class="card-body">${children}</div>
  </section>`;
}

export function Empty({ title, children }) {
  return html`<div class="empty">
    <div class="empty-title">${title}</div>
    ${children && html`<div class="empty-body">${children}</div>`}
  </div>`;
}

export function Banner({ token = "warn", children }) {
  return html`<div class=${`banner banner-${token}`} role="status">${children}</div>`;
}

/* ---------- Inline SVG 圖示 ---------- */

export function Icon({ name, size = 16 }) {
  const p = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  };
  switch (name) {
    case "deployment":
      return html`<svg ...${p}><path d="M3 12h4l2-5 4 10 2-5h6" /></svg>`;
    case "topology":
      return html`<svg ...${p}><circle cx="5" cy="6" r="2" /><circle cx="19" cy="6" r="2" /><circle cx="12" cy="18" r="2" /><path d="M6.8 7.4 10.6 16M17.2 7.4 13.4 16M7 6h10" /></svg>`;
    case "messages":
      return html`<svg ...${p}><path d="M4 5h16v11H9l-5 4z" /></svg>`;
    case "lock":
      return html`<svg ...${p}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>`;
    case "broadcast":
      return html`<svg ...${p}><circle cx="12" cy="12" r="2" /><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.6 4.6a10.5 10.5 0 0 0 0 14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8" /></svg>`;
    case "search":
      return html`<svg ...${p}><circle cx="11" cy="11" r="6" /><path d="m20 20-3.5-3.5" /></svg>`;
    case "alert":
      return html`<svg ...${p}><path d="M12 4 2.5 20h19z" /><path d="M12 10v4M12 17h.01" /></svg>`;
    case "arrow":
      return html`<svg ...${p}><path d="M5 12h14M13 6l6 6-6 6" /></svg>`;
    case "stream":
      return html`<svg ...${p}><path d="M4 12h3l3-6 4 12 3-6h3" /></svg>`;
    default:
      return html`<svg ...${p}><circle cx="12" cy="12" r="8" /></svg>`;
  }
}

export function LogoMark({ size = 28 }) {
  return html`<svg width=${size} height=${size} viewBox="0 0 32 32" aria-hidden="true">
    <rect x="1" y="1" width="30" height="30" rx="9" fill="#2563eb" />
    <path d="M9 22V10M9 16h7M16 10v12M22 10v4M22 18v4" stroke="#fff" stroke-width="2.4" stroke-linecap="round" fill="none" />
  </svg>`;
}
