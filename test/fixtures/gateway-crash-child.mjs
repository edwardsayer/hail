// 供 gateway-lifecycle 測試使用：在 codex queue 進行中停住，讓父行程強制終止。
import fs from "node:fs";
import { createHubEventsClient } from "../../src/hub/events-client.mjs";
import { createSessionWorker } from "../../src/hub/muse-session.mjs";
import { openStore } from "../../src/store.mjs";

const [hubUrl, home, stateFile, thread] = process.argv.slice(2);
const store = openStore(home);
const state = {};
const worker = createSessionWorker({
  hub: createHubEventsClient({ url: hubUrl }), store, thread, state,
  save: value => fs.writeFileSync(stateFile, JSON.stringify(value)),
  registry: {
    get: () => ({ capabilities: ["queue-while-busy"] }),
    deliver: () => {
      process.stdout.write("dispatching\n");
      return new Promise(() => setInterval(() => {}, 1000));
    }
  }
});
await worker.poll();
