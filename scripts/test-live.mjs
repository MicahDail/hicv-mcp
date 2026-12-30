#!/usr/bin/env node
// Live, READ-ONLY smoke test. Starts the MCP server over stdio with a real MCP SDK client and calls each tool once.
// Credentials: HICV_EMAIL / HICV_PASSWORD from env, or ./.env.
// Prints only statuses, counts and key names: no names, emails, ids, amounts, balances or tokens.
// Usage: node scripts/test-live.mjs [--bin path/to/index.js] [--only tool1,tool2]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const binIdx = args.indexOf("--bin");
const bin = binIdx >= 0 ? path.resolve(args[binIdx + 1]) : path.join(here, "..", "dist", "index.js");
const onlyIdx = args.indexOf("--only");
const only = onlyIdx >= 0 ? args[onlyIdx + 1].split(",") : null;
const cwd = binIdx >= 0 ? path.dirname(path.dirname(bin)) : path.join(here, "..");
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "hicv-live-"));
const envFile = path.join(here, "..", ".env");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin],
  cwd,
  env: { ...process.env, HICV_ENV_FILE: process.env.HICV_ENV_FILE || envFile, HICV_CACHE_FILE: process.env.HICV_CACHE_FILE || path.join(cacheDir, "cache.json") },
  stderr: "pipe",
});
const client = new Client({ name: "hicv-mcp-live-test", version: "0.1.0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log("bin: " + bin);
console.log("Server exposes " + tools.length + " tools: " + tools.map((t) => t.name).join(", "));

const shape = (v, depth = 0) => {
  if (Array.isArray(v)) return "array[" + v.length + "]" + (v.length && depth < 2 ? " of " + shape(v[0], depth + 1) : "");
  if (v && typeof v === "object") return "{" + Object.keys(v).join(",") + "}";
  return v === null ? "null" : typeof v;
};

const today = new Date();
const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 3, 1)).toISOString().slice(0, 10);
const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 3 + 1, 0)).toISOString().slice(0, 10);
const multiStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 4, 1)).toISOString().slice(0, 10);
const multiCheckIn = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 4, 5)).toISOString().slice(0, 10);
const checkIn = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 3, 8)).toISOString().slice(0, 10);

const plan = [
  ["hicv_healthcheck", {}],
  ["hicv_list_resorts", {}],
  ["hicv_search_availability", { resort: "orange-lake-resort", startDate: start, endDate: end, nights: 3 }],
  ["hicv_get_points_cost", { resort: "orange-lake-resort", checkIn, nights: 3 }],
  ["hicv_get_points_balance", {}],
  ["hicv_get_points_ledger", {}],
  ["hicv_get_ownership", {}],
  ["hicv_list_reservations", { status: "upcoming" }],
  ["hicv_list_reservations", { status: "recent" }],
  ["hicv_list_reservations", { status: "all" }],
  ["hicv_list_payments", {}],
  ["hicv_search_availability", { resort: ["orange-lake-resort", "smoky-mountain-resort", "panama-city-beach"], startDate: multiStart, nights: 3, __label: "multi" }],
  ["hicv_get_points_cost", { resort: ["orange-lake-resort", "smoky-mountain-resort", "panama-city-beach"], checkIn: multiCheckIn, nights: 3, __label: "multi" }],
  ["hicv_get_club_benefits", {}],
  ["hicv_get_exchange_partner_accounts", {}],
  ["hicv_get_ihg_transfer_summary", {}],
  ["hicv_get_account_status", {}],
];

let failures = 0;
for (const [name, a] of plan) {
  if (only && !only.includes(name)) continue;
  const t0 = Date.now();
  const label = a.__label ? " (" + a.__label + "-resort list)" : "";
  const sendArgs = { ...a };
  delete sendArgs.__label;
  try {
    const r = await client.callTool({ name, arguments: sendArgs });
    const j = JSON.parse(r.content[0].text);
    const ms = Date.now() - t0;
    if (r.isError) {
      failures++;
      console.log("FAIL " + name + label + " " + JSON.stringify(a.status ?? "") + " cause=" + j.cause + " step=" + j.step + " msg=" + j.message + " (" + ms + " ms)");
      if (j.cause === "bot_blocked") break;
      continue;
    }
    const extra = [];
    if (name === "hicv_healthcheck") extra.push("ok=" + j.ok, "profileLoaded=" + j.profileLoaded, "signedIn=" + j.session?.signedIn, "stats=" + JSON.stringify(j.stats));
    if (name === "hicv_list_resorts") extra.push("windows=" + j.bookingWindows.length, "resortsPerOption=" + j.bookingWindows.flatMap((w) => w.options.map((o) => o.reservationSubType + ":" + o.resorts.length)).join("/"));
    if (name === "hicv_search_availability") extra.push("availableDates=" + j.availableDates.length, "distinctSites=" + new Set(j.availableDates.flatMap((d) => d.sites.map((s) => s.slug))).size, "echo=" + (j.resorts ? "resorts[" + j.resorts.length + "]" : "resort"));
    if (name === "hicv_get_points_cost") extra.push("resultType=" + j.resultType, "rooms=" + (j.rooms?.length ?? "null"), "unitTypes=" + (j.rooms ?? []).reduce((n, r) => n + r.unitTypes.length, 0), "optionsWithPoints=" + (j.rooms ?? []).reduce((n, r) => n + r.unitTypes.reduce((m, u) => m + u.options.filter((o) => typeof o.totalPointsRequired === "number").length, 0), 0), "multipleResorts=" + j.multipleResorts, "distinctVillages=" + new Set((j.rooms ?? []).map((r) => r.village)).size, "echo=" + (j.resorts ? "resorts[" + j.resorts.length + "]" : "resort"));
    if (name === "hicv_get_points_ledger") extra.push("usageYears=" + (j.accounts ?? []).reduce((n, a) => n + a.usageYears.length, 0), "usageTypes=" + [...new Set((j.accounts ?? []).flatMap((a) => a.usageYears.map((u) => u.usageType)))].join("|"));
    if (name === "hicv_get_ownership") extra.push("accounts=" + (j.accounts?.length ?? "null"), "contracts=" + (j.accounts ?? []).reduce((n, a) => n + a.contracts.length, 0), "ownedUnits=" + (j.accounts ?? []).reduce((n, a) => n + a.ownedUnits.length, 0));
    if (name === "hicv_list_reservations") extra.push("status=" + a.status, "totalRecordCount=" + j.totalRecordCount, "returned=" + j.reservations.length, "statuses=" + [...new Set(j.reservations.map((x) => x.status))].join("|"));
    if (name === "hicv_get_club_benefits") extra.push("accounts=" + (j.accounts?.length ?? "null"), "benefitYears=" + (j.accounts ?? []).reduce((n, a) => n + (a.clubBenefits?.length ?? 0), 0), "fields=" + Object.keys(j.accounts?.[0]?.clubBenefits?.[0] ?? {}).join("|"));
    if (name === "hicv_get_exchange_partner_accounts") extra.push("accounts=" + (j.accounts?.length ?? "null"), "programs=" + JSON.stringify((j.accounts ?? []).reduce((m, a) => ((m[a.program] = (m[a.program] || 0) + 1), m), {})), "withTier=" + (j.accounts ?? []).filter((a) => a.tierLevel).length);
    if (name === "hicv_get_ihg_transfer_summary") extra.push("summary=" + (j.summary === null ? "null" : "present"), "ihgMembers=" + (j.summary?.ihgMembers?.length ?? "null"), "tiers=" + (j.summary?.ihgMembers ?? []).map((m) => m.ihgTier).join("|"));
    if (name === "hicv_get_account_status") extra.push("accounts=" + (j.accounts?.length ?? "null"), "delinquentFlags=" + (j.accounts ?? []).map((a) => a.isDelinquent).join("|"));
    if (name === "hicv_list_payments") extra.push("history=" + j.history.length, "contracts=" + j.upcoming.contracts.length, "clubDues=" + j.upcoming.clubDues.length, "overdueDates=" + j.overdueDates.length, "upcomingDueDates=" + j.upcomingDueDates.length);
    console.log("OK   " + name + label + " " + extra.join(" ") + " -> " + shape(j) + " (" + ms + " ms)");
  } catch (e) {
    failures++;
    console.log("FAIL " + name + " " + (e?.message || e));
  }
}
const cache = path.join(cacheDir, "cache.json");
if (fs.existsSync(cache)) console.log("cache file written, mode " + (fs.statSync(cache).mode & 0o777).toString(8));
await client.close();
console.log(failures ? failures + " failure(s)" : "all calls succeeded");
process.exit(failures ? 1 : 0);
