# Changelog

All notable changes to hicv-mcp are documented here.

## [0.2.1] - 2026-12-29

### Added
- Read-only allowlist in the HTTP client. Any request whose method, host and path are not an exact known sign-in or read request is rejected before sending, with error cause `request_blocked`.

### Changed
- Fixtures now use synthetic travel, payment and transaction dates, ownership weeks and membership tiers.

## [0.2.0] - 2026-12-29

### Added
- `hicv_get_club_benefits` (POST /api/account-timeshare-contracts): complimentary stays, comp nights and upgrades, allocated vs used, per usage year.
- `hicv_get_exchange_partner_accounts` (POST /api/account-exchange-and-partner).
- `hicv_get_ihg_transfer_summary` (GET /api/account-ihg-transfer-point-summaries), read-only.
- `hicv_get_account_status` (GET /api/delinquency-status?accountId=...).
- `hicv_search_availability` and `hicv_get_points_cost`: `resort` now accepts one slug or a list of up to 15, sent in one request. A single slug keeps the previous response shape.
- `hicv_get_points_cost` returns `multipleResorts`.

### Not added
- Usage years via POST /api/account-usage-years: that call is the checkout "Yes, Deposit My Week" action (a write).
- Portal messages via GET /api/user-messages: generic CMS text only.

## [0.1.0] - 2026-12-29

### Added
- Initial release: unofficial, read-only MCP server for the Holiday Inn Club Vacations owner portal.
- Headless Okta login (authn + implicit authorize), `okta-user` session cookie, automatic re-login when the one-hour token expires, optional session cache (mode 600).
- Tools: `hicv_healthcheck`, `hicv_list_resorts`, `hicv_search_availability`, `hicv_get_points_cost`, `hicv_get_points_balance`, `hicv_get_points_ledger`, `hicv_get_ownership`, `hicv_list_reservations`, `hicv_list_payments`.
- stdio transport (default) and optional Streamable HTTP (`--http`).
- Akamai "Access Denied" detection that stops instead of retrying or bypassing.
