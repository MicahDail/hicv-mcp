import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HicvClient, extractAccessToken, unescapeJsString, jwtExpiry, parseIsoDate, addDays, configFromEnv } from "../src/client.js";
import { isAkamaiDenied } from "../src/http.js";
import { redact, registerSecret, describeError, HicvError } from "../src/errors.js";
import { makeMock, fakeJwt, oktaEscape } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hicv-test-"));
const creds = { email: "owner@example.com", password: "pw-placeholder", minDelayMs: 0 };

describe("token parsing", () => {
  it("unescapes Okta JS escapes", () => {
    expect(unescapeJsString("ab\\x2Dcd\\\/e\\u0041")).toBe("ab-cd/eA");
  });
  it("extracts the escaped access token", () => {
    const t = fakeJwt(2000000000);
    expect(extractAccessToken("data.access_token = '" + oktaEscape(t) + "';")).toBe(t);
    expect(extractAccessToken("<html>login_required</html>")).toBeNull();
  });
  it("reads jwt expiry", () => {
    expect(jwtExpiry(fakeJwt(123))).toBe(123);
    expect(jwtExpiry("garbage")).toBeNull();
  });
});

describe("dates", () => {
  it("parses and validates", () => {
    expect(parseIsoDate("2027-03-08", "d")).toEqual({ year: 2027, month: 3, day: 8 });
    expect(() => parseIsoDate("2027-3-8", "d")).toThrow(/YYYY-MM-DD/);
    expect(() => parseIsoDate("2027-02-30", "d")).toThrow(/not a valid/);
    expect(addDays("2027-02-27", 3)).toBe("2027-03-02");
  });
});

describe("redaction", () => {
  it("removes secrets and token-like strings", () => {
    registerSecret("supersecretpw");
    const s = redact("pw supersecretpw password=abc sessionToken: xyz access_token=q Bearer abc.def okta-user=zzz " + fakeJwt(1));
    expect(s).not.toContain("supersecretpw");
    expect(s).not.toContain("abc.def");
    expect(s).not.toContain("zzz");
    expect(s).not.toMatch(/eyJ/);
  });
  it("describes unknown errors", () => {
    expect(describeError(new Error("boom")).cause).toBe("unknown");
    expect(describeError(new HicvError("m", "not_found", "s")).cause).toBe("not_found");
  });
});

describe("akamai detection", () => {
  it("detects the Access Denied page", () => {
    expect(isAkamaiDenied(403, "<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY>https://errors.edgesuite.net/x</BODY></HTML>")).toBe(true);
    expect(isAkamaiDenied(403, "Bad request")).toBe(false);
    expect(isAkamaiDenied(200, "Access Denied errors.edgesuite.net")).toBe(false);
  });
});

describe("config", () => {
  it("reads env", () => {
    const c = configFromEnv({ HICV_EMAIL: " a@example.com ", HICV_PASSWORD: "x", HICV_CACHE_FILE: "/tmp/c.json", HICV_MIN_DELAY_MS: "10", HICV_TIMEOUT_MS: "5" });
    expect(c).toEqual({ email: "a@example.com", password: "x", cacheFile: "/tmp/c.json", timeoutMs: 5, minDelayMs: 10 });
    expect(configFromEnv({}).email).toBeUndefined();
  });
});

describe("login and session", () => {
  it("logs in once, builds the cookie, and reuses the session", async () => {
    let now = 1_800_000_000_000;
    const m = makeMock({ now: () => now });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl, now: () => now });
    const j = await c.portalJson("/api/account-points-available?accountId=x");
    expect(j.pointsAvailable).toBeTruthy();
    await c.portalJson("/api/account-points-available");
    expect(m.calls.filter((x) => x.url.includes("/authn")).length).toBe(1);
    const portal = m.calls.find((x) => x.url.includes("account-points-available"))!;
    const cookie = JSON.parse(decodeURIComponent(portal.headers.cookie.replace("okta-user=", "")));
    expect(cookie.token).toBe(m.tokens[0]);
    expect(cookie.profile.userID).toBe("ID-PLACEHOLDER");
    expect(portal.headers["x-client-url"]).toBeTruthy();
    expect(c.sessionInfo().signedIn).toBe(true);
  });

  it("re-logs in when the token expires", async () => {
    let now = 1_800_000_000_000;
    const m = makeMock({ now: () => now });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl, now: () => now });
    await c.portalJson("/api/account-points-available");
    now += 3601_000;
    expect(c.sessionInfo().signedIn).toBe(false);
    await c.portalJson("/api/account-points-available");
    expect(c.logins).toBe(2);
  });

  it("re-logs in once when the portal redirects to login", async () => {
    let now = 1_800_000_000_000;
    let rejected = false;
    const m = makeMock({
      now: () => now,
      portal: (call) => {
        if (call.url.includes("account-points-available") && !rejected) {
          rejected = true;
          return new Response(null, { status: 302, headers: { location: "https://www.holidayinnclub.com/login" } });
        }
        return undefined;
      },
    });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl, now: () => now });
    await c.portalJson("/api/account-points-available");
    expect(c.logins).toBe(2);
    expect(c.relogins).toBe(1);
  });

  it("fails with session_expired if still rejected after re-login", async () => {
    const m = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("account-points-available") ? new Response("", { status: 401 }) : undefined) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.portalJson("/api/account-points-available")).rejects.toMatchObject({ cause: "session_expired" });
  });

  it("reports rejected credentials and backs off", async () => {
    const m = makeMock({ now: () => Date.now(), authn: () => Response.json({ errorCode: "E0000004", errorSummary: "Authentication failed" }, { status: 401 }) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.ensureSession()).rejects.toMatchObject({ cause: "credential_rejected" });
    await expect(c.ensureSession()).rejects.toMatchObject({ cause: "login_backoff" });
    expect(m.calls.length).toBe(1);
  });

  it("reports MFA requirements", async () => {
    const m = makeMock({ now: () => Date.now(), authn: () => Response.json({ status: "MFA_REQUIRED" }) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.ensureSession()).rejects.toMatchObject({ cause: "mfa_required" });
  });

  it("requires credentials", async () => {
    const c = new HicvClient({ minDelayMs: 0 });
    await expect(c.ensureSession()).rejects.toMatchObject({ cause: "credential_missing" });
  });

  it("stops on Akamai Access Denied without retrying", async () => {
    const m = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("booking-window") ? new Response("<HTML><TITLE>Access Denied</TITLE>https://errors.edgesuite.net/1</HTML>", { status: 403 }) : undefined) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.portalJson("/api/booking-window")).rejects.toMatchObject({ cause: "bot_blocked" });
    expect(m.calls.filter((x) => x.url.includes("booking-window")).length).toBe(1);
  });

  it("maps 429 and other HTTP errors", async () => {
    const m = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("a429") ? new Response("", { status: 429 }) : call.url.includes("a500") ? new Response("", { status: 500 }) : call.url.includes("missing") ? new Response("", { status: 404 }) : call.url.includes("badjson") ? new Response("<html>", { status: 200 }) : undefined) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.portalJson("/api/account-points-available?a429")).rejects.toMatchObject({ cause: "rate_limited" });
    await expect(c.portalJson("/api/account-points-available?a500")).rejects.toMatchObject({ cause: "http_error" });
    await expect(c.portalJson("/api/account-points-available?badjson")).rejects.toMatchObject({ cause: "parse_error" });
    await expect(c.portalJson("/api/account-points-available?missing")).rejects.toMatchObject({ cause: "http_error" });
  });

  it("maps network errors and timeouts", async () => {
    const net = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(new HicvClient({ ...creds, fetchImpl: net }).ensureSession()).rejects.toMatchObject({ cause: "network_error" });
    const slow = ((_u: any, init: any) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    await expect(new HicvClient({ ...creds, fetchImpl: slow, timeoutMs: 20 }).ensureSession()).rejects.toMatchObject({ cause: "timeout" });
  });

  it("persists the session cache with mode 600 and reuses it", async () => {
    const dir = tmp();
    const cacheFile = path.join(dir, "cache.json");
    const m = makeMock({ now: () => Date.now() });
    const c1 = new HicvClient({ ...creds, cacheFile, fetchImpl: m.fetchImpl });
    await c1.portalJson("/api/account-points-available");
    expect(fs.statSync(cacheFile).mode & 0o777).toBe(0o600);
    const c2 = new HicvClient({ ...creds, cacheFile, fetchImpl: m.fetchImpl });
    await c2.portalJson("/api/account-points-available");
    expect(c2.logins).toBe(0);
    // different email ignores the cache
    const c3 = new HicvClient({ ...creds, email: "other@example.com", cacheFile, fetchImpl: m.fetchImpl });
    await c3.portalJson("/api/account-points-available");
    expect(c3.logins).toBe(1);
    fs.writeFileSync(cacheFile, "not json");
    const c4 = new HicvClient({ ...creds, cacheFile, fetchImpl: m.fetchImpl });
    await c4.portalJson("/api/account-points-available");
    expect(c4.logins).toBe(1);
  });

  it("looks up account context once", async () => {
    const m = makeMock({ now: () => Date.now() });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    const a = await c.accountContext();
    expect(a.accountType).toBe("club");
    expect(a.contractType).toBe("GlobalAccess");
    await c.accountContext();
    expect(m.calls.filter((x) => new URL(x.url).pathname === "/account").length).toBe(1);
  });

  it("fails cleanly when the account page has no data or no NEXT_DATA", async () => {
    const m = makeMock({ now: () => Date.now(), portal: (call) => (new URL(call.url).pathname === "/account" ? new Response("<html></html>", { status: 200 }) : undefined) });
    const c = new HicvClient({ ...creds, fetchImpl: m.fetchImpl });
    await expect(c.accountContext()).rejects.toMatchObject({ cause: "parse_error" });
    const m2 = makeMock({ now: () => Date.now(), portal: (call) => (new URL(call.url).pathname === "/account" ? new Response('<script id="__NEXT_DATA__">{}</script>', { status: 200 }) : undefined) });
    await expect(new HicvClient({ ...creds, fetchImpl: m2.fetchImpl }).accountContext()).rejects.toMatchObject({ cause: "parse_error" });
    const m3 = makeMock({ now: () => Date.now(), portal: (call) => (new URL(call.url).pathname === "/account" ? new Response('<script id="__NEXT_DATA__">{bad</script>', { status: 200 }) : undefined) });
    await expect(new HicvClient({ ...creds, fetchImpl: m3.fetchImpl }).accountContext()).rejects.toMatchObject({ cause: "parse_error" });
  });

  it("handles authorize without a token and profile failures", async () => {
    const m = makeMock({ now: () => Date.now(), authorizeHtml: () => "<html>no token</html>" });
    await expect(new HicvClient({ ...creds, fetchImpl: m.fetchImpl }).ensureSession()).rejects.toMatchObject({ cause: "parse_error" });
    const m2 = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("user-profile") ? new Response("{}", { status: 200 }) : undefined) });
    await expect(new HicvClient({ ...creds, fetchImpl: m2.fetchImpl }).ensureSession()).rejects.toMatchObject({ cause: "parse_error" });
    const m3 = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("user-profile") ? new Response("x", { status: 500 }) : undefined) });
    await expect(new HicvClient({ ...creds, fetchImpl: m3.fetchImpl }).ensureSession()).rejects.toMatchObject({ cause: "http_error" });
    const m4 = makeMock({ now: () => Date.now(), portal: (call) => (call.url.includes("user-profile") ? new Response("nope", { status: 200 }) : undefined) });
    await expect(new HicvClient({ ...creds, fetchImpl: m4.fetchImpl }).ensureSession()).rejects.toMatchObject({ cause: "parse_error" });
  });

  it("serializes runs", async () => {
    const c = new HicvClient({ ...creds });
    const order: number[] = [];
    await Promise.all([c.run(async () => { await new Promise((r) => setTimeout(r, 20)); order.push(1); }), c.run(async () => { order.push(2); throw new Error("x"); }).catch(() => {}), c.run(async () => { order.push(3); })]);
    expect(order).toEqual([1, 2, 3]);
  });
});
