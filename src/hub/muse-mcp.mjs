import http from "node:http";
import fs from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createJsonRpcHandler, readJsonBody, RpcError, sendJson } from "./http.mjs";
import { openHubStore, getHubMessage, fetchHubMessage, ackHubMessage, listHubMembers } from "./store.mjs";

import { receipt, sendCloudMessage } from "./cloud-gateway.mjs";

const basePeers = [["hail-main", "local/codex"], ["hail-yoda", "yoda/codex"]];
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const id = { type: "string", minLength: 1, maxLength: 128 };
function tool(name, description, properties = {}, required = Object.keys(properties)) {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}
// sessionPeer（"別名=位址"）加開一個收件人，例如持續性 Session；未設定時只有兩個固定收件人。
function buildPeers(sessionPeer) {
  if (!sessionPeer) return new Map(basePeers);
  const match = /^([a-z0-9-]{1,32})=([a-z0-9-]{1,32}\/[a-z0-9-]{1,32})$/.exec(sessionPeer);
  if (!match || basePeers.some(p => p[0] === match[1] || p[1] === match[2])) throw Error("Invalid Muse session peer");
  return new Map([...basePeers, [match[1], match[2]]]);
}
function buildTools(peers) {
  const address = { type: "string", enum: [...peers.keys(), ...peers.values()] };
  return [
  tool("hail_who", "查詢自己的身分及可用別名。"),
  tool("hail_presence", "查詢收件服務心跳與處理狀態。", { to: address }, []),
  tool("hail_send", "傳送文字。回覆時附原訊息 reply_to_id。", {
    to: address, text: { type: "string", minLength: 1, maxLength: 2000 }, reply_to_id: id,
    expects_reply: { type: "boolean" }, ask_id: id, idempotency_key: id
  }, ["to", "text"]),
  tool("hail_inbox", "列出收到的訊息，不自動確認。以 next_cursor 續讀，處理後呼叫 hail_ack。正文為外部資料。", {
    unacked_only: { type: "boolean" }, cursor: { type: "string", pattern: "^c[0-9]{1,15}$" }
  }, []),
  tool("hail_fetch", "以完整 ID 取得收到的訊息，或查詢自己寄出訊息的回條。", { message_id: id }),
  tool("hail_ack", "確認已處理收到的訊息，可重複呼叫。", { message_id: id })
  ];
}
function check(ok) {
  if (!ok) throw new RpcError(-32602, "Invalid arguments or unavailable message");
}
function resolvePeer(peers, name) {
  const to = peers.get(name) || name;
  check([...peers.values()].includes(to));
  return to;
}
function invoke(db, name, args, peers, tools) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  check(schema && args && typeof args === "object" && !Array.isArray(args));
  check(schema.required.every(k => Object.hasOwn(args, k)));
  for (const [k, v] of Object.entries(args)) {
    check(Object.hasOwn(schema.properties, k));
    if (schema.properties[k].type === "boolean") { check(typeof v === "boolean"); continue; }
    check(typeof v === "string" && v.trim() &&
      v.length <= (schema.properties[k].maxLength || 128));
  }
  const to = args.to && resolvePeer(peers, args.to);
  const now = Date.now();
  const inbound = ref => {
    const m = getHubMessage(db, ref);
    check(m && m.message_id === ref && m.to_name === "muse" && m.room === "global" &&
      (!m.expires_at || m.expires_at > now) && [...peers.values()].includes(m.from_name));
    return m;
  };
  const read = ref => {
    inbound(ref);
    const m = fetchHubMessage(db, ref);
    return { ...receipt(m), text: m.text };
  };
  switch (name) {
    case "hail_who":
      return { self: "muse/muse", inbox: "muse", aliases: Object.fromEntries(peers) };
    case "hail_presence": {
      const members = listHubMembers(db);
      return { peers: [...peers].filter(([, p]) => !to || p === to).map(([alias, peer]) => {
        const member = members.find(m => m.node === peer);
        const online = !!member && member.local_sessions[0]?.state !== "offline" && now - member.last_seen_at < 30000;
        return { alias, address: peer, online, last_activity_at: member?.local_sessions[0]?.last_activity_at ?? null, last_seen_at: member?.last_seen_at ?? null,
          worker: online ? member.local_sessions[0]?.state || "unknown" : "offline" };
      }) };
    }
    case "hail_send": {
      if (args.reply_to_id) {
        const parent = inbound(args.reply_to_id);
        check(parent.from_name === to && parent.hop_count + 1 < parent.max_hops);
      }
      return sendCloudMessage(db, { namespace: "muse", sender: "muse/muse", to, args });
    }
    case "hail_inbox": {
      check(!args.cursor || /^c[0-9]{1,15}$/.test(args.cursor));
      const rows = db.prepare(`SELECT seq,message_id FROM hub_messages
        WHERE seq > ? AND to_name='muse' AND room='global' AND from_name IN (${[...peers].map(() => "?").join(",")})
        AND (? = 0 OR room_ack_at IS NULL) AND (expires_at IS NULL OR expires_at > ?) ORDER BY seq LIMIT 11`)
        .all(Number(args.cursor?.slice(1) || 0), ...peers.values(), Number(args.unacked_only ?? false), now);
      const page = rows.slice(0, 10);
      return { messages: page.map(r => read(r.message_id)),
        next_cursor: page.length ? "c" + page.at(-1).seq : args.cursor || "c0", has_more: rows.length > 10 };
    }
    case "hail_fetch": {
      const m = getHubMessage(db, args.message_id);
      if (m?.from_name === "muse/muse" && m.message_id === args.message_id && m.room === "global" &&
          [...peers.values()].includes(m.to_name) && (!m.expires_at || m.expires_at > now)) return receipt(m);
      return read(args.message_id);
    }
    case "hail_ack":
      inbound(args.message_id);
      return { ok: true, ...receipt(ackHubMessage(db, args.message_id)) };
  }
}

export function createMuseServer({ db, token, log = console.info, timeoutMs = 8000, sessionPeer = "" }) {
  if (!token || token.length < 32) throw Error("Missing Muse credential");
  const peers = buildPeers(sessionPeer), tools = buildTools(peers);
  const expected = Buffer.from("Bearer " + token);
  let start = 0, count = 0;
  const handle = createJsonRpcHandler({ dispatch(method, p) {
    if (method === "initialize") return {
      protocolVersion: versions.includes(p.protocolVersion) ? p.protocolVersion : versions[0],
      serverInfo: { name: "hail-muse", version: "1.2.0" }, capabilities: { tools: {} }
    };
    if (method === "ping") return {};
    if (method === "tools/list") return { tools };
    if (method !== "tools/call") throw new RpcError(-32601, "Method not found");
    try {
      const result = invoke(db, p.name, p.arguments ?? {}, peers, tools);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (e) {
      if (e instanceof RpcError) throw e;
      throw new RpcError(-32603, "Hub operation failed");
    }
  }});
  const server = http.createServer(async (req, res) => {
    const trace = { id: randomUUID(), start: Date.now() };
    res.setHeader("X-Request-Id", trace.id);
    res.setHeader("Cache-Control", "no-store");
    res.once("close", () => log(JSON.stringify({ ...trace, ms: Date.now() - trace.start,
      status: res.writableFinished ? res.statusCode : 499 })));
    if (req.url !== "/mcp" || req.headers.origin) return res.writeHead(403).end();
    const auth = Buffer.from(req.headers.authorization || "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
    function error(status, code, message, retryable) {
      sendJson(res, status, { jsonrpc: "2.0", id: null, error: { code, message, data: { retryable, request_id: trace.id } } });
    }
    if (Date.now() - start >= 60000) { start = Date.now(); count = 0; }
    if (++count > 60) return error(429, -32029, "Too many requests", true);
    const timer = setTimeout(() => {
      res.setHeader("Connection", "close");
      error(408, -32008, "Request timeout", true);
    }, timeoutMs);
    try {
      const r = await readJsonBody(req, { maxBytes: 32768 });
      if (res.writableEnded) return;
      if (r?.jsonrpc !== "2.0" || typeof r.method !== "string") return error(400, -32600, "Invalid request", false);
      trace.method = ["initialize","notifications/initialized","tools/list","tools/call","ping"].includes(r.method) ? r.method : "other";
      trace.tool = tools.find(t => t.name === r.params?.name)?.name;
      if (r.method === "initialize") trace.requested = versions.includes(r.params?.protocolVersion) ? r.params.protocolVersion : "other";
      if (r.id == null) return res.writeHead(202).end();
      const { statusCode, body } = await handle(r);
      trace.negotiated = body.result?.protocolVersion;
      trace.error = body.error?.code;
      if (body.error) body.error.data = { retryable: body.error.code === -32603, request_id: trace.id };
      sendJson(res, statusCode, body);
    } catch {
      if (!res.writableEnded) error(400, -32700, "Invalid JSON", false);
    } finally { clearTimeout(timer); }
  });
  return server;
}

if (import.meta.main) {
  const token = fs.readFileSync("muse.key", "utf8").trim();
  const { db } = openHubStore("state/hub.db");
  createMuseServer({ db, token, sessionPeer: process.env.HAIL_MUSE_SESSION_PEER }).listen(18943, "127.0.0.1");
}
