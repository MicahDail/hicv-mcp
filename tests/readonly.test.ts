import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { HicvClient } from "../src/client.js";
import { createServer } from "../src/index.js";
import { ALLOWED_REQUESTS, HttpClient } from "../src/http.js";
import { makeMock } from "./helpers.js";

const P = "https://www.holidayinnclub.com";

describe("read-only request allowlist", () => {
  it("blocks write endpoints, wrong methods and other hosts before sending", async () => {
    let sent = 0;
    const h = new HttpClient({ timeoutMs: 1000, minDelayMs: 0, fetchImpl: (async () => { sent++; return new Response("{}"); }) as typeof fetch });
    const blocked: Array<[string, "GET" | "POST"]> = [];
    for (const name of [
      "inventory-holds", "package-fulfillment-holds", "account-bookings", "book-rental-reservation",
      "account-delete-reservation", "modify-reservation-submit", "account-usage-years", "points-extension",
      "points-transfer-pricing", "points-transfer-pricing-details", "ihg-points-transfer", "account-connect",
    ]) {
      blocked.push([P + "/api/" + name, "POST"], [P + "/api/" + name, "GET"]);
    }
    blocked.push(
      [P + "/api/user-profile", "POST"],
      [P + "/api/account-payments", "GET"],
      [P + "/account/checkout", "GET"],
      ["https://example.com/api/booking-window", "GET"],
      ["http://www.holidayinnclub.com/api/booking-window", "GET"],
      [P + "/api/inventory-holds/../booking-window", "GET"],
      [P + "/account/../api/inventory-holds", "POST"],
      [P + "/api/booking-window%2f..%2finventory-holds", "GET"],
      ["https://user@www.holidayinnclub.com/api/booking-window", "GET"],
      ["not a url", "GET"],
    );
    for (const [url, method] of blocked) {
      await expect(h.request(url, { method })).rejects.toMatchObject({ cause: "request_blocked" });
    }
    await expect(h.request(P + "/api/booking-window", { method: "GET", json: {} })).rejects.toMatchObject({ cause: "request_blocked" });
    expect(sent).toBe(0);

    for (const [method, origin, path] of ALLOWED_REQUESTS) {
      await h.request(origin + path, method === "POST" ? { method, json: {} } : { method });
    }
    expect(sent).toBe(ALLOWED_REQUESTS.length);
  });

  it("surfaces a blocked request as a tool error", async () => {
    const m = makeMock({ now: () => Date.now() });
    const c = new HicvClient({ email: "owner@example.com", password: "pw-placeholder", minDelayMs: 0, fetchImpl: m.fetchImpl });
    await expect(c.portalJson("/api/inventory-holds", { body: {} })).rejects.toMatchObject({ cause: "request_blocked" });
    expect(m.calls.some((x) => x.url.includes("inventory-holds"))).toBe(false);
  });

  it("runs every tool only through allowed requests and marks every tool read-only", async () => {
    const m = makeMock({ now: () => Date.now() });
    const hc = new HicvClient({ email: "owner@example.com", password: "pw-placeholder", minDelayMs: 0, fetchImpl: m.fetchImpl });
    const server = createServer(hc);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    expect(tools.length).toBe(13);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
      const args: Record<string, unknown> =
        t.name === "hicv_search_availability" ? { resort: "orange-lake-resort", startDate: "2027-03-01", nights: 3 } :
        t.name === "hicv_get_points_cost" ? { resort: "orange-lake-resort", checkIn: "2027-03-08", nights: 3 } : {};
      const r: any = await client.callTool({ name: t.name, arguments: args });
      expect(r.isError, t.name + " " + r.content?.[0]?.text).toBeFalsy();
    }
    for (const c of m.calls) {
      const u = new URL(c.url);
      expect(ALLOWED_REQUESTS.some(([method, origin, path]) => method === c.method && origin === u.origin && path === u.pathname), c.method + " " + u.pathname).toBe(true);
    }
    await client.close();
  });
});
