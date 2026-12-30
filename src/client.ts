/**
 * HICV owner portal client (unofficial private API).
 *
 * Login (Okta Sign-In Widget flow, reproduced headlessly):
 *   1. POST https://orangelake.okta.com/api/v1/authn {username, password} -> sessionToken
 *   2. GET  https://orangelake.okta.com/oauth2/<authServer>/v1/authorize?...&response_type=token
 *          &response_mode=okta_post_message&sessionToken=... -> HTML containing the access token
 *   3. GET  /api/user-profile with Authorization: Bearer <token> -> profile (needed inside the cookie)
 *   4. Portal requests send Cookie: okta-user=<URL-encoded JSON {token, accessTokenExpiresAt, isAccountConnected, profile}>
 * The access token lives 1 hour and there is no refresh token: when it expires, log in again.
 *
 * Read-only: the only POST to Okta is the login; portal POSTs are read queries (the portal uses POST bodies for filters).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HttpClient, type HttpResult } from "./http.js";
import { ArgumentError, HicvError, HttpError, ParseError, registerSecret } from "./errors.js";

export const PORTAL = "https://www.holidayinnclub.com";
export const OKTA = "https://orangelake.okta.com";
export const OKTA_CLIENT_ID = "0oa8r2fghdkfEwVDf2p7";
export const OKTA_AUTH_SERVER = "aus26y4sx5AeQV2AN2p7";

export interface ClientConfig {
  email?: string;
  password?: string;
  cacheFile?: string;
  timeoutMs?: number;
  minDelayMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const trim = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  return {
    email: trim(env.HICV_EMAIL),
    password: env.HICV_PASSWORD || undefined,
    cacheFile: trim(env.HICV_CACHE_FILE),
    timeoutMs: env.HICV_TIMEOUT_MS ? Number(env.HICV_TIMEOUT_MS) : undefined,
    minDelayMs: env.HICV_MIN_DELAY_MS ? Number(env.HICV_MIN_DELAY_MS) : undefined,
  };
}

export interface Profile {
  userID: string;
  emailAddress?: string;
  firstName?: string;
  lastName?: string;
  [k: string]: unknown;
}

interface Session {
  token: string;
  /** Unix seconds. */
  expiresAt: number;
  profile: Profile;
}

interface AccountContext {
  accountNumber: string;
  accountType: string;
  ownerId: string;
  contractNumber: string;
  contractType: string;
  timeshareAccounts: unknown[];
  /** The full accountCollection, used only as a request body where the portal requires it. */
  accountCollection: unknown;
}

interface CacheData {
  version: 1;
  email: string;
  session: Session;
  savedAt: string;
}

const LOGIN_BACKOFF_MS = 5 * 60 * 1000;
const EXPIRY_SKEW_S = 120;

/** Decode a JavaScript string literal body as emitted by Okta (\x2D for '-', \/ etc.). */
export function unescapeJsString(s: string): string {
  return s
    .replace(/\\x([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9A-Fa-f]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, "/");
}

/** Pull the access token out of Okta's okta_post_message HTML. */
export function extractAccessToken(html: string): string | null {
  const m = html.match(/data\.access_token\s*=\s*'([^']+)'/);
  return m ? unescapeJsString(m[1]) : null;
}

export function jwtExpiry(token: string): number | null {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof p.exp === "number" ? p.exp : null;
  } catch {
    return null;
  }
}

function randomString(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Buffer.from(a).toString("base64url");
}

export class HicvClient {
  readonly http: HttpClient;
  private session: Session | null = null;
  private account: AccountContext | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private lastLoginFailure: { at: number; error: HicvError } | null = null;
  logins = 0;
  relogins = 0;
  private readonly now: () => number;

  constructor(readonly cfg: ClientConfig) {
    registerSecret(cfg.password);
    registerSecret(cfg.email);
    this.now = cfg.now ?? (() => Date.now());
    this.http = new HttpClient({ timeoutMs: cfg.timeoutMs ?? 30000, minDelayMs: cfg.minDelayMs ?? 750, fetchImpl: cfg.fetchImpl });
    this.loadCache();
  }

  /** Serialize tool calls so concurrent calls don't race on login. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  stats() {
    return { requests: this.http.requests, logins: this.logins, relogins: this.relogins };
  }

  // ---------- cache ----------
  private loadCache() {
    if (!this.cfg.cacheFile || !existsSync(this.cfg.cacheFile)) return;
    try {
      const c = JSON.parse(readFileSync(this.cfg.cacheFile, "utf8")) as CacheData;
      if (c.version !== 1 || !c.session?.token) return;
      if (this.cfg.email && c.email !== this.cfg.email) return;
      registerSecret(c.session.token);
      this.session = c.session;
    } catch {
      /* ignore unreadable cache */
    }
  }

  private saveCache() {
    if (!this.cfg.cacheFile || !this.session) return;
    try {
      mkdirSync(dirname(this.cfg.cacheFile), { recursive: true });
      const data: CacheData = { version: 1, email: this.cfg.email || "", session: this.session, savedAt: new Date(this.now()).toISOString() };
      const tmp = this.cfg.cacheFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.cfg.cacheFile);
    } catch {
      /* cache is optional */
    }
  }

  private sessionValid(): boolean {
    return !!this.session && this.session.expiresAt - EXPIRY_SKEW_S > this.now() / 1000;
  }

  sessionInfo() {
    return {
      signedIn: this.sessionValid(),
      expiresAt: this.session ? new Date(this.session.expiresAt * 1000).toISOString() : null,
    };
  }

  // ---------- login ----------
  async ensureSession(force = false): Promise<Session> {
    if (!force && this.sessionValid()) return this.session!;
    if (this.lastLoginFailure && this.now() - this.lastLoginFailure.at < LOGIN_BACKOFF_MS) {
      throw new HicvError("Login failed recently (" + this.lastLoginFailure.error.message + "); waiting before trying again.", "login_backoff", "login", "Fix the credentials, then restart the server or wait 5 minutes.");
    }
    if (!this.cfg.email || !this.cfg.password) {
      throw new HicvError("HICV_EMAIL and HICV_PASSWORD must be set (environment or HICV_ENV_FILE).", "credential_missing", "login");
    }
    const hadSession = !!this.session;
    try {
      this.session = await this.login();
    } catch (e) {
      if (e instanceof HicvError && (e.cause === "credential_rejected" || e.cause === "mfa_required")) this.lastLoginFailure = { at: this.now(), error: e };
      throw e;
    }
    this.lastLoginFailure = null;
    this.logins++;
    if (hadSession) this.relogins++;
    this.account = null;
    this.saveCache();
    return this.session;
  }

  private async login(): Promise<Session> {
    // 1. primary authentication
    const a = await this.http.request(OKTA + "/api/v1/authn", {
      method: "POST",
      json: { username: this.cfg.email, password: this.cfg.password, options: { warnBeforePasswordExpired: true, multiOptionalFactorEnroll: false } },
      headers: {
        Accept: "application/json",
        Origin: PORTAL,
        Referer: PORTAL + "/",
        "x-okta-user-agent-extended": "okta-auth-js/7.7.0 okta-signin-widget-7.21.2",
      },
      step: "Okta login (authn)",
    });
    let aj: any = null;
    try {
      aj = JSON.parse(a.body);
    } catch {
      /* handled below */
    }
    if (a.status === 401 || aj?.errorCode === "E0000004") {
      throw new HicvError("Okta rejected the email or password.", "credential_rejected", "Okta login (authn)", "Check HICV_EMAIL and HICV_PASSWORD.");
    }
    if (a.status !== 200 || !aj) throw new HttpError("Unexpected HTTP " + a.status + " from Okta authn", a.status, "Okta login (authn)");
    if (aj.status !== "SUCCESS" || !aj.sessionToken) {
      const mfa = typeof aj.status === "string" && /MFA|FACTOR|CHALLENGE/i.test(aj.status);
      throw new HicvError("Okta login did not succeed (status " + String(aj.status) + ").", mfa ? "mfa_required" : "credential_rejected", "Okta login (authn)", mfa ? "This account requires an extra verification step that hicv-mcp cannot complete headlessly." : undefined);
    }
    registerSecret(aj.sessionToken);

    // 2. implicit flow -> access token in the postMessage HTML
    const q = new URLSearchParams({
      client_id: OKTA_CLIENT_ID,
      nonce: randomString(),
      prompt: "none",
      redirect_uri: PORTAL + "/login/callback",
      response_mode: "okta_post_message",
      response_type: "token",
      sessionToken: aj.sessionToken,
      state: randomString(24),
      scope: "openid email",
    });
    const z = await this.http.request(OKTA + "/oauth2/" + OKTA_AUTH_SERVER + "/v1/authorize?" + q.toString(), {
      headers: { Accept: "text/html,application/xhtml+xml", Referer: PORTAL + "/" },
      step: "Okta authorize",
    });
    if (z.status !== 200) throw new HttpError("Unexpected HTTP " + z.status + " from Okta authorize", z.status, "Okta authorize");
    const token = extractAccessToken(z.body);
    if (!token) throw new ParseError("Okta authorize response did not contain an access token", "Okta authorize");
    registerSecret(token);
    const expiresAt = jwtExpiry(token) ?? Math.floor(this.now() / 1000) + 3600;

    // 3. profile (the portal stores it inside the okta-user cookie)
    const p = await this.http.request(PORTAL + "/api/user-profile", {
      headers: { Accept: "application/json, text/plain, */*", Authorization: "Bearer " + token, Referer: PORTAL + "/login", "x-client-url": PORTAL + "/login" },
      step: "load profile",
    });
    if (p.status !== 200) throw new HttpError("Could not load the owner profile (HTTP " + p.status + ")", p.status, "load profile");
    let profile: Profile;
    try {
      profile = JSON.parse(p.body);
    } catch {
      throw new ParseError("Profile response was not JSON", "load profile");
    }
    if (!profile || typeof profile.userID !== "string") throw new ParseError("Profile response has no userID", "load profile");
    return { token, expiresAt, profile };
  }

  private cookieHeader(s: Session): string {
    const { userID, emailAddress, firstName, lastName, phoneNumber, streetAddress, city, state, zipCode, countryCode } = s.profile as any;
    const value = { token: s.token, accessTokenExpiresAt: s.expiresAt, isAccountConnected: false, profile: { userID, emailAddress, firstName, lastName, phoneNumber, streetAddress, city, state, zipCode, countryCode } };
    return "okta-user=" + encodeURIComponent(JSON.stringify(value));
  }

  // ---------- portal requests ----------
  private expiredResponse(r: HttpResult): boolean {
    if (r.status === 401) return true;
    if ([301, 302, 303, 307, 308].includes(r.status) && /\/login/.test(r.location || "")) return true;
    if (r.body.includes('"__N_REDIRECT"') && r.body.includes("/login")) return true;
    return false;
  }

  /** Authenticated portal request. Re-logs in once if the session is rejected. */
  async portal(path: string, o: { method?: "GET" | "POST"; body?: unknown; page?: string; accept?: string; nextData?: boolean } = {}): Promise<HttpResult> {
    const page = o.page ?? "/account";
    const send = async () => {
      const s = await this.ensureSession();
      const headers: Record<string, string> = {
        Accept: o.accept ?? "application/json, text/plain, */*",
        Referer: PORTAL + page,
        "x-client-url": PORTAL + page,
        Cookie: this.cookieHeader(s),
      };
      if (o.nextData) headers["x-nextjs-data"] = "1";
      if (o.body !== undefined) headers.Origin = PORTAL;
      return this.http.request(PORTAL + path, { method: o.method ?? (o.body !== undefined ? "POST" : "GET"), headers, json: o.body, step: path.split("?")[0] });
    };
    let r = await send();
    if (this.expiredResponse(r)) {
      await this.ensureSession(true);
      r = await send();
      if (this.expiredResponse(r)) throw new HicvError("The portal rejected the session even after signing in again (HTTP " + r.status + ").", "session_expired", path.split("?")[0]);
    }
    if (r.status !== 200) throw new HttpError("HTTP " + r.status + " from " + path.split("?")[0], r.status, path.split("?")[0]);
    return r;
  }

  async portalJson(path: string, o: { method?: "GET" | "POST"; body?: unknown; page?: string } = {}): Promise<any> {
    const r = await this.portal(path, o);
    try {
      return JSON.parse(r.body);
    } catch {
      throw new ParseError("Response from " + path.split("?")[0] + " was not JSON", path.split("?")[0]);
    }
  }

  /** Server-rendered page props: GET the HTML page and read __NEXT_DATA__ (no buildId needed). */
  async pageProps(path: string): Promise<any> {
    const r = await this.portal(path, { accept: "text/html,application/xhtml+xml", page: path.split("?")[0] });
    const m = r.body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new ParseError("No __NEXT_DATA__ in " + path.split("?")[0], path.split("?")[0]);
    try {
      return JSON.parse(m[1]).props?.pageProps ?? {};
    } catch {
      throw new ParseError("__NEXT_DATA__ in " + path.split("?")[0] + " was not JSON", path.split("?")[0]);
    }
  }

  /** GET /api/user-profile with the bearer token (the login flow's own profile call). */
  async userProfile(): Promise<any> {
    const send = async () => {
      const s = await this.ensureSession();
      return this.http.request(PORTAL + "/api/user-profile", {
        headers: { Accept: "application/json, text/plain, */*", Authorization: "Bearer " + s.token, Referer: PORTAL + "/account", "x-client-url": PORTAL + "/account" },
        step: "/api/user-profile",
      });
    };
    let r = await send();
    if (r.status === 401) {
      await this.ensureSession(true);
      r = await send();
    }
    if (r.status !== 200) throw new HttpError("HTTP " + r.status + " from /api/user-profile", r.status, "/api/user-profile");
    try {
      return JSON.parse(r.body);
    } catch {
      throw new ParseError("Profile response was not JSON", "/api/user-profile");
    }
  }

  /**
   * Account identifiers needed as request parameters by several endpoints.
   * Read from the server-rendered /account page and kept in memory only.
   */
  async accountContext(): Promise<AccountContext> {
    if (this.account) return this.account;
    await this.ensureSession();
    const pp = await this.pageProps("/account");
    const tas = pp?.accountCollection?.timeshareAccounts;
    if (!Array.isArray(tas) || !tas.length) throw new ParseError("No timeshare accounts found on /account", "/account");
    const ta = tas.find((t: any) => t?.accountType === "club") ?? tas[0];
    const c = (ta.contracts || [])[0] ?? {};
    this.account = {
      accountNumber: String(ta.accountNumber),
      accountType: String(ta.accountType ?? "club"),
      ownerId: String(c.ownerId ?? ta.accountNumber),
      contractNumber: String(c.contractNumber ?? ""),
      contractType: String(c.contractType ?? "GlobalAccess"),
      timeshareAccounts: tas,
      accountCollection: pp.accountCollection,
    };
    return this.account;
  }
}

export function parseIsoDate(s: string, name: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) throw new ArgumentError(name + " must be a date in YYYY-MM-DD format");
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw new ArgumentError(name + " is not a valid date");
  return { year: +m[1], month: +m[2], day: +m[3] };
}

export function addDays(iso: string, days: number): string {
  const p = parseIsoDate(iso, "date");
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return d.toISOString().slice(0, 10);
}
