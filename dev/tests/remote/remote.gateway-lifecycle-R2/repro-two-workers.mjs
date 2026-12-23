// 重現「沒有 Worker 鎖」的兩個後果。只用暫存目錄與隨機埠的隔離 Hub。
// 執行：node dev/tests/remote/remote.gateway-lifecycle-R2/repro-two-workers.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHubServer } from "../../../../src/hub/server.mjs";
import { createHubEventsClient } from "../../../../src/hub/events-client.mjs";
import { insertHubMessage } from "../../../../src/hub/store.mjs";
import { createWorker } from "../../../../src/hub/muse-worker.mjs";
import { createSessionWorker } from "../../../../src/hub/muse-session.mjs";
import { openStore, upsertSession } from "../../../../src/store.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hail-repro-"));
const hub = await startHubServer({ dbPath: path.join(tmp, "hub.db"), port: 0, mcpToken: "" });
const store = openStore(tmp);
const client = () => createHubEventsClient({ url: hub.url });
try {
  insertHubMessage(hub.db, { from: "muse/muse", to: "yoda/codex", text: "question" });
  let turns = 0;
  const yoda = () => createWorker({ hub: client(), address: "yoda/codex", state: {}, save() {},
    wake: async () => { turns++; await new Promise(r => setTimeout(r, 200)); return "answer"; } });
  await Promise.all([yoda().poll(), yoda().poll()]);
  console.log(JSON.stringify({ case: "two yoda workers", turns }));

  for (const id of ["thread-a", "thread-b"])
    upsertSession(store.db, { session_id: id, name: id, harness: "codex", cwd: tmp, status: "working", pid: process.pid });
  const registry = { get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: async () => ({ status: "accepted_by_transport", detail: "codex queue accepted the message" }) };
  let disk = "{}";
  const local = binding => createSessionWorker({ hub: client(), store, registry, binding,
    state: JSON.parse(disk), thread: JSON.parse(disk).thread || "thread-a", save: v => { disk = JSON.stringify(v); } });
  const stale = local(), rebound = local(() => "thread-b");
  await rebound.poll();
  insertHubMessage(hub.db, { from: "muse/muse", to: "local/codex", text: "x" });
  await rebound.poll();
  const errors = [];
  for (let i = 0; i < 2; i++) await stale.poll().catch(e => errors.push(e.message));
  console.log(JSON.stringify({ case: "two local workers rebinding", staleWorkerErrors: errors }));
} finally {
  store.close();
  await hub.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
