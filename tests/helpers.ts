import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
export const fixture = (name: string) => fs.readFileSync(path.join(FIX, name), "utf8");

export const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** Fake JWT (not a real token) with the given expiry. */
export function fakeJwt(exp: number, tag = "a") {
  return b64({ alg: "RS256" }) + "." + b64({ exp, aud: "mulesoft", tag }) + ".sig-nature";
}
/** Okta-style JS escaping: '-' becomes \\x2D. */
export const oktaEscape = (s: string) => s.replace(/-/g, "\\x2D");

export interface Call { url: string; method: string; headers: Record<string, string>; body?: string }

export interface MockOpts {
  now: () => number;
  tokenTtlS?: number;
  authn?: (body: any) => Response | undefined;
  portal?: (call: Call, n: number) => Response | undefined;
  authorizeHtml?: (token: string) => string;
}

export function makeMock(o: MockOpts) {
  const calls: Call[] = [];
  let issued = 0;
  const tokens: string[] = [];
  const fetchImpl = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = String(v);
    const call: Call = { url, method: init.method || "GET", headers, body: init.body };
    calls.push(call);
    const u = new URL(url);
    if (u.host === "orangelake.okta.com" && u.pathname === "/api/v1/authn") {
      const custom = o.authn?.(JSON.parse(init.body));
      if (custom) return custom;
      return Response.json({ status: "SUCCESS", sessionToken: "SESSIONTOKEN-PLACEHOLDER" });
    }
    if (u.host === "orangelake.okta.com" && u.pathname.endsWith("/v1/authorize")) {
      issued++;
      const t = fakeJwt(Math.floor(o.now() / 1000) + (o.tokenTtlS ?? 3600), "t" + issued);
      tokens.push(t);
      const html = o.authorizeHtml ? o.authorizeHtml(t) : "<html><script>var data = {}; data.token_type = 'Bearer';\ndata.access_token = '" + oktaEscape(t) + "';\n</script></html>";
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }
    const n = calls.filter((c) => c.url.startsWith("https://www.holidayinnclub.com")).length;
    const custom = o.portal?.(call, n);
    if (custom) return custom;
    if (u.pathname === "/api/user-profile") {
      const auth = headers.authorization || "";
      if (!tokens.some((t) => auth === "Bearer " + t)) return new Response("unauthorized", { status: 401 });
      return new Response(fixture("profile.json"), { status: 200, headers: { "content-type": "application/json" } });
    }
    const cookie = headers.cookie || "";
    const m = /okta-user=([^;]+)/.exec(cookie);
    let ok = false;
    if (m) {
      try {
        const c = JSON.parse(decodeURIComponent(m[1]));
        ok = tokens.includes(c.token) && !!c.profile?.firstName && !!c.profile?.userID;
      } catch {}
    }
    if (!ok) return new Response(null, { status: 307, headers: { location: "/login?redirect_path=%2Faccount" } });
    const json = (f: string) => new Response(fixture(f), { status: 200, headers: { "content-type": "application/json" } });
    const page = (f: string) => new Response(fixture(f), { status: 200, headers: { "content-type": "text/html" } });
    if (u.pathname === "/account") return page("account.html");
    if (u.pathname === "/account/booking") {
      const sites = JSON.parse(decodeURIComponent(u.searchParams.get("sites") || "%5B%5D"));
      return page(sites.length > 1 ? "booking-multi.html" : "booking.html");
    }
    if (u.pathname === "/api/booking-window") return json("booking-window.json");
    if (u.pathname === "/api/booking-availabilities-v1") {
      const sites = JSON.parse(decodeURIComponent(JSON.parse(init.body).sites));
      return json(sites.length > 1 ? "availability-multi.json" : "availability.json");
    }
    if (u.pathname === "/api/account-points-available") return json("points.json");
    if (u.pathname === "/api/account-payments") return json("payments.json");
    if (u.pathname === "/api/account-timeshare-contracts") return json("contracts.json");
    if (u.pathname === "/api/account-exchange-and-partner") return json("exchange-partner.json");
    if (u.pathname === "/api/account-ihg-transfer-point-summaries") return json("ihg-transfer-summary.json");
    if (u.pathname === "/api/delinquency-status") return u.searchParams.has("accountId") ? json("delinquency.json") : new Response("", { status: 400 });
    if (u.pathname === "/api/account-reservations-v2") {
      const st = JSON.parse(init.body).query.reservationStatuses;
      return json(st === "complete" ? "reservations-recent.json" : st === "inhouse,pending" ? "reservations-upcoming.json" : "reservations-all.json");
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls, tokens };
}
