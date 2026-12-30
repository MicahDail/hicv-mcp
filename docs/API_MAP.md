# Holiday Inn Club Vacations owner portal: private API map

Unofficial notes on the private endpoints the holidayinnclub.com owner portal (a Next.js app) uses. HICV publishes no public owner API. Everything here comes from one captured browser session (`capture/hicv-session-1.har`, 437 entries, recorded 2026-12-29 15:35–15:38 CT) plus the JavaScript bundles saved inside that capture. No live requests were made to holidayinnclub.com for this map, except one attempt to download the public login-page bundles, which Akamai answered with `403 Access Denied`.

Status labels:

- **observed**: present in the HAR (request and response captured).
- **inferred**: deduced from the portal's JavaScript, from response contents, or from standard Okta behavior; not directly visible in the HAR.
- **needs-live-check**: cannot be settled from this capture (usually because cookies and auth headers were stripped).

The HAR has no `Cookie`, `Set-Cookie` or `Authorization` headers and empty `cookies` arrays on every entry, so the cookie side of authentication is inferred. Note: despite being described as sanitized, the capture still contains the plaintext password (Okta `/api/v1/authn` request), the Okta `sessionToken`, the access token (inside the SSR `__NEXT_DATA__` / `_next/data` payloads as `requestCookies.oktaUser.token`), and owner PII. Keep `capture/` private and never commit it.

Base URLs:

- Portal and its `/api/*` routes: `https://www.holidayinnclub.com`
- Okta org: `https://orangelake.okta.com`, custom authorization server `aus26y4sx5AeQV2AN2p7`

## Login flow

Summary: Okta Sign-In Widget embedded on `https://www.holidayinnclub.com/login` → Okta Authentication API (`/api/v1/authn`) → OIDC implicit flow (`response_type=token`, `response_mode=okta_post_message`, no PKCE) → the page stores the access token in a first-party cookie named `okta-user` → every portal request carries that cookie. There is no `/token` exchange and no refresh token.

Public client configuration (observed in the `/account` HTML `__NEXT_DATA__` runtime config): `oktaBaseUrl = https://orangelake.okta.com`, `oktaClientID = oktaWidgetClientID = 0oa8r2fghdkfEwVDf2p7`, `oktaAuthorizationServerID = aus26y4sx5AeQV2AN2p7`. Feature flags `oktaIntegration: true`, `oktaUserAccounts: true`, `enableOktaPasswordLessFeature: false`.

### Steps

1. **Login page** `GET https://www.holidayinnclub.com/login` (**inferred**; the document itself is not in the capture, which starts with the page already loaded). It renders the Okta Sign-In Widget. The bundles it loads are listed in `_buildManifest.js`: `static/chunks/7a6d4736-0d75616b0c5e25b2.js`, `static/chunks/9495-3d8f36e88e663963.js`, `static/chunks/pages/login-1c3684283a75a7ec.js`; `/login/callback` uses `static/chunks/pages/login/callback-969c2c9401377962.js`. None of these bodies are in the HAR.
2. **Akamai sensor posts** `POST https://www.holidayinnclub.com/zmiqm8RZZKsKGbC1nAU98B7R/SuY5kbD0OLN0kwXa/NVNVOTdpKgY/d14EcQ/xPHg8` with `{"sensor_data":"3;0;1;0;..."}` → `201 {"success": true}`. Two of these were sent from `/login` just before the credential submit, and 53 in total across the session (**observed**). See Bot protection.
3. **Credential check** (**observed**): `POST https://orangelake.okta.com/api/v1/authn`
   - Preflight `OPTIONS` first (requests headers `content-type,x-okta-user-agent-extended`). CORS response: `access-control-allow-origin: https://www.holidayinnclub.com`, `access-control-allow-credentials: true`.
   - Headers: `content-type: application/json`, `accept: application/json`, `origin: https://www.holidayinnclub.com`, `x-okta-user-agent-extended: okta-auth-js/7.7.0 okta-signin-widget-7.21.2`.
   - Body: `{"username":"<email>","password":"<password>","options":{"warnBeforePasswordExpired":true,"multiOptionalFactorEnroll":false}}`
   - Response `200`: `{"expiresAt":"<now+5min>","status":"SUCCESS","sessionToken":"<one-time session token>","_embedded":{"user":{"id":"<okta user id>","passwordChanged":"<iso>","profile":{"login":"<email>","firstName":"<first>","lastName":"<last>","locale":"en_US","timeZone":"<tz>"}}},"_links":{"cancel":{...}}}`
   - `status: SUCCESS` means no MFA challenge was required for this login. Other possible statuses (`MFA_REQUIRED`, `MFA_CHALLENGE`, `PASSWORD_EXPIRED`, `LOCKED_OUT`) were not observed.
   - Rate-limit headers on Okta: `x-rate-limit-limit: 600`, `x-rate-limit-remaining: 577`.
   - The `sessionToken` is valid for about 5 minutes (`expiresAt`).
4. **Token via implicit flow** (**observed**): `GET https://orangelake.okta.com/oauth2/aus26y4sx5AeQV2AN2p7/v1/authorize`
   - Query: `client_id=0oa8r2fghdkfEwVDf2p7`, `nonce=<random>`, `prompt=none`, `redirect_uri=https://www.holidayinnclub.com/login/callback`, `response_mode=okta_post_message`, `response_type=token`, `sessionToken=<sessionToken from step 3>`, `state=<random>`, `scope=openid email`.
   - No `code_challenge`, so no PKCE (PKCE belongs to the code flow; this is implicit).
   - `sec-fetch-dest: iframe`, so the widget loads this in a hidden iframe and receives the result by `postMessage` (`okta_post_message`).
   - Response `200 text/html`, 2609 bytes, **body not saved in the HAR**. It is expected to be the Okta postMessage page carrying `#access_token=...&token_type=Bearer&expires_in=3600&scope=openid email&state=...` (**inferred**).
   - Rate-limit headers: `x-rate-limit-limit: 2000`.
5. **Session cookie on holidayinnclub.com** (**inferred** from the portal JS and from SSR data):
   - The portal's cookie helper maps `oktaUser` → cookie name `okta-user`. The value is `JSON.stringify({token, accessTokenExpiresAt, isAccountConnected, profile})`, URL-encoded by the `cookie` library, with options `path: "/"`, `sameSite: "strict"`, `expires: <accessTokenExpiresAt>`.
   - `token` is the Okta access token (JWT). `accessTokenExpiresAt` is Unix **seconds**.
   - `profile` holds `userID`, `emailAddress`, `firstName`, `lastName`, `phoneNumber`, `streetAddress`, `city`, `state`, `zipCode`, `countryCode` (and optionally `customerID`).
   - The SSR page props (`/_next/data/<buildId>/account.json` and `/account` HTML) echo the parsed cookie back as `pageProps.requestCookies.oktaUser`, which confirms the cookie's contents. The code that writes the cookie lives in the login bundles, which are not in the capture, so whether the browser writes it with `document.cookie` or the server sets it is **needs-live-check**. Either way a non-browser client can simply send it.
   - No request to a holidayinnclub token or session endpoint appears between the authorize call and the first authenticated call (`GET /api/user-profile`), so there is no server-side token exchange visible.
6. **Authenticated calls** (**observed**): `GET /api/user-profile` (referer `/login`), then client navigation to `/_next/data/aAzXObmTeuaX8H3TVoeKm/account.json`. All `/api/*` calls send `x-client-url: <current page URL>`; the JS API wrapper adds it to every call. Whether it is required is **needs-live-check**.

### Access token (observed by decoding the JWT in the SSR payload)

- Header: `alg: RS256`.
- Claims: `iss = https://orangelake.okta.com/oauth2/aus26y4sx5AeQV2AN2p7`, `aud = mulesoft`, `cid = 0oa8r2fghdkfEwVDf2p7`, `scp = ["openid","email"]`, `uid`, `sub`, `ver`, `jti`, `iat`, `exp`, `auth_time`, plus custom claims `Client_Credential` and `IsOwner`.
- Lifetime: `exp - iat = 3600 s` (1 hour). `accessTokenExpiresAt` in the cookie equals `exp`.
- `aud = mulesoft` suggests the `/api/*` routes proxy to a MuleSoft backend that validates this token (**inferred**).

### Refresh and expiry

- Implicit flow issues no refresh token, and none appears anywhere (**observed absence**).
- The portal JS computes a session-expiry time from `oktaUser.accessTokenExpiresAt` and treats the user as signed in when `cookies.oktaUser` exists (**observed** in `_app`).
- Renewal options for a headless client (**inferred**): re-run steps 3–5 with the stored username and password when the token is within a few minutes of `exp`; or, if Okta set its own session cookie (`sid`) on `orangelake.okta.com` during `/authorize`, call `/authorize` again with `prompt=none` and no `sessionToken`. The Okta cookies are stripped from the HAR, so the second option is **needs-live-check**.
- CSRF: no CSRF token was seen on any `/api/*` request. The `okta-user` cookie is `sameSite: strict`, which limits cross-site sending (**inferred** from JS).

### Headless login from Node: difficulty

Moderate. Steps 3 and 4 are plain HTTPS calls that a Node `fetch` can reproduce: `POST /api/v1/authn`, then `GET /authorize?...&response_mode=okta_post_message&response_type=token&sessionToken=...`, then parse `access_token` out of the returned HTML (it appears in the postMessage payload). Then build the `okta-user` cookie value as above and send `Cookie: okta-user=<urlencoded JSON>` on portal requests. Risks:

- Akamai Bot Manager sits in front of holidayinnclub.com (see below). A plain Node client fetching public static JS got `403 Access Denied` from Akamai, so `/api/*` calls from Node may also be challenged. **needs-live-check.**
- MFA: none was required this time, but if the account has MFA enrolled, `/authn` returns `MFA_REQUIRED` and a headless flow would need an interactive step.
- Okta may apply its own bot or rate controls on repeated `/authn` calls (limit 600 per window seen).

## Common request details

- `/api/*` calls are same-origin XHR: `accept: application/json, text/plain, */*`, `x-client-url: https://www.holidayinnclub.com/<page>`, and for POST `content-type: application/json`, `origin: https://www.holidayinnclub.com`.
- Next.js data requests: `GET /_next/data/<buildId>/<page>.json`, header `x-nextjs-data: 1`. `<buildId>` was `aAzXObmTeuaX8H3TVoeKm` in this capture and changes on every site deploy. The same data is embedded in the page HTML as `<script id="__NEXT_DATA__">`, so `GET /account` (HTML) is a buildId-independent fallback (**inferred**).
- Several POST endpoints take their parameters inside the JSON body under a `query` key, e.g. `{"query":{...}}`, rather than in the URL.
- Some POST endpoints expect the account's `timeshareAccounts` / `accountCollection` object, which the SSR `/account` page provides in `pageProps.accountCollection`. So the flow is: load `/account` (SSR data) → reuse `accountCollection` as the POST body.

## Data endpoints

### 1. Account collection (SSR) — `GET /_next/data/<buildId>/account.json` (observed)

Also in `GET /account` HTML `__NEXT_DATA__`. This is the source of the account number, contracts, owned units and per-usage-year point ledger.

`pageProps.accountCollection`:

```
{
  timeshareAccounts: [{
    accountType: "club", contracts: [{ contractNumber: string, contractID: int, ownerId: int,
      contractStatus: "Complete", siteID: int, resortSlug: string, contractType: "GlobalAccess", frequency: "Annual" }],
    homeResort: string, accountNumber: int,
    isSilverleafOwner: bool, isBonusTimeEligible: bool, isSignature: bool, isResidence: bool,
    pointsAvailable: int,          // sum of pointsRemaining across ALL usage years, including future years and bonus
    daysAvailable: int, isInternational: bool, clubCaribe: [],
    ownedUnits: [{ contractID, unitNumber, unitType, pointValue, week, weekType ("Fixed"|"Trust"), checkinDay?, hoa, building, soldInventoryID, isLockOff, isSignature, slug }],
    usageYears: [{ usageYearID, soldInventoryID, usageYear: int, startDate: iso, endDate: iso,
      pointsAllocated: int, pointsRemaining: int, daysAllocated, daysRemaining,
      usageType: "Regular" | "Bonus Points SB1" | "Expiring Pts Extend" | "Transfer" | ...,
      usagePriority: int,
      usageDetails: [{ usageDetailId, reservationId (0 if not a reservation), daysUsed, pointValue, transactionDate }] }],
    membershipTier: string, hasBonusTime: bool
  }],
  exchangeAccounts: [{ accountNumber, accountType (e.g. "RCI") }],
  partnerAccounts: [{ accountNumber, accountType (e.g. "IHG"), tierLevel }]
}
```

Also in `pageProps`: `requestCookies.oktaUser` (see login), `isAccountConnected`, `featureFlags`, `countries`.

Usage-year semantics (**inferred** from dates and arithmetic): each contract gets a `Regular` allocation per `usageYear`, usable from Jan 1 of that year until Dec 31 of the following year. `Expiring Pts Extend` is a prior-year balance whose use-by date was extended (a points extension). `Bonus Points SB1` is bonus points with their own window. `Transfer` rows record points moved out. No field named "banked" exists anywhere in the capture.

### 2. `POST /api/account-timeshare-contracts` (observed)

- Body: `{"timeshareAccounts": <accountCollection.timeshareAccounts>}`
- Response: `decoratedTimeshareContracts[]` (contract fields plus `displayText`, `timeshareAccountNumber`, `hoaCode`, `hoaSlug`, `resortName`, `resortAddress`, `resortImage`, `unitTypes[]`, `checkInDay`, `ownerUsages[]`, flags `ownerEnabled`, `clubEnabled`, `bonusEnabled`, `useClubPointsEnabled`, `bonusAvailable`, `splashAvailable`), `hasAnyTimeshareContracts`, `displayPartnersAndProgramsLink`, `bookingAccountOptions[]` (per account: `id`, `ownerId`, `contractNumber`, `accountType`, `pointsAvailable`, `totalOwnershipPointsValue`, `dateAvailability[]` {year, usageType, endDate{day,month,year}, daysAvailable, daysAllocated}, `membershipTier` {tswTierType, ...}, `clubBenefits[]` {usageYear, allocatedCompStays, allocatedCompNights, allocatedUpgrades, usedCompStays, usedCompNights, usedUpgrades}, flags), `accountDetailsForPartner[]` {membershipId, membershipType, clubMembershipId}, `ownerBookingReservationTypes` (CMS text per account type).
- Mostly display decoration of data already in the SSR account collection.

### 3. `POST /api/account-exchange-and-partner` (observed)

- Body: `{"accountCollection": <pageProps.accountCollection>}`
- Response: `{"exchangeAndPartnerAccounts": [{"accountNumber": string, "accountType": "RCI"|"IHG"|..., "tierLevel": string}]}`

### 4. `GET /api/account-points-available?accountId=<accountNumber>&detailedResponse=true` (observed)

Response:

```
{"pointsAvailable": {
  "pointsAvailable": int,            // current usable points, excluding bonus
  "pointsAvailableToBorrow": int,    // next usage year's allocation (borrowable)
  "pointsAvailableToRent": int,      // rentable points
  "expiringDate": "YYYY-MM-DD",     // next expiry date for current points
  "expiringPoints": int,
  "bonusPoints": {"totalPoints": int, "pointsBreakdown": [{"points": int, "expirationDate": "YYYY-MM-DD"}]},
  "resortCredit": {"memberNumber": int, "eliteResortCredit": number, "standardResortCredit": number}
}}
```

In this capture `pointsAvailable` equalled the sum of `pointsRemaining` over current-window, non-bonus usage years (including the `Expiring Pts Extend` row), and `pointsAvailableToBorrow` equalled the next usage year's total `Regular` allocation and `bookingAccountOptions[].totalOwnershipPointsValue`. Treat that reconciliation as **inferred**.

### 5. `GET /api/reservation-counts` (observed)

Response: `{"reservationCount": int, "earliestReservation": {}}`. Count of upcoming reservations.

### 6. `POST /api/account-reservations-v2` (observed)

- Body: `{"query": {"reservationStatuses": "inhouse,pending" | "complete", "pageNumber": 1, "pageSize": 50}}`. The JS uses `inhouse,pending` for upcoming/in-house and `complete` for recent; it loads further pages with `pageNumber + 1`.
- Response: `{"pageNumber": int, "pageSize": int, "totalPages": int, "totalRecordCount": int, "results": [...]}`
- `results[]`: `resortImage{url}`, `resortName`, `resortSlug`, `numberOfNights`, `confirmationNumber` (int), `checkInDate` {year, month, day, hours, minutes, seconds, milliseconds}, `checkInTime` {hours,...}, `checkOutDate` {...}, `checkOutTime` {...}, `dateCreated` {...}, `address`, `unitType[]` (string), `unitTypeDisplayName`, `virtualRoomType`, `tswReservationId`, `timeshareAccountNumber`, `accountType`, `points`, `hasPointShield`, `reservationSubType` (e.g. `Upgrade`, `Instant Access`), `sfReservationId`, `isSignature`, `status` (`Complete`, ...), `isReservationInsured`, `isResidence`.
- In this capture upcoming (`inhouse,pending`) returned 0 results; `complete` returned the past stays. Cancelled reservations were not requested; whether a `cancelled` status filter works is **needs-live-check**.
- Pagination: page number + page size; stop when `pageNumber >= totalPages`.

### 7. `GET /api/my-trips-configuration` (observed)

CMS badge labels: `{"myTripsConfiguration": {"badgeConfiguration": [{"reservationSubType": string, "displayName": string}]}}`. Display only.

### 8. `GET /api/booking-window?accountID=<accountNumber>&accountType=club&isMockingServiceCall=false` (observed)

Returns the booking options and the **resort list** for this owner (223 KB, mostly CMS resort content). Response was gzip; stored base64 in the HAR.

```
{"bookingWindows": [
  {"reservationSubType": "Home Access", "displayTitle": ..., "homeAccessReservationOptions": [{
      "reservationType": "GlobalAccs", "reservationSubType": "Home Access", "startDate": {y,m,d}, "endDate": {y,m,d},
      "bookingRange": [{"startDate", "endDate", "minimumStay", "maximumStay", "checkoutIncrement"}],
      "unitDetails": [...], "resorts": [<resort CMS objects>], "skipGeneralSearch": true }]},
  {"reservationSubType": "Use Club Points", "clubReservationOptions": [
      {"reservationType": "GlobalAccs", "reservationSubType": "Open Access",   "startDate", "endDate", "bookingRange": [...], "resorts": [24 resorts]},
      {"reservationType": "GlobalAccs", "reservationSubType": "Resort Access", "startDate", "endDate", "bookingRange": [...], "resorts": [24 resorts]} ]}
]}
```

Resort CMS object (fields useful for a resort list): `resortSlugs` (slug, e.g. `orange-lake-resort`), `displayTitle`, `title`, `destination{displayTitle, destinationSlug, region{displayTitle}}`, `subResorts[]` (village names, present for multi-village resorts), `propertyCode`, `coordinates{latitude, longitude}`, `participatesInRentals`, `displayInPortal`.

Observed windows: Open Access runs from today to about 10 months out (min stay 2); Resort Access covers the farther window (min stay 7). These move over time.

### 9. `POST /api/booking-availabilities-v1` (observed)

Calendar availability: which check-in dates have availability for a stay length.

- Body:

```
{
  "accountID": "<accountNumber as string>",
  "sites": "<URL-encoded JSON: [{\"slug\":\"<resortSlug>\",\"subResorts\":[\"<village>\",...]}]>",
  "reservationType": "GlobalAccs",
  "reservationSubType": "Open Access",
  "startDate": "{\"year\":2027,\"month\":3,\"day\":1}",   // JSON string
  "endDate": "{\"year\":2027,\"month\":3,\"day\":31}",
  "lengthOfStay": 3,
  "numberOfGuests": 2,
  "isADA": false,
  "isSearchSCRoomTypesOnly": false
}
```

- Response: `{"availableDates": [{"startDate": {year, month, day}, "endDate": {year, month, day}, "sites": [{"slug": string, "subResorts": [string]}]}]}`. One entry per available check-in date; `endDate` = check-in + `lengthOfStay`; `subResorts` lists the villages with availability.
- The capture has one call per month (March and April 2027). No points in this response.
- A `GET /api/booking-availabilities` is also defined in the JS client but was not called.

### 10. Points cost by date and unit type (SSR) — `GET /_next/data/<buildId>/account/booking.json` (observed)

The search results page `/account/booking` is server-rendered; its data request carries the search:

Query parameters (observed): `sites` (double-URL-encoded JSON, same structure as above), `reservationType=GlobalAccs`, `reservationSubType=Open Access`, `searchRangeStart=YYYY-MM-DD` (check-in), `searchRangeEnd=YYYY-MM-DD` (check-out), `numberOfGuests=2`, `adults=2`, `children=0`, `isADA=false`, `accountID=<accountNumber>`, `ownerId=<accountNumber>`, `contractNumber=<a contract number>`, `accountType=club`, `contractType=GlobalAccess`, `isSearchSCRoomTypesOnly=false`. Header `x-nextjs-data: 1`.

`pageProps.accountBookingPageData`:

```
{
  type: "success" | ..., defaultMetaTitle, searchRangeStart {y,m,d}, searchRangeEnd {y,m,d},
  hasMultipleResorts: bool, bookingFlowConfiguration {...CMS...},
  pointsDashboardData: {enabledRoomSelectionPointsDashboard, availablePointsIcon},
  data: {
    roomAvailabilities: [{
      accommodation: {displayTitle, accommodationSlug, maximumOccupancy, resort{displayTitle, parentResortDisplayTitle, resortSlugs}, timeshareUnitTypeCodes[...], ...CMS...},
      availableUnitTypes: [{
        unitTypeCode, displayTitle, numberAvailable, occupancy,
        reservationOptions: [{
          reservationType, reservationSubType, type ("Regular"|"upgrade"), displayTitle ("Book with Points"|"Upgrade"),
          reservationSource, guestReservationSource, enabled,
          points: [{ totalPointsRequired: int, additionalPointsRequired: int, pointsAvailable: int }],
          pricing: {price, totalFee, totalTax, totalBeforeTaxAndFee, ratesAndFees: [{description ("Res Fee", "PointShield", ...), type ("Fee"|"optionalFee"), amount, ...}]},
          consumedUsageDetails: [{usageYear, consumeType, pointValue, isBorrowed, isRented, pointsRemaining, soldInventoryId, usageYearId, unitDetails}],
          guestsAllowed, upgrades
        }]
      }],
      upgradeAccommodations: [...], averageCostPerNight, totalCost, roomEligibleFlags: [{eligibilityName, displayTitle, mapCriteria}], images
    }],
    sites, subResorts, reservationType, reservationSubType, numberOfGuests, adults, children, accountType, contractType, ...
  }
}
```

- `points[].totalPointsRequired` is the points cost for that unit type for the searched stay (check-in to check-out). One search gives one date range; a per-date cost table needs one request per check-in date (**inferred**).
- `points[].pointsAvailable` here equalled current + bonus + borrowable points (**inferred** from arithmetic).
- `pricing` holds cash fees (reservation fee, optional PointShield, insurance), not points.
- Fallback without buildId: `GET /account/booking?<same query>` HTML and parse `__NEXT_DATA__` (**inferred**).

### 11. Payments — `POST /api/account-payment` and `POST /api/account-payments` (observed)

- `account-payment` body: `{"query": {"accountId": <accountNumber>}, "body": {"timeshareAccounts": <accountCollection.timeshareAccounts>}}`
- `account-payments` body: `{"query": {}, "body": {"timeshareAccounts": <accountCollection.timeshareAccounts>}}`
- Both returned identical responses in this capture:

```
{
  paymentHistory: [{ amountPaid: number, accountNumber: string, date: {year, month, day}, description: string }],
  upcomingPayments: {
    contracts: [{ timeshareAccountNumber, contractNumber, title, resortImage{url},
      maintenance?: { accountNumber, autoPay: bool, overdue: bool, paymentAmount: number, paymentDueDate: {year, month, day}, accountType: "Maintenance" },
      mortgage?:    { accountNumber, autoPay: bool, overdue: bool, paymentAmount: number, paymentDueDate: {year, month, day}, accountType: "Mortgage", canRequestPayoff: bool } }],
    clubDues: [{ accountNumber, autoPay, overdue, paymentAmount, paymentDueDate: {year, month, day}, tier }]
  },
  nonzeroPaymentDates: { overdueDates: [{year, month, day}], upcomingDueDates: [{year, month, day}] }
}
```

History descriptions seen: `Club`, `Maintenance: <resort/trust name>`, `Mortgage: <trust name>`.

### 12. Profile — `GET /api/user-profile` (observed)

Response: `{firstName, lastName, emailAddress, phoneNumber, streetAddress, city, state, zipCode, countryCode, customer_number, userID}`. `POST /api/user-profile` exists and updates the profile (write; not to be exposed).

### 13. Other observed GETs (CMS/config, not needed for tools)

- `GET /api/user-messages`: UI messages and booking error overrides (`PEGA-BOOK-0037` Account Past Due, `PEGA-BOOK-0033` outside reservation window, `PEGA-BOOK-0031` insufficient points).
- `GET /api/account-view-configuration`, `GET /api/trust-owner-configuration`, `GET /api/package-fulfillment-configuration`, `GET /api/points-transfer-configuration`: CMS content.
- `GET /api/countries`: country list (loaded on the payments/profile pages).

## Mapping to wanted tools

Rule carried over from the other servers: each tool reads exactly one data source.

| Wanted tool | Source | Status |
| --- | --- | --- |
| Resort list | `GET /api/booking-window?accountID=...&accountType=club&isMockingServiceCall=false` → `bookingWindows[].clubReservationOptions[].resorts[]` | observed |
| Resort availability by resort and dates | `POST /api/booking-availabilities-v1` (available check-in dates per month for a length of stay) | observed |
| Points cost by date and unit type | `GET /_next/data/<buildId>/account/booking.json?...` (or `/account/booking?...` HTML) → `roomAvailabilities[].availableUnitTypes[].reservationOptions[].points[].totalPointsRequired` | observed for one date range |
| Owner points balance: current | `GET /api/account-points-available?accountId=...&detailedResponse=true` → `pointsAvailable.pointsAvailable` | observed |
| Borrow | same → `pointsAvailableToBorrow` | observed |
| Bonus with expiration | same → `bonusPoints.totalPoints`, `bonusPoints.pointsBreakdown[].expirationDate` | observed |
| Rent | same → `pointsAvailableToRent` | observed |
| Expiring | same → `expiringPoints`, `expiringDate` | observed |
| Banked | no "banked" field anywhere; per-usage-year ledger in SSR `accountCollection.timeshareAccounts[].usageYears[]` (includes `Expiring Pts Extend`) could be its own tool | observed (absence) |
| Upcoming reservations | `POST /api/account-reservations-v2` with `reservationStatuses: "inhouse,pending"` | observed (0 results) |
| Recent reservations | `POST /api/account-reservations-v2` with `reservationStatuses: "complete"` | observed |
| Upcoming reservation count | `GET /api/reservation-counts` | observed |
| Maintenance fees / payments | `POST /api/account-payments` (or `account-payment`): `upcomingPayments.contracts[].maintenance`, `clubDues`, `paymentHistory`, `nonzeroPaymentDates` | observed |
| Account status (past due) | `overdue` flags on maintenance/mortgage/club dues and `nonzeroPaymentDates.overdueDates`; `GET /api/delinquency-status` exists in the JS client but was not called | observed / inferred |
| Contracts / ownership | SSR `accountCollection` or `POST /api/account-timeshare-contracts` | observed |
| Profile | `GET /api/user-profile` | observed |

## Booking / write endpoints seen in JS (do NOT expose)

Defined in the `_app` API client but not called in this capture: `POST /api/inventory-holds` and `DELETE /api/inventory-holds` (holds a unit during checkout), `POST /api/account-bookings`, `POST /api/book-rental-reservation`, `POST /api/account-delete-reservation` (cancel), `POST /api/modify-reservation-submit`, `POST /api/points-extension`, `POST /api/points-transfer-pricing`, `POST /api/ihg-points-transfer`, `POST /api/user-profile` (profile update), `POST /api/account-connect`. The checkout page bundle was prefetched during the capture, but no hold or booking request was made.

Other read endpoints defined in JS but not called: `GET /api/delinquency-status`, `POST /api/account-usage-years`, `GET /api/booking-availabilities`, `GET /api/account-ihg-transfer-point-summaries`.

## Bot protection, rate limits, required headers

- **Akamai Bot Manager** on `www.holidayinnclub.com` (**observed**): the page loads a script from an obfuscated path `/zmiqm8RZZKsKGbC1nAU98B7R/...` which posts `sensor_data` (53 times in ~3 minutes). `x-akamai-transformed` appears on some responses. A plain `curl` for the public login bundles got `403 Access Denied` with an `errors.edgesuite.net` reference (Akamai). Akamai cookies (`_abck`, `bm_sz`, `ak_bmsc`) are stripped from the HAR, so whether `/api/*` requires a validated `_abck` is **needs-live-check**.
- **CloudFront** is also in front (`via: ...cloudfront.net`, `x-cache`).
- **Okta** returns `x-rate-limit-limit` / `x-rate-limit-remaining` / `x-rate-limit-reset` (600 for `/authn`, 2000 for `/authorize`). No rate-limit headers on holidayinnclub.com responses.
- Headers that look required: the `okta-user` cookie (auth). `x-client-url` is always sent by the app; necessity unknown. `x-nextjs-data: 1` on `_next/data` requests.
- The RSA scripts (`/static/scripts/rsa/*.js`) are card-data encryption for checkout payments, not bot protection.

## Not available / gaps

- No explicit "banked" points field. Closest: usage-year ledger rows (`Expiring Pts Extend`, prior-year `Regular` still remaining).
- Points cost is per searched stay (check-in/check-out), not a per-night calendar; per-date costs require repeating the booking results request.
- Cancelled reservations: not observed.
- Login page and callback JS not captured; cookie-writing step inferred.


## Live verification (2026-12-29, headless Node client)

Checked with Node's built-in `fetch` and ordinary browser-like headers (User-Agent, Accept, Origin/Referer). No bot-protection bypass was used. Values below are described without owner data.

- **Headless login works (verified live).** `POST /api/v1/authn` returned `SUCCESS` with a `sessionToken`; no MFA challenge. `GET /authorize` returned the access token in the postMessage HTML.
- **Token escaping (verified live).** Okta writes the token as a JavaScript string with hex escapes (for example `\x2D` for `-`). Used as-is, the token is rejected (401 with a bearer header, 400 "Invalid Authorization header" or a redirect to `/login` with the cookie). After unescaping `\xHH` and `\/`, it is accepted.
- **`okta-user` cookie (verified live).** URL-encoded JSON `{token, accessTokenExpiresAt, isAccountConnected, profile}`. The profile must carry `firstName`, `lastName`, `emailAddress` and `userID`; with only `userID`, `/account` redirects (307) to `/login?redirect_path=...`. `isAccountConnected: false` is accepted. The cookie is written by browser JavaScript (no `Set-Cookie` for it was needed; a client-built cookie works).
- **Cookie alone vs bearer (verified live).** The `okta-user` cookie alone, with no other cookies, is enough for `/api/*` data endpoints, `/account` and `/account/booking`. `Authorization: Bearer` alone works for `GET /api/user-profile` but `/api/account-points-available` with only a bearer header returned 401. `/api/user-profile` with only the cookie returned 400 "Invalid Authorization header".
- **`x-client-url` (verified live).** Not required: points and `/account` returned 200 without it.
- **Expiry behavior (verified live).** `accessTokenExpiresAt` in the cookie set two hours in the past, with a still-valid token, still returned 200, so the portal checks the token, not that field. A garbage token in the cookie: `/api/*` returns 401 JSON; `/account` HTML returns 307 to `/login?redirect_path=...`; no cookie behaves the same. `/api/user-profile` with a garbage bearer returned 400. The token's natural one-hour expiry was not waited out; `hicv-mcp` re-logs in from the JWT `exp` and on 401 or a redirect to `/login`.
- **Okta session and silent renewal (verified live).** `/api/v1/authn` and `/authorize` set Okta cookies including `sid`. A later `/authorize` with `prompt=none`, those Okta cookies and no `sessionToken` returned a new access token. So silent renewal without the password is possible while the Okta session lasts. `hicv-mcp` does not use this; it re-sends the stored credentials, as designed.
- **Akamai (verified live).** `curl` (with a Chrome User-Agent) gets `403 Access Denied` on `/login`. Node `fetch` with the same kind of headers gets 200 on `/login`, `/account`, `/account/booking` and every `/api/*` endpoint used by the tools. No challenge page was served to Node.
- **Server-rendered pages (verified live).** `GET /account` and `GET /account/booking?...` HTML contain `__NEXT_DATA__` with the same data as `/_next/data/<buildId>/...json`, so clients need not track the buildId.
- **Booking results (verified live).** The booking results page is a search; loading it did not create a hold or booking.
- **Payments (verified earlier live probe).** `POST /api/account-payments` needs the `timeshareAccounts` array from the `/account` page in `body`; `{}` returned 500.
- **Reservations (verified live).** `reservationStatuses`: `inhouse,pending` (upcoming), `complete` (recent), and `inhouse,pending,complete` in one request. On the test account upcoming was empty, so whether the combined value is a true union is still unproven.
- **Availability (verified live).** `POST /api/booking-availabilities-v1` accepts `sites` as a URL-encoded JSON string and dates as JSON strings of `{year, month, day}`; empty `subResorts` works.

### hicv-mcp tool sources

| Tool | One source |
|---|---|
| `hicv_healthcheck` | login + `GET /api/user-profile` |
| `hicv_list_resorts` | `GET /api/booking-window` |
| `hicv_search_availability` | `POST /api/booking-availabilities-v1` |
| `hicv_get_points_cost` | `GET /account/booking?...` HTML |
| `hicv_get_points_balance` | `GET /api/account-points-available` |
| `hicv_get_points_ledger`, `hicv_get_ownership` | `GET /account` HTML (each returns its own slice) |
| `hicv_list_reservations` | `POST /api/account-reservations-v2` |
| `hicv_list_payments` | `POST /api/account-payments` |

Endpoints that need the account number or contract identifiers get them from a one-time lookup of `/account`, cached in memory; that lookup data is not included in those tools' output.

## Live verification for hicv-mcp 0.2.0 (2026-12-29)

Each endpoint below was called once from the headless Node client (ordinary headers, no bot-protection bypass), then again through the MCP tools from a packed tarball.

- **`POST /api/account-timeshare-contracts`** (verified live). Body `{"timeshareAccounts": <accountCollection.timeshareAccounts>}`, as the portal sends it. 200. `bookingAccountOptions[].clubBenefits[]` holds, per usage year, `allocatedCompStays`, `usedCompStays`, `allocatedCompNights`, `usedCompNights`, `allocatedUpgrades`, `usedUpgrades` (plus `accountId`). `bookingAccountOptions[].membershipTier` has the tier. This is a different source from `hicv_get_ownership`, which reads the `/account` page. Tool: `hicv_get_club_benefits`.
- **`POST /api/account-exchange-and-partner`** (verified live). Body `{"accountCollection": <pageProps.accountCollection>}`. 200. `exchangeAndPartnerAccounts[]` {accountNumber, accountType (RCI, II, IHG), tierLevel (often empty)}. Tool: `hicv_get_exchange_partner_accounts`.
- **`GET /api/account-ihg-transfer-point-summaries?accountID=<accountNumber>`** (verified live). The JS caller passes `{accountID: accountId.toString()}`. 200. `ihgTransferPointSummaries` {pointsEligibleToTransfer, minPointsToTransfer, pointsAvailableToBorrow, isDelinquent, userInfo[] {firstName, lastName, ihgTier, ihgMembershipId, ihgMemberSince}}. Tool: `hicv_get_ihg_transfer_summary` (names omitted from output). The transfer actions `points-transfer-pricing` and `ihg-points-transfer` are never called.
- **`GET /api/delinquency-status?accountId=<accountNumber>`** (verified live). 200. `{"delinquency": [{"accountId", "isDelinquent"}]}`. Without a parameter, or with `accountID` (capital D), it returned 400. Tool: `hicv_get_account_status`.
- **`POST /api/account-usage-years`** (not called; write). In the checkout bundle this POST is sent by the "Yes, Deposit My Week" button ("This action cannot be undone"), with body `{usageYearId, usageYear: {endDate, usageType}}` per usage year, and its success or failure sets the deposit confirmation. It deposits a week; it is not a read of usage years. Days allocated/available per usage year are already in `account-timeshare-contracts` (`dateAvailability[]`, `ownerUsages[].usageYears[]`) and in the `/account` ledger.
- **`GET /api/user-messages`** (verified live, not exposed). 200. `userMessages` {multipleSalesforceEmails, unableToFindAccountContract, calendarErrorMessage, loadingBookingOptionsMessage, bookingDelinquencyErrorMessage, bookingOverlayText, PEGAErrorMessageOverrides[], bookingOverlayCards}: generic CMS text, no owner messages.
- **Multi-resort search** (verified live). The UI builds `sites` as `encodeURIComponent(JSON.stringify(selectedSites.map(s => ({slug, subResorts}))))`, an array, and the resort picker says "Select up to N locations" with `resortSelectionLimit` = 15. `POST /api/booking-availabilities-v1` with three resorts in `sites` returned 200; each available date lists only the sites available on it. `GET /account/booking?...` with three resorts in `sites` returned 200, echoed all three in `data.sites`, and set `hasMultipleResorts: true`; rooms came back only for resorts with availability for that stay.

## Read-only audit for hicv-mcp 0.2.1 (offline)

- `POST /api/booking-availabilities-v1`, `POST /api/account-reservations-v2`, `POST /api/account-payments`, `POST /api/account-timeshare-contracts` and `POST /api/account-exchange-and-partner` send search or filter data and store the returned data in the portal's account or calendar store. The account-data loaders return cached store data when present and otherwise store the response; the capture shows them firing automatically when pages load.
- Holds are separate endpoints: `POST /api/inventory-holds` and `POST /api/package-fulfillment-holds`. On the booking results page, the "Select" button is a user action that stores the room selection in browser session storage and navigates to `/account/checkout`. Booking itself is `POST /api/account-bookings` from checkout submit.
- The captured booking results page was loaded with GET `/_next/data/<buildId>/account/booking.json`. The captured session contains no hold, booking, cancellation or deposit request. The saved booking results contain no hold fields. hicv-mcp fetches the HTML only and does not run page JavaScript.
- The HTTP client now allows only the exact sign-in and read requests listed in `src/http.ts`.
