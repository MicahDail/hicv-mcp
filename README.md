# hicv-mcp

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)

An unofficial, **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for the **Holiday Inn Club Vacations (HICV) owner portal** at `https://www.holidayinnclub.com`. It gives an AI assistant 13 tools for resorts and booking windows, availability, points cost per stay, points balance, the points ledger by usage year, ownership, reservations, payments, club benefits, exchange and partner accounts, the IHG points transfer summary and account past-due status.

> **Unofficial private API.** HICV publishes no public owner API or documentation. This server signs in the way the web portal does (Okta sign-in, then the portal's `okta-user` session cookie) and reads the same endpoints and pages the portal reads. HICV can change any of this without notice, which can break the server. It is not affiliated with or endorsed by Holiday Inn Club Vacations or IHG. Use it only with your own account and keep request volume modest.

> **Read-only.** There are no tools to book, hold, modify or cancel a reservation, make or schedule a payment, transfer or extend points, or edit a profile, and the server never calls those endpoints.

**Contents:** [Features](#features) · [Quick start](#quick-start) · [Configuration](#configuration) · [Tools](#tools) · [How it works](#how-it-works) · [Data notes](#data-notes) · [Troubleshooting](#troubleshooting) · [Development](#development)

## Features

- **Points:** current, borrowable and rentable points, expiring and bonus points with dates, resort credit; the per-usage-year ledger.
- **Booking research:** which resorts and booking windows are open to you, available check-in dates for a stay length, and the points each unit type costs for a specific stay.
- **Trips and money:** upcoming and past reservations, upcoming maintenance fees, mortgage and club dues, payment history.

Each tool returns exactly **one** data source (one portal endpoint or one server-rendered page). Tools never blend or fall back across sources; the calling assistant combines tools. Some endpoints need your account or contract identifiers as request parameters; the server looks those up from the `/account` page once and keeps them in memory, but never adds that page's data to another tool's output.

## Quick start

**Requirements:** Node.js 22 or newer and your own HICV owner portal login (email and password).

Run with npx (once published; until then use a local build or the packed tarball):

```bash
HICV_EMAIL=you@example.com HICV_PASSWORD=... npx -y hicv-mcp
```

Normally your MCP client launches it. Credentials can also go in a `.env` file in the working directory (see `.env.example`); `HICV_ENV_FILE` points at a different file. A `.env` file never overrides variables already set in the environment.

From source: `npm ci && npm run build`, then `node dist/index.js`.

### MCP client configuration

```json
{
  "mcpServers": {
    "hicv": {
      "command": "npx",
      "args": ["-y", "hicv-mcp"],
      "env": {
        "HICV_EMAIL": "you@example.com",
        "HICV_PASSWORD": "your-password",
        "HICV_CACHE_FILE": "/home/you/.cache/hicv-mcp/session.json"
      }
    }
  }
}
```

Rakazo: add the same entry (command `npx`, args `["-y", "hicv-mcp"]`, env `HICV_EMAIL` and `HICV_PASSWORD`) as a stdio MCP server. Store the password as a secret rather than in plain config where your client supports it.

### Streamable HTTP (optional)

```bash
hicv-mcp --http --port 3336
```

Serves stateless Streamable HTTP at `http://127.0.0.1:3336/mcp`. It has no authentication of its own, so keep it on localhost.

## Configuration

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `HICV_EMAIL` | yes | | Owner portal login email |
| `HICV_PASSWORD` | yes | | Owner portal password |
| `HICV_ENV_FILE` | no | `./.env` | Env file to load |
| `HICV_CACHE_FILE` | no | none | Session cache (access token, expiry, profile) so restarts within the hour skip a login. Written with mode 600. |
| `HICV_MIN_DELAY_MS` | no | `750` | Minimum delay between HTTP requests |
| `HICV_TIMEOUT_MS` | no | `30000` | Per-request timeout |

## Tools

All tools are read-only and take no account parameter; they use the signed-in owner.

| Tool | Parameters | Source | Returns |
|---|---|---|---|
| `hicv_healthcheck` | none | login + `GET /api/user-profile` | Sign-in state, token expiry, request/login counters. No personal data. |
| `hicv_list_resorts` | none | `GET /api/booking-window` | Booking windows (Home Access, Open Access, Resort Access) with date ranges, stay limits and the resorts in each |
| `hicv_search_availability` | `resort` (one slug, or a list of up to 15 slugs searched in one request), `startDate` (YYYY-MM-DD), `nights`, optional `endDate` (default end of start month), `guests` (2), `reservationSubType` ("Open Access"), `accessibleOnly` | `POST /api/booking-availabilities-v1` | Available check-in dates and sites for that stay length; each date lists which of the requested resorts have availability |
| `hicv_get_points_cost` | `resort` (one slug, or a list of up to 15 slugs in one page load), `checkIn`, `checkOut` or `nights`, optional `adults` (2), `children` (0), `unitType` (local filter), `reservationSubType` | `GET /account/booking?...` (server-rendered results page) | Unit types available for that stay with points required, cash fees and which usage years the points come from |
| `hicv_get_points_balance` | none | `GET /api/account-points-available` | Current, borrowable, rentable and expiring points, bonus points with expiration dates, resort credit |
| `hicv_get_points_ledger` | none | `GET /account` (server-rendered `accountCollection`) | Per-usage-year allocations and remaining points by usage type (Regular, bonus, extended expiring points, transfers) with use-by dates and transactions |
| `hicv_get_ownership` | none | `GET /account` (server-rendered `accountCollection`) | Accounts, contracts (resort, type, status), owned units (unit type, week type, point value), linked exchange/partner program types |
| `hicv_list_reservations` | optional `status`: `upcoming` (default), `recent`, `all`; `pageNumber`, `pageSize` | `POST /api/account-reservations-v2` | Reservations with resort, unit type, dates, nights, points, status and confirmation number |
| `hicv_list_payments` | none | `POST /api/account-payments` | Upcoming maintenance fees, mortgage and club dues (amount, due date, autopay, overdue), payment history, overdue and upcoming due dates |
| `hicv_get_club_benefits` | none | `POST /api/account-timeshare-contracts` | Per usage year: complimentary stays, complimentary nights and upgrades, allocated vs used, plus membership tier |
| `hicv_get_exchange_partner_accounts` | none | `POST /api/account-exchange-and-partner` | Linked exchange and partner program accounts (RCI, Interval International, IHG, ...) with program, membership number and tier |
| `hicv_get_ihg_transfer_summary` | none | `GET /api/account-ihg-transfer-point-summaries` | Points eligible to transfer to IHG, minimum to transfer, borrowable points, delinquency flag, linked IHG memberships with tier (member names are not returned) |
| `hicv_get_account_status` | none | `GET /api/delinquency-status?accountId=...` | Whether each ownership account is delinquent (past due) |

`hicv_get_points_ledger` and `hicv_get_ownership` read the same page but each returns only its own slice.

## How it works

1. `POST https://orangelake.okta.com/api/v1/authn` with the email and password returns a short-lived `sessionToken`.
2. `GET .../oauth2/<authServer>/v1/authorize` (implicit flow, `response_type=token`, `response_mode=okta_post_message`) returns HTML containing the access token. Okta escapes some characters in that string (for example `-` as `\x2D`); the server unescapes it.
3. `GET /api/user-profile` with `Authorization: Bearer <token>` returns the profile the portal stores in its cookie.
4. Portal requests send `Cookie: okta-user=<URL-encoded JSON {token, accessTokenExpiresAt, isAccountConnected, profile}>`.

The access token lasts one hour and there is no refresh token. The server re-runs the login when the token is within two minutes of expiry, or once if the portal rejects the session (401, or a redirect to `/login`). A rejected password or an MFA challenge stops further login attempts for five minutes so the account is not locked by retries.

Requests are spaced by at least `HICV_MIN_DELAY_MS`, and tool calls run one at a time. Most tools make one portal request; the first call that needs account identifiers adds one `/account` lookup, cached in memory.

## Data notes

- **Multi-resort search:** `resort` accepts one slug or a list of up to 15 (the portal's own "Select up to 15 locations" limit). A list is sent in one request, exactly as the portal UI sends `sites`. A single slug keeps the original response shape (`resort`); a list echoes `resorts`. `hicv_get_points_cost` also returns `multipleResorts` as reported by the results page.
- **Not included:** `POST /api/account-usage-years` is the "Yes, Deposit My Week" action in checkout (it deposits a week into an exchange program), so it is not called. `GET /api/user-messages` returns generic CMS text (booking error messages and login overlay copy), not messages for the owner, so it has no tool.

- **Banked points:** the portal exposes no field named "banked". `hicv_get_points_ledger` is the closest view: usage-year rows such as "Expiring Pts Extend" and prior-year "Regular" points still remaining.
- **Points cost** is per searched stay (one check-in and check-out), not a per-night calendar.
- **`status: "all"`** sends one request with `inhouse,pending,complete`. On the test account there were no upcoming reservations, so it is not proven that this is a true union of upcoming and recent.
- **Cancelled reservations** are not requested.
- Dates in responses are `YYYY-MM-DD`.

## Troubleshooting

Errors are JSON with a `cause` code:

| cause | Meaning |
|---|---|
| `credential_missing` | `HICV_EMAIL` or `HICV_PASSWORD` not set |
| `credential_rejected` | Okta rejected the email or password |
| `mfa_required` | Okta asked for an extra verification step; headless login cannot complete it |
| `login_backoff` | A login failed in the last five minutes; fix credentials or wait |
| `bot_blocked` | Akamai answered `403 Access Denied`. The server does not try to get around bot protection. |
| `rate_limited` | HTTP 429; retry later |
| `request_blocked` | A request was not on the read-only allowlist and was not sent |
| `session_expired` | The portal rejected the session even after signing in again |

Bot protection note: during development, `curl` received Akamai `403 Access Denied` on the login page, while Node's built-in `fetch` with ordinary browser-like headers received normal responses on every page and endpoint used here. If Akamai starts refusing Node, the server reports `bot_blocked` and stops.

## Security and privacy

- The HTTP client enforces an exact allowlist of sign-in and read requests (`ALLOWED_REQUESTS` in `src/http.ts`). Other methods, hosts and paths are blocked before any request is sent.

- Credentials come only from the environment or the env file. Nothing is hardcoded.
- Tokens, the password and cookies are redacted from error messages and never logged.
- The optional cache file holds the access token and profile; it is written with mode 600. Delete it to sign out locally.

## Development

```bash
npm ci
npm run build
npm test              # offline tests with sanitized fixtures
npm run test:coverage
npm run test:live     # live read-only smoke test; needs credentials; prints counts and shapes only
```

## License

MIT. Copyright (c) 2026 Micah Dail.
