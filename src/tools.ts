/**
 * All hicv_* tools. Read-only.
 *
 * One tool = one data source. A tool returns data from exactly one portal endpoint or page.
 * Some endpoints need the owner's account identifiers (account number, contract) as request
 * parameters; those are looked up from the server-rendered /account page and cached in memory,
 * but lookup data is never included in another tool's output. Tools never blend, merge or fall
 * back across sources; the calling agent combines tools.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HicvClient, addDays, parseIsoDate } from "./client.js";
import { ArgumentError, describeError } from "./errors.js";

type Any = Record<string, any>;

const ymd = (d: any): string | null => {
  if (!d || typeof d !== "object" || d.year == null) return null;
  const p = (n: any) => String(n).padStart(2, "0");
  return d.year + "-" + p(d.month) + "-" + p(d.day);
};
const num = (v: any) => (typeof v === "number" ? v : v == null ? null : Number(v));

export function mapPointsBalance(j: Any) {
  const p = j?.pointsAvailable ?? {};
  return {
    currentPoints: num(p.pointsAvailable),
    borrowablePoints: num(p.pointsAvailableToBorrow),
    rentablePoints: num(p.pointsAvailableToRent),
    expiringPoints: num(p.expiringPoints),
    expiringDate: p.expiringDate ?? null,
    bonusPoints: p.bonusPoints
      ? {
          totalPoints: num(p.bonusPoints.totalPoints),
          breakdown: (p.bonusPoints.pointsBreakdown ?? []).map((b: Any) => ({ points: num(b.points), expirationDate: b.expirationDate ?? null })),
        }
      : null,
    resortCredit: p.resortCredit ? { eliteResortCredit: num(p.resortCredit.eliteResortCredit), standardResortCredit: num(p.resortCredit.standardResortCredit) } : null,
  };
}

export function mapLedger(pp: Any) {
  const tas = pp?.accountCollection?.timeshareAccounts;
  if (!Array.isArray(tas)) return { accounts: null };
  return {
    accounts: tas.map((ta: Any) => ({
      accountType: ta.accountType ?? null,
      membershipTier: ta.membershipTier ?? null,
      pointsAvailableAllUsageYears: num(ta.pointsAvailable),
      usageYears: (ta.usageYears ?? []).map((u: Any) => ({
        usageYear: u.usageYear ?? null,
        usageType: u.usageType ?? null,
        startDate: typeof u.startDate === "string" ? u.startDate.slice(0, 10) : null,
        endDate: typeof u.endDate === "string" ? u.endDate.slice(0, 10) : null,
        pointsAllocated: num(u.pointsAllocated),
        pointsRemaining: num(u.pointsRemaining),
        transactions: (u.usageDetails ?? []).map((d: Any) => ({
          pointValue: num(d.pointValue),
          transactionDate: typeof d.transactionDate === "string" ? d.transactionDate.slice(0, 10) : null,
          linkedToReservation: !!d.reservationId,
        })),
      })),
    })),
  };
}

export function mapOwnership(pp: Any) {
  const ac = pp?.accountCollection;
  if (!ac || !Array.isArray(ac.timeshareAccounts)) return { accounts: null };
  return {
    accounts: ac.timeshareAccounts.map((ta: Any) => ({
      accountType: ta.accountType ?? null,
      homeResort: ta.homeResort ?? null,
      membershipTier: ta.membershipTier ?? null,
      contracts: (ta.contracts ?? []).map((c: Any) => ({
        resortSlug: c.resortSlug ?? null,
        contractType: c.contractType ?? null,
        contractStatus: c.contractStatus ?? null,
        frequency: c.frequency ?? null,
      })),
      ownedUnits: (ta.ownedUnits ?? []).map((u: Any) => ({
        resortSlug: u.slug ?? null,
        unitType: u.unitType ?? null,
        weekType: u.weekType ?? null,
        week: u.week ?? null,
        checkinDay: u.checkinDay ?? null,
        pointValue: num(u.pointValue),
        isLockOff: !!u.isLockOff,
        isSignature: !!u.isSignature,
      })),
    })),
    exchangeAccounts: (ac.exchangeAccounts ?? []).map((e: Any) => ({ accountType: e.accountType ?? null })),
    partnerAccounts: (ac.partnerAccounts ?? []).map((e: Any) => ({ accountType: e.accountType ?? null, tierLevel: e.tierLevel ?? null })),
  };
}

export function mapResorts(j: Any) {
  const windows = (j?.bookingWindows ?? []).map((w: Any) => {
    const opts = [...(w.clubReservationOptions ?? []), ...(w.homeAccessReservationOptions ?? []), ...(w.ownerReservationOptions ?? []), ...(w.bonusReservationOptions ?? [])];
    return {
      name: w.reservationSubType ?? null,
      displayTitle: w.displayTitle ?? null,
      options: opts.map((o: Any) => ({
        reservationType: o.reservationType ?? null,
        reservationSubType: o.reservationSubType ?? null,
        windowStart: ymd(o.startDate),
        windowEnd: ymd(o.endDate),
        bookingRanges: (o.bookingRange ?? []).map((b: Any) => ({ startDate: ymd(b.startDate), endDate: ymd(b.endDate), minimumStay: b.minimumStay ?? null, maximumStay: b.maximumStay ?? null })),
        resorts: (o.resorts ?? []).map((r: Any) => ({
          slug: r.resortSlugs ?? null,
          name: r.displayTitle ?? r.title ?? null,
          destination: r.destination?.displayTitle ?? null,
          region: r.destination?.region?.displayTitle ?? null,
          subResorts: Array.isArray(r.subResorts) ? r.subResorts : [],
        })),
      })),
    };
  });
  return { bookingWindows: windows };
}

export function mapAvailability(j: Any) {
  return {
    availableDates: (j?.availableDates ?? []).map((a: Any) => ({
      checkIn: ymd(a.startDate),
      checkOut: ymd(a.endDate),
      sites: (a.sites ?? []).map((s: Any) => ({ slug: s.slug ?? null, subResorts: s.subResorts ?? [] })),
    })),
  };
}

export function mapPointsCost(pp: Any, unitType?: string) {
  const b = pp?.accountBookingPageData;
  if (!b) return { resultType: null, rooms: null };
  const rooms = (b.data?.roomAvailabilities ?? []).map((r: Any) => ({
    accommodation: r.accommodation?.displayTitle ?? null,
    accommodationSlug: r.accommodation?.accommodationSlug ?? null,
    resort: r.accommodation?.resort?.displayTitle ?? null,
    village: r.accommodation?.resort?.resortSlugs ?? null,
    maxOccupancy: r.accommodation?.maximumOccupancy ?? null,
    eligibility: (r.roomEligibleFlags ?? []).map((f: Any) => f.displayTitle ?? f.eligibilityName),
    unitTypes: (r.availableUnitTypes ?? [])
      .filter((u: Any) => !unitType || String(u.unitTypeCode).toLowerCase() === unitType.toLowerCase() || String(u.displayTitle).toLowerCase().includes(unitType.toLowerCase()))
      .map((u: Any) => ({
        unitTypeCode: u.unitTypeCode ?? null,
        displayTitle: u.displayTitle ?? null,
        numberAvailable: u.numberAvailable ?? null,
        occupancy: u.occupancy ?? null,
        options: (u.reservationOptions ?? []).map((o: Any) => ({
          type: o.type ?? null,
          displayTitle: o.displayTitle ?? null,
          reservationSubType: o.reservationSubType ?? null,
          enabled: o.enabled ?? null,
          totalPointsRequired: num(o.points?.[0]?.totalPointsRequired),
          additionalPointsRequired: num(o.points?.[0]?.additionalPointsRequired),
          pointsAvailable: num(o.points?.[0]?.pointsAvailable),
          cashFees: (o.pricing?.ratesAndFees ?? []).map((f: Any) => ({ description: f.description ?? null, type: f.type ?? null, amount: num(f.amount) })),
          pointsDrawnFrom: (o.consumedUsageDetails ?? []).map((c: Any) => ({ usageYear: c.usageYear ?? null, consumeType: c.consumeType ?? null, pointValue: num(c.pointValue), borrowed: !!c.isBorrowed, rented: !!c.isRented })),
        })),
      })),
  }));
  return {
    resultType: b.type ?? null,
    multipleResorts: typeof b.hasMultipleResorts === "boolean" ? b.hasMultipleResorts : null,
    checkIn: ymd(b.searchRangeStart),
    checkOut: ymd(b.searchRangeEnd),
    rooms: unitType ? rooms.filter((r: Any) => r.unitTypes.length) : rooms,
  };
}

export function mapReservations(j: Any) {
  return {
    pageNumber: j?.pageNumber ?? null,
    pageSize: j?.pageSize ?? null,
    totalPages: j?.totalPages ?? null,
    totalRecordCount: j?.totalRecordCount ?? null,
    reservations: (j?.results ?? []).map((r: Any) => ({
      confirmationNumber: r.confirmationNumber ?? null,
      status: r.status ?? null,
      reservationSubType: r.reservationSubType ?? null,
      resortName: r.resortName ?? null,
      resortSlug: r.resortSlug ?? null,
      unitType: r.unitTypeDisplayName ?? (Array.isArray(r.unitType) ? r.unitType.join(", ") : r.unitType ?? null),
      checkIn: ymd(r.checkInDate),
      checkOut: ymd(r.checkOutDate),
      numberOfNights: r.numberOfNights ?? null,
      points: num(r.points),
      bookedOn: ymd(r.dateCreated),
      hasPointShield: r.hasPointShield ?? null,
    })),
  };
}

const payLine = (p: Any) =>
  p
    ? { paymentAmount: num(p.paymentAmount), dueDate: ymd(p.paymentDueDate), autoPay: p.autoPay ?? null, overdue: p.overdue ?? null }
    : null;

export function mapPayments(j: Any) {
  const up = j?.upcomingPayments ?? {};
  return {
    upcoming: {
      contracts: (up.contracts ?? []).map((c: Any) => ({
        title: c.title ?? null,
        maintenance: payLine(c.maintenance),
        mortgage: c.mortgage ? { ...payLine(c.mortgage), canRequestPayoff: c.mortgage.canRequestPayoff ?? null } : null,
      })),
      clubDues: (up.clubDues ?? []).map((d: Any) => ({ ...payLine(d), tier: d.tier ?? null })),
    },
    history: (j?.paymentHistory ?? []).map((h: Any) => ({ date: ymd(h.date), description: h.description ?? null, amountPaid: num(h.amountPaid) })),
    overdueDates: (j?.nonzeroPaymentDates?.overdueDates ?? []).map(ymd),
    upcomingDueDates: (j?.nonzeroPaymentDates?.upcomingDueDates ?? []).map(ymd),
  };
}

export const MAX_RESORTS = 15;

/** resort may be one slug or a list (portal limit 15). Returns the list plus whether the caller passed a single string. */
export function resortList(resort: unknown): { list: string[]; single: boolean } {
  const single = typeof resort === "string";
  const list = (single ? [resort as string] : Array.isArray(resort) ? resort : []).map((r) => String(r).trim()).filter(Boolean);
  if (!list.length) throw new ArgumentError("resort must be a resort slug or a non-empty list of resort slugs");
  const uniq = [...new Set(list)];
  if (uniq.length > MAX_RESORTS) throw new ArgumentError("At most " + MAX_RESORTS + " resorts per search (the portal's own limit)");
  return { list: uniq, single };
}
const resortParam = () =>
  z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1).max(MAX_RESORTS)])
    .describe("One resort slug, or a list of up to 15 slugs searched in one request, e.g. orange-lake-resort (see hicv_list_resorts)");


export function mapClubBenefits(j: Any) {
  const opts = j?.bookingAccountOptions;
  if (!Array.isArray(opts)) return { accounts: null };
  return {
    accounts: opts.map((o: Any) => ({
      accountType: o.accountType ?? null,
      membershipTier: o.membershipTier ? { tier: o.membershipTier.tswTierType ?? null, displayText: o.membershipTier.displayTierTextOverride ?? null, unlimitedClubUpgrades: o.membershipTier.unlimitedClubUpgrades ?? null } : null,
      clubBenefits: Array.isArray(o.clubBenefits)
        ? o.clubBenefits.map((b: Any) => ({
            usageYear: b.usageYear ?? null,
            allocatedCompStays: num(b.allocatedCompStays),
            usedCompStays: num(b.usedCompStays),
            allocatedCompNights: num(b.allocatedCompNights),
            usedCompNights: num(b.usedCompNights),
            allocatedUpgrades: num(b.allocatedUpgrades),
            usedUpgrades: num(b.usedUpgrades),
          }))
        : null,
    })),
  };
}

export function mapExchangePartners(j: Any) {
  const list = j?.exchangeAndPartnerAccounts;
  if (!Array.isArray(list)) return { accounts: null };
  return {
    accounts: list.map((e: Any) => ({ program: e.accountType ?? null, accountNumber: e.accountNumber ?? null, tierLevel: e.tierLevel === undefined || e.tierLevel === "" ? null : e.tierLevel })),
  };
}

export function mapIhgTransferSummary(j: Any) {
  const s = j?.ihgTransferPointSummaries;
  if (!s || typeof s !== "object") return { summary: null };
  return {
    summary: {
      pointsEligibleToTransfer: num(s.pointsEligibleToTransfer),
      minPointsToTransfer: num(s.minPointsToTransfer),
      pointsAvailableToBorrow: num(s.pointsAvailableToBorrow),
      isDelinquent: s.isDelinquent ?? null,
      ihgMembers: Array.isArray(s.userInfo) ? s.userInfo.map((u: Any) => ({ ihgTier: u.ihgTier ?? null, ihgMemberSince: u.ihgMemberSince ?? null, ihgMembershipId: u.ihgMembershipId ?? null })) : null,
    },
  };
}

export function mapAccountStatus(j: Any) {
  const list = j?.delinquency;
  if (!Array.isArray(list)) return { accounts: null };
  return { accounts: list.map((d: Any) => ({ isDelinquent: d.isDelinquent ?? null })) };
}

export const RESERVATION_STATUSES: Record<string, string> = {
  upcoming: "inhouse,pending",
  recent: "complete",
  all: "inhouse,pending,complete",
};

export function registerTools(server: McpServer, client: HicvClient) {
  const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
  const wrap =
    <T>(fn: (args: T) => Promise<unknown>) =>
    async (args: T) => {
      try {
        return ok(await client.run(() => fn(args ?? ({} as T))));
      } catch (e) {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(describeError(e)) }] };
      }
    };
  const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const dateStr = (name: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, name + " must be YYYY-MM-DD");

  server.registerTool(
    "hicv_healthcheck",
    { title: "Health check", description: "Signs in if needed and checks the session with GET /api/user-profile. Returns sign-in state, token expiry and request counters. No personal data.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const before = client.logins;
      await client.ensureSession();
      const p = await client.userProfile();
      return { ok: !!p && typeof p === "object", profileLoaded: !!p?.userID, session: client.sessionInfo(), loggedInThisCall: client.logins > before, cacheFile: client.cfg.cacheFile ? "configured" : "none", stats: client.stats() };
    }),
  );

  server.registerTool(
    "hicv_list_resorts",
    { title: "List resorts", description: "Resorts this owner can book, grouped by booking window (Open Access, Resort Access, Home Access), with each window's date range and stay limits. Source: GET /api/booking-window.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/booking-window?accountID=" + encodeURIComponent(a.accountNumber) + "&accountType=" + encodeURIComponent(a.accountType) + "&isMockingServiceCall=false", { page: "/account/trips" });
      return mapResorts(j);
    }),
  );

  server.registerTool(
    "hicv_search_availability",
    {
      title: "Search availability",
      description: "Available check-in dates at one resort, or at up to 15 resorts in one request, for a stay length, within a date range (defaults to one calendar month from startDate). Source: POST /api/booking-availabilities-v1. Does not include points cost; use hicv_get_points_cost.",
      inputSchema: {
        resort: resortParam(),
        startDate: dateStr("startDate").describe("First check-in date to consider, YYYY-MM-DD"),
        endDate: dateStr("endDate").optional().describe("Last check-in date to consider, YYYY-MM-DD (default: end of startDate's month)"),
        nights: z.number().int().min(1).max(90).describe("Length of stay in nights"),
        guests: z.number().int().min(1).max(12).optional().describe("Number of guests (default 2)"),
        reservationSubType: z.string().optional().describe("Booking window type (default 'Open Access'; e.g. 'Resort Access')"),
        accessibleOnly: z.boolean().optional().describe("Only ADA-accessible units (default false)"),
      },
      annotations: RO,
    },
    wrap(async ({ resort, startDate, endDate, nights, guests, reservationSubType, accessibleOnly }: Any) => {
      const s = parseIsoDate(startDate, "startDate");
      let end = endDate;
      if (!end) {
        const last = new Date(Date.UTC(s.year, s.month, 0));
        end = last.toISOString().slice(0, 10);
      }
      parseIsoDate(end, "endDate");
      if (end < startDate) throw new ArgumentError("endDate must not be before startDate");
      const { list, single } = resortList(resort);
      const a = await client.accountContext();
      const body = {
        accountID: a.accountNumber,
        sites: encodeURIComponent(JSON.stringify(list.map((slug) => ({ slug, subResorts: [] })))),
        reservationType: "GlobalAccs",
        reservationSubType: reservationSubType ?? "Open Access",
        startDate: JSON.stringify(s),
        endDate: JSON.stringify(parseIsoDate(end, "endDate")),
        lengthOfStay: nights,
        numberOfGuests: guests ?? 2,
        isADA: !!accessibleOnly,
        isSearchSCRoomTypesOnly: false,
      };
      const j = await client.portalJson("/api/booking-availabilities-v1", { body, page: "/account/trips" });
      return { ...(single ? { resort } : { resorts: list }), startDate, endDate: end, nights, guests: guests ?? 2, reservationSubType: reservationSubType ?? "Open Access", ...mapAvailability(j) };
    }),
  );

  server.registerTool(
    "hicv_get_points_cost",
    {
      title: "Points cost by unit type",
      description: "Unit types available at one resort, or at up to 15 resorts in one load, for one stay (check-in to check-out) with the points required for each. Source: the server-rendered /account/booking results page. Read-only search; nothing is held or booked.",
      inputSchema: {
        resort: resortParam(),
        checkIn: dateStr("checkIn"),
        checkOut: dateStr("checkOut").optional().describe("Check-out date, YYYY-MM-DD (use this or nights)"),
        nights: z.number().int().min(1).max(90).optional().describe("Nights, if checkOut is not given"),
        adults: z.number().int().min(1).max(12).optional().describe("Default 2"),
        children: z.number().int().min(0).max(12).optional().describe("Default 0"),
        unitType: z.string().optional().describe("Filter results locally by unit type code or name, e.g. 2BD"),
        reservationSubType: z.string().optional().describe("Default 'Open Access'"),
      },
      annotations: RO,
    },
    wrap(async ({ resort, checkIn, checkOut, nights, adults, children, unitType, reservationSubType }: Any) => {
      parseIsoDate(checkIn, "checkIn");
      let co = checkOut;
      if (!co && nights) co = addDays(checkIn, nights);
      if (!co) throw new ArgumentError("Give checkOut or nights");
      parseIsoDate(co, "checkOut");
      if (co <= checkIn) throw new ArgumentError("checkOut must be after checkIn");
      const { list, single } = resortList(resort);
      const a = await client.accountContext();
      const ad = adults ?? 2;
      const ch = children ?? 0;
      const q = new URLSearchParams({
        sites: encodeURIComponent(JSON.stringify(list.map((slug) => ({ slug, subResorts: [] })))),
        reservationType: "GlobalAccs",
        reservationSubType: reservationSubType ?? "Open Access",
        searchRangeStart: checkIn,
        searchRangeEnd: co,
        numberOfGuests: String(ad + ch),
        isADA: "false",
        accountID: a.accountNumber,
        ownerId: a.ownerId,
        contractNumber: a.contractNumber,
        accountType: a.accountType,
        contractType: a.contractType,
        adults: String(ad),
        children: String(ch),
        isSearchSCRoomTypesOnly: "false",
      });
      const pp = await client.pageProps("/account/booking?" + q.toString());
      return { ...(single ? { resort } : { resorts: list }), checkIn, checkOut: co, adults: ad, children: ch, ...mapPointsCost(pp, unitType) };
    }),
  );

  server.registerTool(
    "hicv_get_points_balance",
    { title: "Points balance", description: "Current points, borrowable and rentable points, expiring points and date, bonus points with expiration dates, and resort credit. Source: GET /api/account-points-available.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/account-points-available?accountId=" + encodeURIComponent(a.accountNumber) + "&detailedResponse=true");
      return mapPointsBalance(j);
    }),
  );

  server.registerTool(
    "hicv_get_points_ledger",
    { title: "Points ledger by usage year", description: "Per-usage-year point allocations and remaining points, with usage type (Regular, bonus, extended expiring points, transfers) and use-by dates. The portal has no field named 'banked'; this ledger is the closest view. Source: the server-rendered /account page (accountCollection).", inputSchema: {}, annotations: RO },
    wrap(async () => mapLedger(await client.pageProps("/account"))),
  );

  server.registerTool(
    "hicv_get_ownership",
    { title: "Ownership summary", description: "Ownership accounts, contracts (resort, type, status), owned units (unit type, week type, point value) and linked exchange/partner program types. Source: the server-rendered /account page (accountCollection).", inputSchema: {}, annotations: RO },
    wrap(async () => mapOwnership(await client.pageProps("/account"))),
  );

  server.registerTool(
    "hicv_list_reservations",
    {
      title: "List reservations",
      description: "Reservations by status: upcoming (in-house and pending), recent (completed), or all (one request with all three statuses). Source: POST /api/account-reservations-v2.",
      inputSchema: {
        status: z.enum(["upcoming", "recent", "all"]).optional().describe("Default upcoming"),
        pageNumber: z.number().int().min(1).optional().describe("Default 1"),
        pageSize: z.number().int().min(1).max(100).optional().describe("Default 50"),
      },
      annotations: RO,
    },
    wrap(async ({ status, pageNumber, pageSize }: Any) => {
      const st = status ?? "upcoming";
      const j = await client.portalJson("/api/account-reservations-v2", { body: { query: { reservationStatuses: RESERVATION_STATUSES[st], pageNumber: pageNumber ?? 1, pageSize: pageSize ?? 50 } }, page: "/account/ownership" });
      return { status: st, ...mapReservations(j) };
    }),
  );

  server.registerTool(
    "hicv_list_payments",
    { title: "Payments and maintenance fees", description: "Upcoming maintenance fees, mortgage and club dues (amount, due date, autopay, overdue), payment history, and overdue/upcoming due dates. Source: POST /api/account-payments.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/account-payments", { body: { query: {}, body: { timeshareAccounts: a.timeshareAccounts } }, page: "/account/payments" });
      return mapPayments(j);
    }),
  );

  server.registerTool(
    "hicv_get_club_benefits",
    { title: "Club benefits", description: "Club benefits per usage year: complimentary stays, complimentary nights and upgrades, allocated vs used, plus membership tier. Source: POST /api/account-timeshare-contracts (clubBenefits). Returns null clubBenefits when the account has none.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/account-timeshare-contracts", { body: { timeshareAccounts: a.timeshareAccounts }, page: "/account" });
      return mapClubBenefits(j);
    }),
  );

  server.registerTool(
    "hicv_get_exchange_partner_accounts",
    { title: "Exchange and partner accounts", description: "Linked exchange and partner program accounts (for example RCI, Interval International, IHG) with program, membership number and tier. Source: POST /api/account-exchange-and-partner.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/account-exchange-and-partner", { body: { accountCollection: a.accountCollection }, page: "/account" });
      return mapExchangePartners(j);
    }),
  );

  server.registerTool(
    "hicv_get_ihg_transfer_summary",
    { title: "IHG points transfer summary", description: "Read-only summary for transferring club points to IHG: points eligible to transfer, minimum to transfer, borrowable points, delinquency flag, and linked IHG memberships with tier. Source: GET /api/account-ihg-transfer-point-summaries. Does not transfer anything.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/account-ihg-transfer-point-summaries?accountID=" + encodeURIComponent(a.accountNumber), { page: "/account" });
      return mapIhgTransferSummary(j);
    }),
  );

  server.registerTool(
    "hicv_get_account_status",
    { title: "Account status (past due)", description: "Whether each ownership account is delinquent (past due). Source: GET /api/delinquency-status?accountId=<account>.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const a = await client.accountContext();
      const j = await client.portalJson("/api/delinquency-status?accountId=" + encodeURIComponent(a.accountNumber), { page: "/account" });
      return mapAccountStatus(j);
    }),
  );
}
