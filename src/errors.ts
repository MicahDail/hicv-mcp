/**
 * Typed errors. Every error the server surfaces names the step that failed and a stable `cause` code,
 * and messages are redacted so credentials, tokens and cookies never appear.
 */

export type ErrorCause =
  | "credential_missing"
  | "credential_rejected"
  | "mfa_required"
  | "login_backoff"
  | "bot_blocked"
  | "rate_limited"
  | "timeout"
  | "network_error"
  | "session_expired"
  | "request_blocked"
  | "invalid_argument"
  | "not_found"
  | "http_error"
  | "parse_error"
  | "unknown";

export class HicvError extends Error {
  constructor(
    message: string,
    public readonly cause: ErrorCause,
    public readonly step: string,
    public readonly fix?: string,
  ) {
    super(redact(message));
    this.name = new.target.name;
  }
  toJSON() {
    return { error: this.name, cause: this.cause, step: this.step, message: this.message, ...(this.fix ? { fix: this.fix } : {}) };
  }
}

export class BotBlockedError extends HicvError {
  constructor(message: string, step = "request") {
    super(message, "bot_blocked", step, "The site's bot protection refused this request. hicv-mcp does not try to bypass bot protection; retry later or report it.");
  }
}
export class RateLimitedError extends HicvError {
  constructor(message: string, step = "request") {
    super(message, "rate_limited", step, "The service asked to slow down (HTTP 429). Retry later; do not retry in a loop.");
  }
}
export class TimeoutError extends HicvError {
  constructor(message: string, step = "request") {
    super(message, "timeout", step, "The request timed out. Check the network and retry.");
  }
}
export class NetworkError extends HicvError {
  constructor(message: string, step = "request") {
    super(message, "network_error", step, "Could not reach the HICV owner portal or Okta. Check the network connection.");
  }
}
export class HttpError extends HicvError {
  constructor(message: string, public readonly status: number, step = "request") {
    super(message, "http_error", step, "The portal's private API may have changed (unofficial API).");
  }
}
export class ParseError extends HicvError {
  constructor(message: string, step = "parse response") {
    super(message, "parse_error", step, "The portal's response format may have changed (unofficial private API).");
  }
}
export class ArgumentError extends HicvError {
  constructor(message: string, step = "arguments") {
    super(message, "invalid_argument", step);
  }
}

const secrets = new Set<string>();
export function registerSecret(value: string | undefined | null) {
  if (value && value.length >= 3) secrets.add(value);
}

export function redact(input: string): string {
  let s = String(input ?? "");
  for (const v of secrets) if (v) s = s.split(v).join("[redacted]");
  s = s.replace(/(password"?\s*[:=]\s*"?)([^"'&\s,}]+)/gi, "$1[redacted]");
  s = s.replace(/(sessionToken"?\s*[:=]\s*"?)([^"'&\s,}]+)/gi, "$1[redacted]");
  s = s.replace(/(access_token"?\s*[:=]\s*"?)([^"'&\s,}]+)/gi, "$1[redacted]");
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/g, "$1[redacted]");
  s = s.replace(/(okta-user=)[^;\s"']+/gi, "$1[redacted]");
  s = s.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted-jwt]");
  return s;
}

export function describeError(e: unknown): { error: string; cause: ErrorCause; step: string; message: string; fix?: string } {
  if (e instanceof HicvError) return e.toJSON() as any;
  const msg = redact((e as any)?.message || String(e));
  return { error: (e as any)?.name || "Error", cause: "unknown", step: "tool call", message: msg };
}
