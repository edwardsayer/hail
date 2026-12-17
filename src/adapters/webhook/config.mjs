import fs from "node:fs";
import path from "node:path";
import { HailError } from "../../errors.mjs";
import { resolveHomeDir } from "../../store.mjs";

/**
 * Webhook Bot 節點設定（`~/.hail/webhooks.json`）。
 *
 * 檔案形狀（與 `machines.json` 相同：以別名為 key 的 map）：
 *   {
 *     "<alias>": {
 *       "alias": "<alias>",
 *       "endpoint_url": "https://bot.example/hail",
 *       "callback_url": "http://127.0.0.1:8787/hail/webhook/callback",   // 選配
 *       "room": "global",
 *       "timeout_ms": 10000,
 *       "auth": { "type": "hmac", "secret_env": "HAIL_WEBHOOK_X_SECRET" }
 *             | { "type": "header", "header_name": "Authorization", "prefix": "Bearer ", "token_env": "..." }
 *             | { "type": "none" },
 *       "created_at": 1700000000000,
 *       "updated_at": 1700000000000
 *     }
 *   }
 *
 * 憑證只存「環境變數名稱」，repo 與設定檔皆不落明文 secret/token；
 * 真正密鑰於送出／驗簽當下由 `resolveWebhookAuth()` 從 env 解析。
 */

export const DEFAULT_WEBHOOK_TIMEOUT_MS = 10000;
export const WEBHOOK_CALLBACK_PATH = "/hail/webhook/callback";

const ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function invalidArgs(message) {
  return new HailError(message, { code: "invalid_args", retryable: false });
}

export function getWebhooksPath(explicitHome) {
  return path.join(resolveHomeDir(explicitHome), "webhooks.json");
}

export function readWebhooks(explicitHome) {
  const filePath = getWebhooksPath(explicitHome);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeWebhooks(webhooks, explicitHome) {
  const homeDir = resolveHomeDir(explicitHome);
  fs.mkdirSync(homeDir, { recursive: true });
  const filePath = getWebhooksPath(explicitHome);
  fs.writeFileSync(filePath, JSON.stringify(webhooks, null, 2), "utf8");
  return filePath;
}

export function getWebhook(alias, explicitHome) {
  if (!alias) return null;
  const webhooks = readWebhooks(explicitHome);
  return webhooks[alias] || null;
}

export function listWebhooks(explicitHome) {
  return Object.values(readWebhooks(explicitHome));
}

function validateUrl(field, value, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw invalidArgs(`${field} is required.`);
    return null;
  }
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw invalidArgs(`${field} must be a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalidArgs(`${field} must use http:// or https://.`);
  }
  return parsed.toString();
}

function validateEnvName(field, value) {
  if (!value) throw invalidArgs(`${field} is required.`);
  const name = String(value).trim();
  if (!ENV_NAME_PATTERN.test(name)) {
    throw invalidArgs(`${field} must be a valid environment variable name (letters, digits, underscore).`);
  }
  return name;
}

export function buildWebhookAuth({
  hmacSecretEnv = "",
  tokenEnv = "",
  headerName = "",
  headerPrefix = "",
  noAuth = false,
} = {}) {
  if (hmacSecretEnv) {
    return { type: "hmac", secret_env: validateEnvName("--hmac-secret-env", hmacSecretEnv) };
  }
  if (tokenEnv) {
    return {
      type: "header",
      header_name: String(headerName || "Authorization").trim() || "Authorization",
      prefix: headerPrefix === undefined ? "Bearer " : String(headerPrefix),
      token_env: validateEnvName("--token-env", tokenEnv),
    };
  }
  if (noAuth) return { type: "none" };
  throw invalidArgs(
    "Specify --hmac-secret-env <ENV> (HMAC-SHA256 signing), --token-env <ENV> [--header-name N --header-prefix P], or --no-auth."
  );
}

export function addWebhook({
  alias,
  endpointUrl,
  callbackUrl = "",
  room = "global",
  timeoutMs,
  expectsReply = true,
  auth,
  explicitHome,
} = {}) {
  const name = String(alias || "").trim();
  if (!name) throw invalidArgs("Webhook alias is required.");
  if (!ALIAS_PATTERN.test(name)) {
    throw invalidArgs(
      "Webhook alias must start with a letter/digit and contain only letters, digits, dot, underscore, or hyphen."
    );
  }
  if (!auth || !["hmac", "header", "none"].includes(auth.type)) {
    throw invalidArgs(
      "Webhook auth is required: build it with buildWebhookAuth() (--hmac-secret-env, --token-env, or --no-auth)."
    );
  }
  const node = {
    alias: name,
    endpoint_url: validateUrl("--url", endpointUrl, { required: true }),
    callback_url: validateUrl("--callback-url", callbackUrl, { required: false }) || "",
    room: String(room || "global") || "global",
    timeout_ms: Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.floor(Number(timeoutMs))
      : DEFAULT_WEBHOOK_TIMEOUT_MS,
    expects_reply: expectsReply !== false,
    auth,
    created_at: Date.now(),
    updated_at: Date.now(),
  };
  const webhooks = readWebhooks(explicitHome);
  const existing = webhooks[name];
  if (existing?.created_at) node.created_at = existing.created_at;
  webhooks[name] = node;
  writeWebhooks(webhooks, explicitHome);
  return node;
}

export function removeWebhook(alias, explicitHome) {
  const name = String(alias || "").trim();
  if (!name) throw invalidArgs("Webhook alias is required.");
  const webhooks = readWebhooks(explicitHome);
  if (!webhooks[name]) return false;
  delete webhooks[name];
  writeWebhooks(webhooks, explicitHome);
  return true;
}

/**
 * 從 env 解析憑證（呼叫端不得把回傳值輸出到 log 或 CLI）。
 * 回傳 `{ ok: false, missing_env, reason }` 表示設定缺密鑰，呼叫端需以安全訊息回報。
 */
export function resolveWebhookAuth(node, env = process.env) {
  const auth = node?.auth || { type: "none" };
  if (auth.type === "none") return { ok: true, type: "none" };
  if (auth.type === "hmac") {
    const name = auth.secret_env || "";
    const secret = name ? String(env?.[name] ?? "") : "";
    if (!secret) {
      return {
        ok: false,
        type: "hmac",
        missing_env: name || "HAIL_WEBHOOK_SECRET",
        reason: `webhook hmac secret env ${name || "(unset)"} is not set`,
      };
    }
    return { ok: true, type: "hmac", secret };
  }
  if (auth.type === "header") {
    const name = auth.token_env || "";
    const token = name ? String(env?.[name] ?? "") : "";
    if (!token) {
      return {
        ok: false,
        type: "header",
        missing_env: name || "(unset)",
        reason: `webhook token env ${name || "(unset)"} is not set`,
      };
    }
    return {
      ok: true,
      type: "header",
      headerName: auth.header_name || "Authorization",
      headerValue: `${auth.prefix ?? "Bearer "}${token}`,
      secrets: [token],
    };
  }
  return { ok: false, type: auth.type || "unknown", reason: `unsupported webhook auth type: ${auth.type}` };
}

/**
 * 對外（CLI／doctor）可見的節點視圖：只顯示 env 變數名稱，永不輸出密鑰值。
 */
export function publicWebhookView(node) {
  if (!node) return null;
  const auth = node.auth || { type: "none" };
  const authView = { type: auth.type || "none" };
  if (auth.secret_env) authView.secret_env = auth.secret_env;
  if (auth.token_env) {
    authView.token_env = auth.token_env;
    authView.header_name = auth.header_name || "Authorization";
  }
  return {
    alias: node.alias,
    endpoint_url: node.endpoint_url,
    callback_url: node.callback_url || "",
    room: node.room || "global",
    timeout_ms: node.timeout_ms ?? DEFAULT_WEBHOOK_TIMEOUT_MS,
    expects_reply: node.expects_reply !== false,
    auth: authView,
    updated_at: node.updated_at ?? null,
  };
}
