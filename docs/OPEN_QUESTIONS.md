# HICV owner portal: open questions

Status after live checks on 2026-12-29 with a headless Node client (ordinary headers, no bot-protection bypass).

1. **Akamai and Node.** Resolved: Node `fetch` gets 200 on `/login`, `/account`, `/account/booking` and the `/api/*` endpoints used by the tools, without Akamai cookies from a browser. `curl` still gets `403 Access Denied` on `/login`. This can change if Akamai tightens rules.
2. **Is `okta-user` enough on its own?** Resolved: yes, the cookie alone (no other cookies) works for `/api/*` data endpoints and pages. It is URL-encoded JSON; the profile inside needs first name, last name, email and userID. Bearer alone works only for `/api/user-profile`.
3. **Who writes `okta-user`?** Resolved in practice: a client-built cookie is accepted, consistent with browser JavaScript writing it. The exact writer in the bundle was not traced.
4. **Is `x-client-url` required?** Resolved: no.
5. **Silent renewal via Okta `sid`?** Resolved: yes. Okta sets `sid` during login, and `/authorize?prompt=none` with the Okta cookies and no `sessionToken` returned a new token. Not used by `hicv-mcp`, which re-logs in with stored credentials.
6. **MFA?** Not triggered on this account in any live login. Still unknown whether it can appear later (for example from a new device or location). `hicv-mcp` reports `mfa_required` if it happens.
7. **Booking results for arbitrary dates; HTML fallback.** Resolved: `GET /account/booking?...` HTML works for chosen resort/dates and avoids the buildId; `/account` HTML likewise.
8. **Are accountID, ownerId, contractNumber all required on booking results?** Not tested separately, to avoid extra requests. `hicv-mcp` sends all of them as the portal does, and the page returned results.
9. **Other reservationStatuses (cancelled)?** Not tested.
10. **Payments body.** Resolved earlier: the full `timeshareAccounts` body is required; empty bodies returned 500.
11. **`GET /api/delinquency-status`.** Not tested; `hicv_list_payments` reports the `overdue` flags and overdue dates from `account-payments`.
12. **Banked points.** No field named banked found. The usage-year ledger on `/account` is the closest view.
13. **Expired session on `/api/*`.** Partly resolved: an invalid token gives 401 JSON on `/api/*` and 307 to `/login` on HTML pages; `/api/user-profile` gave 400 for a bad bearer. Natural expiry after one hour was not waited out.

## Added for 0.2.0 (2026-12-29)

- `delinquency-status` needs `accountId` (camel case d); resolved live.
- `account-usage-years` is a write (Deposit My Week); resolved from the checkout JS, not called.
- `user-messages` is CMS text; resolved live.
- Multi-resort: both availability and the booking results page accept several resorts in one request; resolved live with three resorts. More than three, up to 15, was not tested.
- Multi-resort points cost returned rooms only for resorts with availability; whether unavailable resorts are listed anywhere in the response was not checked.
