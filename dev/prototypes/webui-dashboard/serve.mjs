#!/usr/bin/env node
// dev/prototypes/webui-dashboard/serve.mjs
// 零依賴 prototype 靜態伺服器（node:http；僅 loopback、無寫入、無目錄列表）。
//
// 用法：
//   node dev/prototypes/webui-dashboard/serve.mjs            # 預設 http://127.0.0.1:4245/
//   node dev/prototypes/webui-dashboard/serve.mjs --port 0   # 臨時埠，印出實際 URL

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8",
};

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

const port = Number(flag("--port", "4245"));
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error("serve.mjs: invalid --port (expected 0-65535)");
  process.exit(2);
}

// import map 是 inline script：以 sha256 hash 允許（內容變更時同步更新）。
const IMPORTMAP_HASH = "sha256-KkFxBe3DdOX4aG5FwTUxBZk4IuAy9jy/Wcp3+qYUAzI=";
const CSP =
  `default-src 'self'; script-src 'self' '${IMPORTMAP_HASH}'; style-src 'self' 'unsafe-inline'; ` +
  "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function isLoopbackHost(hostHeader) {
  const host = String(hostHeader || "").toLowerCase();
  return host === "127.0.0.1" || host.startsWith("127.0.0.1:") || host === "localhost" || host.startsWith("localhost:") || host === "[::1]" || host.startsWith("[::1]:");
}

const server = http.createServer((req, res) => {
  try {
    if (!isLoopbackHost(req.headers.host)) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Misdirected Request");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const filePath = path.resolve(ROOT, rel);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": CSP,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
  }
});

server.on("error", (err) => {
  console.error(`serve.mjs: ${err.message}`);
  if (err.code === "EADDRINUSE") console.error("提示：改用 --port 0 取得臨時埠。");
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  console.log(`hail ui prototype: http://127.0.0.1:${addr.port}/`);
  console.log("只綁 loopback；Ctrl+C 結束。");
});
