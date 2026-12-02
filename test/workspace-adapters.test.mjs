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
import { dispatchMessage, registerAgent } from "../src/router.mjs";

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-ws-test-"));
}

test("workspace detect sets harness@tabName alias and draft_wait capability", () => {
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
  assert.equal(orcaId.name, "claude-code@auth-api");
  assert.equal(orcaId.workspace_type, "orca");
  assert.equal(orcaId.workspace_target, "tab-42");

  const acpWs = wsRegistry.get("acp-host");
  const herdrWs = wsRegistry.get("herdr");
  assert.equal(acpWs.supportsDraftWait, false);
  assert.equal(herdrWs.supportsDraftWait, true);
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
