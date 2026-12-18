#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  addSessionTaintLabels,
  cancelSchedule,
  createSchedule,
  evaluateSessionLiveness,
  getRoomPolicy,
  getSession,
  isPidAlive,
  listRoomPolicies,
  listSchedules,
  openReadOnlyStore,
  openStore,
  resolveHomeDir,
  setRoomPolicy,
} from "../src/store.mjs";
import {
  ensureScheduleWorker,
  parseDurationMs,
  parseMacroSteps,
  resolveHostBinding,
  runScheduleWorker,
  validateScheduleWorkspace,
} from "../src/schedule.mjs";
import { HailError, formatJsonError } from "../src/errors.mjs";
import { assertCanPeek, normalizeDelegation } from "../src/policy.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { resolveIdentity } from "../src/identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { removeAgyEndpoint, writeAgyEndpoint } from "../src/adapters/harness/agy.mjs";
import { registerWebhookNode, unregisterWebhookNode } from "../src/adapters/harness/webhook.mjs";
import {
  addWebhook,
  buildWebhookAuth,
  listWebhooks,
  publicWebhookView,
  removeWebhook,
} from "../src/adapters/webhook/config.mjs";
import { startWebhookCallbackServer } from "../src/adapters/webhook/callback-server.mjs";
import { isPeekDisabled, mergeHostHint } from "../src/adapters/harness/host-identity.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import { formatPeekOutput, peekSession } from "../src/peek.mjs";
import { addMachine, getLocalMachineName, getMachine, listMachines, parseRemoteTarget, removeMachine } from "../src/remote/machines.mjs";
import { runConnectServer, startRemoteRelay } from "../src/remote/connect.mjs";
import { createTransportRegistry } from "../src/adapters/transport/registry.mjs";
import { startHubServer } from "../src/hub/server.mjs";
import { startCli2McpServer } from "../src/hub/cli2mcp.mjs";
import { createMuseBridge } from "../src/hub/muse-bridge.mjs";
import {
  dispatchMessage,
  drainInbox,
  formatEnvelope,
  getTail,
  inspectReceipt,
  readMessageById,
  registerAgent,
  resetAgent,
  setAgentStatus,
  unregisterAgent,
  watchInbox,
  whoAgents,
} from "../src/router.mjs";
import { SKILL_TEXT } from "../src/skill.mjs";
import {
  runHook,
  shouldSkipInteractiveRegistration,
  toAgyContextHookOutput,
  toAgyStopHookOutput,
  toStopHookOutput,
  toContextHookOutput,
} from "../src/hooks.mjs";
import { resolveRewakeDir, shouldSkipClaudeRewake, supersedeWaiter, waitForRewake } from "../src/rewake.mjs";
import { createWebUiServer } from "../src/webui/server.mjs";

const HELP_TEXT = `hail - Decentralized user-level CLI walkie-talkie

Usage:
  hail <command> [options]

Commands:
  reg, register            Register or update current session presence (--reset-name: rebuild the default alias)
  unreg, unregister        Mark current session offline
  who                      List active sessions (--all to include offline)
  whoami                   Show resolved local identity and read-only registration status
  send <target> <text>     Send a non-blocking notification (expects_reply=false)
  ask <target> <text>      Send a question expecting a reply (creates askId)
  reply <text>             Reply to a message (--ask <askId> or --to <target>)
                           Use --file <path|-> for an exact UTF-8 body
  send --all-prefix <prefix> <text>  Broadcast to live sessions whose names start with prefix
  read <id>                Fetch a specific message by message_id or unique prefix (--peek to inspect unread)
  msg <id>                 Inspect message or broadcast delivery receipt (strictly read-only)
  peek <target>            Read-only peer observation (transcript / --screen / activity; never wakes peer)
                           <machine>/<agent> performs a remote { op: "peek" } over the configured transport
  drain                    Read unread messages (--mark-read to acknowledge)
  watch                    Wait for inbound messages (--once to exit on first batch)
  tail                     Inspect recent room messages
  doctor                   Diagnose SQLite health, hook/bridge drift, and live session reachability
  hook <Event>             Run harness hook bridge (SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop|SessionEnd)
  rewake                   Wait in background (asyncRewake Stop hook) and exit 2 on inbound message
  install <id>             Install harness or workspace integration (--dry-run to preview)
  uninstall <id>           Uninstall harness or workspace integration (--dry-run to preview)
  adapters                 List, install, or uninstall harness adapters (list | install <id> | uninstall <id>)
  workspaces               List, install, or uninstall workspace adapters (list | install <id> | uninstall <id>)
  machine                  Manage remote machines (add | ls | rm)
                           add: --ssh <host> | --via <command> | --relay | --transport mcp --hub <hub>
  connect                  Start stdio NDJSON relay server or connect to peer
  transports               List transport adapters (list)
  webhook                  Manage HTTP Webhook Bot nodes (add | ls | rm | serve)
  hub                      Always-on cloud relay Hub (serve: MCP 2026-07-28 /mcp + /webhooks)
  cli2mcp                  Thin edge MCP server bridging the local hail store (serve)
  muse                     Muse Bot outer polling bridge (check|pull <alias> --url <hub-url>)
                           add: --url <endpoint> --hmac-secret-env <ENV> [--callback-url <url>]
                           serve: loopback callback endpoint (--port 8787 --host 127.0.0.1)
  ui                       Start the read-only local dashboard (Node HTTP + SSE)
                           --port <n> (default 4245) --host <127.0.0.1|localhost|::1>
                           --interval <500-5000 ms> (default 1000) --open
  room                     Manage room ACL / sensitivity policies (set | get | ls)
                           set: <room> [--restricted] [--label <tag>]
  schedule                 Daemonless scoped callbacks & PTY macros (add | ls | rm)
                           add: [<text>] --in <dur>|--every <dur> [--if-idle] [--steps <s1> ...] [--native]

Global Options:
  --home <dir>             Override HAIL_HOME directory
  --session <id>           Override session ID (highest precedence)
  --name <alias>           Override session display name
  --harness <id>           Override detected harness
  --pid <pid>              Override recorded OS PID (for bridge/hook wrappers)
  --id-source <tag>        Provenance of --session (bridge passthrough, e.g. env:PI_SESSION_ID)
  --pid-source <tag>       Provenance of --pid (e.g. flag:--pid)
  --room <room>            Room/scope name (default: global on reg, sender room on send)
  --role <peer|writer>     With reg: session role (writer cannot call drain/tail/peek/read)
  --label <tag>            Sensitivity label (repeatable; with reg or room set)
  --restricted             With reg or room set: mark room as restricted for DIFC
  --parent <sid>           With reg: parent session ID for delegation bounds
  --allow-rooms <list>     With reg: comma-separated rooms allowed for delegated child
  --max-hops <n>           Max loop-guard hops (also sets delegation cap on reg)
  --no-peek                With reg: forbid delegated child from calling hail peek
  --cross-room             With send/ask/reply/drain: explicitly cross room boundary
  --allow-ifc-override     With send/ask/reply: explicitly allow DIFC tainted outbound flow
  --file <path|->          Read exact message body from a UTF-8 file or stdin (-)
  --delivery <mode>        Envelope delivery mode: auto | inline | pointer (default: auto)
  --peek                   With read: inspect message without marking fetched/read
  --screen                 With peek: prefer workspace readScreen() over transcript tail
  --lines <n>              With peek --screen: max terminal lines to display (default: 40)
  --tool <name>            With status: current active tool name
  --all-prefix <prefix>    Broadcast to live sessions with a matching name prefix
  --allow-broadcast-reply <id>  Allow one unicast reply to the sender of a broadcast
  --reset-name             With reg: hand the alias back to the default (tab name / <folder>-<pid>)
  --force                  With reg: remove existing registration, then register fresh (last resort)
  --ssh <host>             With machine add: ssh host running hail connect
  --via <command>          With machine add: command spawning remote hail connect (stdio NDJSON)
  --relay                  With machine add: peer connects in via hail connect --subscribe; queue locally
  --transport <id>         With machine add: transport adapter id (via | ssh | mcp)
  --hub <name>             With machine add --transport mcp: mcp2cli hub/server name
  --mcp2cli <cmd>          With machine add --transport mcp: mcp2cli command override (default HAIL_MCP2CLI or mcp2cli)
  --url <endpoint>         With webhook add: external bot HTTP(S) endpoint URL
  --callback-url <url>     With webhook add: callback URL advertised to the bot
  --hmac-secret-env <ENV>  With webhook add: env var holding the HMAC-SHA256 secret (never inline)
  --token-env <ENV>        With webhook add: env var holding a header auth token
  --header-name <name>     With webhook add: auth header name (default Authorization)
  --header-prefix <text>   With webhook add: auth header value prefix (default "Bearer ")
  --no-auth                With webhook add: register without outbound auth (no callback verification)
  --timeout-ms <ms>        With webhook add: HTTP timeout (default 10000)
  --host <addr>            With webhook serve: bind address (default 127.0.0.1)
  --port <n>               With webhook serve: listen port (default 8787)
  --db <path>              With hub serve: SQLite path (default <home>/hub.db)
  --ttl-ms <ms>            With hub serve: message TTL in ms (default 7 days)
  --mcp-token-env <ENV>    With hub serve: env var holding the MCP bearer token (default HAIL_HUB_MCP_TOKEN)
  --state-file <path>      With muse check/pull: cursor state file (default <home>/cloudbots/muse-<alias>.json)
  --cursor <cursor>        With muse check/pull: initial cursor override (c<N>)
  --max-wakes <n>          With muse pull: wake-rate cap per window (default 5)
  --window-ms <ms>         With muse pull: wake-rate sliding window in ms (default 60000)
  --no-ack                 With muse pull: fetch bodies without room_ack
  --if-idle                With send/schedule: defer until target is idle (and no user draft)
  --in <duration>          With schedule add: one-shot delay (e.g. 10s, 15m, 1h30m)
  --every <duration>       With schedule add: repeating interval (e.g. 5m, 1h)
  --step, --steps <cmd>    With schedule add: repeatable PTY/native macro step (e.g. /new)
  --macro <json|step>      With schedule add: JSON array of macro steps or step string
  --mode <mode>            With schedule add: message | pty-macro | pi-native
  --native                 With schedule add: force harness-native control relay (Pi ctx.newSession)
  --ready-pattern <regex>  With schedule add: regex waited on via readScreen() between steps
  --step-timeout-ms <ms>   With schedule add: readiness timeout per macro step (default 30000)
  --no-worker              With schedule add: persist schedule without spawning background worker
  --dry-run                Preview install/uninstall changes without writing files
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

function formatInstallResult(r, action) {
  const prefix = r.dryRun ? "[dry-run] " : "";
  const flag = action === "uninstall" ? `uninstalled=${r.uninstalled}` : `installed=${r.installed}`;
  const hooksList = action === "uninstall" ? r.hooks_removed : r.hooks_added;
  const hooksLabel = action === "uninstall" ? "hooks_removed" : "hooks";
  const hooks = hooksList?.length ? `; ${hooksLabel}: ${hooksList.join(", ")}` : "";
  return `${prefix}${r.id}: ${flag} (${r.path || r.detail}${hooks})`;
}

async function runInstallAction(action, targetId, { registry, workspaceRegistry, targetDir, dryRun }) {
  if (!targetId) throw new Error(`Specify adapter or workspace id: hail ${action} <id>`);
  const opts = { targetDir, dryRun };
  if (registry.get(targetId)) {
    return registry[action](targetId, opts);
  }
  if (workspaceRegistry.get(targetId)) {
    return workspaceRegistry[action](targetId, opts);
  }
  throw new Error(`Unknown adapter or workspace: ${targetId}`);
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
      "id-source": { type: "string" },
      "pid-source": { type: "string" },
      "reset-name": { type: "boolean", default: false },
      room: { type: "string" },
      role: { type: "string" },
      label: { type: "string", multiple: true },
      restricted: { type: "boolean", default: false },
      parent: { type: "string" },
      "allow-rooms": { type: "string" },
      "no-peek": { type: "boolean", default: false },
      "cross-room": { type: "boolean", default: false },
      "allow-ifc-override": { type: "boolean", default: false },
      status: { type: "string", default: "idle" },
      detail: { type: "string", default: "" },
      to: { type: "string" },
      file: { type: "string" },
      "all-prefix": { type: "string" },
      "allow-broadcast-reply": { type: "string" },
      delivery: { type: "string", default: "auto" },
      peek: { type: "boolean", default: false },
      screen: { type: "boolean", default: false },
      lines: { type: "string", default: "40" },
      tool: { type: "string" },
      ask: { type: "string" },
      "max-hops": { type: "string" },
      "if-idle": { type: "boolean", default: false },
      in: { type: "string" },
      every: { type: "string" },
      step: { type: "string", multiple: true },
      steps: { type: "string", multiple: true },
      macro: { type: "string", multiple: true },
      mode: { type: "string" },
      native: { type: "boolean", default: false },
      "ready-pattern": { type: "string" },
      "step-timeout-ms": { type: "string" },
      "no-worker": { type: "boolean", default: false },
      "host-pid": { type: "string" },
      "host-birth-ms": { type: "string" },
      "poll-ms": { type: "string" },
      "host-check-ms": { type: "string" },
      "mark-read": { type: "boolean", default: false },
      "interactive-only": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      timeout: { type: "string", default: "0" },
      limit: { type: "string" },
      "target-dir": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      ssh: { type: "string" },
      via: { type: "string" },
      relay: { type: "boolean", default: false },
      transport: { type: "string" },
      hub: { type: "string" },
      mcp2cli: { type: "string" },
      url: { type: "string" },
      "callback-url": { type: "string" },
      "hmac-secret-env": { type: "string" },
      "token-env": { type: "string" },
      "header-name": { type: "string" },
      "header-prefix": { type: "string" },
      "no-auth": { type: "boolean", default: false },
      "timeout-ms": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      interval: { type: "string" },
      open: { type: "boolean", default: false },
      db: { type: "string" },
      "ttl-ms": { type: "string" },
      "mcp-token-env": { type: "string" },
      "state-file": { type: "string" },
      cursor: { type: "string" },
      "max-wakes": { type: "string" },
      "window-ms": { type: "string" },
      "no-ack": { type: "boolean", default: false },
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

  const cmdAliases = { reg: "register", unreg: "unregister" };
  const cmd = cmdAliases[positionals[0]] || positionals[0];
  if (values.file !== undefined && !["send", "ask", "reply", "schedule"].includes(cmd)) {
    throw new HailError("--file is only supported by send, ask, reply, and schedule.", { code: "invalid_args" });
  }
  if (values["all-prefix"] && cmd !== "send") {
    throw new HailError("--all-prefix is only supported by send.", { code: "invalid_args" });
  }
  if (values["allow-broadcast-reply"] && cmd !== "reply") {
    throw new HailError("--allow-broadcast-reply is only supported by reply.", { code: "invalid_args" });
  }
  if (values.peek && cmd !== "read") {
    throw new HailError("--peek is only supported by read.", { code: "invalid_args" });
  }
  if (values.peek && values["mark-read"]) {
    throw new HailError("--peek cannot be combined with --mark-read.", { code: "invalid_args" });
  }
  if (values.screen && cmd !== "peek") {
    throw new HailError("--screen is only supported by peek.", { code: "invalid_args" });
  }
  if (values.delivery !== "auto" && !["send", "ask", "reply"].includes(cmd)) {
    throw new HailError("--delivery is only supported by send, ask, and reply.", { code: "invalid_args" });
  }
  if (values.help || !cmd) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const workspaceRegistry = createWorkspaceRegistry();
  const registry = createHarnessRegistry();
  registry._workspaceRegistry = workspaceRegistry;

  if (cmd === "ui") {
    const port = values.port === undefined ? 4245 : Number(values.port);
    const intervalMs = values.interval === undefined ? 1000 : Number(values.interval);
    let app;
    try {
      app = createWebUiServer({
        explicitHome: values.home,
        env: process.env,
        workspaceRegistry,
        harnessRegistry: registry,
        host: values.host || "127.0.0.1",
        port,
        intervalMs,
      });
    } catch (error) {
      if (error?.code === "invalid_args") {
        console.error(error.message);
        process.exit(2);
      }
      throw error;
    }
    const listening = await app.listen();
    const info = { url: listening.url, host: listening.host, port: listening.port, read_only: true };
    output(info, values.json, (r) => `hail ui listening at ${r.url} (read-only; loopback only; Ctrl+C to stop)`);
    if (values.open) openWebUiBrowser(listening.url);
    await new Promise((resolve) => {
      const stop = () => {
        app.close().then(resolve, resolve);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }

  if (cmd === "install" || cmd === "uninstall") {
    const targetId = positionals[1];
    const res = await runInstallAction(cmd, targetId, {
      registry,
      workspaceRegistry,
      targetDir: values["target-dir"],
      dryRun: values["dry-run"],
    });
    output(res, values.json, (r) => formatInstallResult(r, cmd));
    return;
  }

  if (cmd === "workspaces") {
    const sub = positionals[1] || "list";
    if (sub === "list" || sub === "ls") {
      const list = workspaceRegistry.list();
      output(list, values.json, (rows) =>
        rows.map((r) => `- ${r.id} (draft_wait=${r.supportsDraftWait}, pty_macro=${r.supportsPtyMacro})`).join("\n")
      );
      return;
    }
    if (sub === "install" || sub === "uninstall") {
      const targetId = positionals[2];
      if (!targetId) throw new Error(`Specify workspace id: hail workspaces ${sub} <id>`);
      const res = await workspaceRegistry[sub](targetId, {
        targetDir: values["target-dir"],
        dryRun: values["dry-run"],
      });
      output(res, values.json, (r) => formatInstallResult(r, sub));
      return;
    }
    throw new Error(`Unknown workspaces subcommand: ${sub}`);
  }

  if (cmd === "machine") {
    const sub = positionals[1] || "ls";
    if (sub === "add") {
      const name = positionals[2];
      const m = addMachine({
        name,
        ssh: values.ssh,
        via: values.via,
        relay: values.relay,
        transport: values.transport,
        hub: values.hub,
        mcp2cli: values.mcp2cli,
        explicitHome: values.home,
      });
      output(m, values.json, (x) =>
        `Added machine ${x.name} (${
          x.transport === "mcp"
            ? `mcp: hub=${x.hub}`
            : x.relay
              ? "relay: peer connects with --subscribe"
              : x.via
                ? `via: ${x.via}`
                : `ssh: ${x.ssh}`
        })`
      );
      return;
    }
    if (sub === "ls" || sub === "list") {
      const list = listMachines(values.home);
      output(list, values.json, (rows) =>
        rows.length === 0
          ? "No remote machines configured."
          : rows
              .map(
                (m) =>
                  `- ${m.name}: ${
                    m.transport === "mcp"
                      ? `mcp hub=${m.hub}`
                      : m.relay
                        ? "relay (connect --subscribe)"
                        : m.via
                          ? `via=${m.via}`
                          : `ssh=${m.ssh}`
                  } [${m.status}]`
              )
              .join("\n")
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

  if (cmd === "webhook") {
    const sub = positionals[1] || "ls";
    if (sub === "add") {
      const alias = positionals[2];
      const auth = buildWebhookAuth({
        hmacSecretEnv: values["hmac-secret-env"],
        tokenEnv: values["token-env"],
        headerName: values["header-name"],
        headerPrefix: values["header-prefix"] === undefined ? undefined : values["header-prefix"],
        noAuth: values["no-auth"],
      });
      const node = addWebhook({
        alias,
        endpointUrl: values.url,
        callbackUrl: values["callback-url"],
        room: values.room,
        timeoutMs: values["timeout-ms"],
        auth,
        explicitHome: values.home,
      });
      const store = openStore(values.home);
      let session;
      try {
        session = registerWebhookNode(store, node.alias, node);
      } finally {
        store.close();
      }
      const view = { ...publicWebhookView(node), session_id: session.session_id };
      output(view, values.json, (v) => {
        const envRef = v.auth.secret_env || v.auth.token_env;
        return `Added webhook ${v.alias} -> ${v.endpoint_url} (auth=${v.auth.type}${envRef ? ` env=${envRef}` : ""}) session=${v.session_id}`;
      });
      return;
    }
    if (sub === "ls" || sub === "list") {
      const rows = listWebhooks(values.home).map(publicWebhookView);
      output(rows, values.json, (list) =>
        list.length === 0
          ? "No webhook nodes configured."
          : list
              .map((w) => {
                const envRef = w.auth.secret_env || w.auth.token_env;
                return `- ${w.alias}: ${w.endpoint_url}${w.callback_url ? ` callback=${w.callback_url}` : ""} [auth=${w.auth.type}${envRef ? `:${envRef}` : ""}]`;
              })
              .join("\n")
      );
      return;
    }
    if (sub === "rm" || sub === "remove") {
      const alias = positionals[2];
      const removed = removeWebhook(alias, values.home);
      let unregistered = false;
      if (removed) {
        const store = openStore(values.home);
        try {
          unregistered = unregisterWebhookNode(store, alias);
        } finally {
          store.close();
        }
      }
      output({ alias, removed, unregistered }, values.json, (r) =>
        r.removed ? `Removed webhook ${r.alias}` : `Not found: ${r.alias}`
      );
      return;
    }
    if (sub === "serve") {
      const server = await startWebhookCallbackServer({
        home: values.home,
        host: values.host || "127.0.0.1",
        port: values.port !== undefined ? Number(values.port) : 8787,
      });
      output(
        { url: server.url, host: server.host, port: server.port, path: server.path },
        values.json,
        (info) => `Webhook callback server listening on ${info.url} (loopback only; Ctrl+C to stop)`
      );
      await new Promise((resolve) => {
        const stop = () => {
          server.close().then(resolve);
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }
    throw new Error(`Unknown webhook subcommand: ${sub}`);
  }

  if (cmd === "hub") {
    const sub = positionals[1] || "serve";
    if (sub === "serve") {
      const hub = await startHubServer({
        explicitHome: values.home,
        dbPath: values.db,
        host: values.host || "127.0.0.1",
        port: values.port !== undefined ? Number(values.port) : 8787,
        ttlMs: values["ttl-ms"] !== undefined ? Number(values["ttl-ms"]) : undefined,
        mcpToken:
          values["mcp-token-env"] !== undefined
            ? process.env[String(values["mcp-token-env"])] || ""
            : undefined,
      });
      output(
        {
          url: hub.url,
          host: hub.host,
          port: hub.port,
          db_path: hub.dbPath,
          mcp_auth: hub.mcpToken ? "bearer" : "none",
        },
        values.json,
        (info) => `hail-hub listening on ${info.url} (db=${info.db_path}, mcp_auth=${info.mcp_auth}; Ctrl+C to stop)`
      );
      await new Promise((resolve) => {
        const stop = () => {
          hub.close().then(resolve);
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }
    throw new Error(`Unknown hub subcommand: ${sub}`);
  }

  if (cmd === "cli2mcp") {
    const sub = positionals[1] || "serve";
    if (sub === "serve") {
      const edge = await startCli2McpServer({
        explicitHome: values.home,
        host: values.host || "127.0.0.1",
        port: values.port !== undefined ? Number(values.port) : 8788,
      });
      output(
        { url: edge.url, host: edge.host, port: edge.port },
        values.json,
        (info) => `hail-cli2mcp listening on ${info.url} (Ctrl+C to stop)`
      );
      await new Promise((resolve) => {
        const stop = () => {
          edge.close().then(resolve);
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }
    throw new Error(`Unknown cli2mcp subcommand: ${sub}`);
  }

  if (cmd === "muse") {
    const sub = positionals[1] || "check";
    if (sub === "check" || sub === "pull") {
      const alias = positionals[2] || "muse-bot";
      const tokenEnv = values["token-env"];
      const token = tokenEnv ? process.env[String(tokenEnv)] || "" : "";
      const bridge = createMuseBridge({
        url: values.url,
        token,
        alias,
        cursor: values.cursor || "",
        explicitHome: values.home,
        statePath: values["state-file"] || null,
      });
      if (sub === "check") {
        const peek = await bridge.check({ limit: values.limit !== undefined ? Number(values.limit) : 50 });
        output(peek, values.json, (r) =>
          r.has_new ? `muse ${alias}: ${r.count} new message(s) (cursor=${r.cursor})` : `muse ${alias}: no new messages (cursor=${r.cursor})`
        );
        return;
      }
      const store = openStore(values.home);
      try {
        const res = await bridge.pollOnce({
          limit: values.limit !== undefined ? Number(values.limit) : 50,
          ack: !values["no-ack"],
          store,
          maxWakes: values["max-wakes"] !== undefined ? Number(values["max-wakes"]) : undefined,
          windowMs: values["window-ms"] !== undefined ? Number(values["window-ms"]) : undefined,
        });
        output(res, values.json, (r) => {
          if (r.rate_limited) return `muse ${alias}: ${r.count} new message(s) but wake rate-limited (retry in ${Math.ceil((r.retry_after_ms || 0) / 1000)}s)`;
          if (!r.has_new) return `muse ${alias}: no new messages (cursor=${r.cursor})`;
          return `muse ${alias}: ${r.count} message(s) fetched & acked (cursor=${r.cursor})`;
        });
        return;
      } finally {
        store.close();
      }
    }
    throw new Error(`Unknown muse subcommand: ${sub}`);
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

  if (cmd === "transports") {
    const sub = positionals[1] || "list";
    if (sub === "list" || sub === "ls") {
      const transportRegistry = createTransportRegistry();
      const list = transportRegistry.list();
      output(list, values.json, (rows) =>
        rows
          .map(
            (r) =>
              `- ${r.id}${r.available ? "" : " (unavailable)"}${r.reserved ? " [reserved]" : ""}` +
              `${r.capabilities.length ? ` (${r.capabilities.join(", ")})` : ""}` +
              `${r.reason ? ` — ${r.reason}` : ""}`
          )
          .join("\n")
      );
      return;
    }
    throw new Error(`Unknown transports subcommand: ${sub}`);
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
    if (sub === "install" || sub === "uninstall") {
      const targetId = positionals[2];
      if (!targetId) throw new Error(`Specify adapter id: hail adapters ${sub} <id>`);
      const res = await registry[sub](targetId, {
        targetDir: values["target-dir"],
        dryRun: values["dry-run"],
      });
      output(res, values.json, (r) => formatInstallResult(r, sub));
      return;
    }
    throw new Error(`Unknown adapters subcommand: ${sub}`);
  }

  const hookEvent = cmd === "hook" ? positionals[1] : undefined;
  const hookHarness = cmd === "hook" || cmd === "rewake" ? values.harness || process.env.HAIL_HARNESS || "" : "";
  const codexHook = cmd === "hook" && hookHarness === "codex";
  const agyHook = cmd === "hook" && (hookHarness === "antigravity" || hookHarness === "agy");
  let hookInput;
  // Harnesses deliver the hook payload (including session_id / conversationId) on stdin. Read it
  // for every harness, not just Codex, so Claude Code / Antigravity hooks do not fall back to
  // a per-process PID identity.
  if ((cmd === "hook" || cmd === "rewake") && !process.stdin.isTTY) {
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) input += chunk;
    if (input.trim()) {
      try {
        hookInput = JSON.parse(input);
      } catch {
        // Ignore malformed payloads rather than failing the harness hook.
      }
    }
  }
  if (agyHook) {
    const isSubagent =
      Boolean(hookInput?.rootConversationId) &&
      Boolean(hookInput?.conversationId) &&
      hookInput.rootConversationId !== hookInput.conversationId;
    const skipPreInvocation = hookEvent === "PreInvocation" && Number(hookInput?.invocationNum) > 0;
    const skipStopLoop = hookEvent === "Stop" && Boolean(hookInput?.continuationActive);
    if (isSubagent || skipPreInvocation || skipStopLoop) {
      if (!values.json) process.stdout.write("{}\n");
      return;
    }
  }
  const hookSession =
    (typeof hookInput?.session_id === "string" && hookInput.session_id) ||
    (typeof hookInput?.conversationId === "string" && hookInput.conversationId) ||
    "";
  const hookSessionSource =
    typeof hookInput?.session_id === "string" && hookInput.session_id
      ? "hook:session_id"
      : typeof hookInput?.conversationId === "string" && hookInput.conversationId
        ? "hook:conversationId"
        : "";
  if (codexHook && !values.session && !process.env.HAIL_SESSION_ID && !hookSession &&
      !process.env.CODEX_THREAD_ID && !process.env.CODEX_SESSION_ID) return;

  if (cmd === "schedule" && positionals[1] === "worker") {
    const res = await runScheduleWorker({
      homeDir: values.home,
      hostPid: Number(values["host-pid"]) || 0,
      hostBirthMs: Number(values["host-birth-ms"]) || 0,
      once: Boolean(values.once),
      pollMs: Number(values["poll-ms"]) || 1500,
      hostCheckMs: Number(values["host-check-ms"]) || 10000,
      registry,
      workspaceRegistry,
    });
    output(res, values.json, (r) =>
      `Schedule worker stopped (${r.stopped_reason}): executed=${r.executed} deferred=${r.deferred} failed=${r.failed} cancelled=${r.cancelled}`
    );
    return;
  }

  const hostHintDir = path.join(resolveHomeDir(values.home), "hosts");
  const identity = resolveIdentity({
    explicitSession: values.session || hookSession,
    explicitSessionSource: values.session ? "flag:--session" : hookSessionSource,
    explicitName: values.name,
    explicitHarness: values.harness,
    explicitPid: values.pid,
    explicitPidSource: values.pid ? values["pid-source"] || "flag:--pid" : values["pid-source"] || "",
    // bridge 會把真實 host pid 寫在 <home>/hosts/<session>.json（零延遲取代掃程表）
    hostHintDir,
    // 只有會寫入/更新 presence 的指令需要 host pid；send/ask/reply 只需身分名稱。
    resolvePid:
      ["register", "status", "watch", "whoami"].includes(cmd) ||
      (cmd === "schedule" && (positionals[1] || "ls") === "add") ||
      hookEvent === "SessionStart",
    registry,
    workspaceRegistry,
  });
  // Antigravity hooks run with cwd = ~/.gemini/config; use hookInput.cwd for the real workspace.
  const hookCwd = agyHook && typeof hookInput?.cwd === "string" && hookInput.cwd ? hookInput.cwd : process.cwd();
  if (agyHook && hookCwd !== process.cwd()) {
    identity.cwd = hookCwd;
  }
  // bridge 等宿主可透傳 session id 的真實來源（--session 相同值時才採用）
  if (values["id-source"] && values.session) identity.id_source = values["id-source"];

  if (cmd === "doctor") {
    const report = runDoctor({
      explicitHome: values.home,
      env: process.env,
      workspaceRegistry,
    });
    output(report, values.json, (r) => {
      const lines = [
        `hail doctor [${r.status}] cli=${r.cli_version}`,
        `storage: exists=${r.storage.exists} writable=${r.storage.writable} journal=${r.storage.journal_mode || "-"} integrity=${r.storage.integrity || "-"}`,
      ];
      for (const issue of r.storage.issues) lines.push(`  ! ${issue}`);
      lines.push(
        `hooks: claude=${r.hooks.claude.status} codex=${r.hooks.codex.status} agy=${r.hooks.antigravity.status} pi=${r.hooks.pi.exists ? (r.hooks.pi.version_drift ? `drift(${r.hooks.pi.bridge_version})` : `ok(${r.hooks.pi.bridge_version})`) : "missing"}`
      );
      lines.push(
        `optional: mcp2cli=${r.optional?.mcp2cli?.available ? "available" : "missing"} (${r.optional?.mcp2cli?.command || "-"})`
      );
      for (const s of r.sessions) {
        const issueSuffix = s.issues.length ? ` (${s.issues.join("; ")})` : "";
        lines.push(`session: ${s.name} (${s.session_id}) [${s.harness}] mode=${s.mode} live=${s.liveness.live}/${s.liveness.reason}${issueSuffix}`);
      }
      return lines.join("\n");
    });
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "whoami") {
    const ro = openReadOnlyStore(values.home);
    try {
      const registeredRow = ro.exists && ro.db ? getSession(ro.db, identity.session_id) : null;
      const liveness = registeredRow ? evaluateSessionLiveness(registeredRow) : { live: false, reason: "unregistered" };
      const info = {
        session_id: identity.session_id,
        name: registeredRow?.name || identity.name,
        name_base: registeredRow?.name_base || registeredRow?.name || identity.name_base || identity.name,
        name_is_default: registeredRow ? registeredRow.name_is_default !== 0 : Boolean(identity.name_is_default ?? true),
        harness: identity.harness,
        cwd: identity.cwd,
        pid: identity.pid ?? null,
        id_source: identity.id_source || "",
        pid_source: identity.pid_source || "",
        workspace_type: registeredRow?.workspace_type || identity.workspace_type || "",
        workspace_target: registeredRow?.workspace_target || identity.workspace_target || "",
        registered: Boolean(registeredRow),
        status: registeredRow?.status || "unregistered",
        role: registeredRow?.role || "peer",
        room: registeredRow?.room || "global",
        sensitivity_labels: registeredRow?.sensitivity_labels || [],
        taint_labels: registeredRow?.taint_labels || [],
        delegation: registeredRow?.delegation || null,
        current_tool: registeredRow?.current_tool || "",
        last_activity_at: registeredRow?.last_activity_at ?? null,
        alive: liveness.live,
        live: liveness.live,
        liveness_source: liveness.source,
        liveness_reason: liveness.reason,
        unread_count: registeredRow?.unread_count ?? 0,
        store_exists: ro.exists,
      };
      output(info, values.json, (s) =>
        `${s.name} (${s.session_id}) [${s.harness}] registered=${s.registered} status=${s.status}` +
        ` live=${s.live}(${s.liveness_reason}) id_src=${s.id_source || "-"} pid_src=${s.pid_source || "-"}` +
        `${s.workspace_type ? ` ws=${s.workspace_type}/${s.workspace_target}` : ""}`
      );
      return;
    } finally {
      ro.close();
    }
  }

  if (cmd === "msg") {
    const targetId = positionals[1];
    const ro = openReadOnlyStore(values.home);
    try {
      if (!ro.exists || !ro.db) {
        throw new HailError(`Message or broadcast not found: ${targetId || "(missing)"}`, {
          code: "message_not_found",
          retryable: false,
        });
      }
      const receipt = inspectReceipt({ db: ro.db, homeDir: ro.homeDir }, targetId);
      output(receipt, values.json, (r) => {
        if (r.kind === "broadcast") {
          return `broadcast ${r.broadcast_id}: total=${r.total} statuses=${JSON.stringify(r.status_counts)}`;
        }
        const m = r.receipt;
        return `msg ${m.message_id} [${m.delivery_status}] (${m.envelope_mode}) ${m.from_name} -> ${m.to_name}` +
          ` created=${m.created_at} accepted=${m.accepted_at ?? "-"} fetched=${m.fetched_at ?? "-"} replied=${m.replied_at ?? "-"}` +
          `${m.receipt_detail ? ` detail=${m.receipt_detail}` : ""}`;
      });
      return;
    } finally {
      ro.close();
    }
  }

  if (cmd === "read" && values.peek) {
    const targetId = positionals[1];
    const ro = openReadOnlyStore(values.home);
    try {
      if (!ro.exists || !ro.db) {
        throw new HailError(`Message not found: ${targetId || "(missing)"}`, {
          code: "message_not_found",
          retryable: false,
        });
      }
      const msg = await readMessageById({ db: ro.db, homeDir: ro.homeDir }, identity, targetId, { peek: true });
      output(msg, values.json, (m) => formatEnvelope(m, { mode: "inline" }));
      return;
    } finally {
      ro.close();
    }
  }

  if (cmd === "peek") {
    const target = positionals[1];
    if (!target) {
      throw new HailError("Target session is required for hail peek.", { code: "invalid_args", retryable: false });
    }
    let res;
    let callerSessionId = "";
    const remoteTarget = parseRemoteTarget(target);
    const remoteMachine = remoteTarget ? getMachine(remoteTarget.machine, values.home) : null;
    if (remoteTarget && remoteMachine) {
      // 跨機唯讀觀測：先本地 assertCanPeek（writer／--no-peek 委託邊界），再經 transport 送 { op: "peek" }。
      const ro = openReadOnlyStore(values.home);
      try {
        const callerSession =
          ro.exists && ro.db && identity?.session_id ? getSession(ro.db, identity.session_id) : null;
        assertCanPeek(callerSession);
        callerSessionId = callerSession?.session_id || "";
      } finally {
        ro.close();
      }
      const transports = createTransportRegistry();
      const rpcRes = await transports.send(
        remoteMachine.name,
        {
          op: "peek",
          from: identity?.name || "",
          fromSession: identity?.session_id || "",
          fromHarness: identity?.harness || "",
          fromMachine: getLocalMachineName(),
          extra: {
            target: remoteTarget.target,
            screen: Boolean(values.screen),
            lines: Number(values.lines) || 40,
            limit: Number(values.limit) || 8,
            callerSession: identity?.session_id || null,
            redact: isPeekDisabled(process.env),
          },
        },
        { explicitHome: values.home, machine: remoteMachine }
      );
      if (!rpcRes.ok) {
        throw new HailError(rpcRes.error || `Remote peek failed on ${remoteMachine.name}`, {
          code: rpcRes.code || "remote_peek_failed",
          retryable: false,
        });
      }
      res = rpcRes.result;
    } else {
      const ro = openReadOnlyStore(values.home);
      try {
        if (!ro.exists || !ro.db) {
          throw new HailError(`Target session not found: ${target}`, {
            code: "target_not_found",
            retryable: false,
          });
        }
        const callerSession = identity?.session_id ? getSession(ro.db, identity.session_id) : null;
        callerSessionId = callerSession?.session_id || "";
        res = await peekSession(ro.db, target, {
          screen: values.screen,
          lines: Number(values.lines) || 40,
          limit: Number(values.limit) || 8,
          hostHintDir,
          harnessRegistry: registry,
          workspaceRegistry,
          callerSession,
          env: process.env,
        });
      } finally {
        ro.close();
      }
    }
    if (!res.peek_disabled && Array.isArray(res.target_sensitivity_labels) && res.target_sensitivity_labels.length > 0 && callerSessionId) {
      const wStore = openStore(values.home);
      try {
        addSessionTaintLabels(wStore.db, callerSessionId, res.target_sensitivity_labels);
      } finally {
        wStore.close();
      }
    }
    output(res, values.json, formatPeekOutput);
    return;
  }

  const store = openStore(values.home);
  try {
    switch (cmd) {
      case "register": {
        if (values["interactive-only"]) {
          if (shouldSkipInteractiveRegistration()) {
            output({ skipped: true, reason: "non-interactive-or-temp" }, values.json, () => "Skipped non-interactive registration.");
            break;
          }
        }
        const delegation = normalizeDelegation({
          parentSession: values.parent,
          allowRooms: values["allow-rooms"],
          maxHops: values["max-hops"],
          noPeek: values["no-peek"],
        });
        const opts = {
          room: values.room,
          role: values.role,
          sensitivityLabels: values.label,
          delegation,
          status: values.status,
          detail: values.detail,
          resetName: values["reset-name"],
        };
        const sess = values.force ? resetAgent(store, identity, opts) : registerAgent(store, identity, opts);
        if (values.restricted) {
          setRoomPolicy(store.db, sess.room, { restricted: true, sensitivityLabels: values.label || [] });
        }
        if (sess.harness === "antigravity") {
          writeAgyEndpoint(hostHintDir, {
            sessionId: sess.session_id,
            pid: sess.pid,
            idSource: sess.id_source,
            env: process.env,
          });
        } else if (isPeekDisabled(process.env)) {
          mergeHostHint(hostHintDir, sess.session_id, { harness: sess.harness, peek_disabled: true }, { env: process.env });
        }
        output(sess, values.json, (s) => {
          const pidTrusted =
            !s.pid_source || ["flag:", "ancestor:", "host-file:", "env:"].some((p) => s.pid_source.startsWith(p));
          const state = s.pid > 0 ? (pidTrusted ? (isPidAlive(s.pid) ? "alive" : "not-running") : "ttl-only") : "virtual";
          const ws = s.workspace_type ? ` ws=${s.workspace_type}/${s.workspace_target}` : "";
          const adopted = s.adopted_from ? ` adopted=${s.adopted_from}` : "";
          return `${s.reset ? "Re-registered" : "Registered"} ${s.name} (${s.session_id}) [${s.harness}] status=${s.status}` +
            ` pid=${s.pid}:${state} id_src=${s.id_source || "-"} pid_src=${s.pid_source || "-"}` +
            `${ws} unread=${s.unread_count ?? 0}${adopted}`;
        });
        break;
      }
      case "unregister": {
        const removed = unregisterAgent(store, identity.session_id);
        supersedeWaiter(resolveRewakeDir(store.homeDir), identity.session_id);
        if (identity.harness === "antigravity") {
          removeAgyEndpoint(hostHintDir, identity.session_id);
        }
        output({ session_id: identity.session_id, unregistered: removed }, values.json, (r) =>
          `Unregistered ${r.session_id}: ${r.unregistered}`
        );
        break;
      }
      case "status": {
        const sess = registerAgent(store, identity, { room: values.room, status: values.status, detail: values.detail });
        if (sess.harness === "antigravity") {
          writeAgyEndpoint(hostHintDir, {
            sessionId: sess.session_id,
            pid: sess.pid,
            idSource: sess.id_source,
            env: process.env,
          });
        } else if (isPeekDisabled(process.env)) {
          mergeHostHint(hostHintDir, sess.session_id, { harness: sess.harness, peek_disabled: true }, { env: process.env });
        }
        const updated = setAgentStatus(store, identity.session_id, values.status, values.detail, {
          currentTool: values.tool,
        });
        output(updated, values.json, (s) => `${s.name} status=${s.status}`);
        break;
      }
      case "room": {
        const sub = positionals[1] || "ls";
        if (sub === "set") {
          const roomName = positionals[2] || values.room;
          if (!roomName) {
            throw new HailError("Specify room name: hail room set <room> [--restricted] [--label <tag>]", {
              code: "invalid_args",
              retryable: false,
            });
          }
          const policy = setRoomPolicy(store.db, roomName, {
            restricted: Boolean(values.restricted),
            sensitivityLabels: values.label || [],
          });
          output(policy, values.json, (p) => `Room ${p.room}: restricted=${p.restricted} labels=[${p.sensitivity_labels.join(", ")}]`);
          break;
        }
        if (sub === "get") {
          const roomName = positionals[2] || values.room || "global";
          const policy = getRoomPolicy(store.db, roomName) || {
            room: roomName,
            restricted: false,
            sensitivity_labels: [],
            updated_at: null,
          };
          output(policy, values.json, (p) => `Room ${p.room}: restricted=${p.restricted} labels=[${p.sensitivity_labels.join(", ")}]`);
          break;
        }
        if (sub === "ls" || sub === "list") {
          const policies = listRoomPolicies(store.db);
          output(policies, values.json, (rows) =>
            rows.length === 0
              ? "No room policies configured."
              : rows.map((p) => `- ${p.room}: restricted=${p.restricted} labels=[${p.sensitivity_labels.join(", ")}]`).join("\n")
          );
          break;
        }
        throw new HailError(`Unknown room subcommand: ${sub}`, { code: "invalid_args", retryable: false });
      }
      case "who": {
        const list = whoAgents(store, { room: values.room === "all" ? undefined : values.room, includeAll: values.all });
        output(list, values.json, (rows) =>
          rows.length === 0
            ? "No active sessions."
            : rows
                .map(
                  (s) =>
                    `- ${s.name} (${s.session_id}) [${s.harness}] [${s.status}] ${s.cwd}` +
                    `${s.id_source ? ` via=${s.id_source}` : ""}${s.pid ? ` pid=${s.pid}` : ""}` +
                    `${s.workspace_type ? ` ws=${s.workspace_type}/${s.workspace_target}` : ""}`
                )
                .join("\n")
        );
        break;
      }
      case "send":
      case "ask": {
        if (cmd === "ask" && values["all-prefix"]) {
          throw new HailError("ask does not support broadcast targets.", { code: "invalid_args" });
        }
        if (values["all-prefix"] && values.to) {
          throw new HailError("--all-prefix cannot be combined with --to.", { code: "invalid_args" });
        }
        const to = values["all-prefix"] ? "@all " + values["all-prefix"] : values.to || positionals[1];
        const bodyArgs = values["all-prefix"] ? positionals.slice(1) : values.to ? positionals.slice(1) : positionals.slice(2);
        const text = await readMessageBody(values.file, bodyArgs);
        const res = await dispatchMessage(store, registry, identity, {
          to,
          text,
          expectsReply: cmd === "ask",
          room: values.room,
          crossRoom: values["cross-room"],
          allowIfcOverride: values["allow-ifc-override"],
          maxHops: Number(values["max-hops"]) || 5,
          ifIdle: values["if-idle"],
          deliveryMode: values.delivery,
          fromFile: values.file !== undefined,
        });
        if (res.filtered) {
          if (values.json) {
            output({ ...res, code: res.reason || "broadcast_ping_pong_blocked", retryable: false }, true);
          } else {
            console.error(`Blocked: ${res.reason || "broadcast_ping_pong_blocked"}`);
          }
          process.exitCode = 1;
          break;
        }
        output(
          res,
          values.json,
          (r) =>
            r.broadcast_id
              ? `Broadcast ${r.broadcast_id} to ${r.total} recipient(s) (sent=${r.sent} queued=${r.queued} failed=${r.failed})`
              : `${r.ok ? "Sent" : "Failed"} to ${r.to} (${r.delivery}) id=${r.message_id}${r.ask_id ? ` ask=${r.ask_id}` : ""}`
        );
        if (!res.ok) process.exitCode = 1;
        break;
      }
      case "reply": {
        const askId = values.ask;
        const text = await readMessageBody(values.file, positionals.slice(1));
        let to = values.to;
        if (!to && askId) {
          const orig = store.db
            .prepare("SELECT * FROM messages WHERE ask_id = ? OR message_id = ? ORDER BY created_at ASC LIMIT 1")
            .get(askId, askId);
          if (orig) to = orig.from_session;
        }
        const res = await dispatchMessage(store, registry, identity, {
          to,
          text,
          expectsReply: false,
          askId,
          replyToId: askId,
          allowBroadcastReplyId: values["allow-broadcast-reply"],
          room: values.room,
          crossRoom: values["cross-room"],
          allowIfcOverride: values["allow-ifc-override"],
          maxHops: Number(values["max-hops"]) || 5,
          deliveryMode: values.delivery,
          fromFile: values.file !== undefined,
        });
        if (res.filtered) {
          if (values.json) {
            output({ ...res, code: res.reason || "broadcast_ping_pong_blocked", retryable: false }, true);
          } else {
            console.error(`Blocked: ${res.reason || "broadcast_ping_pong_blocked"}`);
          }
          process.exitCode = 1;
          break;
        }
        output(res, values.json, (r) => `Replied to ${r.to} (${r.delivery}) hop=${r.hop_count}/${r.max_hops}`);
        if (!res.ok) process.exitCode = 1;
        break;
      }
      case "read": {
        const targetId = positionals[1];
        const msg = await readMessageById(store, identity, targetId, {
          peek: values.peek,
          workspaceRegistry,
        });
        output(msg, values.json, (m) => formatEnvelope(m, { mode: "inline" }));
        break;
      }
      case "drain": {
        const msgs = drainInbox(store, identity, {
          markRead: values["mark-read"],
          room: values.room,
          crossRoom: values["cross-room"],
        });
        output(msgs, values.json, (rows) =>
          rows.length === 0 ? "No unread messages." : rows.map((m) => formatEnvelope(m, { mode: "inline" })).join("\n\n")
        );
        break;
      }
      case "watch": {
        const msgs = await watchInbox(store, identity, {
          once: values.once || true,
          timeoutMs: Number(values.timeout) || 0,
        });
        output(msgs, values.json, (rows) => rows.map((m) => formatEnvelope(m, { mode: "inline" })).join("\n\n"));
        break;
      }
      case "tail": {
        const callerSession = identity?.session_id ? getSession(store.db, identity.session_id) : null;
        const rows = getTail(store, {
          limit: Number(values.limit) || 20,
          room: values.room === "all" ? undefined : values.room,
          callerSession,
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
      case "schedule": {
        const sub = positionals[1] || "ls";
        if (sub === "add") {
          if (!values.in && !values.every) {
            throw new HailError("Specify --in <duration> and/or --every <duration> for hail schedule add.", {
              code: "invalid_args",
              retryable: false,
            });
          }
          const delayMs = values.in ? parseDurationMs(values.in) : null;
          const intervalMs = values.every ? parseDurationMs(values.every) : null;
          const rawSteps = [...(values.step || []), ...(values.steps || []), ...(values.macro || [])];
          const requestedMode = String(values.mode || "").trim().toLowerCase();
          const mode = requestedMode || (rawSteps.length > 0 ? (values.native ? "pi-native" : "pty-macro") : "message");

          let payload;
          if (mode === "message") {
            if (rawSteps.length > 0) {
              throw new HailError("--steps/--macro cannot be used with --mode message.", {
                code: "invalid_args",
                retryable: false,
              });
            }
            const text = await readMessageBody(values.file, positionals.slice(2));
            payload = {
              to: values.to || identity.session_id,
              text,
              delivery_mode: values.delivery || "auto",
            };
          } else {
            const parsedSteps = parseMacroSteps(rawSteps);
            payload = {
              steps: parsedSteps,
              ready_pattern: values["ready-pattern"] || "",
              step_timeout_ms: values["step-timeout-ms"] ? Number(values["step-timeout-ms"]) : 30000,
            };
          }

          const existingSession = getSession(store.db, identity.session_id);
          const effectiveSession = validateScheduleWorkspace({
            mode,
            identity,
            session: existingSession,
            workspaceRegistry,
          });
          const binding = resolveHostBinding({
            identity,
            session: existingSession,
            explicitHostPid: values["host-pid"],
            explicitHostBirthMs: values["host-birth-ms"],
          });
          const now = Date.now();
          const nextRunAt = now + (delayMs ?? intervalMs);
          const created = createSchedule(store.db, {
            owner_session: identity.session_id,
            owner_name: existingSession?.name || identity.name,
            host_pid: binding.hostPid,
            host_birth_ms: binding.hostBirthMs,
            room: values.room || existingSession?.room || "global",
            workspace_type: effectiveSession.workspace_type,
            workspace_target: effectiveSession.workspace_target,
            mode,
            payload,
            next_run_at: nextRunAt,
            interval_ms: intervalMs,
            if_idle: Boolean(values["if-idle"]),
            created_at: now,
          });

          let worker = { spawned: false, skipped: true };
          if (!values["no-worker"]) {
            worker = ensureScheduleWorker({
              homeDir: store.homeDir,
              hostPid: binding.hostPid,
              hostBirthMs: binding.hostBirthMs,
              cliBinPath: fileURLToPath(import.meta.url),
            });
          }

          output({ schedule: created, host_binding: binding, worker }, values.json, (res) => {
            const s = res.schedule;
            const rep = s.interval_ms ? ` every=${s.interval_ms}ms` : "";
            const ws = s.workspace_type ? ` ws=${s.workspace_type}/${s.workspace_target}` : "";
            return `Scheduled ${s.schedule_id} [${s.mode}] owner=${s.owner_name} host=${s.host_pid}:${s.host_birth_ms}${rep}${ws} next=${new Date(s.next_run_at).toISOString()}`;
          });
          break;
        }
        if (sub === "ls" || sub === "list") {
          const rows = listSchedules(store.db, {
            ownerSession: values.all ? undefined : values.session || undefined,
            includeAll: Boolean(values.all),
          });
          output(rows, values.json, (list) =>
            list.length === 0
              ? "No schedules."
              : list
                  .map(
                    (s) =>
                      `- ${s.schedule_id} [${s.status}] mode=${s.mode} owner=${s.owner_name || s.owner_session} host=${s.host_pid} runs=${s.run_count}${s.interval_ms ? ` every=${s.interval_ms}ms` : ""} next=${new Date(s.next_run_at).toISOString()}`
                  )
                  .join("\n")
          );
          break;
        }
        if (sub === "rm" || sub === "remove" || sub === "cancel") {
          const targetId = positionals[2];
          if (!targetId) {
            throw new HailError("Usage: hail schedule rm <schedule_id>", { code: "invalid_args", retryable: false });
          }
          const cancelled = cancelSchedule(store.db, targetId, { reason: "cancelled_by_cli" });
          output(cancelled, values.json, (s) => `Cancelled ${s.schedule_id} [${s.status}]`);
          break;
        }
        throw new HailError(`Unknown schedule subcommand: ${sub}. Expected add, ls, rm, or worker.`, {
          code: "invalid_args",
          retryable: false,
        });
      }
      case "hook": {
        if (hookEvent === "SessionEnd") {
          supersedeWaiter(resolveRewakeDir(store.homeDir), identity.session_id);
        }
        if (hookEvent !== "SessionEnd" && shouldSkipInteractiveRegistration({ cwd: hookCwd })) {
          if (agyHook && !values.json) process.stdout.write("{}\n");
          break;
        }
        if (hookEvent === "Stop" && hookInput?.stop_hook_active) break;
        const res = runHook(store, identity, {
          event: hookEvent,
          room: values.room,
          interactiveOnly: true,
          cwd: hookCwd,
          hookInput,
          hostHintDir,
        });
        if (values.json) {
          output(
            {
              event: res.event,
              registered: res.registered,
              unregistered: res.unregistered,
              context: res.context,
            },
            true
          );
        } else if (agyHook) {
          const out =
            hookEvent === "Stop" ? toAgyStopHookOutput(res.context) : toAgyContextHookOutput(res.context);
          process.stdout.write(`${out}\n`);
        } else if (res.context) {
          process.stdout.write(hookEvent === "Stop"
            ? toStopHookOutput(res.event, res.context)
            : toContextHookOutput(res.event, res.context));
        }
        break;
      }
      case "rewake": {
        if (shouldSkipClaudeRewake({ env: process.env, cwd: process.cwd() })) {
          break;
        }
        const ac = new AbortController();
        const stop = () => ac.abort();
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        try {
          const res = await waitForRewake(store, identity, {
            rewakeDir: resolveRewakeDir(store.homeDir),
            timeoutMs: Number(values.timeout) || 0,
            signal: ac.signal,
          });
          if (values.json) {
            output(
              { exit_code: res.exitCode, reason: res.reason, messages: res.messages },
              true
            );
          } else if (res.output) {
            process.stderr.write(res.output);
          }
          if (res.exitCode) process.exitCode = res.exitCode;
        } finally {
          process.off("SIGINT", stop);
          process.off("SIGTERM", stop);
        }
        break;
      }
    }
  } finally {
    store.close();
  }
}

function openWebUiBrowser(url) {
  const command = process.platform === "win32" ? "cmd.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/d", "/s", "/c", "start", "", url] : [url];
  const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

async function readMessageBody(file, bodyArgs) {
  const hasArgs = bodyArgs.length > 0;
  if (file !== undefined && hasArgs) {
    throw new HailError("Use either positional message text or --file, not both.", { code: "invalid_args" });
  }
  let text;
  if (file === undefined) {
    text = bodyArgs.join(" ");
  } else if (file === "-") {
    if (process.stdin.isTTY) {
      throw new HailError("--file - requires piped stdin.", { code: "invalid_args" });
    }
    text = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) text += chunk;
  } else {
    text = await fs.readFile(file, "utf8");
  }
  if (!text.length) {
    throw new HailError("Message text cannot be empty.", { code: "invalid_args" });
  }
  return text;
}

main().catch((err) => {
  const wantsJson = process.argv.includes("--json");
  if (wantsJson) {
    console.error(JSON.stringify(formatJsonError(err), null, 2));
  } else {
    console.error(err?.message || err);
  }
  process.exit(1);
});
