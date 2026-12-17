// dev/prototypes/webui-dashboard/app.js
// 原型外殼 v2：Topbar 橫向頁籤（寬螢幕；窄螢幕折行可捲動）+ 情境切換（prototype-only）+ 唯讀徽章。
// 正式 MVP 會把 fixtures.js 換成 /api/v1/* fetch + EventSource SSE。

import { render } from "preact";
import { useState, useMemo } from "preact/hooks";
import { html, Dot, Icon, LogoMark } from "./ui.js";
import { buildFixture, SCENARIOS } from "./fixtures.js";
import { DeploymentView } from "./views/deployment.js";
import { TopologyView } from "./views/topology.js";
import { MessagesView } from "./views/messages.js";

const VIEWS = [
  {
    id: "deployment",
    label: "部署狀態",
    icon: "deployment",
    title: "部署狀態",
    sub: "Hooks / Pi Bridge 版本漂移、SQLite WAL 與未讀一致性、hostWake 能力燈號",
  },
  {
    id: "topology",
    label: "連線拓蹼",
    icon: "topology",
    title: "連線拓蹼",
    sub: "Client hosts ↔ Cloud Relay Hub ↔ Cloudbots 三區星狀拓蹼",
  },
  {
    id: "messages",
    label: "訊息傳輸",
    icon: "messages",
    title: "訊息傳輸狀態",
    sub: "訊息生命週期回條、廣播展開與 Loop Guard 攔截檢視",
  },
];

function App() {
  // 原型友善深層連結：?scenario=attention|federated|empty、#topology|#messages
  const params = new URLSearchParams(location.search);
  const initScenario = SCENARIOS.some((s) => s.id === params.get("scenario"))
    ? params.get("scenario")
    : "healthy";
  const hashView = (location.hash || "").replace(/^#/, "");
  const initView = VIEWS.some((v) => v.id === hashView) ? hashView : "deployment";
  const [view, setView] = useState(initView);
  const [scenario, setScenario] = useState(initScenario);
  const [now] = useState(() => Date.now());
  const data = useMemo(() => buildFixture(scenario, now), [scenario, now]);

  const changeView = (id) => {
    setView(id);
    try {
      history.replaceState(null, "", `${location.pathname}${location.search}#${id}`);
    } catch {
      /* file:// 或受限環境忽略 */
    }
  };

  const countFor = (id) => {
    if (id === "deployment") return data.deployment.sessions.length;
    if (id === "topology")
      return data.topology.hosts.reduce(
        (n, h) => n + h.workspaces.reduce((m, w) => m + w.sessions.length, 0),
        0
      );
    if (id === "messages") return data.messages.items.length;
    return null;
  };

  const showEmpty = scenario === "empty";

  return html`<div class="app">
    <header class="topbar">
      <div class="brand">
        <${LogoMark} size=${28} />
        <div>
          <span class="brand-name">hail ui</span>
          <span class="brand-sub">觀測儀表板 · 原型 v2</span>
        </div>
      </div>

      <nav class="tabs" role="tablist" aria-label="主要視圖">
        ${VIEWS.map(
          (v) => html`<button
            key=${v.id}
            role="tab"
            aria-selected=${view === v.id ? "true" : "false"}
            class=${`tab-btn${view === v.id ? " is-active" : ""}`}
            onClick=${() => changeView(v.id)}
          >
            <span class="tab-icon"><${Icon} name=${v.icon} size=${16} /></span>
            <span>${v.label}</span>
            <span class="tab-count">${countFor(v.id)}</span>
          </button>`
        )}
      </nav>

      <div class="topbar-right">
        <div class="scenario-switch" role="group" aria-label="原型情境切換">
          <span class="scenario-tag">PROTOTYPE</span>
          ${SCENARIOS.map(
            (s) => html`<button
              key=${s.id}
              class=${`seg-btn${scenario === s.id ? " is-active" : ""}`}
              onClick=${() => setScenario(s.id)}
            >
              ${s.label}
            </button>`
          )}
        </div>
        <span class="readonly-badge"><${Icon} name="lock" size=${13} /> 唯讀模式</span>
        <span class="stream-badge">
          <${Icon} name="stream" size=${14} />
          <${Dot} token=${showEmpty ? "offline" : "ok"} pulse=${!showEmpty} />
          即時串流（模擬）
        </span>
        <span class="rev-badge">rev proto-2</span>
      </div>
    </header>

    <main class="content">
      ${view === "deployment" && html`<${DeploymentView} key=${`d-${scenario}`} data=${data} now=${now} />`}
      ${view === "topology" && html`<${TopologyView} key=${`t-${scenario}`} data=${data} now=${now} />`}
      ${view === "messages" && html`<${MessagesView} key=${`m-${scenario}`} data=${data} now=${now} />`}
    </main>
  </div>`;
}

render(html`<${App} />`, document.getElementById("app"));
