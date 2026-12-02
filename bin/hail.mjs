#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { openStore } from "../src/store.mjs";
import { resolveIdentity } from "../src/identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import { addMachine, listMachines, removeMachine } from "../src/remote/machines.mjs";
import { runConnectServer, startRemoteRelay } from "../src/remote/connect.mjs";
import {
  dispatchMessage,
  drainInbox,
  formatEnvelope,
  getTail,
  registerAgent,
  setAgentStatus,
  unregisterAgent,
  watchInbox,
  whoAgents,
} from "../src/router.mjs";
import { SKILL_TEXT } from "../src/skill.mjs";

const HELP_TEXT = `hail - Decentralized user-level CLI walkie-talkie

Usage:
  hail <command> [options]

Commands:
  register                 Register or update current session presence
  unregister               Mark current session offline
  who                      List active sessions (--all to include offline)
  send <target> <text>     Send a non-blocking notification (expects_reply=false)
  ask <target> <text>      Send a question expecting a reply (creates askId)
  reply <text>             Reply to a message (--ask <askId> or --to <target>)
  drain                    Read unread messages (--mark-read to acknowledge)
  watch                    Wait for inbound messages (--once to exit on first batch)
  tail                     Inspect recent room messages
  adapters                 List or install harness adapters (adapters list | install <id>)
  workspaces               List workspace / host adapters
  machine                  Manage remote machines (add | ls | rm)
  connect                  Start stdio NDJSON relay server or connect to peer

Global Options:
  --home <dir>             Override HAIL_HOME directory
  --session <id>           Override session ID (highest precedence)
  --name <alias>           Override session display name
  --harness <id>           Override detected harness
  --pid <pid>              Override recorded OS PID (for bridge/hook wrappers)
  --room <room>            Room/scope name (default: global)
  --json                   Output JSON
  --skill                  Print agent SKILL manual and exit
  -h, --help               Show help
`;

function output(data, asJson, formatter) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(formatter ? formatter(data) : String(data));
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: false,
    options: {
      home: { type: "string" },
      session: { type: "string" },
      name: { type: "string" },
      harness: { type: "string" },
      pid: { type: "string" },
      room: { type: "string", default: "global" },
      status: { type: "string", default: "idle" },
      detail: { type: "string", default: "" },
      to: { type: "string" },
      ask: { type: "string" },
      "max-hops": { type: "string", default: "5" },
      "if-idle": { type: "boolean", default: false },
      "mark-read": { type: "boolean", default: false },
      "interactive-only": { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      timeout: { type: "string", default: "0" },
      limit: { type: "string", default: "20" },
      "target-dir": { type: "string" },
      ssh: { type: "string" },
      via: { type: "string" },
      subscribe: { type: "string" },
      peer: { type: "string" },
      as: { type: "string" },
      json: { type: "boolean", default: false },
      skill: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.skill) {
    process.stdout.write(SKILL_TEXT);
    return;
  }

  const cmd = positionals[0];
  if (values.help || !cmd) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const workspaceRegistry = createWorkspaceRegistry();
  const registry = createHarnessRegistry();
  registry._workspaceRegistry = workspaceRegistry;

  const identity = resolveIdentity({
    explicitSession: values.session,
    explicitName: values.name,
    explicitHarness: values.harness,
    explicitPid: values.pid,
    registry,
    workspaceRegistry,
  });

  if (cmd === "workspaces") {
    const list = workspaceRegistry.list();
    output(list, values.json, (rows) =>
      rows.map((r) => `- ${r.id} (draft_wait=${r.supportsDraftWait})`).join("\n")
    );
    return;
  }

  if (cmd === "machine") {
    const sub = positionals[1] || "ls";
    if (sub === "add") {
      const name = positionals[2];
      const m = addMachine({ name, ssh: values.ssh, via: values.via, explicitHome: values.home });
      output(m, values.json, (x) => `Added machine ${x.name} (${x.via ? `via: ${x.via}` : `ssh: ${x.ssh}`})`);
      return;
    }
    if (sub === "ls" || sub === "list") {
      const list = listMachines(values.home);
      output(list, values.json, (rows) =>
        rows.length === 0
          ? "No remote machines configured."
          : rows.map((m) => `- ${m.name}: ${m.via ? `via=${m.via}` : `ssh=${m.ssh}`} [${m.status}]`).join("\n")
      );
      return;
    }
    if (sub === "rm" || sub === "remove") {
      const name = positionals[2];
      const removed = removeMachine(name, values.home);
      output({ name, removed }, values.json, (r) => (r.removed ? `Removed ${r.name}` : `Not found: ${r.name}`));
      return;
    }
    throw new Error(`Unknown machine subcommand: ${sub}`);
  }

  if (cmd === "connect") {
    if (values.peer) {
      const relay = startRemoteRelay({
        machineName: values.peer,
        localMachine: values.as,
        explicitHome: values.home,
        registry,
      });
      await new Promise((resolve) => {
        process.on("SIGINT", () => {
          relay.stop();
          resolve();
        });
      });
      return;
    }
    const server = runConnectServer({
      home: values.home,
      registry,
      subscribeMachine: values.subscribe || "",
    });
    await server.closed;
    return;
  }

  if (cmd === "adapters") {
    const sub = positionals[1] || "list";
    if (sub === "list") {
      const list = registry.list();
      output(list, values.json, (rows) =>
        rows.map((r) => `- ${r.id} (${r.capabilities.join(", ")})`).join("\n")
      );
      return;
    }
    if (sub === "install") {
      const targetId = positionals[2];
      if (!targetId) throw new Error("Specify adapter id: hail adapters install <id>");
      const res = await registry.install(targetId, { targetDir: values["target-dir"] });
      output(res, values.json, (r) => `${r.id}: installed=${r.installed} (${r.path || r.detail})`);
      return;
    }
    throw new Error(`Unknown adapters subcommand: ${sub}`);
  }

  const store = openStore(values.home);
  try {
    switch (cmd) {
      case "register": {
        if (values["interactive-only"]) {
          const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
          const cwdNorm = path.resolve(process.cwd()).toLowerCase();
          if (process.env.HAIL_DISABLE === "1" || cwdNorm.startsWith(tmpNorm)) {
            output({ skipped: true, reason: "non-interactive-or-temp" }, values.json, () => "Skipped non-interactive registration.");
            break;
          }
        }
        const sess = registerAgent(store, identity, {
          room: values.room,
          status: values.status,
          detail: values.detail,
        });
        output(sess, values.json, (s) => `Registered ${s.name} (${s.session_id}) [${s.harness}] status=${s.status}`);
        break;
      }
      case "unregister": {
        const removed = unregisterAgent(store, identity.session_id);
        output({ session_id: identity.session_id, unregistered: removed }, values.json, (r) =>
          `Unregistered ${r.session_id}: ${r.unregistered}`
        );
        break;
      }
      case "status": {
        registerAgent(store, identity, { room: values.room, status: values.status, detail: values.detail });
        const updated = setAgentStatus(store, identity.session_id, values.status, values.detail);
        output(updated, values.json, (s) => `${s.name} status=${s.status}`);
        break;
      }
      case "who": {
        const list = whoAgents(store, { room: values.room === "all" ? undefined : values.room, includeAll: values.all });
        output(list, values.json, (rows) =>
          rows.length === 0
            ? "No active sessions."
            : rows.map((s) => `- ${s.name} (${s.session_id}) [${s.harness}] [${s.status}] ${s.cwd}`).join("\n")
        );
        break;
      }
      case "send":
      case "ask": {
        const to = values.to || positionals[1];
        const text = values.to ? positionals.slice(1).join(" ") : positionals.slice(2).join(" ");
        const res = await dispatchMessage(store, registry, identity, {
          to,
          text,
          expectsReply: cmd === "ask",
          room: values.room,
          maxHops: Number(values["max-hops"]) || 5,
          ifIdle: values["if-idle"],
        });
        output(
          res,
          values.json,
          (r) => `${r.ok ? "Sent" : "Failed"} to ${r.to} (${r.delivery}) id=${r.message_id}${r.ask_id ? ` ask=${r.ask_id}` : ""}`
        );
        break;
      }
      case "reply": {
        const askId = values.ask;
        const text = positionals.slice(1).join(" ");
        let to = values.to;
        if (!to && askId) {
          const orig = store.db
            .prepare("SELECT * FROM messages WHERE ask_id = ? OR message_id = ? ORDER BY created_at DESC LIMIT 1")
            .get(askId, askId);
          if (orig) to = orig.from_session;
        }
        const res = await dispatchMessage(store, registry, identity, {
          to,
          text,
          expectsReply: false,
          askId,
          replyToId: askId,
          room: values.room,
          maxHops: Number(values["max-hops"]) || 5,
        });
        output(res, values.json, (r) => `Replied to ${r.to} (${r.delivery}) hop=${r.hop_count}/${r.max_hops}`);
        break;
      }
      case "drain": {
        const msgs = drainInbox(store, identity, { markRead: values["mark-read"] });
        output(msgs, values.json, (rows) =>
          rows.length === 0 ? "No unread messages." : rows.map(formatEnvelope).join("\n\n")
        );
        break;
      }
      case "watch": {
        const msgs = await watchInbox(store, identity, {
          once: values.once || true,
          timeoutMs: Number(values.timeout) || 0,
        });
        output(msgs, values.json, (rows) => rows.map(formatEnvelope).join("\n\n"));
        break;
      }
      case "tail": {
        const rows = getTail(store, {
          limit: Number(values.limit) || 20,
          room: values.room === "all" ? undefined : values.room,
        });
        output(rows, values.json, (list) =>
          list.length === 0
            ? "No messages."
            : list
                .map((m) => `[${m.delivery_status}] ${m.from_name} -> ${m.to_name} (hop ${m.hop_count}): ${m.text}`)
                .join("\n")
        );
        break;
      }
      default:
        throw new Error(`Unknown command: ${cmd}`);
    }
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
