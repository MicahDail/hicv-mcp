/**
 * Minimal HTTP helper: request spacing, timeouts, manual redirect handling, Akamai block detection.
 * No cookie jar: the portal session is carried explicitly (okta-user cookie / Bearer header).
 */
import { BotBlockedError, HicvError, NetworkError, RateLimitedError, TimeoutError } from "./errors.js";

export const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export interface HttpResult {
  status: number;
  headers: Headers;
  body: string;
  url: string;
  location: string | null;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  json?: unknown;
  step?: string;
}

/**
 * Every outbound request must match one of these exact (method, origin, path) entries.
 * Portal POSTs here are read queries: the portal sends search/filter parameters in the body.
 * The only other POST is the Okta sign-in.
 */
export const ALLOWED_REQUESTS: ReadonlyArray<readonly ["GET" | "POST", string, string]> = [
  ["POST", "https://orangelake.okta.com", "/api/v1/authn"],
  ["GET", "https://orangelake.okta.com", "/oauth2/aus26y4sx5AeQV2AN2p7/v1/authorize"],
  ["GET", "https://www.holidayinnclub.com", "/api/user-profile"],
  ["GET", "https://www.holidayinnclub.com", "/account"],
  ["GET", "https://www.holidayinnclub.com", "/account/booking"],
  ["GET", "https://www.holidayinnclub.com", "/api/booking-window"],
  ["POST", "https://www.holidayinnclub.com", "/api/booking-availabilities-v1"],
  ["GET", "https://www.holidayinnclub.com", "/api/account-points-available"],
  ["POST", "https://www.holidayinnclub.com", "/api/account-reservations-v2"],
  ["POST", "https://www.holidayinnclub.com", "/api/account-payments"],
  ["POST", "https://www.holidayinnclub.com", "/api/account-timeshare-contracts"],
  ["POST", "https://www.holidayinnclub.com", "/api/account-exchange-and-partner"],
  ["GET", "https://www.holidayinnclub.com", "/api/account-ihg-transfer-point-summaries"],
  ["GET", "https://www.holidayinnclub.com", "/api/delinquency-status"],
];

export function assertAllowedRequest(url: string, method: string, hasBody = false): void {
  let u: URL | null = null;
  try {
    u = new URL(url);
  } catch {
    /* blocked below */
  }
  const ok =
    u !== null &&
    !u.username &&
    !u.password &&
    !u.hash &&
    !(method === "GET" && hasBody) &&
    ALLOWED_REQUESTS.some(([m, origin, path]) => m === method && u!.origin === origin && u!.pathname === path && (url === origin + path || url.startsWith(origin + path + "?")));
  if (!ok) {
    throw new HicvError("Blocked a request that is not on the read-only allowlist (" + method + " " + (u ? u.origin + u.pathname : "invalid URL") + ").", "request_blocked", "request", "hicv-mcp is read-only and only calls its known sign-in and read endpoints.");
  }
}

export class HttpClient {
  private lastRequest = 0;
  requests = 0;

  constructor(private readonly opts: { timeoutMs: number; minDelayMs: number; fetchImpl?: typeof fetch }) {}

  private async pace() {
    const wait = this.lastRequest + this.opts.minDelayMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequest = Date.now();
  }

  /** One request; redirects are NOT followed. */
  async request(url: string, o: RequestOptions = {}): Promise<HttpResult> {
    const method = o.method ?? "GET";
    assertAllowedRequest(url, method, o.json !== undefined);
    await this.pace();
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      "Accept-Language": "en-US,en;q=0.9",
      ...(o.headers || {}),
    };
    let body: string | undefined;
    if (o.json !== undefined) {
      body = JSON.stringify(o.json);
      headers["Content-Type"] = "application/json";
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs);
    let resp: Response;
    try {
      this.requests++;
      resp = await (this.opts.fetchImpl || fetch)(url, { method, headers, body, redirect: "manual", signal: ctrl.signal });
    } catch (e: any) {
      if (e?.name === "AbortError") throw new TimeoutError("Timed out waiting for " + new URL(url).pathname, o.step);
      throw new NetworkError("Network error requesting " + new URL(url).pathname + ": " + (e?.message || e), o.step);
    } finally {
      clearTimeout(timer);
    }
    const text = await resp.text();
    if (resp.status === 429) throw new RateLimitedError("HTTP 429 from " + new URL(url).host, o.step);
    if (isAkamaiDenied(resp.status, text)) throw new BotBlockedError("Akamai Access Denied (HTTP " + resp.status + ") for " + new URL(url).host + new URL(url).pathname, o.step);
    return { status: resp.status, headers: resp.headers, body: text, url, location: resp.headers.get("location") };
  }
}

/** Akamai edge denial page: "Access Denied" with an errors.edgesuite.net reference. */
export function isAkamaiDenied(status: number, body: string): boolean {
  return (status === 403 || status === 503) && /Access Denied/i.test(body) && /edgesuite\.net|Reference\s*#/i.test(body);
}
