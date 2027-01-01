# FNB Manager

Manager platform for food & beverage shops. It syncs sales data from the shop's POS into a Postgres database, turns it into easy-to-understand periodic and thematic reports, packages the numbers into an AI data pack that the owner's own assistant turns into a store plan, and extends into a Zalo app for staff and a Zalo loyalty programme for customers. Built to be reused: adding a shop, a store, another owner or another POS system is configuration, not code.

The first connector is iPOS Fabi (Vietnam). The first users are two single-store brands in the same neighbourhood.

## Layout

| Path | Purpose |
|---|---|
| `apps/web/` | Static web app (Vite + React + TypeScript), deployed to GitHub Pages; a build without Supabase variables is a demo with sample numbers and no login |
| `apps/jobs/` | Node CLI (`fnb`): `tenant create`, `tenant add-member`, `onboard`, `sync window` (nightly, backfill, dry run), `sync incremental`, `sync master`, `bootstrap`, `ipos-snapshot from-db`, `status`, `doctor`, `digest`, the `notify` commands, `datapack` (the AI data pack), `publish-plan`, the Zalo commands (`zalo config`, `zalo bind`, `zalo oa`, `zalo zmp`, `zalo status`, `zalo oa-menu`), the loyalty commands and `photos prune`; every command with its options is in [docs/sync.md](docs/sync.md#cli-reference) |
| `apps/zalo-staff/` | The staff Zalo Mini App (zmp-ui, React, Vite), built per brand from configuration; a scaffold with its four tabs and sign-in states, signing in through `zalo-session`, tested in a browser with a mocked Zalo SDK until the owner's Zalo accounts exist |
| `apps/zalo-customer/` | The customer Zalo Mini App, built the same way: the loyalty programme and, for the shops whose till is ours, table and takeaway ordering with payment, order tracking and the customer inbox |
| `apps/counter/` | The counter web app of the shops whose till is ours: a tablet at the counter and the managers' phones, signing in with Zalo (ADR-064, ADR-066); shifts, the queue, counter orders, the table map, the menu editor, printing, refunds |
| `packages/core/` | Canonical POS-agnostic data model, normalisation rules (business day, sizes, payment kinds), shared utilities |
| `packages/connector-core/` | `PosConnector` interface with capabilities, registry and the conformance test suite every connector must pass |
| `packages/connector-mock/` | Seeded synthetic connector shaped like real café data, used by tests, the demo tenant and end-to-end runs |
| `packages/connector-ipos/` | iPOS Fabi connector: typed API client and the normaliser to the canonical model |
| `packages/sync/` | POS-agnostic sync engine: canonical sales into the database with void and edit detection, adjustments and reconciliation checks, and the incremental run with change detection and a CPU and wall-time guard; Postgres and in-memory repositories |
| `packages/runner/` | What the CLI and the Edge Function share around the engine: POS account entries, connector sessions, the incremental run of one store, the `Notifier` and the dead-man's switch |
| `packages/metrics/` | Typed metric registry mirrored from `docs/metrics.md` (ids, Vietnamese and English labels, units, formulas, grains, directions, sources, report mapping, status, benchmark context) with lookups; its tests fail when the registry, the document and `metric_value()` disagree |
| `packages/reports/` | Periodic report models: the typed contract of the report SQL functions, periods and deep-link keys, coverage, comparisons, the exact decomposition, sentence parts, and the Ngày, Tuần, Tháng and Năm card definitions; shared by the web app and, later, the data pack and digests |
| `packages/datapack/` | The AI data pack and the plan format: the pack's canonical text and `pack_id`, its builder from the report functions, the strategy prompt and chat bundle, the budget and the aggregates-only check, the plan lint and the sample plan; shared by the web app and the CLI |
| `packages/notify/` | Digests, alerts and their channels: the outbox dispatcher, templates and the channel adapters |
| `packages/payments/` | Online payment for the native till (ADR-062, ADR-067): the provider seam, Zalo's Checkout SDK, the dynamic VietQR and the bank-notification adapters, with a mock |
| `packages/einvoice/` | E-invoices for the native till (ADR-063, ADR-069): the provider seam, the job's decision per document, the company invoice e-mail, and the mock provider and mailer used until a provider is chosen |
| `packages/design-tokens/` | The colours and font stacks of every interface in the W3C design-token format, built into CSS variables and a typed palette for the web app and the Mini Apps |
| `packages/zalo/` | The server side of Zalo for the Edge Functions: the app-secret proof, the Graph clients, the Supabase calls of the sign-in, and a local mock of Zalo with the `ZALO_INTEGRATION` test gate |
| `packages/zalo-mini/` | What the Mini Apps share: Native Storage, the session client, the React shell, `app-config.json` per brand, the Vite plugin, the size budgets, the mocked Zalo SDK and the browser design checks |
| `packages/demo-analytics/` | The demo's analytics engine: a TypeScript port of the report SQL over days generated by `connector-mock`, held to the SQL by a parity suite that runs the migrations in PGlite (and on Postgres in CI) |
| `supabase/` | Database migrations, row-level security, the incremental schedule (`pg_cron`, `pg_net`), seed, pgTAP tests, local Supabase configuration, and in `supabase/functions/` the Edge Functions: `sync-incremental`; the Mini App sign-in `zalo-session` and `zalo-phone`; the inbound Zalo events `oa-webhook` and `bot-webhook`; and the code they share (`_shared`) |
| `scripts/` | Repository checks (`check-public-safe.mjs`), the Edge Function import map (`function-imports.mjs`) and operations helpers (`cron-delay-report.mjs`) |
| `.github/workflows/` | CI (lint, typecheck, unit tests, the Deno checks and tests of every Edge Function, migrations and pgTAP, web end-to-end, the Mini App builds and their budgets, secret and identifier scan), migrations, nightly sync, notification ticks, Edge Function deployment, Mini App deployment, backups, cron probes, Pages deployment |
| `docs/` | Roadmap, decisions, schema, secrets contract, connector docs, deep dives (`docs/private/` is gitignored and holds anything shop-specific) |

[docs/README.md](docs/README.md) is the index of every document, grouped by reader. The documentation set: [status.md](docs/status.md) (what is built and what comes next), [roadmap.md](docs/roadmap.md), [plan.md](docs/plan.md), [requirements.md](docs/requirements.md), [architecture.md](docs/architecture.md), [security.md](docs/security.md), [development.md](docs/development.md), [test-plan.md](docs/test-plan.md), [api.md](docs/api.md), [user-guide.md](docs/user-guide.md), [glossary.md](docs/glossary.md) and [operations.md](docs/operations.md); every workspace package and app has its own README.

## Local development

Requirements: Node 22+, pnpm 9+, Docker (for the local Supabase stack).

```sh
pnpm install
pnpm db:start
cp .env.example .env
pnpm test
pnpm lint
pnpm exec supabase test db
node scripts/check-public-safe.mjs
```

`pnpm db:start` prints the local API URL and keys to put into `.env`; `pnpm db:reset` reapplies every migration and the synthetic seed, which also creates a development login for the web app. A reset wipes everything else in the local database, including tenants you loaded with `fnb`.

With `DATABASE_URL` in `.env` pointing at the local stack, the `fnb` commands below run against it (`pnpm --filter @fnb/jobs fnb -- status`). Integration tests in `packages/sync` and `apps/jobs` run only when `DATABASE_URL` is set in the shell's environment (`DATABASE_URL=… pnpm --filter @fnb/sync test`); they do not read `.env`, and without it they are skipped.

Web app:

```sh
cp apps/web/.env.example apps/web/.env.local
pnpm --filter @fnb/web dev
pnpm --filter @fnb/web e2e:install
pnpm --filter @fnb/web test:e2e
```

Fill `apps/web/.env.local` with the API URL and publishable key from `pnpm db:status`, then sign in with the seeded development login. With the two values empty the dev server runs the demo instead. `test:e2e` starts its own servers: the live project needs the local stack, the seed and its mail catcher (it is skipped when `apps/web/.env.local` is not filled), the demo project needs nothing. CI runs the same suite against a freshly reset stack. `VITE_BASE_PATH=/<repository>/ VITE_SUPABASE_URL= VITE_SUPABASE_PUBLISHABLE_KEY= pnpm --filter @fnb/web build` reproduces the Pages demo build (empty variables in the environment win over `apps/web/.env.local`). `apps/web/README.md` lists the build checks.

## The `fnb` CLI

Onboarding, sync and health checks run through one CLI (`apps/jobs`), locally and in `.github/workflows/sync.yml`:

```sh
pnpm --filter @fnb/jobs fnb -- --help
pnpm --filter @fnb/jobs fnb -- tenant create --name "<company>" --slug <tenant-slug>
FNB_MEMBER_PASSWORD='<a long password>' pnpm --filter @fnb/jobs fnb -- tenant add-member --tenant <tenant-slug> --email <you@example.com> --role owner
pnpm --filter @fnb/jobs fnb -- onboard --tenant <tenant-slug> --account <account-key>
pnpm --filter @fnb/jobs fnb -- sync window --account <account-key> --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--kind backfill] [--dry-run]
pnpm --filter @fnb/jobs fnb -- sync window --account-number <n> --from <YYYY-MM-DD> --to <YYYY-MM-DD>
pnpm --filter @fnb/jobs fnb -- sync incremental --account <account-key>
pnpm --filter @fnb/jobs fnb -- sync master --account <account-key>
pnpm --filter @fnb/jobs fnb -- status
pnpm --filter @fnb/jobs fnb -- doctor
pnpm --filter @fnb/jobs fnb -- loyalty codes import --tenant <tenant-slug> --store <store-code> --reward <reward-key> --file <codes.csv>
pnpm --filter @fnb/jobs fnb -- loyalty codes status --tenant <tenant-slug>
pnpm --filter @fnb/jobs fnb -- loyalty codes export --tenant <tenant-slug> --state used --out <path outside the repository>
pnpm --filter @fnb/jobs fnb -- loyalty callback-path issue --tenant <tenant-slug>
```

`docs/sync.md` describes the engine, the incremental runner and its schedule, every option and the runbook; `docs/secrets.md` lists what each command and the Edge Function need.

## Secrets and public-repository rules

Never commit credentials. Locally they live in `.env` (gitignored). In production they live in GitHub Actions secrets and variables and in Supabase secrets — the full contract is in `docs/secrets.md`. The repository is public, so it contains code only: no exports, snapshots, account identifiers or revenue figures. CI runs gitleaks and `scripts/check-public-safe.mjs` on every push; the same script runs locally and also checks an optional private identifier list in `docs/private/identifiers.txt`.
