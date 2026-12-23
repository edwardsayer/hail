import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";

import { addBroadcastSuppression, insertMessage, openReadOnlyStore, openStore, setRoomPolicy, upsertSession } from "../src/store.mjs";
import { hostHintFileName } from "../src/adapters/harness/host-identity.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../src/adapters/workspace/registry.mjs";
import { createWebUiServer } from "../src/webui/server.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");

function tempDir(prefix = "hail-webui-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function isolatedEnv(home) {
  return {
    ...process.env,
    HAIL_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, "test-claude"),
    CODEX_HOME: path.join(home, "test-codex"),
    ANTIGRAVITY_CONFIG_DIR: path.join(home, "test-agy"),
    PI_CODING_AGENT_DIR: path.join(home, "test-pi"),
    CODEX_BIN: path.join(home, "missing-codex"),
    ANTIGRAVITY_AGENTAPI_EXE: path.join(home, "missing-agy"),
    PI_CODING_AGENT: "",
  };
}

async function withServer(home, fn, opts = {}) {
  const app = createWebUiServer({
    explicitHome: home,
    env: isolatedEnv(home),
    harnessRegistry: createHarnessRegistry(),
    workspaceRegistry: createWorkspaceRegistry(),
    host: opts.host || "127.0.0.1",
    port: opts.port ?? 0,
    intervalMs: opts.intervalMs ?? 500,
    pingIntervalMs: opts.pingIntervalMs ?? 15000,
  });
  const info = await app.listen();
  try {
    await fn({ ...info, app });
  } finally {
    await app.close();
  }
}

function requestRaw(url, { method = "GET", hostHeader, origin, headers = {} } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: `${u.pathname}${u.search}`,
      method,
      headers: {
        ...(hostHeader ? { Host: hostHeader } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

function seedHome(home) {
  const store = openStore(home);
  try {
    upsertSession(store.db, {
      session_id: "ui-live-session",
      name: "dashboard-peer",
      harness: "pi",
      cwd: "D:\\workspace\\project",
      room: "global",
      status: "idle",
      pid: 0,
      pid_source: "self",
      id_source: "env:PI_SESSION_ID",
      workspace_type: "orca",
      workspace_target: "tab-1",
      capabilities: ["watch", "idle-wake"],
    });
    upsertSession(store.db, {
      session_id: "ui-stale-session",
      name: "stale-peer",
      harness: "claude-code",
      cwd: "D:\\workspace\\stale",
      room: "global",
      status: "idle",
      pid: 99999999,
      pid_source: "flag:--pid",
      id_source: "env:CLAUDE_CODE_SESSION_ID",
      workspace_type: "herdr",
      workspace_target: "tab-2",
      capabilities: ["hook-drain"],
    });
    upsertSession(store.db, {
      session_id: "ui-agy-session",
      name: "agy-peer",
      harness: "antigravity",
      cwd: "D:\\workspace\\agy",
      room: "global",
      status: "idle",
      pid: 0,
      pid_source: "self",
      id_source: "env:ANTIGRAVITY_CONVERSATION_ID",
      workspace_type: "osc",
      capabilities: ["agentapi-push"],
    });
    setRoomPolicy(store.db, "global", { restricted: false });
    setRoomPolicy(store.db, "ops-private", { restricted: true, sensitivityLabels: ["confidential"] });
    insertMessage(store.db, {
      message_id: "ui-msg-public-0001",
      ask_id: "ui-ask-0001",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-stale-session",
      to_name: "stale-peer",
      room: "global",
      text: "Credentials csrf_token=secret-csrf-xyz and sk-abcdefghijklmnopqrstuvwxyz should be hidden.",
      delivery_status: "accepted_by_transport",
      envelope_mode: "pointer",
      expects_reply: true,
      hop_count: 1,
      max_hops: 5,
      created_at: 1000,
      accepted_at: 1100,
      receipt_detail: "transport token=secret-detail-value",
    });
    insertMessage(store.db, {
      message_id: "ui-msg-private-0002",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-stale-session",
      to_name: "stale-peer",
      room: "ops-private",
      text: "highly sensitive private message body",
      delivery_status: "queued",
      envelope_mode: "pointer",
      expects_reply: false,
      created_at: 1200,
    });
    insertMessage(store.db, {
      message_id: "ui-msg-labeled-0003",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-agy-session",
      to_name: "agy-peer",
      room: "global",
      sensitivity_labels: ["medical"],
      text: "labeled high sensitivity body",
      delivery_status: "queued_at_relay",
      envelope_mode: "pointer",
      expects_reply: false,
      created_at: 1300,
      queued_at_relay: 1301,
    });
    addBroadcastSuppression(store.db, {
      broadcastId: "ui-broadcast-0001",
      recipientSession: "ui-stale-session",
      senderSession: "ui-live-session",
      messageId: "ui-msg-private-0002",
    });
    insertMessage(store.db, {
      message_id: "ui-bcast-0001-a",
      broadcast_id: "ui-bcast-0001",
      is_broadcast: true,
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-agy-session",
      to_name: "agy-peer",
      room: "global",
      text: "broadcast body",
      delivery_status: "fetched_by_agent",
      envelope_mode: "inline",
      created_at: 1400,
      fetched_at: 1500,
    });
    insertMessage(store.db, {
      message_id: "ui-bcast-0001-b",
      broadcast_id: "ui-bcast-0001",
      is_broadcast: true,
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-stale-session",
      to_name: "stale-peer",
      room: "global",
      text: "broadcast body",
      delivery_status: "queued",
      envelope_mode: "inline",
      created_at: 1400,
    });
    insertMessage(store.db, {
      message_id: "ui-dup-0001",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-stale-session",
      to_name: "stale-peer",
      room: "global",
      text: "dup one",
      created_at: 1600,
    });
    insertMessage(store.db, {
      message_id: "ui-dup-0002",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-stale-session",
      to_name: "stale-peer",
      room: "global",
      text: "dup two",
      created_at: 1600,
    });
  } finally {
    store.close();
  }

  const hostHintDir = path.join(home, "hosts");
  fs.mkdirSync(hostHintDir, { recursive: true });
  fs.writeFileSync(path.join(hostHintDir, hostHintFileName("ui-agy-session")), JSON.stringify({
    session_id: "ui-agy-session",
    ls_address: "127.0.0.1:12345",
    csrf_token: "host-file-secret-csrf",
    agentapi_exe: "agy",
    bridge_version: "0.1.0",
  }));
  fs.writeFileSync(path.join(home, "machines.json"), JSON.stringify({
    "office-mac": {
      name: "office-mac",
      ssh: "ssh://user:secret-password@office.example",
      via: "node ./connect.js --token sk-via-secret-abcdefghijklmnopqrstuvwxyz",
      remoteCmd: "hail connect --token sk-remote-secret-abcdefghijklmnopqrstuvwxyz",
      relay: false,
      transport: "ssh",
      status: "configured",
    },
  }));
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({
    status: "ok",
    cursor: "cursor-public-42",
    queued_at_relay: 2,
    csrf_token: "gateway-secret-csrf",
    hmac_secret: "gateway-secret-hmac",
  }));
  return path.join(home, "hail.db");
}

test("hail ui API keeps an uninitialized HAIL_HOME empty and exposes all routes read-only", async () => {
  const home = path.join(os.tmpdir(), `hail-webui-empty-${process.pid}-${Date.now()}`);
  assert.equal(fs.existsSync(home), false);
  await withServer(home, async ({ url }) => {
    const routes = [
      "/api/v1/health",
      "/api/v1/deployment",
      "/api/v1/topology",
      "/api/v1/messages",
      "/api/v1/loop-guard",
      "/api/v1/schedules",
      "/api/v1/relays",
      "/",
      "/app.js",
    ];
    for (const route of routes) {
      const response = await fetch(new URL(route, url));
      assert.equal(response.status, 200, route);
      if (route.startsWith("/api/")) {
        const body = await response.json();
        assert.equal(body.ok, true, route);
        assert.equal(body.read_only, true, route);
      }
    }
    const health = await (await fetch(new URL("/api/v1/health", url))).json();
    assert.equal(health.store_exists, false);
    const topology = await (await fetch(new URL("/api/v1/topology", url))).json();
    assert.equal(topology.hosts.length, 1);
    assert.equal(topology.hosts[0].host_id, "this-host");
    assert.equal(topology.hub.available, false);
    assert.equal(topology.sources.cloudbots, "unavailable");
    assert.ok(topology.cloudbots.every((bot) => bot.available === false));
    assert.ok(topology.edges.filter((edge) => edge.kind === "serves").every((edge) => edge.status === "unavailable"));
    assert.equal(fs.existsSync(home), false);
    assert.equal(fs.existsSync(path.join(home, "hail.db")), false);
  });
  assert.equal(fs.existsSync(home), false);
});

test("hail ui redacts secrets, withholds restricted and labeled bodies, and never mutates sessions", async () => {
  const home = tempDir();
  const dbPath = seedHome(home);
  const beforeStat = fs.statSync(dbPath).mtimeMs;
  const before = openReadOnlyStore(home);
  let beforeStatuses;
  try {
    beforeStatuses = before.db.prepare("SELECT session_id, status FROM sessions ORDER BY session_id").all();
  } finally {
    before.close();
  }

  await withServer(home, async ({ url }) => {
    const allResponse = await fetch(new URL("/api/v1/messages?limit=20&include=body", url));
    assert.equal(allResponse.status, 200);
    const all = await allResponse.json();
    const publicMessage = all.items.find((item) => item.message_id === "ui-msg-public-0001");
    const privateMessage = all.items.find((item) => item.message_id === "ui-msg-private-0002");
    const labeledMessage = all.items.find((item) => item.message_id === "ui-msg-labeled-0003");
    assert.ok(publicMessage);
    assert.match(publicMessage.text, /csrf_token=\[REDACTED\]/);
    assert.match(publicMessage.text, /\[REDACTED\]/);
    assert.equal(publicMessage.text.includes("secret-csrf-xyz"), false);
    assert.equal(publicMessage.text.includes("abcdefghijklmnopqrstuvwxyz"), false);
    assert.match(publicMessage.receipt_detail, /token=\[REDACTED\]/);
    assert.equal(privateMessage.text_withheld, true);
    assert.equal(privateMessage.text_excerpt, null);
    assert.equal("text" in privateMessage, false);
    assert.equal(labeledMessage.text_withheld, true);
    assert.equal(labeledMessage.text_excerpt, null);
    assert.equal("text" in labeledMessage, false);
    assert.equal(labeledMessage.delivery_status, "queued_at_relay");

    const detail = await (await fetch(new URL("/api/v1/messages/ui-msg-public-0001?include=body", url))).json();
    assert.equal(detail.kind, "message");
    assert.match(detail.receipt.text, /\[REDACTED\]/);
    assert.equal(detail.timeline.length, 8);
    assert.deepEqual(
      detail.timeline.map((stage) => stage.stage),
      ["sent", "queued", "queued_at_relay", "relayed_at", "accepted_by_transport", "fetched_by_agent", "room_ack", "replied"]
    );
    assert.equal(typeof detail.receipt.room_ack_reached, "boolean");
    const labeledDetail = await (await fetch(new URL("/api/v1/messages/ui-msg-labeled-0003?include=body", url))).json();
    assert.equal(labeledDetail.receipt.text_withheld, true);
    assert.equal("text" in labeledDetail.receipt, false);
    assert.equal(labeledDetail.timeline[2].stage, "queued_at_relay");
    assert.equal(labeledDetail.timeline[2].at, 1301);
    assert.equal(labeledDetail.timeline[2].reached, true);
    const broadcastDetail = await (await fetch(new URL("/api/v1/messages/ui-bcast-0001", url))).json();
    assert.equal(broadcastDetail.kind, "broadcast");
    assert.equal(broadcastDetail.total, 2);
    assert.equal(broadcastDetail.recipients.length, 2);
    const ambiguous = await fetch(new URL("/api/v1/messages/ui-dup", url));
    assert.equal(ambiguous.status, 409);
    assert.equal((await ambiguous.json()).code, "ambiguous_id");
    const clamped = await (await fetch(new URL("/api/v1/messages?limit=500", url))).json();
    assert.equal(clamped.ok, true);
    assert.equal(clamped.count, 7);
    const missingBroadcast = await fetch(new URL("/api/v1/messages/ui-broadcast-0001", url));
    assert.equal(missingBroadcast.status, 404);
    assert.equal((await missingBroadcast.json()).code, "not_found");

    const topology = await (await fetch(new URL("/api/v1/topology", url))).json();
    assert.equal(topology.hosts.length, 2);
    assert.equal(topology.hosts[0].workspaces.find((w) => w.workspace === "orca").sessions.length, 1);
    assert.equal(topology.hosts[1].status, "configured");
    assert.equal(topology.hosts[1].ssh, "ssh://office.example");
    assert.equal(topology.hosts[1].via, undefined);
    assert.equal(topology.hosts[1].remoteCmd, undefined);
    assert.equal(topology.hosts[0].gateway.cursor, "cursor-public-42");
    assert.equal(topology.hosts[0].gateway.csrf_token, undefined);
    assert.equal(topology.hub.available, false);
    assert.equal(topology.cloudbots.length, 4);
    const webhookBot = topology.cloudbots.find((bot) => bot.id === "cloudbot:webhook");
    assert.equal(webhookBot.available, false);
    assert.equal(webhookBot.configured_count, 0);
    assert.deepEqual(webhookBot.aliases, []);
    assert.match(webhookBot.reason, /no webhook nodes configured/);
    assert.ok(topology.cloudbots.every((bot) => bot.available === false));
    assert.ok(topology.cloudbots.filter((bot) => bot.id !== "cloudbot:webhook").every((bot) => bot.reason.includes("not implemented")));
    assert.equal(topology.sources.cloudbots, "unavailable");
    const edgeIds = new Set([
      ...topology.hosts.map((h) => h.id),
      topology.hub.id,
      ...topology.cloudbots.map((b) => b.id),
    ]);
    assert.ok(topology.edges.every((edge) => edgeIds.has(edge.from) && edgeIds.has(edge.to)));
    assert.ok(topology.hosts.every((h) => topology.edges.some((e) => e.kind === "relay" && e.from === h.id && e.to === topology.hub.id)));
    assert.ok(topology.cloudbots.every((b) => topology.edges.some((e) => e.kind === "serves" && e.to === b.id)));
    assert.ok(topology.edges.some((e) => e.kind === "direct" && e.transport_kind === "ssh" && e.status === "unavailable"));

    const guard = await (await fetch(new URL("/api/v1/loop-guard", url))).json();
    assert.equal(guard.suppressions.length, 1);
    const deployment = await (await fetch(new URL("/api/v1/deployment", url))).json();
    assert.equal(deployment.read_only, true);

    const allBody = JSON.stringify(all) + JSON.stringify(topology) + JSON.stringify(deployment);
    for (const secret of [
      "host-file-secret-csrf",
      "gateway-secret-csrf",
      "gateway-secret-hmac",
      "secret-password",
      "sk-via-secret-abcdefghijklmnopqrstuvwxyz",
      "sk-remote-secret-abcdefghijklmnopqrstuvwxyz",
    ]) assert.equal(allBody.includes(secret), false, `leaked ${secret}`);
    for (const key of ["csrf_token", "hmac_secret", "ls_address", "agentapi_exe", "remoteCmd"]) {
      const walk = (value) => {
        if (Array.isArray(value)) return value.every(walk);
        if (!value || typeof value !== "object") return true;
        return Object.entries(value).every(([name, child]) => name !== key && walk(child));
      };
      assert.equal(walk(topology), true, `topology leaked key ${key}`);
    }
    assert.equal(JSON.stringify(deployment).includes("host-file-secret-csrf"), false);
  });

  const after = openReadOnlyStore(home);
  try {
    const afterStatuses = after.db.prepare("SELECT session_id, status FROM sessions ORDER BY session_id").all();
    assert.deepEqual(afterStatuses, beforeStatuses);
  } finally {
    after.close();
  }
  assert.equal(fs.statSync(dbPath).mtimeMs, beforeStat);
  fs.rmSync(home, { recursive: true, force: true });
});

test("schedules and relay snapshots are feature-detected and projected as metadata only", async () => {
  const home = tempDir();
  seedHome(home);
  const store = openStore(home);
  try {
    store.db.prepare(`INSERT INTO schedules
      (schedule_id, owner_session, owner_name, mode, next_run_at, interval_ms, if_idle, status, last_error, created_at, updated_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run("sched-1", "ui-live-session", "dashboard-peer", "message", 9000, null, 1, "active", "token=secret-schedule-error", 1000, 1000, "{\"secret\":\"schedule-payload-secret\"}");
  } finally {
    store.close();
  }
  fs.mkdirSync(path.join(home, "relays"), { recursive: true });
  fs.writeFileSync(path.join(home, "relays", "cloud-hub.json"), JSON.stringify({
    hub: "cloud-hub",
    last_cursor: "cursor-9",
    updated_at: 2000,
    secret: "relay-file-secret",
  }));

  await withServer(home, async ({ url }) => {
    const schedules = await (await fetch(new URL("/api/v1/schedules", url))).json();
    assert.equal(schedules.available, true);
    assert.equal(schedules.items.length, 1);
    assert.equal(schedules.items[0].owner_name, "dashboard-peer");
    assert.equal("payload_json" in schedules.items[0], false);
    assert.match(schedules.items[0].last_error, /token=\[REDACTED\]/);

    const relays = await (await fetch(new URL("/api/v1/relays", url))).json();
    assert.equal(relays.available, true);
    assert.equal(relays.relays.length, 1);
    assert.equal(relays.relays[0].hub, "cloud-hub");
    assert.equal(relays.relays[0].machine, null);
    assert.equal(relays.relays[0].last_cursor, "cursor-9");
    assert.equal(relays.relays[0].updated_at, 2000);
    assert.equal(relays.relays[0].pending_ack_count, 0);
    assert.equal(typeof relays.relays[0].age_ms, "number");
    assert.equal("pending_acks" in relays.relays[0], false);

    const topology = await (await fetch(new URL("/api/v1/topology", url))).json();
    assert.equal(topology.sources.relays, "ok");
    const output = JSON.stringify({ schedules, relays, topology });
    assert.equal(output.includes("schedule-payload-secret"), false);
    assert.equal(output.includes("relay-file-secret"), false);
    assert.equal(output.includes("secret-schedule-error"), false);
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui protects loopback Host, same-origin, methods, and CSP", async () => {
  const home = tempDir();
  await withServer(home, async ({ url }) => {
    const host = new URL(url).host;
    const wrongHost = await requestRaw(new URL("/api/v1/health", url), { hostHeader: "evil.example" });
    assert.equal(wrongHost.status, 421);
    assert.equal(JSON.parse(wrongHost.body).code, "misdirected_request");
    const wrongPortHost = await requestRaw(new URL("/api/v1/health", url), { hostHeader: "127.0.0.1:9999" });
    assert.equal(wrongPortHost.status, 421);
    assert.equal(JSON.parse(wrongPortHost.body).code, "misdirected_request");
    const bareHost = await requestRaw(new URL("/api/v1/health", url), { hostHeader: "localhost" });
    assert.equal(bareHost.status, 200);
    const suffixHost = await requestRaw(new URL("/api/v1/health", url), { hostHeader: "localhost:4245.evil.tld" });
    // Node's HTTP parser rejects a syntactically invalid Host before our handler (400);
    // either way it must never be served as 200.
    assert.ok([400, 421].includes(suffixHost.status));
    if (suffixHost.status === 421) assert.equal(JSON.parse(suffixHost.body).code, "misdirected_request");
    const wrongOrigin = await requestRaw(new URL("/api/v1/health", url), { origin: "http://evil.example" });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(JSON.parse(wrongOrigin.body).code, "forbidden_origin");
    const post = await requestRaw(new URL("/api/v1/health", url), { method: "POST", hostHeader: host });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET, HEAD");
    assert.equal(post.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(JSON.parse(post.body).code, "method_not_allowed");
    assert.equal(post.headers["access-control-allow-origin"], undefined);
    const page = await fetch(url);
    assert.equal(page.status, 200);
    const html = (await page.text()).replace(/\r\n?/g, "\n");
    const source = html.match(/<script type="importmap">([\s\S]*?)<\/script>/i)[1];
    const digest = createHash("sha256").update(source).digest("base64");
    assert.ok(page.headers.get("content-security-policy").includes("'sha256-" + digest + "'"));
    assert.equal(page.headers.get("access-control-allow-origin"), null);
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui SSE sends a full snapshot and releases closed clients", async () => {
  const home = tempDir();
  await withServer(home, async ({ url, app }) => {
    const controller = new AbortController();
    const response = await fetch(new URL("/api/v1/stream", url), { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const reader = response.body.getReader();
    let text = "";
    while (!["event: deployment", "event: topology", "event: messages", "event: loop_guard"].every((event) => text.includes(event))) {
      const item = await reader.read();
      if (item.done) break;
      text += new TextDecoder().decode(item.value);
    }
    for (const event of ["event: hello", "event: deployment", "event: topology", "event: messages", "event: loop_guard"]) {
      assert.ok(text.includes(event), `missing ${event}`);
    }
    controller.abort();
    await reader.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(app.clients.size, 0);
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui rejects a ninth parallel SSE stream", async () => {
  const home = tempDir();
  await withServer(home, async ({ url, app }) => {
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const responses = await Promise.all(controllers.map((controller) =>
      fetch(new URL("/api/v1/stream", url), { signal: controller.signal })
    ));
    assert.ok(responses.every((response) => response.status === 200));
    assert.equal(app.clients.size, 8);

    const ninth = await fetch(new URL("/api/v1/stream", url));
    assert.equal(ninth.status, 503);
    const error = await ninth.json();
    assert.equal(error.code, "stream_limit_reached");
    assert.equal(error.retryable, true);

    for (const controller of controllers) controller.abort();
    for (const response of responses) await response.body?.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(app.clients.size, 0);
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui CLI starts with --port 0 and prints a usable JSON URL", async () => {
  const home = path.join(os.tmpdir(), `hail-webui-cli-empty-${process.pid}-${Date.now()}`);
  const child = spawn(process.execPath, [CLI_PATH, "ui", "--home", home, "--port", "0", "--json"], {
    env: isolatedEnv(home),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exit = once(child, "exit");
  const deadline = Date.now() + 10000;
  while (!output.includes("\n}") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  try {
    assert.ok(output.includes("\n}"), `CLI did not print listening JSON; stderr=${stderr}`);
    const info = JSON.parse(output);
    assert.equal(info.read_only, true);
    const health = await (await fetch(new URL("/api/v1/health", info.url))).json();
    assert.equal(health.store_exists, false);
  } finally {
    child.kill("SIGTERM");
    await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  assert.equal(fs.existsSync(home), false);
});

test("hail ui CLI rejects non-loopback host and bad interval with exit code 2", () => {
  const home = path.join(os.tmpdir(), `hail-webui-badhost-${process.pid}-${Date.now()}`);
  const badHost = spawnSync(process.execPath, [CLI_PATH, "ui", "--home", home, "--host", "0.0.0.0", "--port", "0"], {
    env: isolatedEnv(home),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(badHost.status, 2);
  assert.match(badHost.stderr, /loopback/);
  const badInterval = spawnSync(process.execPath, [CLI_PATH, "ui", "--home", home, "--port", "0", "--interval", "100"], {
    env: isolatedEnv(home),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(badInterval.status, 2);
  assert.equal(fs.existsSync(home), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui SSE pushes a messages delta when another process inserts a message", async () => {
  const home = tempDir();
  seedHome(home);
  await withServer(home, async ({ url }) => {
    const controller = new AbortController();
    const response = await fetch(new URL("/api/v1/stream", url), { signal: controller.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle, maxReads = 40) => {
      for (let i = 0; i < maxReads; i++) {
        if (buffer.includes(needle)) return true;
        const item = await reader.read();
        if (item.done) return buffer.includes(needle);
        buffer += decoder.decode(item.value, { stream: true });
      }
      return buffer.includes(needle);
    };
    assert.ok(await readUntil("event: loop_guard"), "initial snapshot did not arrive");
    const baseline = buffer.split("event: messages").length - 1;
    const store = openStore(home);
    try {
      insertMessage(store.db, {
        message_id: "ui-sse-delta-0001",
        from_session: "ui-live-session",
        from_name: "dashboard-peer",
        to_session: "ui-stale-session",
        to_name: "stale-peer",
        room: "global",
        text: "delta push check",
        created_at: Date.now() + 10,
      });
    } finally {
      store.close();
    }
    assert.ok(await readUntil("ui-sse-delta-0001"), "messages SSE event did not include the new message");
    const after = buffer.split("event: messages").length - 1;
    assert.ok(after > baseline, "a new messages event should be emitted");
    controller.abort();
    await reader.cancel().catch(() => {});
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui federated topology reports relay cursors, hub state, cloudbots and relay timeline stages", async () => {
  const home = tempDir();
  seedHome(home);
  const relayTs = Date.now() - 40000;
  fs.mkdirSync(path.join(home, "relays"), { recursive: true });
  fs.writeFileSync(path.join(home, "relays", "cloud-hub.json"), JSON.stringify({
    hub: "cloud-hub",
    machine: "edge-mcp",
    last_cursor: "c-1042",
    pending_acks: ["m-pending", "token=relay-secret-xyz"],
    updated_at: relayTs,
    secret: "relay-file-secret",
  }));
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({
    hosts: {
      "this-host": { status: "ok", cursor: "c-1042", queued_at_relay: 1 },
      "office-mac": { status: "offline", queued_at_relay: 2 },
      "edge-mcp": { status: "ok", cursor: "c-1042" },
    },
    csrf_token: "gateway-secret-csrf",
  }));
  fs.writeFileSync(path.join(home, "machines.json"), JSON.stringify({
    "office-mac": {
      name: "office-mac",
      ssh: "office-mac.local",
      relay: false,
      transport: "ssh",
      remoteCmd: "hail connect",
    },
    "edge-mcp": {
      name: "edge-mcp",
      ssh: null,
      via: null,
      relay: false,
      transport: "mcp",
      hub: "cloud-hub",
      mcp2cli: "mcp2cli --url https://hub.example/mcp?token=sk-mcp-secret-abcdefghijklmnopqrstuvwxyz",
      remoteCmd: "hail connect",
    },
  }));
  fs.writeFileSync(path.join(home, "webhooks.json"), JSON.stringify({
    "ops-bot": {
      alias: "ops-bot",
      endpoint_url: "https://bot.example/hail?token=sk-webhook-secret-abcdefghijklmnopqrstuvwxyz",
      room: "global",
      expects_reply: true,
      auth: { type: "hmac", secret_env: "HAIL_WEBHOOK_OPS_SECRET" },
      updated_at: 1000,
    },
    "deploy-bot": {
      alias: "deploy-bot",
      endpoint_url: "https://bot.example/deploy",
      room: "global",
      expects_reply: false,
      auth: { type: "none" },
      updated_at: 1000,
    },
  }));
  const store = openStore(home);
  try {
    insertMessage(store.db, {
      message_id: "ui-relay-acked-0001",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-live-session",
      to_name: "dashboard-peer",
      room: "global",
      text: "relayed and acked",
      delivery_status: "fetched_by_agent",
      created_at: 4000,
      queued_at_relay: 4100,
      relayed_at: 4200,
      accepted_at: 4300,
      fetched_at: 4400,
    });
    insertMessage(store.db, {
      message_id: "m-pending",
      from_session: "ui-live-session",
      from_name: "dashboard-peer",
      to_session: "ui-live-session",
      to_name: "dashboard-peer",
      room: "global",
      text: "relayed but not acked",
      delivery_status: "fetched_by_agent",
      created_at: 4500,
      queued_at_relay: 4600,
      relayed_at: 4700,
      accepted_at: 4800,
      fetched_at: 4900,
    });
  } finally {
    store.close();
  }

  await withServer(home, async ({ url }) => {
    const topology = await (await fetch(new URL("/api/v1/topology", url))).json();
    assert.equal(topology.hub.available, true);
    assert.equal(topology.hub.status, "ok");
    assert.equal(topology.hub.cursor, "c-1042");
    assert.equal(topology.hub.reason, null);
    assert.equal(typeof topology.hub.age_ms, "number");
    const edge = topology.hosts.find((h) => h.host_id === "edge-mcp");
    assert.equal(edge.transport_kind, "mcp");
    assert.equal(edge.hub, "cloud-hub");
    assert.equal(edge.status, "online");
    assert.equal(edge.relay.hub, "cloud-hub");
    assert.equal(edge.relay.last_cursor, "c-1042");
    assert.equal(edge.relay.pending_ack_count, 2);
    const office = topology.hosts.find((h) => h.host_id === "office-mac");
    assert.equal(office.status, "offline");
    assert.equal(office.reachable, false);
    const activeEdge = topology.edges.find((e) => e.kind === "relay" && e.from === "host:edge-mcp");
    assert.equal(activeEdge.status, "active");
    assert.equal(activeEdge.cursor, "c-1042");
    const offlineEdge = topology.edges.find((e) => e.kind === "relay" && e.from === "host:office-mac");
    assert.equal(offlineEdge.status, "offline");
    assert.equal(offlineEdge.label, "queued_at_relay ×2");
    const directOffline = topology.edges.find((e) => e.kind === "direct" && e.to === "host:office-mac");
    assert.equal(directOffline.status, "offline");
    const webhook = topology.cloudbots.find((bot) => bot.id === "cloudbot:webhook");
    assert.equal(webhook.available, true);
    assert.equal(webhook.configured_count, 2);
    assert.deepEqual(webhook.aliases, ["deploy-bot", "ops-bot"]);
    assert.equal(topology.sources.cloudbots, "ok");
    assert.equal(topology.sources.relays, "ok");
    const relay = (await (await fetch(new URL("/api/v1/relays", url))).json()).relays[0];
    assert.equal(relay.machine, "edge-mcp");
    assert.equal(relay.pending_ack_count, 2);
    assert.equal("pending_acks" in relay, false);

    const acked = await (await fetch(new URL("/api/v1/messages/ui-relay-acked-0001", url))).json();
    assert.equal(acked.receipt.room_ack_reached, true);
    assert.equal(acked.timeline.length, 8);
    assert.equal(acked.timeline[3].stage, "relayed_at");
    assert.equal(acked.timeline[3].at, 4200);
    assert.equal(acked.timeline[3].reached, true);
    assert.equal(acked.timeline[6].stage, "room_ack");
    assert.equal(acked.timeline[6].reached, true);
    const pending = await (await fetch(new URL("/api/v1/messages/m-pending", url))).json();
    assert.equal(pending.receipt.room_ack_reached, false);
    assert.equal(pending.timeline[6].reached, false);

    const listed = await (await fetch(new URL("/api/v1/messages?limit=50", url))).json();
    const listedAcked = listed.items.find((item) => item.message_id === "ui-relay-acked-0001");
    assert.equal(listedAcked.room_ack_reached, true);

    const output = JSON.stringify({ topology, relay, acked, pending, listed });
    for (const secret of [
      "m-pending-token",
      "token=relay-secret-xyz",
      "relay-file-secret",
      "sk-mcp-secret",
      "sk-webhook-secret",
      "gateway-secret-csrf",
      "HAIL_WEBHOOK_OPS_SECRET",
    ]) {
      assert.equal(output.includes(secret), false, `leaked ${secret}`);
    }
  });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui SSE emits ping and topology.sources reports machines truthfully", async () => {
  const home = tempDir();
  await withServer(home, async ({ url }) => {
    const controller = new AbortController();
    const response = await fetch(new URL("/api/v1/stream", url), { signal: controller.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: ping") && Date.now() < deadline) {
      const item = await reader.read();
      if (item.done) break;
      text += decoder.decode(item.value, { stream: true });
    }
    assert.ok(text.includes("event: ping"), "ping event should arrive within the short ping interval");
    controller.abort();
    await reader.cancel().catch(() => {});

    const topology = await (await fetch(new URL("/api/v1/topology", url))).json();
    assert.equal(topology.sources.machines, "empty");
  }, { pingIntervalMs: 120 });
  fs.rmSync(home, { recursive: true, force: true });
});

test("hail ui SSE does not resend topology every tick when relay state has an age_ms field", async () => {
  const home = tempDir();
  seedHome(home);
  fs.mkdirSync(path.join(home, "relays"), { recursive: true });
  fs.writeFileSync(path.join(home, "relays", "cloud-hub.json"), JSON.stringify({
    hub: "cloud-hub",
    machine: "edge-mcp",
    last_cursor: "c-2000",
    pending_acks: [],
    updated_at: Date.now() - 5000,
  }));
  await withServer(home, async ({ url }) => {
    const controller = new AbortController();
    const response = await fetch(new URL("/api/v1/stream", url), { signal: controller.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const item = await reader.read();
      if (item.done) break;
      text += decoder.decode(item.value, { stream: true });
    }
    const topologyEvents = text.split("event: topology").length - 1;
    assert.equal(topologyEvents, 1, "topology should only be pushed in the initial snapshot");
    assert.ok(text.includes("event: ping"));
    controller.abort();
    await reader.cancel().catch(() => {});
  }, { intervalMs: 500, pingIntervalMs: 300 });
  fs.rmSync(home, { recursive: true, force: true });
});
