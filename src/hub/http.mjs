/**
 * Shared HTTP/JSON-RPC helpers for the Route 3A cloud relay hub (`hail-hub`) and the
 * optional `cli2mcp` edge bridge. Pure Node.js 24 built-ins only (node:http / node:sqlite).
 */

export const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

export class RpcError extends Error {
  constructor(code, message, data = undefined) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function readJsonBody(req, { maxBytes = MAX_BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > maxBytes) {
        done = true;
        reject(httpError(413, "payload too large"));
        try {
          req.destroy();
        } catch {
          // ignore
        }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(httpError(400, `invalid JSON: ${err.message}`));
      }
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

export function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Minimal JSON-RPC 2.0 dispatcher over HTTP POST.
 * Returns a function `(payload) => Promise<{ statusCode, body } | null>` where `null`
 * means the response was already handled (streaming).
 */
export function createJsonRpcHandler({
  dispatch,
  onStream = null,
  notificationsStatus = 202,
} = {}) {
  return async function handleRpcPayload(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { statusCode: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } } };
    }
    const { id, method, params } = payload;
    const isNotification = id === undefined || id === null;
    if (!method || typeof method !== "string") {
      if (isNotification) return { statusCode: notificationsStatus, body: null };
      return { statusCode: 200, body: { jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request: missing method" } } };
    }
    if (onStream && params && method === "io.modelcontextprotocol/events/stream") {
      return onStream(params);
    }
    try {
      const result = await dispatch(method, params && typeof params === "object" ? params : {});
      if (isNotification) return { statusCode: notificationsStatus, body: null };
      return { statusCode: 200, body: { jsonrpc: "2.0", id, result } };
    } catch (err) {
      if (isNotification) return { statusCode: notificationsStatus, body: null };
      const code = err instanceof RpcError ? err.code : -32000;
      const error = { code, message: err?.message || String(err) };
      if (err instanceof RpcError && err.data !== undefined) error.data = err.data;
      return { statusCode: 200, body: { jsonrpc: "2.0", id, error } };
    }
  };
}
