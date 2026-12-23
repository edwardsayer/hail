// 正式 WebUI 外殼：只讀 API 初始快照 + EventSource SSE；無 fixture 情境切換。
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";
import { html, Dot, Icon, LogoMark } from "./ui.js";
import { DeploymentView } from "./views/deployment.js";
import { TopologyView, useTopologyState } from "./views/topology.js";
import { MessagesView, useMessagesState } from "./views/messages.js";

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

async function getJson(pathname) {
  const response = await fetch(pathname, { headers: { Accept: "application/json" }, cache: "no-store" });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.message || "Dashboard API request failed");
  }
  return payload;
}

function App() {
  const topologyState = useTopologyState();
  const messagesState = useMessagesState();
  const hashView = (location.hash || "").replace(/^#/, "");
  const [view, setView] = useState(VIEWS.some((v) => v.id === hashView) ? hashView : "deployment");
  const [data, setData] = useState(null);
  const [connection, setConnection] = useState("connecting");
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    let retryTimer = null;
    const latestStream = { deployment: null, topology: null, messages: null, loopGuard: null };
    const applyInitial = async () => {
      try {
        const [health, deployment, topology, messages, loopGuard, schedules, relays] = await Promise.all([
          getJson("/api/v1/health"),
          getJson("/api/v1/deployment"),
          getJson("/api/v1/topology"),
          getJson("/api/v1/messages?limit=50"),
          getJson("/api/v1/loop-guard"),
          getJson("/api/v1/schedules"),
          getJson("/api/v1/relays"),
        ]);
        if (!mounted) return;
        setData({
          health,
          deployment: latestStream.deployment ?? deployment,
          topology: latestStream.topology ?? topology,
          messages: latestStream.messages ?? messages,
          loopGuard: latestStream.loopGuard ?? loopGuard,
          schedules,
          relays,
        });
        setError("");
      } catch (err) {
        if (!mounted) return;
        setError(err?.message || "無法載入唯讀儀表板資料，稍後重試。");
        retryTimer = setTimeout(() => void applyInitial(), 2000);
      }
    };
    void applyInitial();

    const source = new EventSource("/api/v1/stream");
    const merge = (channel, value) => {
      latestStream[channel] = value;
      if (mounted) setData((current) => current ? { ...current, [channel]: value } : current);
    };
    source.addEventListener("hello", () => {
      if (mounted) setConnection("connected");
    });
    source.onopen = () => {
      if (mounted) setConnection("connected");
    };
    source.onerror = () => {
      if (mounted) setConnection("reconnecting");
    };
    source.addEventListener("deployment", (event) => {
      try {
        merge("deployment", JSON.parse(event.data));
      } catch {
        if (mounted) setError("部署狀態事件格式錯誤。");
      }
    });
    source.addEventListener("topology", (event) => {
      try {
        merge("topology", JSON.parse(event.data));
      } catch {
        if (mounted) setError("拓蹼事件格式錯誤。");
      }
    });
    source.addEventListener("messages", (event) => {
      try {
        merge("messages", JSON.parse(event.data));
      } catch {
        if (mounted) setError("訊息事件格式錯誤。");
      }
    });
    source.addEventListener("loop_guard", (event) => {
      try {
        merge("loopGuard", JSON.parse(event.data));
      } catch {
        if (mounted) setError("Loop Guard 事件格式錯誤。");
      }
    });

    return () => {
      mounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      source.close();
    };
  }, []);

  const changeView = (id) => {
    setView(id);
    try {
      history.replaceState(null, "", `${location.pathname}${location.search}#${id}`);
    } catch {
      // 受限瀏覽器環境仍可在目前頁面切換視圖。
    }
  };

  if (!data) {
    return html`<main class="boot-screen" role="status">
      <${LogoMark} size=${34} />
      <h1>hail ui</h1>
      <p>${error || "正在讀取本機唯讀狀態…"}</p>
      <span class="boot-meta"><${Dot} token=${connection === "connected" ? "ok" : "info"} /> ${connection === "reconnecting" ? "即時串流重連中" : "僅限本機唯讀連線"}</span>
    </main>`;
  }

  const countFor = (id) => {
    if (id === "deployment") return data.deployment.sessions.length;
    if (id === "topology") return data.topology.hosts.reduce(
      (total, host) => total + host.workspaces.reduce((n, workspace) => n + workspace.sessions.length, 0),
      0
    );
    if (id === "messages") return data.messages.items.length;
    return null;
  };

  return html`<div class="app">
    <header class="topbar">
      <div class="brand">
        <${LogoMark} size=${28} />
        <div>
          <span class="brand-name">hail ui</span>
          <span class="brand-sub">本機觀測儀表板</span>
        </div>
      </div>

      <nav class="tabs" role="tablist" aria-label="主要視圖">
        ${VIEWS.map(
          (item) => html`<button
            key=${item.id}
            role="tab"
            aria-selected=${view === item.id ? "true" : "false"}
            class=${`tab-btn${view === item.id ? " is-active" : ""}`}
            onClick=${() => changeView(item.id)}
          >
            <span class="tab-icon"><${Icon} name=${item.icon} size=${16} /></span>
            <span>${item.label}</span>
            <span class="tab-count">${countFor(item.id)}</span>
          </button>`
        )}
      </nav>

      <div class="topbar-right">
        <span class="readonly-badge"><${Icon} name="lock" size=${13} /> 唯讀模式</span>
        <span class="stream-badge" title=${connection === "connected" ? "SSE 已連線" : "SSE 正在重新連線"}>
          <${Icon} name="stream" size=${14} />
          <${Dot} token=${connection === "connected" ? "ok" : "warn"} pulse=${connection === "connected"} />
          ${connection === "connected" ? "即時連線" : "重試中"}
        </span>
      </div>
    </header>

    <main class="content">
      ${error && html`<div class="banner banner-warn" role="status"><span>${error}</span></div>`}
      ${view === "deployment" && html`<${DeploymentView} data=${data} now=${Date.now()} />`}
      ${view === "topology" && html`<${TopologyView} state=${topologyState} data=${data} now=${Date.now()} />`}
      ${view === "messages" && html`<${MessagesView} state=${messagesState} data=${data} now=${Date.now()} />`}
    </main>
  </div>`;
}

render(html`<${App} />`, document.getElementById("app"));
