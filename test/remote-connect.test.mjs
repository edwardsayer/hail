import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine, listMachines, removeMachine, splitCommandArgs } from "../src/remote/machines.mjs";
import { startRemoteRelay } from "../src/remote/connect.mjs";
import { dispatchMessage, drainInbox, registerAgent } from "../src/router.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function makeTempHome(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("splitCommandArgs preserves Windows paths and quoted tokens without shell", () => {
  const args = splitCommandArgs(`"C:\\Program Files\\node.exe" --via 'fly ssh console -a app'`);
  assert.deepEqual(args, ["C:\\Program Files\\node.exe", "--via", "fly ssh console -a app"]);
});

test("machine add/ls/rm and cross-node --via connect ask + NAT relay reply", async () => {
  const laptopHome = makeTempHome("hail-laptop-");
  const vpsHome = makeTempHome("hail-vps-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";

  const laptopStore = openStore(laptopHome);
  let relay = null;
  try {
    // Configure remote machine `vps` using `--via` spawning `node bin/hail.mjs connect --home <vpsHome>`
    const viaCmd = `"${process.execPath}" "${CLI_PATH}" connect --home "${vpsHome}"`;
    addMachine({ name: "vps", via: viaCmd, explicitHome: laptopHome });
    assert.equal(listMachines(laptopHome).length, 1);

    // Register target agent `pi-worker` on `vps`
    const vpsStore = openStore(vpsHome);
    const registry = createHarnessRegistry();
    const vpsPi = { session_id: "vps-pi-1", name: "pi-worker", harness: "pi", cwd: "/srv/app" };
    registerAgent(vpsStore, vpsPi, { status: "idle" });
    vpsStore.close();

    // Start NAT traversal relay from laptop -> vps subscribing to `laptop/*`
    const relayed = [];
    relay = startRemoteRelay({
      machineName: "vps",
      localMachine: "laptop",
      explicitHome: laptopHome,
      registry,
      onRelay: (evt) => relayed.push(evt),
    });

    // Register local agent on laptop
    const laptopAgy = { session_id: "agy-1", name: "agy-lead", harness: "antigravity", cwd: "D:/app" };
    registerAgent(laptopStore, laptopAgy, { status: "idle" });

    // Laptop asks `vps/pi-worker` across the --via pipe!
    const askRes = await dispatchMessage(laptopStore, registry, laptopAgy, {
      to: "vps/pi-worker",
      text: "run remote suite",
      expectsReply: true,
    });
    assert.equal(askRes.ok, true, `askRes failed: ${JSON.stringify(askRes)}`);
    assert.equal(askRes.remote, "vps");
    assert.equal(askRes.delivery, "woken");

    // Verify `vps/pi-worker` received message with rewritten `from_name = laptop/agy-lead`
    const vpsStore2 = openStore(vpsHome);
    const vpsInbox = drainInbox(vpsStore2, vpsPi, { markRead: true });
    assert.equal(vpsInbox.length, 1);
    assert.equal(vpsInbox[0].from_name, "laptop/agy-lead");
    assert.equal(vpsInbox[0].text, "run remote suite");

    // VPS agent replies to `laptop/agy-lead` (written to VPS DB, relayed back to laptop via stdout!)
    await dispatchMessage(vpsStore2, registry, vpsPi, {
      to: "laptop/agy-lead",
      text: "remote suite passed",
      expectsReply: false,
      askId: vpsInbox[0].ask_id,
      replyToId: vpsInbox[0].ask_id,
    });
    vpsStore2.close();

    // Wait for relay push over stdio
    for (let i = 0; i < 30 && relayed.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(relayed.length, 1);

    const laptopInbox = drainInbox(laptopStore, laptopAgy, { markRead: true });
    assert.equal(laptopInbox.length, 1);
    assert.equal(laptopInbox[0].from_name, "vps/pi-worker");
    assert.equal(laptopInbox[0].text, "remote suite passed");
    assert.equal(laptopInbox[0].hop_count, 2);

    assert.equal(removeMachine("vps", laptopHome), true);
  } finally {
    await relay?.stop();
    laptopStore.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    for (const dir of [laptopHome, vpsHome]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore temp cleanup lock on Windows
      }
    }
  }
});
