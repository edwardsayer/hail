import fs from "node:fs";
import path from "node:path";

export const DEFAULT_TRANSCRIPT_MAX_BYTES = 32768;
export const DEFAULT_SUMMARY_MAX_CHARS = 500;

export function truncateSummary(text, maxChars = DEFAULT_SUMMARY_MAX_CHARS) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function readTailJsonl(filePath, { maxBytes = DEFAULT_TRANSCRIPT_MAX_BYTES } = {}) {
  if (!filePath) {
    return { ok: false, records: [], truncated: false, size: 0, bytesRead: 0, reason: "missing transcript path" };
  }
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    const size = Number(stat.size) || 0;
    if (size === 0) {
      return { ok: true, records: [], truncated: false, size: 0, bytesRead: 0 };
    }
    const windowBytes = Math.max(1, Number(maxBytes) || DEFAULT_TRANSCRIPT_MAX_BYTES);
    const startOffset = Math.max(0, size - windowBytes);
    const bytesToRead = size - startOffset;
    const buf = Buffer.allocUnsafe(bytesToRead);
    let totalRead = 0;
    while (totalRead < bytesToRead) {
      const n = fs.readSync(fd, buf, totalRead, bytesToRead - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    let chunk = buf.subarray(0, totalRead).toString("utf8");
    if (startOffset > 0) {
      const firstNewline = chunk.indexOf("\n");
      chunk = firstNewline >= 0 ? chunk.slice(firstNewline + 1) : "";
    }
    const records = [];
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") records.push(parsed);
      } catch {
        // Tolerantly skip malformed or partial JSONL lines.
      }
    }
    return { ok: true, records, truncated: startOffset > 0, size, bytesRead: totalRead };
  } catch (err) {
    return { ok: false, records: [], truncated: false, size: 0, bytesRead: 0, reason: err?.message || "unable to read transcript" };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function extractBlocksSummary(content) {
  if (typeof content === "string") {
    return { text: content, tools: [], type: "message" };
  }
  if (!Array.isArray(content)) {
    return { text: content != null ? JSON.stringify(content) : "", tools: [], type: "message" };
  }
  const texts = [];
  const tools = [];
  let hasToolResult = false;
  let hasToolUse = false;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      if (texts.length === 0) texts.push(`[thinking] ${block.thinking}`);
    } else if (block.type === "toolCall" || block.type === "tool_use") {
      hasToolUse = true;
      const name = String(block.name || block.toolName || "tool");
      tools.push(name);
      const argHint = block.arguments ?? block.input;
      if (argHint != null) {
        const rawArg = typeof argHint === "string" ? argHint : JSON.stringify(argHint);
        texts.push(`${name}(${rawArg})`);
      } else {
        texts.push(name);
      }
    } else if (block.type === "toolResult" || block.type === "tool_result") {
      hasToolResult = true;
      const inner = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
      if (inner) texts.push(inner);
    }
  }
  const type = hasToolUse ? "tool_call" : hasToolResult ? "tool_result" : "message";
  return { text: texts.join(" "), tools, type };
}

export function normalizeAgyRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const at = rec.created_at || rec.timestamp || null;
  if (rec.type === "USER_INPUT") {
    const summary = truncateSummary(rec.content);
    return summary ? { role: "user", type: "message", summary, tool: "", status: String(rec.status || ""), at } : null;
  }
  if (rec.type === "PLANNER_RESPONSE") {
    const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
    const toolNames = calls.map((c) => c?.name).filter(Boolean);
    const tool = toolNames.join(", ");
    const callText = calls.map((c) => `${c?.name || "tool"}(${typeof c?.args === "string" ? c.args : JSON.stringify(c?.args ?? {})})`).join("; ");
    const rawSummary = rec.content || (tool ? `${callText}${rec.thinking ? ` — ${rec.thinking}` : ""}` : rec.thinking || "");
    const summary = truncateSummary(rawSummary);
    return summary || tool
      ? { role: "assistant", type: tool ? "tool_call" : "message", summary, tool, status: String(rec.status || ""), at }
      : null;
  }
  if (rec.type === "GENERIC") {
    const summary = truncateSummary(rec.content);
    const status = rec.exit_code != null ? `exit=${rec.exit_code}` : String(rec.status || "");
    return summary ? { role: "tool", type: "tool_result", summary, tool: "", status, at } : null;
  }
  const fallbackText = rec.content || rec.text || rec.message;
  const summary = truncateSummary(typeof fallbackText === "string" ? fallbackText : JSON.stringify(fallbackText ?? ""));
  if (!summary) return null;
  return {
    role: String(rec.role || rec.source || "assistant").toLowerCase(),
    type: String(rec.type || "event"),
    summary,
    tool: "",
    status: String(rec.status || ""),
    at,
  };
}

export function normalizePiRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const at = rec.timestamp || rec.created_at || null;
  const msg = rec.type === "message" && rec.message && typeof rec.message === "object" ? rec.message : rec;
  if (!msg.role && !msg.content) return null;
  const role = String(msg.role || "assistant");
  const { text, tools, type } = extractBlocksSummary(msg.content);
  const tool = String(msg.toolName || tools.join(", ") || "");
  const effectiveType = role === "toolResult" ? "tool_result" : type;
  const summary = truncateSummary(text);
  if (!summary && !tool) return null;
  return {
    role: role === "toolResult" ? "tool" : role,
    type: effectiveType,
    summary,
    tool,
    status: msg.isError ? "error" : "",
    at,
  };
}

export function normalizeClaudeRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const at = rec.timestamp || rec.created_at || null;
  const msg = rec.message && typeof rec.message === "object" ? rec.message : rec;
  if (!["user", "assistant", "system", "tool"].includes(rec.type || msg.role)) {
    if (!msg.role || !msg.content) return null;
  }
  const role = String(msg.role || rec.type || "assistant");
  const { text, tools, type } = extractBlocksSummary(msg.content ?? rec.content);
  const summary = truncateSummary(text);
  const tool = tools.join(", ");
  if (!summary && !tool) return null;
  return { role, type, summary, tool, status: "", at };
}

export function normalizeCodexRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const at = rec.timestamp || rec.created_at || null;
  if (rec.type === "response_item" && rec.payload && typeof rec.payload === "object") {
    const p = rec.payload;
    if (p.type === "message") {
      const { text, tools, type } = extractBlocksSummary(p.content);
      const summary = truncateSummary(text);
      return summary || tools.length ? { role: String(p.role || "assistant"), type, summary, tool: tools.join(", "), status: "", at } : null;
    }
    if (p.type === "function_call" || p.type === "custom_tool_call") {
      const tool = String(p.name || "tool");
      const argStr = typeof p.arguments === "string" ? p.arguments : typeof p.input === "string" ? p.input : JSON.stringify(p.arguments ?? p.input ?? {});
      const summary = truncateSummary(`${tool}(${argStr})`);
      return { role: "assistant", type: "tool_call", summary, tool, status: "", at };
    }
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      const summary = truncateSummary(typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? ""));
      return summary ? { role: "tool", type: "tool_result", summary, tool: "", status: "", at } : null;
    }
  }
  if (rec.type === "event_msg" && rec.payload && typeof rec.payload === "object") {
    const p = rec.payload;
    if (p.type === "user_message" || p.type === "agent_message") {
      const summary = truncateSummary(p.message);
      return summary ? { role: p.type === "user_message" ? "user" : "assistant", type: "message", summary, tool: "", status: "", at } : null;
    }
  }
  if (rec.role && rec.content !== undefined) {
    const { text, tools, type } = extractBlocksSummary(rec.content);
    const summary = truncateSummary(text);
    return summary || tools.length ? { role: String(rec.role), type, summary, tool: tools.join(", "), status: "", at } : null;
  }
  return null;
}

const NORMALIZERS = {
  antigravity: normalizeAgyRecord,
  agy: normalizeAgyRecord,
  pi: normalizePiRecord,
  "claude-code": normalizeClaudeRecord,
  claude: normalizeClaudeRecord,
  codex: normalizeCodexRecord,
};

export function readHarnessTranscript(harnessId, filePath, { limit = 8, maxBytes = DEFAULT_TRANSCRIPT_MAX_BYTES } = {}) {
  const tail = readTailJsonl(filePath, { maxBytes });
  if (!tail.ok) {
    return {
      ok: false,
      source: "unavailable",
      path: filePath || "",
      entries: [],
      truncated: false,
      reason: tail.reason || "transcript unreadable",
    };
  }
  const normalize = NORMALIZERS[harnessId] || normalizePiRecord;
  const allEntries = [];
  for (const rec of tail.records) {
    const entry = normalize(rec);
    if (entry) allEntries.push(entry);
  }
  const maxEntries = Math.max(1, Number(limit) || 8);
  const entries = allEntries.slice(-maxEntries);
  return {
    ok: true,
    source: "transcript",
    path: filePath,
    entries,
    truncated: Boolean(tail.truncated || allEntries.length > maxEntries),
    size: tail.size,
    bytes_read: tail.bytesRead,
  };
}

export function findCodexSessionTranscript(sessionId, { codexHome } = {}) {
  if (!sessionId || !codexHome) return "";
  const sessionsRoot = path.join(codexHome, "sessions");
  if (!fs.existsSync(sessionsRoot)) return "";

  const matches = [];
  const stack = [{ dir: sessionsRoot, depth: 0 }];
  let visited = 0;
  const maxDepth = 4;
  const maxEntries = 2000;

  while (stack.length > 0 && visited < maxEntries) {
    const { dir, depth } = stack.pop();
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      visited++;
      if (visited > maxEntries) break;
      const fullPath = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: fullPath, depth: depth + 1 });
      } else if (d.isFile() && d.name.endsWith(".jsonl") && d.name.includes(sessionId)) {
        try {
          const stat = fs.statSync(fullPath);
          matches.push({ path: fullPath, mtimeMs: stat.mtimeMs });
        } catch {
          matches.push({ path: fullPath, mtimeMs: 0 });
        }
      }
    }
  }
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.path || "";
}
