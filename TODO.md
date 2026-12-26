# HorizonEA todos

20 todos to take HorizonEA from an early version to a tool a team can rely on, ordered by what to do first. Items marked as bugs were reproduced on the code of 26 December 2026.

All 20 are built. Three checks are still open because they need something outside this repository: sign-in from claude.ai (3), and the first runs of the CI workflow and Dependabot (10).

Size: **S** = a focused change, **M** = several files or a migration, **L** = a project of its own.

| # | Todo | Size | Needs |
| --- | --- | --- | --- |
| 1 | ✅ Serve the Model Context Protocol over HTTP and stdio | M | |
| 2 | ✅ Cover every collection with MCP tools, resources and prompts | M | 1 |
| 3 | ✅ Add OAuth sign-in for MCP clients | M | 11 |
| 4 | ✅ Block other websites from writing with a signed-in user's login (bug) | S | |
| 5 | ✅ Stop a single request from wiping the repository (bug) | S | |
| 6 | ✅ Return field errors for impossible dates and numbers (bug) | S | |
| 7 | ✅ Prevent people from overwriting each other's changes (bug) | M | |
| 8 | ✅ Make the database scripts safe to run (bug) | S | |
| 9 | ✅ Make imports, dry runs and backups trustworthy (bug) | M | 6 |
| 10 | ✅ Add CI, API tests and end-to-end tests | M | |
| 11 | ✅ Add user accounts, single sign-on, roles and API tokens | L | |
| 12 | ✅ Record who changed what, with history and restore | L | 11 |
| 13 | ✅ Page, sort and strictly filter the REST API, and describe it in OpenAPI | M | |
| 14 | ✅ Look up EOL dates from endoflife.date | M | |
| 15 | ✅ Flag EOL risks without a timely initiative | M | |
| 16 | ✅ Add impact analysis across several hops | M | |
| 17 | ✅ Carry a completed initiative over into the current landscape | M | |
| 18 | ✅ Add a business capability map | L | |
| 19 | ✅ Record run costs and show total cost of ownership | M | |
| 20 | ✅ Add a global search and shareable views | M | |

## MCP

### 1. ✅ Serve the Model Context Protocol over HTTP and stdio

- [x] `/api/mcp` over stateless Streamable HTTP for protocol revision 2026-07-28 and 2025-era clients
- [x] `scripts/mcp.ts` over stdio for clients that start a local process
- [x] Read-write token, read-only token or the app login, plus an Origin check against foreign web pages
- [x] Change notifications for clients that subscribe

### 2. ✅ Cover every collection with MCP tools, resources and prompts

- [x] 16 read tools: overview, search, lists, details, EOL, risk and As-Is / To-Be comparison
- [x] 26 write tools with the same validation as the REST API, including a dry-run import and a delete preview
- [x] Resources for the data model, dashboard, single records and CSV exports; four prompts with completion

### 3. ✅ Add OAuth sign-in for MCP clients

MCP clients share one token, so nobody can be identified or removed individually. Accept access tokens from the identity provider of todo 11 and publish the protected resource metadata, so that clients can start the sign-in themselves.

- [ ] claude.ai connects by signing in, without a pasted token. Built and tested with the MCP SDK client and a test provider; not tried from claude.ai yet, because that needs a public address
- [x] The role of the user decides whether write tools exist
- [x] Changes made through MCP carry the user's name in the history (todo 12)
- [x] Change notifications reach clients on every replica, not only the one that made the change

## Fix first

### 4. ✅ Block other websites from writing with a signed-in user's login

**Bug.** Browsers attach the Basic Auth login by themselves, and the REST API checks neither `Origin` nor the content type. A form on any website can create records or reset the data of a signed-in user. The MCP endpoint already has this check. Add it to `src/proxy.ts` for all writes, require `application/json`, and send `frame-ancestors 'none'`.

- [x] A write with a foreign `Origin` returns 403, with and without a password configured
- [x] A `text/plain` body returns 415; the UI and the curl examples in the README still work

### 5. ✅ Stop a single request from wiping the repository

**Bug.** `POST /api/import?mode=replace` with `{"applications":[]}` deletes all nine collections and reports success, even with `ALLOW_DEMO_RESET=false`. That switch also only understands the exact text `false`, so `False`, `0` and `no` leave the reset enabled.

- [x] A replace import without records returns 422 and changes nothing
- [x] Replace imports have their own switch, and both switches are on only when set to `true`
- [x] The UI shows how many records will be deleted before it replaces anything
- [x] A reseed that fails halfway keeps the previous data

### 6. ✅ Return field errors for impossible dates and numbers

**Bug, fixed together with MCP**, because its dry run relies on the same validation. `2026-02-31` or a budget of 3,000,000,000 passed validation and then failed in PostgreSQL as "Unexpected server error".

- [x] Both cases return 422 and name the field; an import names the row
- [x] `2026-02-03junk` is rejected instead of stored as `2026-02-03`
- [x] Clearing the version of a technology works

### 7. ✅ Prevent people from overwriting each other's changes

**Bug.** The edit dialog sends every field, and the last save wins without a warning. Two parallel updates can also break a rule that each of them passed. Add a revision number, `ETag` / `If-Match`, and run load, validation and update in one transaction.

- [x] Saving an outdated dialog shows a conflict and keeps the newer values
- [x] Parallel updates can never store a planned EOL before the go-live date
- [x] API clients that send no `If-Match` keep working

### 8. ✅ Make the database scripts safe to run

**Bug.** Two processes can open the embedded database at the same time, and one of them silently loses its writes. Running `npm run db:reset` next to `npm run dev` does exactly that. The README also says to put `DATABASE_URL` into `.env` and run `npm run db:migrate`, but the scripts do not read `.env` and migrate the embedded database instead.

- [x] A second process on the same folder stops with a clear message, and a stale lock does not block a restart
- [x] `db:migrate`, `db:seed` and `db:reset` read `.env` and print which database they use

### 9. ✅ Make imports, dry runs and backups trustworthy

**Bug.** A dry run can pass while the import fails on a name collision, a CSV with an unclosed quote loses rows without an error, and re-importing initiative items without ids duplicates them. Files above 10 MB are cut off despite the documented limit of 20 MB. A snapshot taken during a write can be inconsistent, and restoring it resets all timestamps.

- [x] A file that passes the dry run imports, as long as the data has not changed in between
- [x] Collisions, broken quotes and ignored columns are reported with row numbers
- [x] A 15 MB file imports completely; a file above the limit returns 413
- [x] Export, restore and export again gives the same data
- [x] CSV values starting with `=`, `+`, `-` or `@` cannot run as spreadsheet formulas

## Foundations

### 10. ✅ Add CI, API tests and end-to-end tests

Nothing checks a push, and Coolify builds straight from the branch. The REST handlers, the dashboard figures and the whole UI have no tests.

- [ ] GitHub Actions run lint, typecheck, tests, a schema drift check and the Docker build for every pull request. Every step was run by hand; on GitHub it starts with the first pull request
- [x] Migrations and the demo seed run against a real PostgreSQL 17
- [x] Every REST status code and the dashboard KPIs are tested
- [x] Playwright covers dashboard, create / edit / delete, view switch, kanban, landscape map and import, with accessibility checks
- [ ] Dependabot opens grouped updates. Configured; it starts once the file is on the default branch

### 11. ✅ Add user accounts, single sign-on, roles and API tokens

Everyone shares one login with full rights, so there is no way to give someone read access or to remove one person. The README recommends an SSO proxy today, so this is a deliberate change of direction.

- [x] Sign-in through OIDC (Entra ID, Keycloak, Google and similar) and a local first admin
- [x] Viewers read, editors write, admins replace, reset and manage users; enforced on the server and reflected in the UI
- [x] API tokens with role, expiry and last use, stored as hashes, for REST and MCP
- [x] A production instance without any login shows a setup error instead of data

### 12. ✅ Record who changed what, with history and restore

After an edit the old value is gone, and a delete takes linked interfaces, technology links and initiative items with it. Write an audit log in the same transaction as every change, including imports, resets and MCP.

- [x] Detail pages show who changed which field, when, from what to what
- [x] A deleted application can be restored with its interfaces and links
- [x] The log survives "Clear all data"
- [x] The same records feed outgoing webhooks for a CMDB, chat or ticket system

### 13. ✅ Page, sort and strictly filter the REST API, and describe it in OpenAPI

Lists always return every row. A misspelt filter is ignored and returns the full list, which looks like a valid answer.

- [x] `limit`, `offset` and `sort` work, with the total in a header and the array body unchanged
- [x] Unknown parameters and invalid values return an error that names them
- [x] Date ranges such as `eolDate[lte]=2027-06-30` work
- [x] `/api/openapi.json` is generated from the Zod schemas, and a test fails when a route is missing

## Enterprise architecture

### 14. ✅ Look up EOL dates from endoflife.date

Every date is typed in by hand and goes stale, although the whole risk engine depends on it. In the demo data, Kafka 3.9 has no EOL date, while endoflife.date lists 2026-07-03. A missing date creates no risk finding at all.

- [x] A technology can be linked to a product and release cycle, and the lookup proposes dates
- [x] Nothing is stored until someone accepts the change
- [x] A technology in use without an EOL date shows a low-severity finding
- [x] The lookup can be switched off for offline installations

### 15. ✅ Flag EOL risks without a timely initiative

HorizonEA knows the EOL dates and the roadmap but never compares them. In the demo data, BizTalk 2016 ends on 2027-01-11 and its replacement is blocked with a target of 2027-06-30. No finding mentions the 170 days in between.

- [x] Every EOL finding shows "no plan", "planned in time" or "planned late" with the number of days
- [x] Plans for the technology itself and for the affected application are shown separately
- [x] The dashboard lists EOL dates without a timely plan
- [x] A scheduled digest by webhook or email reports what enters the 12 and 6 month window

### 16. ✅ Add impact analysis across several hops

"What breaks if this goes away?" cannot be answered, because every view stops at the direct neighbour. Follow the interfaces from any application, asset or technology.

- [x] The result lists every affected application with its distance and the path
- [x] The direction follows the integration pattern: a synchronous call depends the other way round than an event
- [x] It is available on the detail pages, in the landscape map, through the REST API and as an MCP tool

### 17. ✅ Carry a completed initiative over into the current landscape

Moving an initiative to Completed changes only its status. The old application stays in Phase-Out, the new one stays Planned, and the risk score of the old one even rises, because the initiative no longer counts as cover.

- [x] Completing an initiative proposes the resulting changes: retired and activated applications, moved technology links, changed platforms, dropped and new interfaces
- [x] Single changes can be deselected, and everything is applied in one step or not at all

### 18. ✅ Add a business capability map

The only business dimension is a free-text domain per application, so nobody can see which capabilities are supported twice, badly or not at all.

- [x] A capability tree with several levels can be maintained in the UI, by CSV, through the REST API and MCP
- [x] The map shows the number of applications and the worst risk per capability, for As-Is and To-Be
- [x] Capabilities without an application and with several can be filtered

### 19. ✅ Record run costs and show total cost of ownership

The one-off budget of an initiative is the only amount in the app, so nobody can tell whether a replacement pays back.

- [x] Applications have yearly cost lines (licence, subscription, infrastructure, operations, support) with a validity period
- [x] Applications can be sorted by cost, and the dashboard shows the cost per business domain
- [x] An initiative shows run costs before and after, and the payback time from its budget

### 20. ✅ Add a global search and shareable views

There is no way to jump to a record by name, and every filter is lost on reload or when returning from a detail page.

- [x] Ctrl/Cmd+K finds applications, technologies, assets, interfaces and initiatives, using the keyboard only
- [x] Filters, sorting and the As-Is / To-Be / Delta mode are part of the URL
- [x] Links on the dashboard open the matching filtered list
- [x] Views can be saved under a name

## Not in the 20

Worth doing, but later: keyboard access for the kanban board, landscape map and charts · bulk editing in the tables · saving and exporting map layouts · Tolerate / Invest / Migrate / Eliminate assessment · data objects with personal-data flags · vendors and contracts with notice periods · German user interface · guidance for an empty repository · safer entity forms with searchable pickers · structured logs and metrics · versioned images, scheduled backups and safe migrations with several replicas.
