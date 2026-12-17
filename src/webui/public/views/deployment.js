// dev/prototypes/webui-dashboard/views/deployment.js
// 視圖一：部署狀態（Deployment Health）— spec §6.1

import {
  html,
  Card,
  Chip,
  Dot,
  Icon,
  Banner,
  Empty,
  doctorToken,
  verdictToken,
  VERDICT_LABEL,
  TOKEN_LABEL,
} from "../ui.js";

const HOOK_ROWS = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["pi", "Pi Bridge"],
];

function shortWs(target) {
  if (!target) return "";
  return target.length > 10 ? `${target.slice(0, 8)}…` : target;
}

function piHookView(pi) {
  if (!pi.exists) {
    return { status: "missing", token: "offline", label: "未安裝", version: "—", detail: "找不到 bridge extension" };
  }
  if (pi.version_drift) {
    return {
      status: "drift",
      token: "warn",
      label: pi.bridge_version ? "版本漂移" : "版本未知",
      version: pi.bridge_version || "unknown",
      detail: pi.bridge_version
        ? `bridge ${pi.bridge_version} ≠ cli ${pi.cli_version}`
        : `無法讀取 bridge 版本（cli ${pi.cli_version}）`,
    };
  }
  return {
    status: "ok",
    token: "ok",
    label: "一致",
    version: pi.bridge_version || "—",
    detail: `bridge = cli ${pi.cli_version}`,
  };
}

function HookTable({ hooks }) {
  const rows = HOOK_ROWS.map(([key, label]) => {
    const h = hooks[key];
    if (key === "pi") {
      const v = piHookView(h);
      return {
        key,
        label,
        token: v.token,
        statusLabel: v.label,
        detected: v.version,
        cli: h.cli_version || "—",
        path: h.path,
        detail: v.detail,
        issues: [],
      };
    }
    const token = doctorToken(h.status);
    const legacy = (h.legacy_commands || []).map((c) => `legacy: ${c}`);
    return {
      key,
      label,
      token,
      statusLabel: TOKEN_LABEL[token] || h.status,
      detected: "—",
      cli: "—",
      path: h.path,
      detail: h.exists ? "" : "檔案不存在",
      issues: [...(h.issues || []), ...legacy],
    };
  });

  return html`<table class="table">
    <thead>
      <tr>
        <th>元件</th>
        <th>狀態</th>
        <th>偵測版本</th>
        <th>CLI 版本</th>
        <th>問題／備註</th>
      </tr>
    </thead>
    <tbody>
      ${rows.map(
        (r) => html`<tr>
          <td>
            <div class="cell-strong">${r.label}</div>
            <div class="small faint mono" style=${{ overflowWrap: "anywhere" }}>${r.path}</div>
          </td>
          <td><${Chip} token=${r.token}>${r.statusLabel}</${Chip}></td>
          <td class="mono">${r.detected}</td>
          <td class="mono">${r.cli}</td>
          <td>
            ${r.detail && html`<div class="small muted">${r.detail}</div>`}
            ${r.issues.length > 0
              ? html`<ul class="issue-list">
                  ${r.issues.map((i) => html`<li>${i}</li>`)}
                </ul>`
              : !r.detail && html`<span class="faint small">—</span>`}
          </td>
        </tr>`
      )}
    </tbody>
  </table>`;
}

function StorageCard({ storage }) {
  const mismatches = storage.unread_mismatches || [];
  return html`<${Card} title="SQLite WAL 與未讀一致性" sub="storage（唯讀開庫；journal_mode 與 unread_count 對帳）">
    <dl class="kv">
      <dt>db_path</dt>
      <dd class="mono">${storage.db_path}</dd>
      <dt>exists</dt>
      <dd>${storage.exists ? html`<${Chip} token="ok">存在</${Chip}>` : html`<${Chip} token="offline">不存在</${Chip}>`}</dd>
      <dt>writable</dt>
      <dd>${storage.writable ? html`<${Chip} token="ok">可寫</${Chip}>` : html`<${Chip} token="offline">不可寫</${Chip}>`}</dd>
      <dt>journal_mode</dt>
      <dd class="mono">${storage.journal_mode || "—"}</dd>
      <dt>integrity</dt>
      <dd>
        ${storage.integrity
          ? html`<${Chip} token=${storage.integrity === "ok" ? "ok" : "error"}>${storage.integrity}</${Chip}>`
          : html`<span class="faint">—</span>`}
      </dd>
    </dl>
    ${storage.issues.length > 0
      ? html`<ul class="issue-list">${storage.issues.map((i) => html`<li>${i}</li>`)}</ul>`
      : null}
    <div class="section-label">unread_count 對帳</div>
    ${mismatches.length === 0
      ? html`<div class="small muted">${storage.exists ? "sessions.unread_count 與實際未讀一致。" : "無資料（DB 尚未建立）。"}</div>`
      : html`<table class="table">
          <thead>
            <tr>
              <th>Session</th>
              <th>stored</th>
              <th>actual</th>
            </tr>
          </thead>
          <tbody>
            ${mismatches.map(
              (m) => html`<tr>
                <td class="cell-strong">${m.name}</td>
                <td class="mono">${m.stored_unread}</td>
                <td class="mono">${m.actual_unread}</td>
              </tr>`
            )}
          </tbody>
        </table>`}
  </${Card}>`;
}

function SessionReachCard({ sessions }) {
  return html`<${Card}
    title="Session 可達性"
    sub="每列：harness deliver() 模式、是否可達、bridge 版本與 doctor issues"
    right=${html`<span class="tag">${sessions.length} 列</span>`}
  >
    ${sessions.length === 0
      ? html`<${Empty} title="沒有可檢查的 session">HAIL_HOME 尚未初始化，或目前沒有任何在線 session。</${Empty}>`
      : html`<table class="table">
          <thead>
            <tr>
              <th>Session</th>
              <th>Harness</th>
              <th>模式</th>
              <th>可達</th>
              <th>Bridge</th>
              <th>問題</th>
            </tr>
          </thead>
          <tbody>
            ${sessions.map(
              (s) => html`<tr>
                <td>
                  <div class="cell-strong">${s.name}</div>
                  <div class="small faint">${s.workspace_type || "—"}${s.workspace_target ? ` / ${shortWs(s.workspace_target)}` : ""}</div>
                </td>
                <td><span class="tag tag-mono">${s.harness}</span></td>
                <td><span class="mode-code">${s.mode}</span></td>
                <td>
                  ${s.reachable
                    ? html`<${Chip} token="ok">可達</${Chip}>`
                    : html`<${Chip} token="offline">不可達</${Chip}>`}
                </td>
                <td class="mono">
                  ${s.bridge_version || "—"}
                  ${s.version_drift && html`<${Chip} token="warn">漂移</${Chip}>`}
                </td>
                <td>
                  ${s.issues.length === 0
                    ? html`<span class="faint">—</span>`
                    : html`<ul class="issue-list">${s.issues.map((i) => html`<li>${i}</li>`)}</ul>`}
                </td>
              </tr>`
            )}
          </tbody>
        </table>`}
  </${Card}>`;
}

function WakeMatrixCard({ matrix }) {
  const cellAt = (harness, workspace) =>
    matrix.cells.find((c) => c.harness === harness && c.workspace === workspace);
  return html`<${Card}
    title="hostWake 能力燈號"
    sub="Harness × Workspace 靜態能力矩陣（adapters-status.md 投影；runtime 以 sessions[].mode 為準）"
  >
    <div class="matrix-wrap">
      <table class="matrix">
        <thead>
          <tr>
            <th class="corner">Harness ＼ Workspace</th>
            ${matrix.workspace.map((w) => html`<th key=${w}>${w}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${matrix.harness.map(
            (h) => html`<tr key=${h}>
              <td class="matrix-row-label">${h}</td>
              ${matrix.workspace.map((w) => {
                const c = cellAt(h, w) || { verdict: "pull_only", via: "none", note: "" };
                return html`<td>
                  <div
                    class=${`matrix-cell v-${c.verdict}`}
                    title=${`${VERDICT_LABEL[c.verdict] || c.verdict}（via ${c.via}）${c.note ? ` — ${c.note}` : ""}`}
                  >
                    <${Dot} token=${verdictToken(c.verdict)} />
                    <span>${VERDICT_LABEL[c.verdict] || c.verdict}</span>
                  </div>
                </td>`;
              })}
            </tr>`
          )}
        </tbody>
      </table>
    </div>
    <div class="legend">
      <span class="legend-item"><${Dot} token="ok" /> push：可即時喚醒</span>
      <span class="legend-item"><${Dot} token="info" /> queue：排隊稍後處理</span>
      <span class="legend-item"><${Dot} token="warn" /> hook_drain：依賴下次 hook／drain</span>
    </div>
  </${Card}>`;
}

function SourcesCard({ schedules, relays }) {
  return html`<${Card} title="延伸來源（誠實降級）" sub="尚未實作的 Wave 2／Wave 4 來源：available:false + reason，不回 4xx">
    <table class="table">
      <thead>
        <tr>
          <th>來源</th>
          <th>狀態</th>
          <th>reason</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="cell-strong">schedules</td>
          <td>
            ${schedules.available
              ? html`<${Chip} token="ok">可用</${Chip}>`
              : html`<${Chip} token="offline">未實作</${Chip}>`}
          </td>
          <td class="mono small">${schedules.reason || "—"}</td>
        </tr>
        <tr>
          <td class="cell-strong">relays</td>
          <td>
            ${relays.available
              ? html`<${Chip} token="ok">可用</${Chip}>`
              : html`<${Chip} token="offline">未實作</${Chip}>`}
          </td>
          <td class="mono small">${relays.reason || "—"}</td>
        </tr>
      </tbody>
    </table>
  </${Card}>`;
}

export function DeploymentView({ data }) {
  const { deployment: d, health, schedules, relays } = data;
  const mismatches = d.storage.unread_mismatches || [];
  const pi = d.hooks.pi;
  const statusToken = d.status === "ok" ? "ok" : d.status === "warn" ? "warn" : "error";
  const piView = piHookView(pi);

  return html`<div class="deployment-view">
    <div class="view-head">
      <div>
        <h2>部署狀態</h2>
        <p>Hooks / Pi Bridge 版本漂移矩陣、SQLite WAL 與未讀一致性、Host 喚醒能力燈號</p>
      </div>
      <span class="tag tag-mono" style=${{ marginLeft: "auto" }}>generated_at ${health.generated_at}</span>
    </div>

    ${!health.store_exists
      ? html`<${Banner} token="warn">
          <span class="banner-icon"><${Icon} name="alert" size=${16} /></span>
          <div>
            <strong>HAIL_HOME 尚未初始化</strong>（${health.home_dir}）— 以下為誠實空狀態；<code>hail ui</code> 不會建立目錄或 <code>hail.db</code>。
          </div>
        </${Banner}>`
      : null}

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">總體診斷</div>
        <div class="kpi-value">
          <${Chip} token=${statusToken}>${d.status.toUpperCase()}</${Chip}>
        </div>
        <div class="kpi-sub">doctor.status</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">CLI 版本</div>
        <div class="kpi-value is-mono">${d.cli_version}</div>
        <div class="kpi-sub">home ${health.store_exists ? "已初始化" : "未初始化"}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">SQLite WAL</div>
        <div class="kpi-value is-mono">${d.storage.journal_mode ? d.storage.journal_mode.toUpperCase() : "—"}</div>
        <div class="kpi-sub">
          integrity ${d.storage.integrity || "—"}${d.storage.exists ? "" : " · DB 不存在"}
        </div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Pi Bridge</div>
        <div class="kpi-value">
          <${Chip} token=${piView.token}>${piView.label}</${Chip}>
        </div>
        <div class="kpi-sub">${piView.detail}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">未讀一致性</div>
        <div class="kpi-value">
          ${mismatches.length === 0
            ? html`<${Chip} token=${d.storage.exists ? "ok" : "offline"}>${d.storage.exists ? "一致" : "無資料"}</${Chip}>`
            : html`<${Chip} token="warn">${mismatches.length} 筆落差</${Chip}>`}
        </div>
        <div class="kpi-sub">stored vs actual unread_count</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="stack">
        <${Card} title="Hooks 與 Pi Bridge 版本漂移矩陣" sub="doctor.hooks 投影：狀態、偵測版本與 CLI 版本對比">
          <${HookTable} hooks=${d.hooks} />
        </${Card}>
        <${SessionReachCard} sessions=${d.sessions} />
      </div>
      <div class="stack">
        <${StorageCard} storage=${d.storage} />
        <${WakeMatrixCard} matrix=${d.wake_matrix} />
        <${SourcesCard} schedules=${schedules} relays=${relays} />
      </div>
    </div>
  </div>`;
}
