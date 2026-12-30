import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { HicvClient } from "../src/client.js";
import { createServer, loadDotEnv } from "../src/index.js";
import { VERSION } from "../src/version.js";
import { makeMock, type Call } from "./helpers.js";

async function connect(fetchImpl: typeof fetch) {
  const hc = new HicvClient({ email: "owner@example.com", password: "pw-placeholder", minDelayMs: 0, fetchImpl });
  const server = createServer(hc);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, hc };
}

const parse = (r: any) => JSON.parse(r.content[0].text);

describe("MCP tools", () => {
  let m: ReturnType<typeof makeMock>;
  let client: Client;
  beforeEach(async () => {
    m = makeMock({ now: () => Date.now() });
    ({ client } = await connect(m.fetchImpl));
  });

  const portalCalls = () => m.calls.filter((c: Call) => c.url.startsWith("https://www.holidayinnclub.com"));

  it("lists exactly the read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "hicv_get_account_status",
      "hicv_get_club_benefits",
      "hicv_get_exchange_partner_accounts",
      "hicv_get_ihg_transfer_summary",
      "hicv_get_ownership",
      "hicv_get_points_balance",
      "hicv_get_points_cost",
      "hicv_get_points_ledger",
      "hicv_healthcheck",
      "hicv_list_payments",
      "hicv_list_reservations",
      "hicv_list_resorts",
      "hicv_search_availability",
    ]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
    expect(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version).toBe(VERSION);
  });

  it("healthcheck", async () => {
    const r = parse(await client.callTool({ name: "hicv_healthcheck", arguments: {} }));
    expect(r.ok).toBe(true);
    expect(r.session.signedIn).toBe(true);
    expect(JSON.stringify(r)).not.toContain("example.com");
  });

  it("list_resorts", async () => {
    const r = parse(await client.callTool({ name: "hicv_list_resorts", arguments: {} }));
    expect(r.bookingWindows.length).toBe(2);
    const club = r.bookingWindows.find((w: any) => w.name === "Use Club Points");
    expect(club.options.map((o: any) => o.reservationSubType)).toEqual(["Open Access", "Resort Access"]);
    expect(club.options[0].resorts[0].slug).toBeTruthy();
    const bw = portalCalls().find((c) => c.url.includes("booking-window"))!;
    expect(bw.url).toContain("accountType=club");
  });

  it("search_availability sends the portal's body shape", async () => {
    const r = parse(await client.callTool({ name: "hicv_search_availability", arguments: { resort: "orange-lake-resort", startDate: "2027-03-01", nights: 3 } }));
    expect(r.endDate).toBe("2027-03-31");
    expect(r.availableDates.length).toBeGreaterThan(0);
    expect(r.availableDates[0].checkIn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const call = portalCalls().find((c) => c.url.includes("booking-availabilities-v1"))!;
    const body = JSON.parse(call.body!);
    expect(JSON.parse(decodeURIComponent(body.sites))).toEqual([{ slug: "orange-lake-resort", subResorts: [] }]);
    expect(JSON.parse(body.startDate)).toEqual({ year: 2027, month: 3, day: 1 });
    expect(body.lengthOfStay).toBe(3);
    expect(call.method).toBe("POST");
  });

  it("search_availability validates dates", async () => {
    const r: any = await client.callTool({ name: "hicv_search_availability", arguments: { resort: "x", startDate: "2027-03-10", endDate: "2027-03-01", nights: 2 } });
    expect(r.isError).toBe(true);
    expect(parse(r).cause).toBe("invalid_argument");
  });

  it("points_cost reads the booking results page and filters unit types", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: "orange-lake-resort", checkIn: "2027-03-08", nights: 3 } }));
    expect(r.checkOut).toBe("2027-03-11");
    expect(r.resultType).toBe("success");
    expect(r.rooms[0].unitTypes[0].options[0].totalPointsRequired).toBe(100);
    const call = portalCalls().find((c) => c.url.includes("/account/booking"))!;
    const q = new URL(call.url).searchParams;
    expect(q.get("searchRangeEnd")).toBe("2027-03-11");
    expect(q.get("contractNumber")).toBe("ID-PLACEHOLDER");
    const f = parse(await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: "orange-lake-resort", checkIn: "2027-03-08", checkOut: "2027-03-11", unitType: "no-such-unit" } }));
    expect(f.rooms).toEqual([]);
  });

  it("points_cost validates input", async () => {
    let r: any = await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: "x", checkIn: "2027-03-08" } });
    expect(parse(r).cause).toBe("invalid_argument");
    r = await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: "x", checkIn: "2027-03-08", checkOut: "2027-03-08" } });
    expect(parse(r).cause).toBe("invalid_argument");
  });

  it("points_balance", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_points_balance", arguments: {} }));
    expect(r.currentPoints).toBe(100);
    expect(r.bonusPoints.breakdown.length).toBe(1);
    expect(r.resortCredit).not.toHaveProperty("memberNumber");
  });

  it("points_ledger and ownership come from /account only", async () => {
    const l = parse(await client.callTool({ name: "hicv_get_points_ledger", arguments: {} }));
    expect(l.accounts[0].usageYears.length).toBeGreaterThan(0);
    expect(l.accounts[0].usageYears.some((u: any) => u.transactions.some((t: any) => t.linkedToReservation))).toBe(true);
    const o = parse(await client.callTool({ name: "hicv_get_ownership", arguments: {} }));
    expect(o.accounts[0].contracts[0].contractType).toBe("GlobalAccess");
    expect(JSON.stringify(o)).not.toContain("ID-PLACEHOLDER");
    expect(JSON.stringify(o)).not.toMatch(/unitNumber/);
    const paths = portalCalls().map((c) => new URL(c.url).pathname);
    expect(new Set(paths)).toEqual(new Set(["/api/user-profile", "/account"]));
  });

  it("reservations by status", async () => {
    for (const [status, want] of [["upcoming", "inhouse,pending"], ["recent", "complete"], ["all", "inhouse,pending,complete"]] as const) {
      const before = portalCalls().filter((c) => c.url.includes("reservations-v2")).length;
      const r = parse(await client.callTool({ name: "hicv_list_reservations", arguments: { status } }));
      expect(r.status).toBe(status);
      const calls = portalCalls().filter((c) => c.url.includes("reservations-v2"));
      expect(calls.length).toBe(before + 1);
      expect(JSON.parse(calls.at(-1)!.body!).query.reservationStatuses).toBe(want);
    }
    const d = parse(await client.callTool({ name: "hicv_list_reservations", arguments: {} }));
    expect(d.status).toBe("upcoming");
    expect(d.reservations).toEqual([]);
  });

  it("payments sends timeshareAccounts from /account", async () => {
    const r = parse(await client.callTool({ name: "hicv_list_payments", arguments: {} }));
    expect(r.history.length).toBeGreaterThan(0);
    expect(r.upcoming.contracts.length).toBeGreaterThan(0);
    const call = portalCalls().find((c) => c.url.includes("account-payments"))!;
    expect(Array.isArray(JSON.parse(call.body!).body.timeshareAccounts)).toBe(true);
  });

  it("search_availability accepts a list of resorts in one request", async () => {
    const r = parse(await client.callTool({ name: "hicv_search_availability", arguments: { resort: ["orange-lake-resort", "smoky-mountain-resort", "panama-city-beach"], startDate: "2027-04-01", nights: 3 } }));
    expect(r.resort).toBeUndefined();
    expect(r.resorts).toEqual(["orange-lake-resort", "smoky-mountain-resort", "panama-city-beach"]);
    const calls = portalCalls().filter((c) => c.url.includes("booking-availabilities-v1"));
    expect(calls.length).toBe(1);
    expect(JSON.parse(decodeURIComponent(JSON.parse(calls[0].body!).sites)).map((s: any) => s.slug)).toEqual(r.resorts);
    const slugs = new Set(r.availableDates.flatMap((d: any) => d.sites.map((s: any) => s.slug)));
    expect(slugs.size).toBeGreaterThan(1);
  });

  it("single-resort availability keeps the resort field", async () => {
    const r = parse(await client.callTool({ name: "hicv_search_availability", arguments: { resort: "orange-lake-resort", startDate: "2027-03-01", nights: 3 } }));
    expect(r.resort).toBe("orange-lake-resort");
    expect(r.resorts).toBeUndefined();
  });

  it("rejects more than 15 resorts and empty lists", async () => {
    const many = Array.from({ length: 16 }, (_, i) => "resort-" + i);
    let r: any = await client.callTool({ name: "hicv_search_availability", arguments: { resort: many, startDate: "2027-03-01", nights: 3 } });
    expect(r.isError).toBe(true);
    r = await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: [], checkIn: "2027-03-08", nights: 3 } });
    expect(r.isError).toBe(true);
    expect(portalCalls().filter((c) => c.url.includes("booking")).length).toBe(0);
  });

  it("points_cost accepts a list of resorts in one page load", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: ["orange-lake-resort", "smoky-mountain-resort", "panama-city-beach"], checkIn: "2027-04-05", nights: 3 } }));
    expect(r.resorts.length).toBe(3);
    expect(r.multipleResorts).toBe(true);
    expect(r.rooms.length).toBe(7);
    const calls = portalCalls().filter((c) => c.url.includes("/account/booking"));
    expect(calls.length).toBe(1);
    expect(JSON.parse(decodeURIComponent(new URL(calls[0].url).searchParams.get("sites")!)).length).toBe(3);
    const one = parse(await client.callTool({ name: "hicv_get_points_cost", arguments: { resort: "orange-lake-resort", checkIn: "2027-03-08", nights: 3 } }));
    expect(one.resort).toBe("orange-lake-resort");
    expect(one.multipleResorts).toBeNull();
  });

  it("club_benefits from account-timeshare-contracts", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_club_benefits", arguments: {} }));
    expect(r.accounts[0].clubBenefits.length).toBe(2);
    expect(r.accounts[0].clubBenefits[0]).toHaveProperty("allocatedUpgrades");
    const call = portalCalls().find((c) => c.url.includes("account-timeshare-contracts"))!;
    expect(call.method).toBe("POST");
    expect(Array.isArray(JSON.parse(call.body!).timeshareAccounts)).toBe(true);
  });

  it("exchange_partner_accounts sends the account collection", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_exchange_partner_accounts", arguments: {} }));
    expect(r.accounts.length).toBe(7);
    expect(r.accounts.map((a: any) => a.program)).toContain("RCI");
    expect(r.accounts.find((a: any) => a.program === "IHG").tierLevel).toBeNull();
    const call = portalCalls().find((c) => c.url.includes("account-exchange-and-partner"))!;
    expect(Array.isArray(JSON.parse(call.body!).accountCollection.timeshareAccounts)).toBe(true);
  });

  it("ihg_transfer_summary omits member names", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_ihg_transfer_summary", arguments: {} }));
    expect(r.summary.ihgMembers.length).toBe(2);
    expect(JSON.stringify(r)).not.toMatch(/firstName|lastName|Test/);
    const call = portalCalls().find((c) => c.url.includes("account-ihg-transfer-point-summaries"))!;
    expect(new URL(call.url).searchParams.get("accountID")).toBeTruthy();
  });

  it("account_status uses accountId", async () => {
    const r = parse(await client.callTool({ name: "hicv_get_account_status", arguments: {} }));
    expect(r.accounts).toEqual([{ isDelinquent: false }]);
    const call = portalCalls().find((c) => c.url.includes("delinquency-status"))!;
    expect(new URL(call.url).searchParams.has("accountId")).toBe(true);
  });

  it("new tools return null when the source lacks the data", async () => {
    const mm = makeMock({ now: () => Date.now(), portal: (c) => (/account-timeshare-contracts|account-exchange-and-partner|ihg-transfer-point-summaries|delinquency-status/.test(c.url) ? new Response("{}", { status: 200 }) : undefined) });
    const { client: c2 } = await connect(mm.fetchImpl);
    expect(parse(await c2.callTool({ name: "hicv_get_club_benefits", arguments: {} }))).toEqual({ accounts: null });
    expect(parse(await c2.callTool({ name: "hicv_get_exchange_partner_accounts", arguments: {} }))).toEqual({ accounts: null });
    expect(parse(await c2.callTool({ name: "hicv_get_ihg_transfer_summary", arguments: {} }))).toEqual({ summary: null });
    expect(parse(await c2.callTool({ name: "hicv_get_account_status", arguments: {} }))).toEqual({ accounts: null });
  });

  it("never calls write endpoints", async () => {
    for (const name of ["hicv_list_resorts", "hicv_list_payments", "hicv_get_points_balance", "hicv_get_club_benefits", "hicv_get_exchange_partner_accounts", "hicv_get_ihg_transfer_summary", "hicv_get_account_status"]) await client.callTool({ name, arguments: {} });
    const urls = m.calls.map((c) => c.url).join(" ");
    expect(urls).not.toMatch(/inventory-holds|account-bookings|delete-reservation|modify-reservation|points-extension|points-transfer-pricing|ihg-points-transfer|account-connect|account-usage-years/);
  });

  it("surfaces portal errors as tool errors", async () => {
    const mm = makeMock({ now: () => Date.now(), portal: (c) => (c.url.includes("account-points-available") ? new Response("", { status: 500 }) : undefined) });
    const { client: c2 } = await connect(mm.fetchImpl);
    const r: any = await c2.callTool({ name: "hicv_get_points_balance", arguments: {} });
    expect(r.isError).toBe(true);
    expect(parse(r).cause).toBe("http_error");
  });
});

describe("env file", () => {
  it("loads .env without overriding existing values", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hicv-env-"));
    const f = path.join(dir, ".env");
    fs.writeFileSync(f, "# comment\nHICV_TEST_A=\"one\"\nexport HICV_TEST_B='two'\nHICV_TEST_C=keep\nbroken line\n");
    const prev = process.env.HICV_ENV_FILE;
    process.env.HICV_ENV_FILE = f;
    process.env.HICV_TEST_C = "existing";
    loadDotEnv();
    expect(process.env.HICV_TEST_A).toBe("one");
    expect(process.env.HICV_TEST_B).toBe("two");
    expect(process.env.HICV_TEST_C).toBe("existing");
    process.env.HICV_ENV_FILE = path.join(dir, "missing");
    loadDotEnv();
    if (prev === undefined) delete process.env.HICV_ENV_FILE; else process.env.HICV_ENV_FILE = prev;
  });
});
