// dev/prototypes/webui-dashboard/views/topology.js
// 視圖二：連線拓蹼 v2 — 三區星狀（Client hosts ↔ Cloud Hub ↔ Cloudbots）— spec §6.2
//
// 左區：Client hosts（this-host 展開，內含 Workspace 容器包覆 Agents 與 Local Gateway；
//       遠端主機預設摺疊，可點擊展開邏輯成員）。
// 中區：Cloud Relay Hub（cursor 同步、離線 queued_at_relay 暫存）。
// 右區：Cloudbots（Webhook / OpenAI Dot (MCP Events) / Claude Duet (MCP Tasks) / Muse Bot）。

import { useState, useMemo } from "preact/hooks";
import { html, Chip, Dot, Icon, Banner, nodeToken, fmtDateTime } from "../ui.js";

const L = {
  laneX: 22,
  hostX: 44,
  hostW: 560,
  gapY: 14,
  hubX: 700,
  hubW: 140,
  hubH: 78,
  cbX: 886,
  cbW: 186,
  cbH: 46,
  cbGap: 10,
  top: 46,
  innerPad: 10,
  wsGap: 8,
  wsHeader: 28,
  chipH: 30,
  chipGap: 6,
  hostHeader: 36,
  gatewayH: 44,
  viewW: 1078,
  collapsedH: 52,
};

const HARNESS_ORDER = ["pi", "claude-code", "codex", "jcode", "antigravity"];
const WS_ORDER = ["herdr", "orca", "acp-host", "osc"];

function cut(s, n) {
  s = String(s ?? "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function sessionToken(s) {
  if (s.status === "offline") return "offline";
  return s.status === "busy" ? "info" : "ok";
}

function sessionStatusWord(s) {
  if (s.status === "offline") return "離線";
  return s.status === "busy" ? "忙碌" : "在線";
}

/* ---------- 版面計算（確定性，無量測） ---------- */

function layoutHost(host, expanded, top) {
  const x = L.hostX;
  const w = L.hostW;
  if (!expanded) {
    return { host, expanded: false, x, y: top, w, h: L.collapsedH, boxes: [], gateway: null };
  }
  const boxes = host.workspaces;
  const n = Math.max(1, boxes.length);
  const innerW = w - 2 * L.innerPad;
  const boxW = (innerW - (n - 1) * L.wsGap) / n;
  let maxRows = 1;
  for (const b of boxes) maxRows = Math.max(maxRows, b.sessions.length || 1);
  const boxH = L.wsHeader + maxRows * L.chipH + (maxRows - 1) * L.chipGap + 8;
  const boxesTop = top + L.hostHeader + 6;
  const wsBoxes = boxes.map((b, i) => {
    const bx = x + L.innerPad + i * (boxW + L.wsGap);
    const chips = b.sessions.map((s, j) => ({
      session: s,
      x: bx + 4,
      y: boxesTop + L.wsHeader + j * (L.chipH + L.chipGap),
      w: boxW - 8,
      h: L.chipH,
    }));
    return {
      workspace: b.workspace,
      supports_draft_wait: b.supports_draft_wait,
      x: bx,
      y: boxesTop,
      w: boxW,
      h: boxH,
      chips,
    };
  });
  const gwY = boxesTop + boxH + 8;
  const gateway = { gateway: host.gateway, x: x + L.innerPad, y: gwY, w: innerW, h: L.gatewayH };
  const h = L.hostHeader + 6 + boxH + 8 + L.gatewayH + 8;
  return { host, expanded: true, x, y: top, w, h, boxes: wsBoxes, gateway };
}

function computeLayout(topology, expanded) {
  const hostLayouts = [];
  let y = L.top;
  for (const h of topology.hosts) {
    const isExpanded = h.role === "local" || expanded.has(h.id);
    const hl = layoutHost(h, isExpanded, y);
    hostLayouts.push(hl);
    y += hl.h + L.gapY;
  }
  const hostsHeight = y - L.gapY - L.top;
  const cbTotal =
    topology.cloudbots.length * L.cbH + Math.max(0, topology.cloudbots.length - 1) * L.cbGap;
  const zoneH = Math.max(hostsHeight, cbTotal, L.hubH, 240);
  const viewH = L.top + zoneH + 14;
  const centerY = L.top + zoneH / 2;
  const hubPos = { x: L.hubX, y: centerY - L.hubH / 2, w: L.hubW, h: L.hubH };
  let cbY = centerY - cbTotal / 2;
  const cbLayouts = topology.cloudbots.map((cb) => {
    const box = { node: cb, x: L.cbX, y: cbY, w: L.cbW, h: L.cbH };
    cbY += L.cbH + L.cbGap;
    return box;
  });
  return { hostLayouts, hubPos, cbLayouts, viewH };
}

function hostAnchor(hl) {
  if (hl.expanded && hl.gateway) {
    return { x: hl.x + hl.w - L.innerPad, y: hl.gateway.y + hl.gateway.h / 2 };
  }
  return { x: hl.x + hl.w, y: hl.y + hl.h / 2 };
}

function bezier(x1, y1, x2, y2) {
  const dx = Math.max(18, (x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/* ---------- 子元件 ---------- */

function SessionChip({ chip, selected, dim, onSelect }) {
  const s = chip.session;
  const token = sessionToken(s);
  const label = cut(s.label, 15);
  const unread = s.unread_count > 0 ? s.unread_count : null;
  return html`<g
    class=${`tnode chip-node${selected ? " is-selected" : ""}${dim ? " is-dim" : ""}`}
    transform=${`translate(${chip.x} ${chip.y})`}
    role="button"
    tabindex="0"
    aria-label=${`Agent ${s.label}：${s.harness}，${sessionStatusWord(s)}`}
    onClick=${(ev) => {
      ev.stopPropagation();
      onSelect(s.id);
    }}
    onKeyDown=${(ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onSelect(s.id);
      }
    }}
  >
    <title>${`${s.label} · ${s.harness} · ${s.workspace_type}/${s.workspace_target || "—"}`}</title>
    <rect class=${`node-bg nb-${token}`} width=${chip.w} height=${chip.h} rx="7" />
    <circle class=${`node-dot-${token}`} cx="10" cy=${chip.h / 2} r="3" />
    <text class="chip-label" x="18" y="13">${label}</text>
    <text class="chip-sub" x="18" y="24">${s.harness} · ${sessionStatusWord(s)}</text>
    ${
      unread != null
        ? html`<g>
            <circle cx=${chip.w - 9} cy="8" r="6.5" fill="#dc2626" />
            <text class="chip-badge" x=${chip.w - 9} y="10.6" text-anchor="middle">${unread}</text>
          </g>`
        : null
    }
  </g>`;
}

function WorkspaceBox({ box, selectedId, onSelect }) {
  const draftMark = box.supports_draft_wait ? " · dw" : "";
  return html`<g>
    <rect class="ws-rect" x=${box.x} y=${box.y} width=${box.w} height=${box.h} rx="9" />
    <text class="ws-head" x=${box.x + 8} y=${box.y + 18}>
      ${box.workspace}${draftMark}
    </text>
    <title>${`${box.workspace} workspace（supports_draft_wait=${box.supports_draft_wait}）`}</title>
    ${
      box.chips.length === 0
        ? html`<text class="ws-empty" x=${box.x + 8} y=${box.y + L.wsHeader + 18}>（無 Agent）</text>`
        : box.chips.map(
            (chip) =>
              html`<${SessionChip}
                key=${chip.session.id}
                chip=${chip}
                selected=${selectedId === chip.session.id}
                dim=${false}
                onSelect=${onSelect}
              />`
          )
    }
  </g>`;
}

function HostHeader({ hl, selectedId, onSelect, onToggle, onHover }) {
  const h = hl.host;
  const token = h.status === "offline" ? "offline" : "ok";
  const allSessions = h.workspaces.flatMap((w) => w.sessions);
  const agentCount = allSessions.length;
  const offlineCount = allSessions.filter((s) => s.status === "offline").length;
  const transport =
    h.transport_kind === "ssh"
      ? `ssh · ${h.ssh || "ssh"}`
      : h.transport_kind === "mcp"
        ? `mcp · ${h.hub || "hub"}`
        : h.transport_kind;
  const gwText = h.gateway.present
    ? h.gateway.status === "ok"
      ? `gateway ok · cursor ${h.gateway.cursor || "—"}`
      : `gateway ${h.gateway.status}${h.gateway.queued_at_relay ? ` · queued_at_relay ×${h.gateway.queued_at_relay}` : ""}`
    : h.relay
      ? `relay cursor ${h.relay.last_cursor || "—"}`
      : "gateway 未配置（選配）";
  const summary = `${transport} · ${agentCount} agents${offlineCount ? `（${offlineCount} 離線）` : ""} · ${gwText}`;
  const selected = selectedId === h.id;
  const activate = () => {
    onSelect(h.id);
    if (h.role === "remote") onToggle(h.id);
  };
  return html`<g
    class="host-head"
    role="button"
    tabindex="0"
    aria-label=${`主機 ${h.label}：${h.status}`}
    onClick=${(ev) => {
      ev.stopPropagation();
      activate();
    }}
    onKeyDown=${(ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activate();
      }
    }}
    onMouseEnter=${() => onHover(h.id)}
    onMouseLeave=${() => onHover(null)}
  >
    <rect
      class="host-head-bg"
      x=${hl.x + 1}
      y=${hl.y + 1}
      width=${hl.w - 2}
      height=${L.hostHeader - 2}
      rx="10"
    />
    <circle class=${`node-dot-${token}`} cx=${hl.x + 16} cy=${hl.y + 19} r="4.5" />
    <text class="host-name" x=${hl.x + 28} y=${hl.y + 23}>${h.label}</text>
    ${h.role === "local" ? html`<text class="host-tag" x=${hl.x + 132} y=${hl.y + 23}>本機</text>` : null}
    ${h.role === "remote"
      ? html`<text class="host-toggle" x=${hl.x + hl.w - 10} y=${hl.y + 23} text-anchor="end">
          ${hl.expanded ? "▾ 收合" : "▸ 展開"}
        </text>`
      : null}
    ${
      hl.expanded
        ? null
        : html`<text class="host-summary" x=${hl.x + 28} y=${hl.y + 42}>${cut(summary, 62)}</text>`
    }
    ${
      hl.expanded && h.role === "remote"
        ? html`<text class="host-summary" x=${hl.x + hl.w - 62} y=${hl.y + 23} text-anchor="end">${h.transport_kind}</text>`
        : null
    }
    ${selected ? html`<rect class="host-sel-ring" x=${hl.x} y=${hl.y} width=${hl.w} height=${hl.h} rx="12" />` : null}
  </g>`;
}

function GatewayStrip({ gw, selected, dim, onSelect }) {
  const g = gw.gateway;
  const token = g.present ? (g.status === "ok" ? "ok" : g.status === "offline" ? "offline" : "warn") : "offline";
  const statusText = g.present
    ? `${g.status} · cursor ${g.cursor || "—"} · queued_at_relay ${g.queued_at_relay}`
    : "未配置（present:false · 選配）";
  return html`<g
    class=${`tnode gw-node${selected ? " is-selected" : ""}${dim ? " is-dim" : ""}`}
    transform=${`translate(${gw.x} ${gw.y})`}
    role="button"
    tabindex="0"
    aria-label="Local Gateway"
    onClick=${(ev) => {
      ev.stopPropagation();
      onSelect(g.id);
    }}
    onKeyDown=${(ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onSelect(g.id);
      }
    }}
  >
    <rect class=${`node-bg nb-${token} gw-bg`} width=${gw.w} height=${gw.h} rx="8" />
    <circle class=${`node-dot-${token}`} cx="14" cy=${gw.h / 2} r="3.5" />
    <text class="gw-title" x="26" y="18">Local Gateway</text>
    <text class="gw-tag" x="104" y="18">選配</text>
    <text class="gw-mode" x="132" y="18">${g.mode}</text>
    <text class="gw-status" x="26" y="33">${statusText}</text>
    <text class="gw-hint" x=${gw.w - 10} y=${gw.h / 2 + 4} text-anchor="end">對外 ↔ Cloud Hub · WebUI 出口</text>
  </g>`;
}

function HostCard({ hl, selectedId, onSelect, onToggle, onHover }) {
  const h = hl.host;
  const offline = h.status === "offline";
  return html`<g>
    <rect
      class=${`host-card${offline ? " is-offline" : ""}`}
      x=${hl.x}
      y=${hl.y}
      width=${hl.w}
      height=${hl.h}
      rx="12"
    />
    <${HostHeader}
      hl=${hl}
      selectedId=${selectedId}
      onSelect=${onSelect}
      onToggle=${onToggle}
      onHover=${onHover}
    />
    ${
      hl.expanded
        ? html`<g>
            ${hl.boxes.map(
              (b) =>
                html`<${WorkspaceBox}
                  key=${b.workspace}
                  box=${b}
                  selectedId=${selectedId}
                  onSelect=${onSelect}
                />`
            )}
            <${GatewayStrip}
              gw=${hl.gateway}
              selected=${selectedId === h.gateway.id}
              dim=${false}
              onSelect=${onSelect}
            />
          </g>`
        : null
    }
  </g>`;
}

function HubBox({ hub, pos, selected, onSelect, onHover }) {
  const token = hub.available ? "ok" : "offline";
  const line2 = hub.available ? `cursor ${hub.cursor || "—"} · ok` : "unavailable";
  const line3 = hub.available ? "多主機共用 · relay" : "尚未觀測 relay cursor";
  return html`<g
    class=${`tnode hub-node${selected ? " is-selected" : ""}`}
    transform=${`translate(${pos.x} ${pos.y})`}
    role="button"
    tabindex="0"
    aria-label="Cloud Relay Hub"
    onClick=${(ev) => {
      ev.stopPropagation();
      onSelect(hub.id);
    }}
    onKeyDown=${(ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onSelect(hub.id);
      }
    }}
    onMouseEnter=${() => onHover(hub.id)}
    onMouseLeave=${() => onHover(null)}
  >
    <rect class=${`node-bg nb-${token} hub-bg`} width=${pos.w} height=${pos.h} rx="12" />
    <circle class=${`node-dot-${token}`} cx="14" cy="20" r="4" />
    <text class="hub-title" x="24" y="24">Cloud Relay Hub</text>
    <text class="hub-line" x="12" y="42">${line2}</text>
    <text class="hub-line hub-line-faint" x="12" y="58">${line3}</text>
  </g>`;
}

function CloudbotBox({ box, selected, onSelect, onHover }) {
  const cb = box.node;
  const token = cb.available ? "ok" : "offline";
  return html`<g
    class=${`tnode cb-node${selected ? " is-selected" : ""}`}
    transform=${`translate(${box.x} ${box.y})`}
    role="button"
    tabindex="0"
    aria-label=${`Cloudbot ${cb.label}`}
    onClick=${(ev) => {
      ev.stopPropagation();
      onSelect(cb.id);
    }}
    onKeyDown=${(ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onSelect(cb.id);
      }
    }}
    onMouseEnter=${() => onHover(cb.id)}
    onMouseLeave=${() => onHover(null)}
  >
    <title>${`${cb.label} · ${cb.protocol}`}</title>
    <rect class=${`node-bg nb-${token}`} width=${box.w} height=${box.h} rx="9" />
    <circle class=${`node-dot-${token}`} cx="14" cy="16" r="3.5" />
    <text class="cb-label" x="24" y="19">${cut(cb.label, 25)}</text>
    <text class="cb-sub" x="24" y="35">${cb.protocol} · ${cb.available ? `${cb.configured_count ?? 0} 節點` : "未實作"}</text>
  </g>`;
}

function EdgeLayer({ topology, layout, focusId }) {
  const hub = layout.hubPos;
  const hostById = new Map(layout.hostLayouts.map((hl) => [hl.host.id, hl]));
  const cbByNode = new Map(layout.cbLayouts.map((b) => [b.node.id, b]));

  // 端點散佈：避免所有 relay 邊擠在 hub 左緣同一點
  const relayEdges = topology.edges.filter((e) => e.kind === "relay");
  const serveEdges = topology.edges.filter((e) => e.kind === "serves");
  const directEdges = topology.edges.filter((e) => e.kind === "direct");

  const items = [];

  relayEdges.forEach((e, i) => {
    const hl = hostById.get(e.from);
    if (!hl) return;
    const a = hostAnchor(hl);
    const spread = relayEdges.length > 1 ? (hub.h - 30) / (relayEdges.length - 1) : 0;
    const hy = hub.y + 15 + (relayEdges.length > 1 ? i * spread : (hub.h - 30) / 2);
    const hot = focusId && (e.from === focusId || e.to === focusId);
    const dim = focusId && !hot;
    items.push({
      key: `${e.from}->${e.to}`,
      d: bezier(a.x, a.y, hub.x, hy),
      cls: `edge edge-${e.status}${hot ? " is-hot" : ""}${dim ? " is-dim" : ""}`,
      label: e.label,
      labelX: (a.x + hub.x) / 2,
      labelY: (a.y + hy) / 2 - 5,
      labelCls: `edge-label${e.status === "offline" ? " edge-label-warn" : ""}`,
    });
  });

  serveEdges.forEach((e, i) => {
    const box = cbByNode.get(e.to);
    if (!box) return;
    const spread = serveEdges.length > 1 ? (hub.h - 30) / (serveEdges.length - 1) : 0;
    const hy = hub.y + 15 + (serveEdges.length > 1 ? i * spread : (hub.h - 30) / 2);
    const hot = focusId && (e.from === focusId || e.to === focusId);
    const dim = focusId && !hot;
    items.push({
      key: `${e.from}->${e.to}`,
      d: bezier(hub.x + hub.w, hy, box.x, box.y + box.h / 2),
      cls: `edge edge-${e.status}${hot ? " is-hot" : ""}${dim ? " is-dim" : ""}`,
      label: "",
    });
  });

  directEdges.forEach((e) => {
    const a = hostById.get(e.from);
    const b = hostById.get(e.to);
    if (!a || !b) return;
    const ya = a.y + a.h / 2;
    const yb = b.y + b.h / 2;
    const hot = focusId && (e.from === focusId || e.to === focusId);
    const dim = focusId && !hot;
    items.push({
      key: `${e.from}<->${e.to}`,
      d: `M ${a.x} ${ya} H ${L.laneX} V ${yb} H ${b.x}`,
      cls: `edge edge-${e.status}${hot ? " is-hot" : ""}${dim ? " is-dim" : ""}`,
      label: e.label,
      labelX: L.laneX + 2,
      labelY: (ya + yb) / 2,
      labelCls: "edge-label edge-label-lane",
      labelAnchor: "start",
    });
  });

  return html`<g class="edges">
    ${items.map(
      (it) => html`<path key=${it.key} class=${it.cls} d=${it.d} />`
    )}
    ${items
      .filter((it) => it.label)
      .map(
        (it) =>
          html`<text
            key=${`${it.key}:label`}
            class=${it.labelCls}
            x=${it.labelX}
            y=${it.labelY}
            text-anchor=${it.labelAnchor || "middle"}
          >
            ${it.label}
          </text>`
      )}
  </g>`;
}

/* ---------- Detail Drawer ---------- */

function Row({ k, children }) {
  return html`<dt>${k}</dt>
    <dd>${children}</dd>`;
}

function resolveSelected(topology, selectedId) {
  if (!selectedId) return null;
  if (selectedId === topology.hub.id) return { kind: "hub", node: topology.hub };
  const cb = topology.cloudbots.find((c) => c.id === selectedId);
  if (cb) return { kind: "cloudbot", node: cb };
  for (const h of topology.hosts) {
    if (h.id === selectedId) return { kind: "host", node: h };
    if (h.gateway.id === selectedId) return { kind: "gateway", node: h.gateway, host: h };
    for (const w of h.workspaces) {
      const s = w.sessions.find((x) => x.id === selectedId);
      if (s) return { kind: "session", node: s, host: h, workspace: w.workspace };
    }
  }
  return null;
}

function DrawerBody({ sel }) {
  switch (sel.kind) {
    case "host": {
      const h = sel.node;
      const agents = h.workspaces.reduce((n, w) => n + w.sessions.length, 0);
      return html`<dl class="kv">
        <${Row} k="host_id"><span class="mono">${h.host_id}</span></${Row}>
        <${Row} k="role">${h.role}${h.role === "local" ? "（本機）" : "（遠端 Client）"}</${Row}>
        <${Row} k="status">${h.status}</${Row}>
        <${Row} k="transport_kind"><span class="tag tag-mono">${h.transport_kind}</span></${Row}>
        ${h.hub ? html`<${Row} k="hub"><span class="mono">${h.hub}</span></${Row}>` : null}
        ${h.reachable !== undefined ? html`<${Row} k="reachable">${h.reachable === null ? "未知（未探測）" : h.reachable ? "true" : "false"}</${Row}>` : null}
        ${h.relay ? html`<${Row} k="relay"><span class="mono">cursor ${h.relay.last_cursor || "—"} · pending_ack ${h.relay.pending_ack_count} · age ${h.relay.age_ms == null ? "—" : `${Math.round(h.relay.age_ms / 1000)}s`}</span></${Row}>` : null}
        ${h.ssh ? html`<${Row} k="ssh"><span class="mono">${h.ssh}</span></${Row}>` : null}
        ${
          h.transport_kind === "via"
            ? html`<${Row} k="via">已配置（raw via 命令依隱私規則不輸出）</${Row}>`
            : null
        }
        <${Row} k="agents"><span class="mono">${agents}</span>（${h.workspaces
          .filter((w) => w.sessions.length)
          .map((w) => `${w.workspace}×${w.sessions.length}`)
          .join(" · ") || "—"}）</${Row}>
        <${Row} k="gateway">${h.gateway.present ? `${h.gateway.status} · cursor ${h.gateway.cursor || "—"}` : "未配置（選配）"}</${Row}>
      </dl>`;
    }
    case "gateway": {
      const g = sel.node;
      return html`<dl class="kv">
        <${Row} k="host"><span class="mono">${sel.host.label}</span></${Row}>
        <${Row} k="present">${g.present ? "true" : "false（未配置）"}</${Row}>
        <${Row} k="optional">${g.optional ? "true（選配）" : "false"}</${Row}>
        <${Row} k="mode"><span class="mono">${g.mode}</span></${Row}>
        <${Row} k="status">${g.status}</${Row}>
        <${Row} k="cursor"><span class="mono">${g.cursor || "—"}</span></${Row}>
        <${Row} k="queued_at_relay"><span class="mono">${g.queued_at_relay}</span></${Row}>
      </dl>
      <div class="callout" style=${{ marginTop: "10px" }}>
        Hybrid 模型：本機內部協作維持無 Daemon 直連 SQLite WAL；對外遠端（ssh／via／mcp2cli）、Webhook callback 與 WebUI
        狀態投影統一收進此選配 Local Gateway。
      </div>`;
    }
    case "session": {
      const s = sel.node;
      return html`<dl class="kv">
        <${Row} k="session_id"><span class="mono">${s.session_id}</span></${Row}>
        <${Row} k="harness"><span class="tag tag-mono">${s.harness}</span></${Row}>
        <${Row} k="host / ws">${sel.host.label} / ${sel.workspace}</${Row}>
        <${Row} k="workspace_target"><span class="mono">${s.workspace_target || "—"}</span></${Row}>
        <${Row} k="cwd"><span class="mono">${s.cwd}</span></${Row}>
        <${Row} k="room">${s.room}</${Row}>
        <${Row} k="pid"><span class="mono">${s.pid}</span></${Row}>
        <${Row} k="liveness">${s.liveness.live ? "live" : "offline"} · ${s.liveness.source}（${s.liveness.reason}）</${Row}>
        <${Row} k="id_source"><span class="mono">${s.id_source}</span></${Row}>
        <${Row} k="pid_source"><span class="mono">${s.pid_source}</span></${Row}>
        <${Row} k="unread_count"><span class="mono">${s.unread_count}</span></${Row}>
      </dl>
      <div class="section-label">capabilities</div>
      <div class="tag-row">${s.capabilities.map((c) => html`<span class="tag tag-mono">${c}</span>`)}</div>`;
    }
    case "hub":
      return html`<dl class="kv">
        <${Row} k="available">${sel.node.available ? "true" : "false"}</${Row}>
        <${Row} k="status">${sel.node.status}</${Row}>
        <${Row} k="cursor"><span class="mono">${sel.node.cursor || "—"}</span></${Row}>
        <${Row} k="updated_at"><span class="mono">${sel.node.updated_at ? fmtDateTime(sel.node.updated_at) : "—"}</span></${Row}>
        <${Row} k="reason"><span class="mono">${sel.node.reason || "—"}</span></${Row}>
      </dl>
      <div class="callout" style=${{ marginTop: "10px" }}>
        Hub 狀態由本機 <code>~/.hail/relays/*.json</code> 游標狀態檔推導（feature-detect，不主動探測、不建立檔案）；離線或無狀態時以
        <code>unavailable</code> 虛線呈現。
      </div>`;
    case "cloudbot":
      return html`<dl class="kv">
        <${Row} k="protocol"><span class="tag tag-mono">${sel.node.protocol}</span></${Row}>
        <${Row} k="available">${sel.node.available ? "true" : "false"}</${Row}>
        ${sel.node.configured_count != null ? html`<${Row} k="configured_count"><span class="mono">${sel.node.configured_count}</span></${Row}>` : null}
        <${Row} k="aliases"><span class="mono">${sel.node.aliases?.length ? sel.node.aliases.join(", ") : "—"}</span></${Row}>
        <${Row} k="rate_limit"><span class="mono">${sel.node.rate_limit ?? "—"}</span></${Row}>
        <${Row} k="reason"><span class="mono">${sel.node.reason || "—"}</span></${Row}>
      </dl>`;
    default:
      return null;
  }
}

function Drawer({ sel, onClose }) {
  if (!sel) {
    return html`<aside class="drawer">
      <div class="drawer-hint">
        點選任一節點檢視詳情：主機標頭（展開／收合遠端主機）、Workspace 內的 Agent chip、Local
        Gateway、Cloud Relay Hub 或 Cloudbot。
      </div>
    </aside>`;
  }
  const title =
    sel.kind === "host"
      ? sel.node.label
      : sel.kind === "gateway"
        ? `${sel.host.label} · Local Gateway`
        : sel.node.label;
  const sub =
    sel.kind === "host"
      ? `host · ${sel.node.status}`
      : sel.kind === "gateway"
        ? `gateway · ${sel.node.status}`
        : sel.kind === "session"
          ? `agent · ${sel.node.harness}`
          : sel.kind;
  return html`<aside class="drawer">
    <h3>
      <${Dot} token=${sel.kind === "session" ? sessionToken(sel.node) : sel.kind === "host" ? (sel.node.status === "offline" ? "offline" : "ok") : sel.kind === "gateway" ? (sel.node.present ? (sel.node.status === "ok" ? "ok" : "warn") : "offline") : sel.node.available ? "ok" : "offline"} />
      <span>${title}</span>
      <button class="drawer-close" onClick=${onClose} aria-label="關閉詳情">✕</button>
    </h3>
    <div class="drawer-sub">${sub}</div>
    <div class="drawer-section"><${DrawerBody} sel=${sel} /></div>
  </aside>`;
}

/* ---------- 表格視圖 ---------- */

function TopologyTable({ topology, selectedId, onSelect }) {
  const rows = [];
  for (const h of topology.hosts) {
    const agents = h.workspaces.reduce((n, w) => n + w.sessions.length, 0);
    rows.push({
      id: h.id,
      kind: "host",
      label: h.label,
      token: h.status === "offline" ? "offline" : "ok",
      statusLabel: h.role === "local" ? "本機" : "遠端",
      detail: `${h.transport_kind}${h.ssh ? ` · ${h.ssh}` : ""} · ${agents} agents · gateway ${
        h.gateway.present ? `${h.gateway.status}${h.gateway.cursor ? ` ${h.gateway.cursor}` : ""}` : "未配置"
      }`,
    });
    for (const w of h.workspaces) {
      for (const s of w.sessions) {
        rows.push({
          id: s.id,
          kind: "agent",
          label: s.label,
          token: sessionToken(s),
          statusLabel: sessionStatusWord(s),
          detail: `${s.harness} · ${h.label}/${w.workspace} · ${s.cwd} · pid ${s.pid} · unread ${s.unread_count}`,
        });
      }
    }
  }
  rows.push({
    id: topology.hub.id,
    kind: "hub",
    label: topology.hub.label,
    token: topology.hub.available ? "ok" : "offline",
    statusLabel: topology.hub.available ? "可用" : "未連線",
    detail: topology.hub.available
      ? `cursor ${topology.hub.cursor || "—"}${topology.hub.age_ms != null ? ` · age ${Math.round(topology.hub.age_ms / 1000)}s` : ""}`
      : topology.hub.reason,
  });
  for (const cb of topology.cloudbots) {
    rows.push({
      id: cb.id,
      kind: "cloudbot",
      label: cb.label,
      token: cb.available ? "ok" : "offline",
      statusLabel: cb.available ? "可用" : "未實作",
      detail: `${cb.protocol} · ${cb.available ? `${cb.configured_count ?? 0} 節點` : cb.reason || "未實作"}`,
    });
  }
  return html`<table class="table">
    <thead>
      <tr>
        <th>Kind</th>
        <th>節點</th>
        <th>狀態</th>
        <th>摘要</th>
      </tr>
    </thead>
    <tbody>
      ${rows.map(
        (r) => html`<tr
          key=${r.id}
          class=${`recipient-row${selectedId === r.id ? " is-selected" : ""}`}
          onClick=${() => onSelect(r.id)}
        >
          <td><span class="tag">${r.kind}</span></td>
          <td class="cell-strong">${r.label}</td>
          <td><${Chip} token=${r.token}>${r.statusLabel}</${Chip}></td>
          <td class="small muted">${r.detail}</td>
        </tr>`
      )}
    </tbody>
  </table>`;
}

/* ---------- 主視圖 ---------- */

export function useTopologyState() {
  const initialParams = useMemo(() => new URLSearchParams(location.search), []);
  const initialExpanded = useMemo(() => {
    const raw = initialParams.get("expand") || "";
    const set = new Set();
    for (const token of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
      const id = token.startsWith("host:") ? token : `host:${token}`;
      set.add(id);
    }
    return set;
  }, []);

  const [mode, setMode] = useState("graph");
  const [room, setRoom] = useState("all");
  const [harness, setHarness] = useState("all");
  const [workspace, setWorkspace] = useState("all");
  const [showOffline, setShowOffline] = useState(false);
  const [selectedId, setSelectedId] = useState(initialParams.get("node") || null);
  const [expanded, setExpanded] = useState(initialExpanded);
  return {
    mode, setMode,
    room, setRoom,
    harness, setHarness,
    workspace, setWorkspace,
    showOffline, setShowOffline,
    selectedId, setSelectedId,
    expanded, setExpanded,
  };
}

export function TopologyView({ state, data }) {
  const { topology, health } = data;
  const {
    mode, setMode,
    room, setRoom,
    harness, setHarness,
    workspace, setWorkspace,
    showOffline, setShowOffline,
    selectedId, setSelectedId,
    expanded, setExpanded,
  } = state;
  const [hoverId, setHoverId] = useState(null);

  const allSessions = topology.hosts.flatMap((h) => h.workspaces.flatMap((w) => w.sessions));
  const rooms = [...new Set(allSessions.map((s) => s.room || "global"))];
  const harnessIds = HARNESS_ORDER.filter((id) => allSessions.some((s) => s.harness === id));

  const filtered = useMemo(() => {
    const hosts = topology.hosts.map((h) => ({
      ...h,
      workspaces: h.workspaces.map((w) => ({
        ...w,
        sessions: w.sessions.filter((s) => {
          if (workspace !== "all" && w.workspace !== workspace) return false;
          if (!showOffline && s.status === "offline") return false;
          if (room !== "all" && (s.room || "global") !== room) return false;
          if (harness !== "all" && s.harness !== harness) return false;
          return true;
        }),
      })),
    }));
    return { ...topology, hosts };
  }, [topology, room, harness, workspace, showOffline]);

  const visibleCount = filtered.hosts.reduce((n, h) => n + h.workspaces.reduce((m, w) => m + w.sessions.length, 0), 0);
  const layout = useMemo(() => computeLayout(filtered, expanded), [filtered, expanded]);
  const sel = useMemo(() => resolveSelected(topology, selectedId), [topology, selectedId]);

  const edgeFocus =
    (hoverId && topology.edges.some((e) => e.from === hoverId || e.to === hoverId) && hoverId) ||
    (selectedId &&
      topology.edges.some((e) => e.from === selectedId || e.to === selectedId) &&
      selectedId) ||
    null;

  const toggleSelect = (id) => setSelectedId((prev) => (prev === id ? null : id));
  const toggleExpand = (id) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return html`<div class="topology-view">
    <div class="view-head">
      <div>
        <h2>連線拓蹼</h2>
        <p>
          Client hosts（Workspace 容器包覆 Agents + Local Gateway）↔ Cloud Relay Hub ↔
          Cloudbots；Agent 直接歸屬所屬 Workspace，不再交叉穿線
        </p>
      </div>
      <span class="tag tag-mono" style=${{ marginLeft: "auto" }}>generated_at ${topology.generated_at}</span>
    </div>

    ${
      !health.store_exists
        ? html`<${Banner} token="warn">
            <span class="banner-icon"><${Icon} name="alert" size=${16} /></span>
            <div><strong>HAIL_HOME 尚未初始化</strong>：只顯示 this-host 容器與未實作來源（誠實空狀態）。</div>
          </${Banner}>`
        : null
    }

    <div class="topo-toolbar">
      <label class="field">
        room
        <select value=${room} onChange=${(e) => setRoom(e.currentTarget.value)}>
          <option value="all">全部</option>
          ${rooms.map((r) => html`<option key=${r} value=${r}>${r}</option>`)}
        </select>
      </label>
      <label class="field">
        harness
        <select value=${harness} onChange=${(e) => setHarness(e.currentTarget.value)}>
          <option value="all">全部</option>
          ${harnessIds.map((h) => html`<option key=${h} value=${h}>${h}</option>`)}
        </select>
      </label>
      <label class="field">
        workspace
        <select value=${workspace} onChange=${(e) => setWorkspace(e.currentTarget.value)}>
          <option value="all">全部</option>
          ${WS_ORDER.map((w) => html`<option key=${w} value=${w}>${w}</option>`)}
        </select>
      </label>
      <label class="check">
        <input type="checkbox" checked=${showOffline} onChange=${(e) => setShowOffline(e.currentTarget.checked)} />
        顯示離線
      </label>
      <div class="view-toggle" role="group" aria-label="檢視模式">
        <button class=${`seg-btn${mode === "graph" ? " is-active" : ""}`} onClick=${() => setMode("graph")}>圖形</button>
        <button class=${`seg-btn${mode === "table" ? " is-active" : ""}`} onClick=${() => setMode("table")}>表格</button>
      </div>
    </div>

    <div class="tag-row" style=${{ marginBottom: "10px" }}>
      <span class="small faint">sources：</span>
      ${Object.entries(topology.sources).map(
        ([k, v]) =>
          html`<${Chip} title=${`${k}: ${v}`} token=${v === "ok" ? "ok" : v === "empty" ? "info" : "offline"}>${k} ${v}</${Chip}>`
      )}
    </div>

    <div class="topo-layout">
      <section class="card">
        <div class="card-body">
          ${
            mode === "graph"
              ? html`<div class="topo-canvas">
                  <svg
                    class="topo-svg"
                    viewBox=${`0 0 ${L.viewW} ${layout.viewH}`}
                    role="img"
                    aria-label="Hail 三區星狀連線拓蹼圖"
                    onClick=${() => setSelectedId(null)}
                  >
                    <text class="topo-col-head" x=${L.hostX} y="18">CLIENT HOSTS · 本機與遠端主機</text>
                    <text class="topo-col-count" x=${L.hostX} y="32">${filtered.hosts.length} hosts · ${visibleCount}/${allSessions.length} agents</text>
                    <text class="topo-col-head" x=${L.hubX} y="18">CLOUD HUB</text>
                    <text class="topo-col-count" x=${L.hubX} y="32">${topology.hub.available ? `cursor ${topology.hub.cursor || "—"}` : "hub 未連線"}</text>
                    <text class="topo-col-head" x=${L.cbX} y="18">CLOUDBOTS</text>
                    <text class="topo-col-count" x=${L.cbX} y="32">${topology.cloudbots.length} 個節點</text>

                    <${EdgeLayer} topology=${topology} layout=${layout} focusId=${edgeFocus} />

                    ${layout.hostLayouts.map(
                      (hl) => html`<${HostCard}
                        key=${hl.host.id}
                        hl=${hl}
                        selectedId=${selectedId}
                        onSelect=${toggleSelect}
                        onToggle=${toggleExpand}
                        onHover=${setHoverId}
                      />`
                    )}
                    <${HubBox}
                      hub=${topology.hub}
                      pos=${layout.hubPos}
                      selected=${selectedId === topology.hub.id}
                      onSelect=${toggleSelect}
                      onHover=${setHoverId}
                    />
                    ${layout.cbLayouts.map(
                      (box) => html`<${CloudbotBox}
                        key=${box.node.id}
                        box=${box}
                        selected=${selectedId === box.node.id}
                        onSelect=${toggleSelect}
                        onHover=${setHoverId}
                      />`
                    )}
                  </svg>
                </div>`
              : html`<${TopologyTable}
                  topology=${filtered}
                  selectedId=${selectedId}
                  onSelect=${toggleSelect}
                />`
          }
          <div class="topo-legend">
            <span class="legend-item"><${Dot} token="ok" /> 在線／正常</span>
            <span class="legend-item"><${Dot} token="info" /> 忙碌</span>
            <span class="legend-item"><${Dot} token="offline" /> 離線／未實作（虛線＝ unavailable／offline 邊）</span>
            <span class="legend-item"><span class="small faint">點主機標頭展開／收合遠端主機；點節點看詳情</span></span>
          </div>
        </div>
      </section>
      <${Drawer} sel=${sel} onClose=${() => setSelectedId(null)} />
    </div>
  </div>`;
}
