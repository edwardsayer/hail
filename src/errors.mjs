export class HailError extends Error {
  constructor(message, { code = "unknown_error", retryable = false, details } = {}) {
    super(message);
    this.name = "HailError";
    this.code = code;
    this.retryable = Boolean(retryable);
    if (details !== undefined) this.details = details;
  }
}

export function isSqliteBusyError(error) {
  if (!error) return false;
  if (error.errcode === 5 || error.errcode === 6) return true;
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(String(error.message || error.errstr || ""));
}

export function formatJsonError(error) {
  if (error instanceof HailError) {
    const out = {
      ok: false,
      code: error.code,
      retryable: Boolean(error.retryable),
      error: error.message,
    };
    if (error.details !== undefined) out.details = error.details;
    return out;
  }
  const message = String(error?.message || error || "Unknown error");
  if (isSqliteBusyError(error)) {
    return { ok: false, code: "sqlite_busy", retryable: true, error: message };
  }
  if (/broadcast_ping_pong_blocked/i.test(message)) {
    return { ok: false, code: "broadcast_ping_pong_blocked", retryable: false, error: message };
  }
  if (/target.*not found|unknown target/i.test(message)) {
    return { ok: false, code: "target_not_found", retryable: false, error: message };
  }
  if (
    error?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ||
    error?.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" ||
    error?.code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL"
  ) {
    return { ok: false, code: "invalid_args", retryable: false, error: message };
  }
  return { ok: false, code: "unknown_error", retryable: false, error: message };
}
