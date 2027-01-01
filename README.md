# HorizonEA

**Enterprise Architecture & Lifecycle Management** – document, visualise and manage your application landscape, technologies, IT assets, end-of-life (EOL) exposure and the transformation roadmap from the **Current State (As-Is)** to the **Target State (To-Be)**.

![Executive dashboard](docs/screenshots/dashboard.jpg)

| Landscape map (Delta view, dark mode) | Transformations board |
| --- | --- |
| ![Landscape map](docs/screenshots/landscape-delta.jpg) | ![Kanban board](docs/screenshots/transformations-board.jpg) |

| Lifecycle timeline | Business capability map |
| --- | --- |
| ![Lifecycle timeline](docs/screenshots/lifecycle-timeline.jpg) | ![Capability map](docs/screenshots/capabilities.jpg) |

---

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Quick start (local)](#quick-start-local)
- [Docker deployment](#docker-deployment) · [Deploy with Coolify](#deploy-with-coolify)
- [Users and sign-in](#users-and-sign-in)
- [Configuration](#configuration)
- [npm scripts](#npm-scripts)
- [Domain model](#domain-model)
- [How risk, EOL and delta are calculated](#how-risk-eol-and-delta-are-calculated)
- [Data flows](#data-flows): which data goes where, where it runs, what was really seen, and [flows](#flows) from beginning to end
- [Planning tools](#planning-tools): EOL dates, impact, completing an initiative, capabilities, run costs
- [Change history and webhooks](#change-history-and-webhooks)
- [Connections](#connections) to Coolify, GitHub and Grafana
- [Import & export](#import--export)
- [REST API](#rest-api)
- [MCP server](#mcp-server)
- [Project structure](#project-structure)
- [Operational notes](#operational-notes)

## Features

| Area | What you get |
| --- | --- |
| **Executive dashboard** | KPI tiles (active applications, EOL warnings in the next 6 / 12 months, active & blocked initiatives, high-risk dependencies), **Risk Radar** (rings = severity, sectors = business domain, dot size = criticality), top risks, upcoming EOL dates and those **without a timely plan**, run costs, As-Is → To-Be delta and portfolio distributions. Every figure opens the matching list. |
| **As-Is / To-Be / Delta switcher** | Global toggle in the header. Tables, interface lists, the capability map and the landscape map show the current state, the target state, or a diff that highlights systems and interfaces being **introduced**, **modified** or **decommissioned**. |
| **Search and views** | **Ctrl/Cmd+K** finds records of every type and runs frequent commands. Filters, sorting and the architecture state are part of the address: send a link, or save the view under a name for everyone. |
| **Applications** | Portfolio table with search, filters, sorting and computed risk; detail pages with risk findings, technology stack, [where it runs](#where-an-application-runs), interfaces (inbound/outbound) with their data, impact, capabilities, run costs, related initiatives and change history – all editable in place. |
| **Data flows** | Interfaces and the data objects they carry, with classification, personal data and leading application: who has which data, what goes to a SaaS, how an interface runs in each environment, and whether its calls [really happen](#data-flows). Drawn as [flows](#flows): the way of a data object from left to right, and named flows such as *Goods to the customer* step by step. |
| **Technologies & EOL** | Technology catalog with vendor lifecycle dates and standardization status (*Approved → Containment → Sunset → Prohibited*), plus a **Gantt-style lifecycle timeline** for technologies, applications and assets with warning thresholds (amber within 6 months, red past EOL, hatched extended support / use past end of support). Dates can be [looked up at endoflife.date](#eol-dates). |
| **IT Assets** | Servers, clusters, cloud accounts, network & storage – with environment, location, OS/platform (linked to the catalog, so assets inherit OS EOL risk) and hardware end of support. |
| **Landscape map** | Three views. **Applications**: who depends on whom, with filters (domain, criticality, lifecycle, high risk), colouring by domain / risk / lifecycle / criticality, optional technology and asset layers and [impact](#impact-analysis) highlighting. **Logical**: [which data](#data-flows) goes where, coloured by classification. **Physical**: the servers of an environment, what runs on them, public addresses and services outside. Each with automatic layout and a details panel. |
| **Transformations** | Drag-and-drop **Kanban board** (Backlog / In Progress / Blocked / Completed), **roadmap timeline** with phases and milestones, and initiative pages with As-Is → To-Be mappings (applications *and* technologies), strategy (Rehost, Replatform, Refactor, Replace, Retire, Retain), budget, effort, risk notes, and run costs before and after with the payback time. [Completing an initiative](#completing-an-initiative) carries its result over into the current landscape. |
| **Capabilities** | [Business capability map](#capabilities) with any number of levels: which applications support what the business does, where support is missing, duplicated or at risk. |
| **Users and roles** | [Sign in with Google](#sign-in-with-google), [single sign-on](#users-and-sign-in) (OpenID Connect) or local accounts, the roles viewer, editor and admin, API tokens. |
| **History and webhooks** | Every change with person, time, old and new value. Deleted records can be [restored](#change-history-and-webhooks) together with their links. Signed webhooks pass changes on to a CMDB, chat or ticket system. |
| **Connections** | [Coolify and GitHub](#connections) tell which applications, databases and servers run and which languages, frameworks and images they use, with versions and end-of-life dates. Grafana tells who really calls whom. You decide once what belongs to which application; on request the rest follows every day. |
| **Import / Export** | Full JSON snapshot (backup / restore), per-collection CSV & JSON export with readable reference columns, validated CSV/JSON import (merge or replace, dry run, all-or-nothing), demo-data reset. REST API with an [OpenAPI description](#rest-api). |
| **MCP server** | Claude and other AI assistants can query and maintain the landscape through the [Model Context Protocol](#mcp-server): 60 tools, resources, prompts, sign-in through your identity provider, access by role. |
| **UX** | Responsive layout (mobile drawer navigation), light / dark / system theme, accessible status badges (colour is always paired with text or an icon). |

## Tech stack

- **Next.js 16** (App Router, React 19, TypeScript) – UI *and* REST API (route handlers) in one Node.js service
- **Tailwind CSS v4** with shadcn/ui-style components built on **Radix UI** primitives, `lucide-react` icons, `next-themes`, `sonner`
- **Drizzle ORM** on **PostgreSQL** – one schema, one set of SQL migrations
- **PGlite** (PostgreSQL compiled to WASM) as the zero-dependency local database
- **React Flow (`@xyflow/react`) + dagre** for the landscape map; custom SVG/HTML for the risk radar and Gantt timelines
- **Zod** for request / import validation, **PapaParse** for CSV
- **MCP TypeScript SDK v2** for the MCP endpoint, **openid-client** and **jose** for sign-in
- Node's built-in test runner (via `tsx`) for unit & integration tests, **Playwright** with axe for end-to-end tests

> **Why PGlite instead of SQLite?** The brief asked for PostgreSQL with an optional zero-dependency local mode. PGlite *is* PostgreSQL (17), embedded in-process via WASM and persisted to a local folder – so local development uses exactly the same SQL dialect, enums, constraints and migrations as production. There is no second schema to keep in sync and no native module to compile.

## Quick start (local)

Requirements: **Node.js ≥ 20.9** (22 LTS recommended) and npm.

```bash
npm install
```

```bash
npm run dev
```

Open <http://localhost:3000>. On first start the embedded database is created in `./data/pglite`, migrations are applied and the **demo landscape** (a fictional logistics group: 31 applications, 51 technologies, 21 assets, 42 interfaces, 12 data objects, 12 initiatives) is loaded automatically.

### Using a local PostgreSQL instead

```bash
cp .env.example .env
```

Set `DATABASE_URL=postgres://user:password@localhost:5432/horizon` in `.env`, then:

```bash
npm run db:migrate
```

```bash
npm run db:seed
```

```bash
npm run dev
```

(Alternatively set `SEED_DEMO_DATA=true` and the app migrates and seeds a fresh database on first start.)

### Production build without Docker

```bash
npm run build
```

```bash
npm run start
```

A production build needs a login: set `ADMIN_EMAIL` and `ADMIN_PASSWORD`, [single sign-on or a shared password](#users-and-sign-in) in `.env`. Without one it shows a setup page instead of data. To try it on your own machine only, use `AUTH_DISABLED=true`.

## Docker deployment

The repository ships a multi-stage `Dockerfile` (Next.js standalone output, non-root user, health check) and a `docker-compose.yml` with the application, **PostgreSQL 17** and a persistent volume. The compose file is written for [Coolify](#deploy-with-coolify): it publishes **no host ports** and takes its secrets from generated variables. On a plain Docker host, add `docker-compose.local.yml`, which publishes the port and supplies local defaults.

### Local / plain Docker host

```bash
cp .env.example .env
```

In `.env`, set `SERVICE_PASSWORD_POSTGRES` (database password) and a login: `ADMIN_EMAIL` and `ADMIN_PASSWORD` for user accounts, or `SERVICE_PASSWORD_LOGIN` for one shared password. Then:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

Open <http://localhost:3000> (or `APP_PORT`). The app waits for the database health check, applies migrations automatically and – with `SEED_DEMO_DATA=true` (default in compose) – loads the demo data into the empty database. Data lives in the `postgres-data` volume and survives `docker compose down`; add `-v` to delete it.

Useful commands:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml logs -f app
```

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml exec db psql -U horizon -d horizon
```

The image can also run on its own with the embedded database (mount a volume for `/app/data`):

```bash
docker build -t horizon-ea .
```

```bash
docker run -d -p 3000:3000 -v horizon-data:/app/data -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD=<password> horizon-ea
```

### Deploy with Coolify

1. In Coolify create a new resource from this Git repository and choose the **Docker Compose** build pack. Keep the compose location `/docker-compose.yml` and select the branch to deploy (e.g. `main`).
2. Coolify reads the compose file and fills in the **Environment Variables** tab:
   - `SERVICE_PASSWORD_POSTGRES` – generated database password (the database is only reachable from the app container).
   - `SERVICE_PASSWORD_LOGIN` – generated password for one shared login with all rights. The user name is `admin` (change it with `BASIC_AUTH_USER`).
   - For user accounts instead, add `ADMIN_EMAIL` and `ADMIN_PASSWORD`, or `APP_URL` and the variables for [Google](#sign-in-with-google) or another [single sign-on](#users-and-sign-in). The shared login then keeps working for scripts only.
   - `SERVICE_PASSWORD_MCP` – generated read-write token for the [MCP endpoint](#mcp-server). Add `MCP_READ_TOKEN` yourself if you want a read-only one.
   - `SERVICE_PASSWORD_ENCRYPTION` – generated key that protects the access tokens of [connections](#connections).
   - `SEED_DEMO_DATA` (default `true`), `ALLOW_DEMO_RESET` and `ALLOW_REPLACE_IMPORT` (default `false`; an instance deployed earlier may still have `ALLOW_DEMO_RESET=true` stored), `NEXT_PUBLIC_CURRENCY` (default `EUR`).
3. Domain: `SERVICE_URL_APP_3000` tells Coolify to route the resource's domain to port 3000 of the `app` service. With a wildcard domain configured, Coolify generates one; otherwise enter your own for the `app` service including the internal port, e.g. `https://ea.example.com:3000`. Visitors still use normal HTTPS.
4. Deploy. Both containers have health checks; `/api/health` stays reachable without login so the check works. The `postgres-data` volume keeps the data across deployments.

> PostgreSQL only applies the password when its volume is first created. If you change `SERVICE_PASSWORD_POSTGRES` later, change it inside the database as well (or delete the volume to start over).

## Users and sign-in

What protects an instance follows from its settings:

| Settings | Result |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | **[Sign in with Google](#sign-in-with-google)** and an account for each person you let in |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | **Single sign-on** with any other OpenID Connect provider (Entra ID, Keycloak, …) and an account for each person |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | **Local accounts**: the first admin is created once and adds the others. Can be combined with single sign-on |
| `BASIC_AUTH_PASSWORD` alone | One **shared login** with all rights. Next to accounts it keeps working for scripts |
| none of them | Development: open. Production: a page that explains what to set, and `503` from the API, unless `AUTH_DISABLED=true` |

| Role | May |
| --- | --- |
| Viewer | read and export everything |
| Editor | also create, change, delete and import records, and work with connections |
| Admin | also replace or reset all data, manage users, API tokens, webhooks and connections |

**Single sign-on**: register HorizonEA at your provider with the redirect URI `https://ea.example.com/api/auth/oidc/callback` and set `APP_URL=https://ea.example.com`. New people start as `OIDC_DEFAULT_ROLE` (viewer). To take roles from the provider, name the claim, e.g. `OIDC_ROLE_CLAIM=groups`, `OIDC_ADMIN_VALUES=ea-admins`, `OIDC_EDITOR_VALUES=ea-editors`. For the first admin without such a claim, set `ADMIN_EMAIL` to that person's address. An existing account is linked by e-mail only if the provider confirms the address (`email_verified`). Some, such as Entra ID, do not send that: if your organisation alone decides which addresses exist there (a single Entra tenant, not a multi-tenant or public provider), set `OIDC_TRUST_EMAIL=true`. Anybody who can choose their own address could take over an account otherwise. If the first admin cannot get in, correct `ADMIN_EMAIL`, which works until somebody has signed in, or add `ADMIN_PASSWORD` and sign in with it.

An account stays linked to the provider it was first used with, and to the same person there: a new address under Settings → Users does not change who signs in. To hand an account to somebody else, delete it and add the person again. Before you change the provider, give an admin a password: that admin then deletes the other accounts and adds them again.

**Users** (Settings → Users): add people, change roles, set passwords, deactivate. Changes count from the next request. The last active admin cannot be removed. A session ends after 7 days without a visit and after 30 days in any case.

**API tokens** (Settings → API tokens) are for scripts and AI assistants, with a role and an optional end date. A token is shown once:

```bash
curl -H "Authorization: Bearer hea_…" https://ea.example.com/api/applications
```

### Sign in with Google

1. Open the [Google Cloud console](https://console.cloud.google.com/auth/overview), create or choose a project and set up the **OAuth consent screen** (“Google Auth Platform”): a name, a contact address, and the audience. *Internal* admits only your own Google Workspace. With *External*, anybody with a Google account can reach the sign-in, also while the app is in testing, because HorizonEA asks for name and e-mail address only. The rules below decide who gets in. Google does not have to verify the app.
2. Under **Clients**, create a client of the type **Web application** with the authorised redirect URI `https://<your address>/api/auth/oidc/callback`.
3. Set these variables and restart:

```bash
APP_URL=https://ea.example.com
GOOGLE_CLIENT_ID=….apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=…
# Your Gmail or Google Workspace address: the first admin. Can be corrected until somebody has signed in
ADMIN_EMAIL=you@example.com
# Optional: everybody from these Google Workspace domains may sign in
GOOGLE_ALLOWED_DOMAINS=example.com
```

Everybody can have a Google account, so signing in with one is not enough to get in:

- **People you add** under Settings → Users, without a password, get in with the role you gave them. So does everybody who already has a local account with their Google address.
- **Everybody from a Google Workspace** in `GOOGLE_ALLOWED_DOMAINS` gets an account at the first sign-in, with the role `OIDC_DEFAULT_ROLE` (viewer). What counts is the domain that Google names for the account, not the text of the e-mail address. Subdomains are domains of their own, and `gmail.com` has no effect.
- **Nobody else** gets an account. Whoever has one keeps it when the domains change, until you deactivate it.

Google confirms only addresses of Gmail and Google Workspace (`@gmail.com` and `@googlemail.com` are the same). A Google account with any other address is not linked to the account you added, because the address may belong to somebody else by now. Add such people with their Gmail address or give them a password. Google sends no roles, so leave `OIDC_ROLE_CLAIM` unset.

### Sign-in from an MCP client

With single sign-on, MCP clients such as claude.ai need only the URL `https://ea.example.com/api/mcp`. They find your identity provider by themselves, the person signs in, and the connection has the role and the name of that person. Requirements:

- `APP_URL` is set.
- The provider issues access tokens as JWT with the audience `https://ea.example.com/api/mcp`. If it uses another audience, set `MCP_OAUTH_AUDIENCE`, and `MCP_OAUTH_SCOPES` if the client has to request a certain scope.
- The provider lets clients register automatically. Otherwise register one and enter its client ID in the connector.
- If the access token contains no e-mail address, the person signs in to HorizonEA in the browser once before the first connection.

Google does not meet them: its access tokens are meant for Google alone, and clients cannot register there. With Google, connect MCP clients with an API token.

API tokens, `MCP_TOKEN`, `MCP_READ_TOKEN` and the shared login still work.

## Configuration

All settings are environment variables (see [`.env.example`](.env.example)); `npm run dev/start` and `docker compose` both read `.env`.

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | – | PostgreSQL connection string. Unset → embedded PGlite. |
| `PGLITE_DATA_DIR` | `./data/pglite` (`/app/data/pglite` in Docker) | Storage folder of the embedded database. |
| `DATABASE_POOL_SIZE` | `10` | Max PostgreSQL connections. |
| `SEED_DEMO_DATA` | `true` for PGlite, `false` for PostgreSQL | Load demo data when the app starts against a **brand-new** database. |
| `ALLOW_DEMO_RESET` | `true` with the embedded database, `false` with `DATABASE_URL` | Lets admins use “Reset to demo data” / “Clear all data” and `POST /api/demo-data`. On only for `true`. |
| `ALLOW_REPLACE_IMPORT` | `true` with the embedded database, `false` with `DATABASE_URL` | Lets admins run imports that replace everything, e.g. to restore a snapshot. On only for `true`. |
| `NEXT_PUBLIC_CURRENCY` | `EUR` | Currency for budgets and run costs (build-time for client components; a Docker build arg). |
| `MIGRATIONS_DIR` | `./drizzle` | Location of the SQL migrations. |
| `APP_URL` | the forwarded host | Public address, e.g. `https://ea.example.com`. Needed for single sign-on and for MCP clients that sign in. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | – | First admin (password: at least 8 characters), created once while there is no account; switches on user accounts. With single sign-on the password may be left out: the person then signs in with this verified address, which can be corrected until somebody has signed in. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | – | OAuth client for [signing in with Google](#sign-in-with-google). Together they switch on user accounts. They replace the three `OIDC_…` variables below. |
| `GOOGLE_ALLOWED_DOMAINS` | – | Comma-separated Google Workspace domains whose people get an account at the first sign-in. Unset: only people an admin has added. |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | – | OpenID Connect provider and client. Together they switch on single sign-on and user accounts. |
| `OIDC_SCOPES` | `openid profile email` | Scopes requested at sign-in, also with Google. |
| `OIDC_DEFAULT_ROLE` | `viewer` | Role of new accounts, also with Google, and of everyone the role claim gives no role. |
| `OIDC_TRUST_EMAIL` | `false` | `true` links people to prepared accounts by e-mail address although the provider does not confirm addresses. No effect with Google. |
| `OIDC_ROLE_CLAIM` | – | Claim that decides the role at every sign-in, by name or path, e.g. `groups` or `realm_access.roles`. Unset: admins assign roles in HorizonEA. |
| `OIDC_ADMIN_VALUES` / `OIDC_EDITOR_VALUES` / `OIDC_VIEWER_VALUES` | `admin` / `editor` / `viewer` | Comma-separated claim values for each role. |
| `BASIC_AUTH_PASSWORD` / `BASIC_AUTH_USER` | – / `admin` | One shared login (HTTP Basic Auth) with all rights. Next to user accounts it works for scripts only. |
| `TRUSTED_PROXIES` | `1` | Number of proxies in front of the app, e.g. `2` for a CDN and Traefik. The limit on failed sign-ins uses the address they report. |
| `AUTH_DISABLED` | `false` | `true` lets a production instance run without a login. Only behind an access control of your own. |
| `MCP_TOKEN` | – | Shared bearer token for read-write access to the [MCP endpoint](#mcp-server). |
| `MCP_READ_TOKEN` | – | Shared bearer token for read-only access to the MCP endpoint. |
| `MCP_ALLOWED_ORIGINS` | – | Extra host names (comma-separated) of web pages that may call the MCP endpoint without a token. `localhost` is always allowed; pages that send a token are not restricted. |
| `MCP_ENABLED` | `true` | Set to `false` to switch the MCP endpoint off. |
| `MCP_OAUTH_AUDIENCE` / `MCP_OAUTH_SCOPES` | `<APP_URL>/api/mcp` / `OIDC_SCOPES` | Audience that access tokens must carry, and scopes that MCP clients are told to request. |
| `EOL_LOOKUP` | `true` | `false` switches off the lookup at endoflife.date, e.g. for offline installations, and with it the connections to Coolify and GitHub. |
| `EOL_DIGEST` | `true` | `false` stops the server from sending the end-of-life digest by itself. |
| `WEBHOOK_ALLOW_PRIVATE` | `false` | `true` allows webhook receivers on private and loopback addresses. |
| `ENCRYPTION_KEY` | – | Protects the access tokens of [connections](#connections), which need it: at least 16 characters, e.g. from `openssl rand -hex 32`. After a change, enter the tokens again. |
| `CONNECTION_ALLOW_PRIVATE` | `false` | `true` allows connections to Coolify, GitHub Enterprise or Grafana on private and loopback addresses. |
| `SERVICE_PASSWORD_POSTGRES` / `SERVICE_PASSWORD_LOGIN` / `SERVICE_PASSWORD_MCP` / `SERVICE_PASSWORD_ENCRYPTION` | generated by Coolify | docker compose: database password, login password (mapped to `BASIC_AUTH_PASSWORD`), MCP token (mapped to `MCP_TOKEN`) and encryption key (mapped to `ENCRYPTION_KEY`). Set them in `.env` for local compose runs. |
| `APP_PORT` | `3000` | Host port used by `docker-compose.local.yml`. |

Behind an outgoing HTTP proxy, start the server with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY` in its environment (Node.js 22.21 or later; `.env` is read too late for this). The EOL lookup and the identity provider then go through the proxy; webhooks and connections always connect directly.

## npm scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Development server with hot reload |
| `npm run build` / `npm run start` | Production build / server |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint checks |
| `npm test` / `npm run test:coverage` | Unit and integration tests against an in-memory PostgreSQL; the second one also checks the coverage of `src/lib` |
| `npm run test:e2e` | End-to-end and accessibility tests in Chromium against the production build (`npm run build` and `npx playwright install chromium` first) |
| `npm run db:generate` | Generate a new SQL migration after changing `src/lib/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:seed` | Load demo data into an empty database (`npm run db:reset` wipes and re-seeds) |
| `npm run db:studio` | Drizzle Studio (requires `DATABASE_URL`) |
| `npx tsx scripts/mcp.ts` | [MCP server over stdio](#local-stdio-server) (requires `DATABASE_URL`) |

The `db:*` scripts read `.env` like the app and print which database they use.

> The embedded database can only be opened by **one process at a time**; a second one stops with a message instead of losing data. Stop `npm run dev` before running `db:*` scripts against it – or use **Import / Export → Reset to demo data** in the running app.

## Domain model

```mermaid
erDiagram
    APPLICATION ||--o{ INTERFACE : "source of"
    APPLICATION ||--o{ INTERFACE : "target of"
    APPLICATION |o--o{ INTERFACE : "passes on"
    INTERFACE   ||--o{ INTERFACE_DATA_OBJECT : carries
    DATA_OBJECT ||--o{ INTERFACE_DATA_OBJECT : "carried by"
    FLOW        ||--o{ FLOW_STEP : "consists of"
    INTERFACE   |o--o{ FLOW_STEP : "goes over"
    APPLICATION |o--o{ FLOW_STEP : "happens in"
    DATA_OBJECT |o--o{ FLOW_STEP : "is about"
    APPLICATION |o--o{ DATA_OBJECT : "leading for"
    APPLICATION ||--o{ APPLICATION_TECHNOLOGY : uses
    TECHNOLOGY  ||--o{ APPLICATION_TECHNOLOGY : "used by"
    APPLICATION ||--o{ APPLICATION_ASSET : "deployed on"
    ASSET       ||--o{ APPLICATION_ASSET : hosts
    APPLICATION |o--o{ APPLICATION_ASSET : "in front of"
    TECHNOLOGY  |o--o{ ASSET : "OS / platform of"
    INITIATIVE  ||--o{ INITIATIVE_ITEM : "maps As-Is → To-Be"
    INITIATIVE  ||--o{ INITIATIVE_PHASE : "phases / milestones"
    APPLICATION |o--o{ INITIATIVE_ITEM : "source / target"
    TECHNOLOGY  |o--o{ INITIATIVE_ITEM : "source / target"
    CAPABILITY  |o--o{ CAPABILITY : "part of"
    CAPABILITY  ||--o{ APPLICATION_CAPABILITY : "supported by"
    APPLICATION ||--o{ APPLICATION_CAPABILITY : supports
    APPLICATION ||--o{ APPLICATION_COST : costs

    APPLICATION {
        uuid id
        text name
        text business_domain
        enum criticality
        text owner
        enum lifecycle_status
        enum architecture_state
        date go_live_date
        date planned_eol_date
        enum hosting_model
    }
    TECHNOLOGY {
        uuid id
        text name
        text version
        enum category
        text vendor
        date release_date
        date eol_date
        date extended_support_end_date
        enum standardization_status
    }
    ASSET {
        uuid id
        text name
        enum asset_type
        enum environment
        text location
        uuid operating_system_id
        text owner
        date eol_date
    }
    INTERFACE {
        uuid id
        text name
        text data_flow
        text protocol
        enum integration_pattern
        enum direction
        uuid via_application_id
        enum architecture_state
    }
    DATA_OBJECT {
        uuid id
        text name
        enum classification
        bool personal_data
        uuid leading_application_id
        text owner
    }
    INTERFACE_DATA_OBJECT {
        uuid id
        enum direction
        text notes
    }
    FLOW {
        uuid id
        text name
        text trigger
        text owner
    }
    FLOW_STEP {
        uuid id
        text name
        int position
        uuid interface_id
        uuid application_id
        uuid data_object_id
        enum direction
    }
    APPLICATION_ASSET {
        uuid id
        text role
        enum environment
        text address
        uuid entry_application_id
        enum architecture_state
    }
    INITIATIVE {
        uuid id
        text name
        enum strategy
        enum status
        date start_date
        date target_date
        int budget
        int effort_person_days
        enum risk_level
        text risk_notes
    }
    INITIATIVE_ITEM {
        uuid id
        enum kind
        uuid source_application_id
        uuid target_application_id
        uuid source_technology_id
        uuid target_technology_id
        text notes
    }
    INITIATIVE_PHASE {
        uuid id
        text name
        date start_date
        date end_date
        enum status
        int sort_order
    }
    CAPABILITY {
        uuid id
        text name
        uuid parent_id
        int sort_order
    }
    APPLICATION_CAPABILITY {
        uuid id
        enum support_level
        text notes
    }
    APPLICATION_COST {
        uuid id
        enum category
        int annual_amount
        date valid_from
        date valid_to
    }
```

| Enum | Values |
| --- | --- |
| Criticality | Tier 1, Tier 2, Tier 3 |
| Lifecycle status | Planned, Active, Phase-Out, Retired |
| Architecture state | As-Is, To-Be, Both |
| Hosting model | On-Premises, Cloud, SaaS, Hybrid |
| Technology category | Language, Framework, Database, Operating System, Middleware, Infrastructure |
| Standardization | Approved, Containment, Sunset, Prohibited |
| Asset type / environment | Server, Cluster, Cloud Account, Network Device, Storage / Prod, Staging, Dev |
| Integration pattern | Synchronous API, Asynchronous Messaging, Event Streaming, File Transfer, Database Integration, ETL / Batch |
| Data classification | Public, Internal, Confidential, Restricted |
| Direction of the data | Source to target, Target to source, Both ways |
| Migration strategy | Rehost, Replatform, Refactor, Replace, Retire, Retain |
| Initiative status | Backlog, In Progress, Blocked, Completed |
| Capability support | Full, Partial |
| Cost category | Licence, Subscription, Infrastructure, Operations, Support |

Integrity rules are enforced in the database (unique names, foreign keys with cascades, no self-referencing interfaces) and in the API (date ordering, mapping completeness, enum values). Every record has a `revision` that counts up with each change, so that people cannot [overwrite each other](#rest-api) unnoticed.

## How risk, EOL and delta are calculated

**EOL status** (technologies, assets, application planned EOL) relative to today: *Past EOL* (red) · *Extended support* (past standard EOL but within paid extended support, orange) · *EOL < 6 months* (amber) · *EOL < 12 months* (yellow) · *Supported* (green) · *No EOL date*.

**Application risk** (`src/lib/risk.ts`) – evaluated for every non-retired application:

| Finding | Severity |
| --- | --- |
| Uses a technology past EOL, or a *Prohibited* standard | critical |
| Technology on extended support only, or EOL within 6 months | high |
| Technology EOL within 12 months, or a *Sunset* standard | medium |
| *Containment* standard, or no EOL date recorded | low |
| Hosting asset past / near end of support; asset OS inherits all technology rules. A planned move (*To-Be*) does not count yet, neither here nor in the EOL lists | as above |
| Planned EOL date passed while still Active / Phase-Out | high |
| Phase-Out without an open initiative covering it | medium |
| Current interface to a *Retired* application / to a *Phase-Out* application | high / low |

Risk **level** = worst finding; **score** = Σ severity weights (10 / 5 / 2 / 1) × criticality factor (Tier 1 = 3, Tier 2 = 2, Tier 3 = 1). **High-risk dependencies** = distinct app→technology, app→asset and app→app links of operational applications with a high or critical finding.

Every EOL finding also says whether an open initiative solves it: *no plan*, *planned in time* or *planned late* with the number of days, counted against the end of the last support, including extended support. The plan for the technology itself (it gets replaced) and for the affected application (it goes away or moves) are shown separately. An initiative that names applications replaces a technology for these only, and one whose target date has passed counts as overdue.

**Delta classification** (`src/lib/delta.ts`): `To-Be` only → *Introduced*; `As-Is` only → *Decommissioned*; `Both` → *Modified* when an open Rehost / Replatform / Refactor / Replace initiative maps the application, or replaces a technology it uses; otherwise *Unchanged*. Interfaces follow their own architecture state.

> The demo data uses publicly announced vendor lifecycle dates as of late 2026 for illustration. Verify dates against vendor lifecycle pages (e.g. <https://endoflife.date>) before relying on them.

## Data flows

An interface is entered once and shown in three ways:

| View | The question | Where the answer comes from |
| --- | --- | --- |
| **Logical** | Which data goes where, and how confidential is it? | You link data objects to interfaces |
| **Physical** | On which server, under which address and through which proxy does it run, in each environment? | Worked out from a [connection to Coolify](#connections) and from the IT assets linked to the applications |
| **Observed** | Does the call really happen? Which calls has nobody documented? | Worked out from traces in Grafana and, if you want, from addresses that are set in Coolify |

The page of an interface shows all three together. **Data flows** in the navigation lists interfaces and data objects and draws [flows](#flows), and the **Landscape map** has a view of its own for the first two.

| Logical | Physical |
| --- | --- |
| ![Which data goes where](docs/screenshots/landscape-logical.jpg) | ![Where it runs](docs/screenshots/landscape-physical.jpg) |

### What to enter where

Most of it is worked out. What only people know is entered once:

| What | Where |
| --- | --- |
| A data object such as *Customer* or *Invoice*: classification, personal data, and the application that holds the leading copy. It is business information, not a table or a file | **Data flows → Data objects**. **Suggested from your interfaces** makes data objects of the words in your interfaces, several in one step |
| Which interface carries it, and which way | **Add data object** on the page of the interface. What counts is the way of the data: a synchronous API goes from the caller to the called application, but the data often comes back |
| A message broker or gateway in between | **Passed on by** on the interface. The two real ends stay source and target |
| A server, an address, a CDN or a planned move that no connection finds | **Link IT asset** on the application, see [below](#where-an-application-runs) |

Many at once: import the CSV files `data-objects` (`name,classification,personalData,leadingApplication,owner`) and `interface-data-objects` (`interface,dataObject,direction`).

The page of a data object lists who has it, services outside first. In each architecture state only the interfaces count whose two applications exist there, as in the flows and on the map. An application counts as outside when its hosting model is SaaS. When personal, confidential or restricted data goes there, or over a protocol without encryption such as `http`, `ftp` or *MQTT without TLS*, the page asks you to check it. That is no verdict: HorizonEA does not know your contracts and tunnels.

### Flows

A list says what there is, but not how one thing leads to the next. **Data flows → Flows** shows that in two ways:

| | What it shows | What you enter |
| --- | --- | --- |
| **The way of a data object** | From left to right: where it comes from, which applications it goes through, and who gets it at the end. The page of the data object shows it as well | Nothing. It is drawn from the interfaces that carry it |
| **A named flow**, such as *Customer books an appointment* | From top to bottom: what happens step by step between the applications, over several interfaces and data objects | The steps, once |

![A named flow: its steps between the applications](docs/screenshots/flow.jpg)

A named flow has a name people use, something that starts it, somebody who answers for it, and steps. A step goes over an interface you have documented, or happens inside one application:

- What counts is the way of the data in this step. A call and its answer are two steps over the same interface.
- Steps can happen at the same time.
- **Make a flow from this** on the page of a data object creates a draft with one step for each connection. Put the steps in order and take out what does not belong there.
- Protocol, servers and addresses stay with the interface. Change them there, and every flow is right.

There is one flow for *As-Is* and *To-Be*. Steps that do not exist in the chosen state are named instead of drawn. For a planned change, add the step over the new interface and let it start *at the same time* as the one it replaces, with the same data object or the same name, as *Invoice to payment* in the demo data does. The delta view then shows both and says that one replaces the other. When the initiative is [completed](#completing-an-initiative), the old step goes.

A flow also says how confidential its data is, whether it is about people, which services outside get it, and for each step whether [its calls were seen](#what-was-seen). Interfaces and applications name the flows that go through them, and the [impact analysis](#impact-analysis) names those that stop.

Many at once: import the CSV files `flows` (`name,trigger,owner,description`) and `flow-steps` (`flow,name,position,interface,application,dataObject,direction`). Steps with the same `position` happen at the same time; fill in either `interface` or `application`.

### Where an application runs

The card **How it runs** on an application lists, for each environment, the servers with their location, the addresses, what stands in front of them, and where the other end of each interface runs. The page of an IT asset shows the same from the other side. With a [connection to Coolify](#connections) this fills itself. Enter only what no connection knows, with **Link IT asset** or the pencil next to a place:

| Field | When to fill it in |
| --- | --- |
| Role | For orientation, e.g. *Application server*. Write *Database* or *Storage* if the asset only keeps data, so that no call leads there. IT assets of the type *Storage* or *Network Device* are left out by themselves |
| Environment | When it differs from that of the IT asset, e.g. a staging copy on a production server. One entry for each environment; an entry without one counts for that of the IT asset, and one that a connection has added for the environment in which it found the application |
| Address | When no connection finds it, e.g. `https://shop.example.com` or `db.internal:5432`. Everybody can read it, so a user name, a password or parameters are refused |
| In front of it | When a CDN or gateway takes the calls from outside first |
| Architecture state | For a planned move: *As-Is* for the old place, *To-Be* for the new one |

### What was seen

With [traces from Grafana or addresses from Coolify](#connections), every interface says how it compares with reality:

| | |
| --- | --- |
| **Seen** | A call was recorded within the last 30 days. The number counts 24 hours, as of the last read that found any |
| **Configured** | The address of the other end is set in an environment variable, but no call was recorded within the last 30 days |
| **Not seen** | The calling application sends traces, and none of the last 30 days shows this call. When there was an earlier one, the page of the interface names its date |
| **Not checked** | Nothing that could have seen it is connected, or the interface is only planned |

*Not seen* is a hint and no proof. The call may be rare, such as a yearly report, or its library leaves no trace; and each read covers 24 hours only, so switch on **Read every day**. Ask the owner before you delete such an interface. *Seen* has its limits as well: it says that one application calls the other, not which data goes there, and several interfaces between the same two applications share their calls.

Through a gateway or broker one recorded side is enough, as long as no other interface takes it. When several interfaces share it, such as everything a shop sends to its broker, the other side has to show calls as well, unless nobody would notice them there. Calls that an interface of today explains do not count for a planned one between the same applications. A **Database Integration** is also seen when the reader calls an IT asset that is linked to the owner as its database.

The other way round, the page of the connection lists [calls without an interface](#calls-without-an-interface).

## Planning tools

### EOL dates

**Look up EOL dates** (Technologies page, or a single technology) compares the catalog with <https://endoflife.date> and proposes release, end-of-life and extended-support dates. Nothing is stored until you accept a proposal. A technology is matched by its name; when that is ambiguous, enter product and cycle on the technology (**Product on endoflife.date** and **Release cycle there**, e.g. `postgresql` and `17`). Only names of products are sent, no other data; `EOL_LOOKUP=false` switches the lookup off.

The dashboard lists every end of life within 12 months **without a timely plan**. The same comparison feeds the **digest**: when something enters the 12 or 6 month window or reaches the end of its support, standard and extended, webhooks that want the event `eol.digest` are told once, with the affected applications, their owners and the plan. `GET /api/jobs/eol-digest` shows what would be sent next; `POST` sends it at once.

### Impact analysis

"What breaks if this goes away?" Application, asset and technology pages have an **Impact** card that lists every affected application, the nearest and most critical first, with the path that leads there. In the landscape map, tick **Impact of the selected application**. The same analysis is available as `GET /api/impact?applicationId=…` (or `assetId`, `technologyId`; optional `state=As-Is|To-Be`) and as the MCP tool `analyze_impact`.

| Integration pattern | Source → target | Who depends on whom |
| --- | --- | --- |
| Synchronous API | caller → called | the caller |
| Asynchronous Messaging, Event Streaming, File Transfer, ETL / Batch | sender → receiver | the receiver |
| Database Integration | owner → reader | the reader; the owner *possibly* |

Bidirectional interfaces make both sides depend on each other. Besides its interfaces an application needs:

| What goes away | The application is affected |
| --- | --- |
| A technology it uses | yes |
| An IT asset it runs on | yes if it runs there in production, otherwise *possibly* |
| An application in front of it, such as a CDN | yes if every place in production is reached through it, otherwise *possibly* |
| A message broker or gateway that passes an interface on | like the interface: whoever depends on it |

**Flows that stop** names the [flows](#flows) with a step that needs the application that goes away, or one that goes down with the technology it uses or the asset it runs on in production, and says which step that is. **Flows that may be affected** only need an application that is affected in another way, for example because it calls the one that goes away: without the mail service the shop cannot send mails, but it still takes payments. Flows that need an application which itself only *possibly* is affected are there as well. The REST answer and `analyze_impact` have both as `flows`, the second kind with `certain: false`.

The environment is the one entered for the application on that asset, or else that of the asset. For a link that a connection has added, it is the one in which the application was found there. As-Is and To-Be are analysed separately, so a planned move only counts in To-Be. Retired applications are left out. If you entered synchronous APIs as provider → consumer, swap source and target.

### Completing an initiative

**Complete** on an initiative, or dragging its card to *Completed*, shows what changes in the landscape: old applications are retired and their run costs end, new ones become active, technology links and platforms move to the new version, interfaces of retired applications are removed and planned ones become current. The same goes for the places where the applications run: links to IT assets that are only planned become current, and those that were to go, or belong to a retired application, are removed. An initiative with the strategy *Retain* changes nothing. Untick what does not apply; the rest is applied in one step or not at all. Changes that also affect something outside the initiative are not ticked and say why.

When the initiative names a replacement, it also takes over what the old application did for others: as the leading application of a data object, passing interfaces on, or standing in front of another application. Data objects that only a removed interface carried move to the interface that takes its place. When there is none yet, the removal is not ticked and names the data that would be lost. The same goes for the steps of [flows](#flows): they go over the interface that takes the place of the old one, turned round where that one points the other way, and what happened inside the old application happens in the new one. A planned step with the same name (apart from that of the replaced application), or at the same place with the same data object, stands in for one old step: that one is removed, and the text says which. When nothing takes over, the removal names the flows that lose a step. A completed initiative offers **Update landscape** while something is still missing.

### Capabilities

**Capabilities** shows what the business does as nested boxes, with the number of supporting applications and the highest risk among them, for As-Is and To-Be. Filter by *without an application* and *several applications* to find gaps and overlaps. Link applications on the capability or on the application page, or import two CSV files: `capabilities` (`name,parent,sortOrder`) and `application-capabilities` (`application,capability,supportLevel`).

### Run costs

Add cost lines in the **Run costs** card of an application, or import them as CSV (`application-costs`; rows match by application, category and start date).

- The yearly cost is the sum of the lines valid today. No line means *unknown*, not zero; enter `0` for something that costs nothing.
- When an amount changes, end the line and add a new one. For a planned application, let the line start at go-live.
- An initiative compares the applications it maps from with those it maps to: **before** is the day it started, or today if it has not, **after** is the day after the target completion, or today once that has passed.
- Payback = budget ÷ yearly savings. If a cost is missing or run costs do not fall, the page says so instead of showing a time.

`GET /api/dashboard` returns the totals as `runCosts`; the MCP tools `get_application`, `get_initiative`, `get_portfolio_summary` and `list_applications` (`sortBy: "cost"`) return the same figures.

## Change history and webhooks

Changes made in the app, through the REST API, MCP and imports are recorded in the same transaction as the change itself. The log survives "Clear all data". Loading demo data, clearing and replace imports appear as one entry each and cannot be undone from the history; import a JSON snapshot for that.

`GET /api/audit` returns `{ "entries": […], "total": 12, "nextCursor": 345 }`, newest first. Filters: `collection`, `record` (id; without `collection` it includes the links, interfaces, steps of flows, items, phases and costs of the record), `change`, `person`, `action`, `q` (record name), `from` / `to` (UTC, inclusive), `cascaded=false` (leaves out consequences of another change). Paging: `limit` (up to 200) and `cursor` (the `nextCursor` of the previous page).

**Restore** brings a deleted record back under its old id, with everything that was deleted because of it, and links again what was unlinked. That covers all levels: an application comes back with its interfaces, their links to data objects and the steps of flows that go over them. A step gets its old place in the flow back; another one that has it by now moves on. If the name has been taken in the meantime, rename the other record first. Links to records that no longer exist are left out and listed.

### Webhooks

Admins add receivers under **Settings → Webhooks**. The signing secret is shown once. Every event is a `POST` with JSON:

```json
{
  "id": "5cc9a620-0c2c-4328-b5c8-6f6dc26f5d6e",
  "event": "record.changed",
  "text": "Ana changed the application \"WMS\": Owner",
  "changeId": "0d0c…",
  "at": "2026-12-26T16:21:24.864Z",
  "by": "Ana",
  "source": "ui",
  "total": 1,
  "changes": [
    {
      "action": "update",
      "collection": "applications",
      "id": "52cd…",
      "name": "WMS",
      "fields": [{ "field": "owner", "from": null, "to": "Team Logistics" }],
      "cascaded": false
    }
  ]
}
```

- `action` is `create`, `update`, `delete` or `restore`. When the whole repository was replaced, there is one change with `clear`, `seed` or `import` and `counts`.
- At most 200 changes are listed; `total` is the real number. `GET /api/audit?change=<changeId>` returns all of them.
- `event` is also sent as `X-Horizon-Event`, `id` as `X-Horizon-Delivery`. The id stays the same when a delivery is repeated. Events can arrive twice or, after a failure, out of order.
- Answer with a 2xx status within 10 seconds. Otherwise the event is repeated after 1, 5 and 30 minutes, then after 2, 6, 12 and 24 hours. Redirects are not followed. Deliveries are kept for 30 days.
- Receivers on private or loopback addresses are refused unless `WEBHOOK_ALLOW_PRIVATE=true`. Webhooks connect directly and do not use an outgoing proxy.

Check the signature, an HMAC-SHA256 over timestamp and body, before you trust an event:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the body exactly as received, before JSON.parse
function isFromHorizon(headers, rawBody, secret) {
  const timestamp = headers["x-horizon-timestamp"];
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false; // an old request, sent again by someone else
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"));
  const received = Buffer.from(headers["x-horizon-signature"] ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

## Connections

A connection asks another system what is really there. It keeps technologies, servers and end-of-life dates in step with it, and shows which calls really happen:

- **Coolify** knows the servers with their operating system, the applications, databases and services, and which images run in which version.
- **GitHub** knows which languages, frameworks and images your code uses: from `package.json`, `composer.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, their lock files where they help, version files such as `.nvmrc`, Dockerfiles and compose files. Every folder with files of this kind is an item of its own.
- **Grafana** knows from the traces in Tempo which services exist and which addresses they really called within the last 24 hours.

The dates come from <https://endoflife.date>, so `EOL_LOOKUP=false` switches the connections to Coolify and GitHub off as well. Packages without a known lifecycle are left out.

### Set up

Admins add connections under **Settings → Connections**. The server needs `ENCRYPTION_KEY`, any long random text, to store the access tokens; the docker compose files take it from `SERVICE_PASSWORD_ENCRYPTION`, which Coolify generates. With `docker-compose.local.yml`, `ENCRYPTION_KEY` in `.env` works as well.

- **Coolify** (version 4): open **Keys & Tokens → API tokens** and create a token with the permission `read` only. If your instance does not offer this yet, switch on the API under **Settings → Advanced**. A token belongs to one team. Enter the address of the instance, e.g. `https://coolify.example.com`.
  **Also read addresses from environment variables** finds out which other systems your applications are set up to call. Weigh it up: the token then needs the permission `read:sensitive`, and with that it can read the passwords and keys in these variables. HorizonEA keeps only [scheme, host and port](#security) of an address, but whoever gets hold of the token can read the rest. In Coolify you can limit a token to single projects. Variables that are locked in Coolify stay unknown, because it shows their values to nobody. When you switch this off again, create a new token with `read` only and delete the old one.
- **GitHub**: under **Settings → Developer settings → Fine-grained tokens** create a token with access to the repositories in question and the permission **Contents: Read-only**. Enter the repositories as `owner/name`, one per line, at most 50. For a GitHub Enterprise Server also enter the address of its API, e.g. `https://github.example.com/api/v3`.
- **Grafana**: your applications have to send their traces to Tempo (2.4 or later), and Grafana needs it as a data source. Under **Administration → Users and access → Service accounts** add an account with the role `Viewer` and create a token for it. Enter the address of Grafana, e.g. `https://grafana.example.com`. HorizonEA lets Tempo count the calls by service and address (`server.address`, or the older `net.peer.name`) and never loads a single trace. Tempo 2.5 to 2.10 answer at most 3 hours at once by default, so HorizonEA then asks for the day in parts. Only if somebody has set `query_frontend.metrics.max_duration` to less than `3h`, raise it.

### Use

1. **Read now** lists what the source has. Nothing in the landscape changes yet.
2. **Decide** what each item is: link it to an application or an IT asset you already have, create a new one, or ignore it. Several items can belong to one application, for example its frontend, its database and its repository. Similar names are suggested. New applications and servers are created when you save.
3. **What will change** shows the consequences. **Apply** carries them out in one step, and the change history keeps them. Grafana changes no records, so there you go on with the [calls](#calls-without-an-interface).

With **Read every day and apply the changes** the server reads the source once a day and applies the changes by itself. It also looks every hour whether there is something left to apply, so your decisions take effect within the hour, without **Apply**. New items wait for your decision in any case, and what could not be read appears with the connection. Editors do all this, admins also manage the connections. The same steps are available through the [REST API](#rest-api) (`/api/connections`) and [MCP](#what-clients-can-do), where tokens cannot be entered.

| Changes by itself | Stays with you |
| --- | --- |
| Adds technologies that are missing in the catalog, with their dates | Which item is which application or server |
| Links applications to the technologies they use and the servers they run on | Dates, names and links that somebody has entered. Only empty fields of a technology are filled in, and next to an entry about where an application runs no second one is added |
| Updates the operating system of a server when the source reports a newer version of it, e.g. Ubuntu 22.04 → 24.04 | Any other difference in the operating system. It is only pointed out |
| Removes links it has added itself when the source no longer confirms them | Records. A connection never deletes one, also not when you delete the connection |

A link that you delete although the source still confirms it comes back with the next apply; ignore the item instead. What names no fixed version is listed but not linked, such as the image `redis:latest`, or `Django>=5.0,<6.0`, which can be one of several releases.

### Calls without an interface

Grafana, and Coolify when it also reads addresses, tell who calls whom. Link the services and the called addresses to your applications and IT assets, or create a SaaS application for a service of another company. The page of the connection then lists every call between them that no interface documents. **Add interface** documents it, a call to an IT asset becomes a link between the two, and **Ignore** leaves it out from now on, until you link one of its ends to something else. Nothing is added by itself. What the interface carries is added [on its page](#what-to-enter-where). An address counts as gone when it is no longer configured, or after 30 days without a call.

### Security

- Connections only read. They use no passwords or compose files that Coolify may show to a token with more rights. Environment variables are read only when you switch that on: scheme, host and port of the addresses in them are kept together with the names of the variables, everything else is dropped at once. Only editors get to see those names. An address of which the host is not certain is left out: when its password is not encoded, or when its scheme is none of those a host always follows. The addresses of notification services, for example, can start with a token.
- Access tokens are stored encrypted (AES-256-GCM) and never shown again, neither in the app nor in the API, history or logs. Whoever changes the address has to enter the token again.
- When `ENCRYPTION_KEY` changes or is lost, enter the tokens again. Everything else stays.
- Redirects are not followed, and sources on private or loopback addresses are refused unless `CONNECTION_ALLOW_PRIVATE=true`. Connections do not use an outgoing proxy.

## Import & export

- **JSON snapshot** (`GET /api/export`): `{ "format": "horizon-ea", "version": 1, "exportedAt": "…", "data": { "applications": [...], "technologies": [...], … } }` – re-importable as a backup (`replace` mode restores it exactly). It holds the architecture records, not users, tokens, webhooks, connections or the change history; use `pg_dump` for those.
- **CSV per collection** (`GET /api/export/:collection?format=csv`): one row per record with `id` columns **and** readable reference columns, e.g. `sourceApplicationId, sourceApplication`.
- **Import** (`POST /api/import`, or the Import / Export page), up to 20 MB as a file or JSON body:
  - `merge` (default) – rows are matched by `id`, then by natural key without regard to letter case: name (technologies: name and version; interfaces: name, source and target; links and initiative items: the records they connect; application and IT asset: also the environment, where an empty cell means that of the IT asset, and a file without that column means the only link between the two; run costs: application, category and start; steps of flows: flow, name, and the interface or application, which can be left out when only one step has that name). Matches are updated (columns missing from the file are left untouched, an empty cell in an optional text or date column clears the value), others created. Importing the same file twice changes nothing.
  - `replace` – deletes all data first, then imports; a snapshot is restored including its created and updated times. Needs the role `admin`, `ALLOW_REPLACE_IMPORT` and `confirmDelete=<number of records that get deleted>`. A dry run reports this number as `deletes`; the page asks for confirmation.
  - References may be given as ids **or** readable names (`sourceApplication=SAP ECC 6.0`, `technology=PostgreSQL 17`); enum values are matched case-insensitively (`tier1`, `on premises`); dates accept `YYYY-MM-DD` and `DD.MM.YYYY`.
  - **All-or-nothing**: if any row has a problem nothing is written and the response (HTTP 422) lists every problem per row. CSV rows are numbered as in a spreadsheet, with the header in row 1. Use `dryRun=true` to validate only: it finds everything the import would run into.
  - Unknown columns are ignored and listed under `warnings`.
- CSV values that a spreadsheet would run as a formula are exported with an apostrophe in front, which the import removes again.

```bash
# Restore a snapshot: ask for the number of records first, then confirm it
curl -F file=@horizon-ea.json -F mode=replace -F dryRun=true http://localhost:3000/api/import
curl -F file=@horizon-ea.json -F mode=replace -F confirmDelete=306 http://localhost:3000/api/import
```

Example – add interfaces from a spreadsheet:

```csv
name,sourceApplication,targetApplication,integrationPattern,protocol,architectureState
Order events,Salesforce Sales Cloud,Event Streaming Platform,event streaming,Kafka,To-Be
```

```bash
curl -F file=@interfaces.csv -F resource=interfaces -F mode=merge http://localhost:3000/api/import
```

## REST API

All endpoints accept and return JSON; a write needs `Content-Type: application/json` (otherwise `415`). Scripts sign in with an [API token](#users-and-sign-in). Validation errors return `422 { "error": "Validation failed", "issues": { "<field>": "<message>" } }`; unique-key conflicts `409`; unknown ids `404`; a missing role `403`.

| Collection | Endpoints |
| --- | --- |
| Applications | `GET/POST /api/applications` · `GET/PATCH/PUT/DELETE /api/applications/:id` |
| Technologies | `GET/POST /api/technologies` · `GET/PATCH/PUT/DELETE /api/technologies/:id` |
| IT assets | `GET/POST /api/assets` · `GET/PATCH/PUT/DELETE /api/assets/:id` |
| Interfaces (app ↔ app) | `GET/POST /api/interfaces` · `…/:id` |
| Application ↔ technology | `GET/POST /api/application-technologies` · `…/:id` |
| Application ↔ asset | `GET/POST /api/application-assets` · `…/:id` |
| Initiatives | `GET/POST /api/initiatives` · `…/:id` |
| Initiative items (As-Is → To-Be) | `GET/POST /api/initiative-items` · `…/:id` |
| Initiative phases | `GET/POST /api/initiative-phases` · `…/:id` |
| Capabilities | `GET/POST /api/capabilities` · `…/:id` |
| Application ↔ capability | `GET/POST /api/application-capabilities` · `…/:id` |
| Run costs | `GET/POST /api/application-costs` · `…/:id` |
| Data objects | `GET/POST /api/data-objects` · `…/:id` |
| Data objects of interfaces | `GET/POST /api/interface-data-objects` · `…/:id` · `POST /api/data-objects/link` (creates data objects and links them, all or nothing) · `POST /api/data-objects/:id/flow` (makes a flow from the way of a data object) |
| Flows | `GET/POST /api/flows` · `…/:id` · `POST …/:id/order` (puts all steps in order, all or nothing) |
| Steps of flows | `GET/POST /api/flow-steps` (without `position`, a new step comes last) · `…/:id` |
| Analytics | `GET /api/dashboard` (KPIs, EOL list, risk radar) · `GET /api/health` (liveness + database status) · `GET /api/health?ready` (503 unless the database works) · `GET /api/impact` · `GET /api/search?q=` |
| Planning | `GET/POST /api/initiatives/:id/complete` (preview / apply) · `POST/PATCH /api/technologies/eol-lookup` (propose / accept) · `GET/POST /api/jobs/eol-digest` |
| Change history | `GET /api/audit` · `POST /api/audit/:id/restore` |
| Saved views | `GET/POST /api/views` (`?path=/applications` for one page) · `DELETE /api/views/:id` |
| Connections (editor; add, change and delete: admin) | `GET/POST /api/connections` · `GET/PATCH/DELETE /api/connections/:id` · `POST …/:id/read` · `GET/PUT …/:id/items` · `POST …/:id/apply` · `GET/POST …/:id/flows` |
| Administration (admin) | `/api/users` · `/api/tokens` · `/api/webhooks` |
| Description | `GET /api/openapi.json` |
| Bulk | `GET /api/export` · `GET /api/export/:collection?format=csv\|json` · `POST /api/import` · `POST /api/demo-data[?empty=1]` |

`PATCH` (and `PUT`) apply partial updates – fields that are not sent are left unchanged.

```bash
curl -X POST http://localhost:3000/api/applications \
  -H 'content-type: application/json' \
  -d '{"name":"Pricing Engine","businessDomain":"Sales & CRM","criticality":"Tier 2","architectureState":"To-Be","lifecycleStatus":"Planned","hostingModel":"Cloud"}'
```

**Two people at once**: every answer with a single record carries its revision as `ETag`. Send it back as `If-Match` with a change, and you get `412` with the stored record in `current` if somebody was faster. Without `If-Match` the last write wins. The dialogs of the app always send it and then show both versions. Decisions about the items of a connection carry `previous` for the same purpose and are refused with `409`.

**Other websites** cannot write with the login stored in your browser: writes with a foreign `Origin` are answered with `403`. Scripts send no `Origin` and are not affected.

### Lists: filter, sort, page

| Parameter | Meaning |
| --- | --- |
| `lifecycleStatus=Active` | Equals. Works for every field of the response, including `id`, `revision`, `createdAt` and `updatedAt`. Values may be spelled as loosely as in an import (`tier1`, `31.12.2027`). Repeat the parameter for alternatives |
| `eolDate[lte]=2027-06-30` | Compares dates and numbers: `gt`, `gte`, `lt`, `lte` |
| `owner[empty]=true` | Only records without a value (`false`: only with one) |
| `q=sap` | Text in the name |
| `sort=-criticality,name` | One or more fields, descending with `-`; missing values come last |
| `limit=50&offset=100` | One page. Without `limit` you get everything |

The body is always a plain array. `X-Total-Count` holds the number of matching records; with `limit`, `Link` holds the first, previous and next page as relative URLs.

```bash
curl -g 'http://localhost:3000/api/technologies?eolDate[lte]=2027-06-30&sort=eolDate&limit=20'
```

> **Changed:** unknown parameters and invalid values now answer `400` and name the parameter. They used to be ignored, so a misspelt filter returned the full list. Check scripts that send extra parameters.

**OpenAPI:** `GET /api/openapi.json` describes the whole API (OpenAPI 3.1) and is generated from the validation schemas. A new route needs one entry in `src/lib/api/openapi.ts`; a test fails without it.

## MCP server

HorizonEA speaks the [Model Context Protocol](https://modelcontextprotocol.io), so Claude and other MCP clients can answer questions about your landscape and, if you allow it, maintain it. The endpoint is **`/api/mcp`** (Streamable HTTP, stateless). It serves protocol revision 2026-07-28 and clients that still use the 2025 revisions.

### Connect a client

**Claude Code**, against a local instance without a login:

```bash
claude mcp add --transport http horizon http://localhost:3000/api/mcp
```

Against a protected instance:

```bash
claude mcp add --transport http horizon https://ea.example.com/api/mcp --header "Authorization: Bearer <token>"
```

**claude.ai / Claude Desktop**: add a custom connector with the URL `https://ea.example.com/api/mcp`. The instance has to be reachable from the internet. With [single sign-on](#sign-in-from-an-mcp-client) other than Google each person signs in and works with their own role and name. Without it, add a request header `Authorization` with the value `Bearer <token>`; everyone who uses the connector then shares the token.

**Other clients** (most accept this form):

```json
{
  "mcpServers": {
    "horizon": {
      "type": "http",
      "url": "https://ea.example.com/api/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

### Access

| Credential | Access |
| --- | --- |
| Access token of your identity provider (clients [sign in](#sign-in-from-an-mcp-client) by themselves) | The role of the person |
| [API token](#users-and-sign-in) (`hea_…`) | The role of the token |
| `MCP_READ_TOKEN` / `MCP_TOKEN` | Read-only / read and write |
| `Authorization: Basic …` (the shared login) | Read and write |
| none, in development without a login | Read and write, like the rest of the app |

All but the shared login are sent as `Authorization: Bearer <token>`. For viewers and read-only tokens, tools that change data do not exist on the connection. Use long random values for the `MCP_…` tokens, e.g. from `openssl rand -hex 32`; they work for `/api/mcp` only, not for the UI or the REST API. Web pages can call the endpoint with a token from any host. Without a token only pages on `localhost` and the hosts in `MCP_ALLOWED_ORIGINS` are accepted, so a foreign website cannot use the login stored in your browser.

### What clients can do

| Tools | |
| --- | --- |
| Overview and analysis | `get_portfolio_summary`, `search`, `get_eol_report`, `get_risk_report`, `compare_states`, `analyze_impact` |
| Lists | `list_applications`, `list_technologies`, `list_assets`, `list_interfaces`, `list_data_objects`, `list_flows`, `list_capabilities`, `list_initiatives` |
| Details | `get_application`, `get_technology`, `get_asset`, `get_interface`, `get_flow`, `get_initiative` |
| Create and update (read-write only) | `create_…` and `update_…` for `application`, `technology`, `asset`, `interface`, `data_object`, `interface_data_object`, `flow`, `flow_step`, `application_technology`, `application_asset`, `initiative`, `initiative_item`, `initiative_phase`, `capability`, `application_capability`, `application_cost` |
| Bulk and delete (read-write only) | `import_records` (dry run unless `dryRun=false`), `delete_record` (preview of everything that goes with it unless `confirm=true`) |
| Connections (read-write only) | `list_connections`, `read_connection`, `decide_connection_items`, `apply_connection` (dry run unless `dryRun=false`), `compare_data_flows`, `decide_data_flows`. Access tokens can only be entered in the app |

- Records are addressed by **name or id**, e.g. `sourceApplication: "SAP ECC 6.0"`. Input passes the same validation as the REST API.
- **Resources**: `horizon://data-model` (fields and rules), `horizon://dashboard`, `horizon://applications/{record}`, `…/technologies/{record}`, `…/assets/{record}`, `…/initiatives/{record}`, and `horizon://export/{collection}` (CSV).
- **Change notifications** (revision 2026-07-28, and stdio): the resource list, the dashboard on every change, exports, and a record when it or something that refers to it is edited. Indirect effects, such as a new EOL date that raises the risk of an application, are reported through the dashboard only.
- **Prompts**: `eol_review`, `assess_application`, `transformation_status`, `target_state_gaps`, with completion for names and domains.
- Replacing or wiping the whole repository and resetting the demo data are deliberately **not** available through MCP.

### Local stdio server

For clients that start a local process instead of calling a URL:

```json
{
  "mcpServers": {
    "horizon": {
      "command": "npx",
      "args": ["--prefix", "/path/to/HorizonEA", "tsx", "/path/to/HorizonEA/scripts/mcp.ts", "--read-only"],
      "env": { "DATABASE_URL": "postgres://horizon:horizon@localhost:5432/horizon" }
    }
  }
}
```

Leave out `--read-only` for write access. Like the app, the script applies pending migrations when it starts. It refuses to run without `DATABASE_URL`, because only one process at a time can use the embedded database: connect to the running app over HTTP instead. Changes made this way appear in the history as "MCP (stdio)".

## Project structure

```
├── drizzle/                    SQL migrations (generated by drizzle-kit)
├── scripts/                    migrate & seed CLIs, MCP server over stdio
├── src/
│   ├── app/                    Next.js routes (pages + /api route handlers)
│   ├── components/
│   │   ├── ui/                 shadcn-style primitives (button, card, dialog, table, …)
│   │   ├── charts/             Gantt timeline, risk radar, segmented bar
│   │   ├── landscape/          React Flow landscape map and its three views
│   │   ├── forms/              config-driven create/edit dialogs
│   │   └── …                   feature components per area
│   └── lib/
│       ├── db/                 schema, client (PostgreSQL / PGlite), seed data
│       ├── api/                resource registry, validated record access, generic CRUD handlers
│       ├── auth/               sign-in, sessions, roles, API tokens
│       ├── data/               server-side read models (portfolio, dashboard, search)
│       ├── mcp/                MCP server: tools, resources, prompts, access control
│       ├── connections/        Coolify, GitHub and Grafana: read, decide, plan and apply
│       ├── changes.ts, audit.ts, webhooks.ts   the one write path, its history and its events
│       ├── risk.ts, delta.ts   risk / EOL engine and As-Is / To-Be logic (pure, unit tested)
│       ├── data-flows.ts, runtime.ts, observed.ts   logical, physical and observed view (pure)
│       ├── flows.ts            the way of a data object, and named flows with their steps (pure)
│       ├── eol-plan.ts, impact.ts, costs.ts, capabilities.ts, completion.ts   planning tools (pure)
│       ├── validation.ts       Zod schemas and cross-field rules
│       └── import-export.ts    JSON / CSV import & export
├── tests/, e2e/                node:test suites, Playwright tests
├── src/proxy.ts                sign-in and cross-site checks in front of every request (Next.js proxy)
├── .github/                    CI workflow, Dependabot
├── Dockerfile, docker-compose.yml (Coolify-ready), docker-compose.local.yml, .env.example
```

## Operational notes

- **Several replicas**: with PostgreSQL, change notifications reach the MCP clients of every replica through `LISTEN` / `NOTIFY`, and webhooks and digests are sent once. This takes one more database connection per replica and does not work through a connection pooler in transaction mode. Failed sign-ins are counted per replica.
- **Upgrading from a version without accounts**: a shared password keeps working and has admin rights. An instance that ran in production *without* a password now shows a setup page until you set up a login. Reset and replace imports are off with PostgreSQL unless you switch them on.
- **Migrations** run automatically on start-up. When running several replicas, run `npm run db:migrate` once as a release step instead of letting replicas race.
- **Backups**: standard PostgreSQL tooling (`pg_dump`) for the compose volume saves everything; keep `ENCRYPTION_KEY` as well, or enter the access tokens of connections again after a restore. The JSON snapshot export holds the architecture records only.
- **Schema changes**: edit `src/lib/db/schema.ts`, run `npm run db:generate`, commit the new file in `drizzle/`.
