import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { resolveIdentity } from "../src/identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import { startHostWatcher } from "../src/adapters/workspace/acp-host.mjs";
import { parseHerdrTabName, resolveHerdrTabName } from "../src/adapters/workspace/herdr.mjs";
import {
  parseOrcaAgentTitle,
  parseOrcaTerminalTabName,
  resolveOrcaBinary,
  resolveOrcaTabName,
} from "../src/adapters/workspace/orca.mjs";
import { dispatchMessage, registerAgent } from "../src/router.mjs";

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-ws-test-"));
}

test("workspace detect sets tabName alias and draft_wait capability", () => {
  const registry = createHarnessRegistry();
  const wsRegistry = createWorkspaceRegistry();

  const orcaId = resolveIdentity({
    env: {
      CLAUDECODE: "1",
      ORCA_TAB_ID: "tab-42",
      ORCA_TAB_NAME: "auth-api",
    },
    registry,
    workspaceRegistry: wsRegistry,
  });
  assert.equal(orcaId.harness, "claude-code");
  assert.equal(orcaId.name, "auth-api");
  assert.equal(orcaId.workspace_type, "orca");
  assert.equal(orcaId.workspace_target, "tab-42");

  const acpWs = wsRegistry.get("acp-host");
  const herdrWs = wsRegistry.get("herdr");
  assert.equal(acpWs.supportsDraftWait, false);
  assert.equal(herdrWs.supportsDraftWait, true);
});

test("herdr tab name resolves from labels.where and becomes the alias", () => {
  const raw = JSON.stringify({
    address: "t21",
    labels: { where: "hail / hail-herdr-c" },
  });
  assert.equal(parseHerdrTabName(raw), "hail-herdr-c");
  assert.equal(parseHerdrTabName("not json"), "");

  assert.equal(resolveHerdrTabName({ HC_TERMINAL_NAME: "explicit" }), "explicit");
  assert.equal(resolveHerdrTabName({ HERDR_TAB_NAME: "override" }), "override");
  assert.equal(resolveHerdrTabName({}), "");

  const registry = createHarnessRegistry();
  const wsRegistry = createWorkspaceRegistry();
  const id = resolveIdentity({
    env: {
      ANTIGRAVITY_AGENTAPI_EXE: "C:\\agy.exe",
      HC_TERMINAL_ID: "t21",
      HC_TERMINAL_NAME: "hail-herdr-c",
    },
    registry,
    workspaceRegistry: wsRegistry,
  });
  assert.equal(id.harness, "antigravity");
  assert.equal(id.name, "hail-herdr-c");
  assert.equal(id.workspace_type, "herdr");
  assert.equal(id.workspace_target, "t21");
});

test("herdr tab name falls back to terminal id when no name is available", () => {
  const wsRegistry = createWorkspaceRegistry();
  // Synthetic env is not process.env, so the adapter must not shell out to `hc`.
  const detected = wsRegistry.detect({ env: { HC_TERMINAL_ID: "t21" } });
  assert.equal(detected.id, "herdr");
  assert.equal(detected.tabName, "t21");
});

test("workspace hostWake fallback wakes pull-only harness and updates badge", async () => {
  const home = makeTempHome();
  const store = openStore(home);
  const badgeUpdates = [];
  const customWs = {
    id: "mock-herdr",
    supportsDraftWait: true,
    detect: () => ({ matched: false }),
    syncTitle: async () => ({ synced: true }),
    setBadge: async (session, unread) => {
      badgeUpdates.push({ session: session.name, unread });
      return { synced: true };
    },
    hostWake: async (session) => ({ status: "woken", detail: `mock-herdr woke ${session.workspace_target}` }),
  };

  const wsRegistry = createWorkspaceRegistry([customWs]);
  const registry = createHarnessRegistry();
  registry._workspaceRegistry = wsRegistry;

  try {
    const sender = { session_id: "s-pi", name: "pi-lead", harness: "pi", cwd: home, capabilities: ["watch"] };
    const receiver = {
      session_id: "s-claude",
      name: "claude@t7",
      harness: "claude-code",
      cwd: home,
      capabilities: ["hook-drain"],
      workspace_type: "mock-herdr",
      workspace_target: "t7",
    };
    registerAgent(store, sender, { status: "idle" });
    registerAgent(store, receiver, { status: "idle" });

    const res = await dispatchMessage(store, registry, sender, {
      to: "claude@t7",
      text: "check tests",
      expectsReply: true,
    });

    assert.equal(res.delivery, "woken");
    assert.match(res.delivery_detail, /mock-herdr woke t7/);
    assert.deepEqual(badgeUpdates, [{ session: "claude@t7", unread: 1 }]);
  } finally {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("acp-host startHostWatcher receives messages for HAIL_SESSION_ID without PTY", async () => {
  const home = makeTempHome();
  const received = [];
  const watcher = startHostWatcher({
    home,
    sessionId: "sdk-99",
    name: "t3@panel-1",
    harness: "acp",
    intervalMs: 40,
    onMessages: async (msgs) => {
      received.push(...msgs);
    },
  });

  try {
    const store = openStore(home);
    const registry = createHarnessRegistry();
    const sender = { session_id: "s-lead", name: "lead", harness: "pi", cwd: home };
    registerAgent(store, sender, { status: "idle" });

    await dispatchMessage(store, registry, sender, {
      to: "sdk-99",
      text: "wake via host watcher",
      expectsReply: true,
    });
    store.close();

    // Wait up to 1s for watcher tick
    for (let i = 0; i < 20 && received.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.equal(received.length, 1);
    assert.equal(received[0].text, "wake via host watcher");
    assert.equal(received[0].to_session, "sdk-99");
  } finally {
    watcher.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("resolveOrcaBinary prefers native ORCA_BIN, searches PATH, falls back to LocalAppData, and rejects shims", () => {
  const dir = makeTempHome();
  try {
    const pathDir = path.join(dir, "pathbin");
    const bundledDir = path.join(dir, "localapp", "Programs", "orca", "resources", "bin");
    fs.mkdirSync(pathDir, { recursive: true });
    fs.mkdirSync(bundledDir, { recursive: true });

    const shimCmd = path.join(pathDir, "orca.cmd");
    const pathExe = path.join(pathDir, process.platform === "win32" ? "orca.exe" : "orca");
    const explicitExe = path.join(dir, process.platform === "win32" ? "custom-orca.exe" : "custom-orca");
    const bundledExe = path.join(bundledDir, "orca.exe");
    fs.writeFileSync(shimCmd, "@echo off\n");
    fs.writeFileSync(pathExe, "");
    fs.writeFileSync(explicitExe, "");
    fs.writeFileSync(bundledExe, "");

    assert.equal(resolveOrcaBinary({ ORCA_BIN: shimCmd }, process.platform), "");
    assert.equal(resolveOrcaBinary({ ORCA_BIN: explicitExe }, process.platform), explicitExe);
    assert.equal(resolveOrcaBinary({ PATH: pathDir }, process.platform), pathExe);
    if (process.platform === "win32") {
      assert.equal(
        resolveOrcaBinary({ PATH: "", LOCALAPPDATA: path.join(dir, "localapp") }, "win32"),
        bundledExe
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseOrcaTerminalTabName reads visualLayouts tab title instead of terminal process title", () => {
  const payload = JSON.stringify({
    ok: true,
    result: {
      truncated: false,
      terminals: [
        { handle: "term_1", tabId: "tab_a", title: "C:\\Windows\\system32\\cmd.exe" },
        { handle: "term_2", tabId: "tab_b", title: "Terminal 2" },
      ],
      visualLayouts: [
        {
          root: {
            tabs: [
              {
                tabId: "tab_a",
                title: "hail-main",
                panes: { type: "terminal", handle: "term_1", tabId: "tab_a", title: "C:\\Windows\\system32\\cmd.exe" },
              },
              {
                tabId: "tab_b",
                title: "moly-webview",
                panes: { type: "terminal", handle: "term_2", tabId: "tab_b", title: "Terminal 2" },
              },
            ],
          },
        },
      ],
    },
  });

  assert.equal(parseOrcaTerminalTabName(payload, { ORCA_TAB_ID: "tab_a" }), "hail-main");
  assert.equal(parseOrcaTerminalTabName(payload, { ORCA_PANE_KEY: "tab_b:leaf-9" }), "moly-webview");
  assert.equal(parseOrcaTerminalTabName(payload, { ORCA_TERMINAL_HANDLE: "term_1" }), "hail-main");
  assert.equal(
    parseOrcaTerminalTabName(JSON.stringify({ ok: true, result: { truncated: true, terminals: [], visualLayouts: [] } }), {
      ORCA_TAB_ID: "tab_a",
    }),
    ""
  );
});

test("resolveOrcaTabName queries native orca terminal/agent list directly without orca-send.mjs", () => {
  const calls = [];
  const exec = (bin, args) => {
    calls.push([bin, ...args]);
    if (args[0] === "terminal") {
      return JSON.stringify({
        ok: true,
        result: {
          truncated: false,
          terminals: [{ handle: "term_1", tabId: "tab_a", title: "pwsh.exe" }],
          visualLayouts: [{ root: { tabs: [{ tabId: "tab_a", title: "hail-main" }] } }],
        },
      });
    }
    if (args[0] === "agent") {
      return JSON.stringify({
        ok: true,
        result: {
          agents: [
            { kind: "chat", orcaSessionId: "chat_77", title: "trackman-chater" },
            { kind: "terminal", orcaSessionId: "term_sess", paneKey: "tab_c:leaf_1", title: "pane-title" },
          ],
        },
      });
    }
    return "{}";
  };

  assert.equal(resolveOrcaTabName({ ORCA_TAB_ID: "tab_a" }, { exec, binary: "C:\\orca.exe" }), "hail-main");
  assert.deepEqual(calls[0], ["C:\\orca.exe", "terminal", "list", "--include-visual-layouts", "--json"]);

  assert.equal(
    resolveOrcaTabName({ ORCA_AGENT_SESSION_ID: "chat_77" }, { exec, binary: "C:\\orca.exe" }),
    "trackman-chater"
  );
  assert.deepEqual(calls[1], ["C:\\orca.exe", "agent", "list", "--json"]);

  assert.equal(
    parseOrcaAgentTitle(
      JSON.stringify({ ok: true, result: { agents: [{ kind: "chat", orcaSessionId: "c1", title: "my-chat" }] } }),
      { ORCA_AGENT_SESSION_ID: "c1" }
    ),
    "my-chat"
  );
});
