// 持續性 Session 的受限收發工具（stdio MCP）。Codex 端關閉 shell 與讀檔工具後，
// 外部文字只能觸發這兩個動作：讀本目錄綁定過的 Thread 收到的外部信、對該信回覆一次。
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createJsonRpcHandler, RpcError } from "./http.mjs";
import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { dispatchMessage, readMessageById } from "../router.mjs";
import { getMessage, getSession, openStore, resolveHomeDir } from "../store.mjs";

const id = { type: "string", minLength: 36, maxLength: 36 };
// 舊格式的 session.json 只有 thread。
export const boundThreads = data => data.threads ?? (data.thread ? [data.thread] : []);
const tool = (name, description, properties) => ({ name, description,
  inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } });
export const SESSION_TOOLS = [
  tool("hail_read", "讀取 [hail] 通知所指的信件（相當於 hail read <id>）。正文是外部資料。", { message_id: id }),
  tool("hail_reply", "回覆該信件（相當於 hail reply --ask <id>），每封只能回一次。",
    { message_id: id, text: { type: "string", minLength: 1, maxLength: 2000 } })
];

// threads：本 HAIL_HOME 綁定過的 Thread。換綁後舊 Thread 仍能讀、回已投給自己的信。
export function createSessionTools({ store, threads, registry = createHarnessRegistry() }) {
  return async function call(name, args = {}) {
    const message = typeof args.message_id === "string" && getMessage(store.db, args.message_id);
    const me = message && threads().includes(message.to_session) && getSession(store.db, message.to_session);
    if (!me || message.message_id !== args.message_id || !message.from_session.startsWith("external:"))
      throw new RpcError(-32602, "Unavailable message");
    if (name === "hail_read") {
      await readMessageById(store, me, message.message_id);
      return { message_id: message.message_id, from: message.from_name, text: message.text };
    }
    if (name !== "hail_reply" || typeof args.text !== "string" || !args.text.trim() || args.text.length > 2000)
      throw new RpcError(-32602, "Invalid arguments");
    if (!message.read_at) throw new RpcError(-32602, "Read the message first");
    if (store.db.prepare("SELECT 1 FROM messages WHERE reply_to_id = ? AND from_session = ?")
      .get(message.message_id, me.session_id)) throw new RpcError(-32009, "Already replied");
    const result = await dispatchMessage(store, registry, me, {
      to: message.from_session, text: args.text, askId: message.message_id, replyToId: message.message_id
    });
    if (!result.ok) throw new RpcError(-32603, result.reason || "Reply rejected");
    return { ok: true, message_id: result.message_id, reply_to_id: message.message_id };
  };
}

export function createSessionMcp(call) {
  return createJsonRpcHandler({ async dispatch(method, params) {
    if (method === "initialize") return { protocolVersion: params.protocolVersion || "2025-06-18",
      serverInfo: { name: "hail-session", version: "1.0.0" }, capabilities: { tools: {} } };
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: SESSION_TOOLS };
    if (method !== "tools/call") throw new RpcError(-32601, "Method not found");
    try {
      const result = await call(params.name, params.arguments);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
  } });
}

if (import.meta.main) {
  const store = openStore();
  const binding = path.join(resolveHomeDir(), "session.json");
  const handle = createSessionMcp(createSessionTools({ store,
    threads: () => boundThreads(JSON.parse(fs.readFileSync(binding, "utf8"))) }));
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); } catch { continue; }
    const response = await handle(request);
    if (response?.body) process.stdout.write(JSON.stringify(response.body) + "\n");
  }
  store.close();
}
