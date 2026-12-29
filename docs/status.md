# Build status and next steps

Updated 2026-12-03. This page hands the work over between sessions and machines: what is built and where it runs, what comes next, what waits for the owner, and how to pick the work up on another machine. Phase definitions and acceptance criteria live in [roadmap.md](roadmap.md), the delivery plan in [plan.md](plan.md), the requirement states in [requirements.md](requirements.md) and the test evidence in [test-plan.md](test-plan.md); none of it is repeated here.

## What governs the work

Since 2026-11-27 the owner's implementation plan sets the order of work (tracking issue #344). Our system is the till of the shops that run on it; the counter is a web app on a tablet (`apps/counter`); the customer app is a Zalo Mini App with table and takeaway ordering (`apps/zalo-customer`); e-invoices are in the first release; the work runs in four phases. The plan itself is private. The roadmap's 20 phases remain the reference for scope and acceptance (roadmap v1.3).

The owner decides what is critical (legal, money, accounts, publishing, anything irreversible, security) and has delegated everything else to the delivery team since 2026-12-01.

## How a change reaches `main`

1. Work happens on a branch or a worktree, with its quick checks on the build machine: typecheck, Biome on the committed content, the tests the change adds or touches, and the builds it affects. A change that needs a database uses a throwaway stack built from the migrations, never the shared local stack.
2. A pull request to `main` runs CI's quick gates (the `secrets` and `code` jobs). The heavy check, the release check of test-plan 13.5, runs where the repository variable `RELEASE_CHECK` says. Unset or `local`, the default since 2026-12-03, it runs on this PC: `pnpm test:release` on a throwaway stack (the whole Regression pack with every switch the nightly sets, including the RLS audit and the faked-clock pgTAP run, plus the Mini App builds and budgets that only CI's `mini-apps` job ran). Only when the variable is `github` does the pull request also run CI's full jobs (database with pgTAP on a fresh reset, the web end-to-end shards, the Mini Apps) and the whole Regression pack on GitHub. A green pull request alone is therefore not a tested release under the default.
3. `main` moves by a fast-forward to the tested commit only when the release check is green: `pnpm test:release` exited 0 on that commit (its `report.md` says green), or, with `RELEASE_CHECK` set to `github`, CI's full jobs and the Regression pack passed on the pull request. Then the Migrate workflow applies new migrations to the cloud project.
4. The nightly Regression pack runs on `main` on GitHub; the morning report (`node scripts/test-report.mjs`) reads its nights.

Nothing is left uncommitted on the build machine between sessions: every verified step is committed and pushed this way.

## Where it stands

| Area | State on 2026-12-03 |
|---|---|
| Roadmap phases 1 to 4 | complete |
| Phases 5 to 9 (cloud, web foundation, sync, analytics, periodic reports) | verified locally; the cloud project exists and the Migrate workflow applies the migrations to it; the remaining go-live steps are listed under the owner actions below; the owner's comparisons with the POS reports and the wording review are open |
| Phase 10 (thematic reports, settings, manual data) | 10a verified locally (#102); 10b built, its integration and verification open (#167, #168) |
| Phase 11 (exports, data pack, strategy plans) | 11a and 11b built; the 11a-2 acceptance passed on 2026-11-20 (#145); the owner's runs and the publisher login are open (#178, #199, #201) |
| Phase 12 (alerts, digests, channel policies) | 12a and 12b verified locally; 12c built (the `notify` dispatcher, failure alerts, the further channels, [notifications.md](notifications.md)); the live channels wait for the owner's accounts |
| Phases 13 to 15 (Zalo foundation, staff Mini App, notices and approvals) | built against stand-ins; the device checks and every real Zalo step wait for the owner's Zalo accounts (#8) |
| Phases 16 to 19 (loyalty, customer Mini App, customer messages) | built against mocks; the data-subject tooling is built and the 72-hour breach runbook written ([operations.md, 4.16](operations.md#416-responding-to-a-personal-data-breach)); the rehearsal is the owner's (#313) |
| Phase 20 (portability proof, launch) | not started |
| The owner's plan, phase 1 (table ordering) | built and on `main`: QR ordering with the menu, basket, three ways to pay (mocked providers), order tracking, call staff, the stamp card, account deletion; the counter's sign-in, shifts with a blind cash count and reconciliation, queue, counter orders, table map, sold-out, printing, cancel and refund; the managers' menu editor, overview, requests inbox, pending money and failing e-invoices; the e-invoice back end against a mock; the 7 acceptance criteria automated (test-plan 10.15) |
| The owner's plan, phase 2 | in build: reorder, takeaway with a pick-up time, the customer inbox with marketing consent, offers and promo codes are built; the counter inbox (#339) and the follow-ups (#340) are next |
| The owner's plan, phases 3 and 4 | not started (#342, #343) |

Recent work, newest first:

- **2026-12-03 (branch `backlog-5`, in its release pull request):** the CLI refuses a plaintext connection to a remote database, the phase 8 analytics functions check their arguments with `22023`, pgTAP audits every function's `search_path` (#184); the requirement counts are checked by `scripts/check-requirements.mjs` (#185); the breach runbook (#252); this page, the roadmap and the plan brought up to date (#186).
- **2026-12-03 (branch `backlog-3`, in the same release):** the browser's and the command line's data packs proven byte-identical (#144), so the gated datapack integration file (`DATAPACK_INTEGRATION=1`) passes 3 of 3 scenarios (1, 2 and 4); publishing from the command line (`fnb publish-plan`, publisher login only) is unchanged and its live browser spec (`e2e/live/datapack.spec.ts`) is still to write; the pgTAP suite at four faked clock times (#323), the analytics clock (#43) and the 29 redundant indexes dropped (#42).
- **2026-12-01 and 2026-12-02:** releases through a pull request with the Regression pack (`b87ef98`); the nightly runs started from the database with GitHub's schedules as a fallback (ADR-082, pull request #348); the web's display names and server-side cashier numbers (ADR-081); the shown-names check reading the private retired-names list.

## The checks and where they run

| Check | Where | Latest evidence |
|---|---|---|
| Lint, typecheck, unit and component tests, the PGlite parity suite, the doc-link and requirement-count checks, the demo build with its size check | CI's `code` job on every push and pull request | the release pull request's run |
| pgTAP on a freshly reset database, the API reference check, the OpenAPI check, parity on Postgres, the sync and CLI integration suites, the RLS audit on the stack (#118) and the check that the notification suites leave no fixture | the Regression pack: nightly on GitHub, and before a release in the release check (this PC by default); CI's `database` job by hand, or on the release pull request when `RELEASE_CHECK` is `github` | the release check's `report.md`; 228 files and 21,329 tests at the release check of 2026-12-01 |
| The web end-to-end projects (live, demo, pages), the Mini Apps' Playwright projects and size budgets (two synthetic brands, and the customer app for the Zalo runtime, G-107) | the Regression pack and the release check's own Mini App steps; CI's `e2e` and `mini-apps` jobs by hand, or on the release pull request when `RELEASE_CHECK` is `github` | the release check's `report.md`; the web end-to-end job first ran on GitHub with `14227b4` and was made to pass on the GitHub runner by `4e16434` |
| The Regression pack (every heavy suite) | GitHub, each night on `main`; before a release on the release pull request when `RELEASE_CHECK` is `github`, otherwise on this PC (`pnpm test:release`) | `node scripts/test-report.mjs` |
| gitleaks over the history, the public-safety scan and the scripts' own rule tests | CI's `secrets` job; `security.yml` adds the database advisors | the release pull request's run |
| The real-data checks (the reports against the POS control totals) | the build machine, read-only, on the owner's request | phase 10a's verification on 2026-11-16 and phase 11's on 2026-11-20 |

## Known small issues

- `@fnb/demo-analytics` takes about 212 s in CI, over the budget of about 150 s that #76 set.
- Test runs leave dead rows behind on a long-lived stack; compact the fact and aggregate tables before measuring the database size ([operations.md, 4.9](operations.md#49-database-size-above-budget)).
- With two stores the database grows by about 18 MiB a month, so the Free plan's 500 MB lasts roughly a year; moving to Pro before the public launch is #17.
- On Windows only: the design-tokens Biome shim, the reports reference-sheet path test and the CRLF wording sheets fail locally and pass on GitHub.

## What comes next

- Merge the open release pull requests in order once GitHub is green on each: #348 (the nightly dispatcher), then the backlog batches (#353 tracks them).
- The web first, Zalo later (the owner, 2026-12-01): the stale-data banner (#302), the store connection page (#296), Lighthouse (#122), the 10b and 11 close-out (#167, #168, #178), the counter inbox (#339), only owners add or lock managers (#351), backups to a private repository (#352, replacing #120's destination), opening hours from the bills (#5).
- The roadmap's own open questions and the owner's decisions are listed in #44 and in [plan.md, section 10](plan.md#10-owner-actions-and-decisions-still-open).

The work is split into streams that touch different files. The web stream owns `apps/web`, `apps/counter`, `packages/reports`, `packages/metrics`, `packages/demo-analytics` and `packages/design-tokens` with [web-app.md](web-app.md), [metrics.md](metrics.md) and [user-guide.md](user-guide.md); the backend stream owns the other packages, `apps/jobs`, `supabase/` and the workflows; the Mini App stream owns `apps/zalo-staff`, `apps/zalo-customer` and `packages/zalo-mini`. Each re-reads the shared documents before editing them.

## Owner actions still open

Each is an issue; the tracking issue #344 lists the plan's own.

- **Accounts and go-live:** the remaining go-live steps, the nightly dispatcher's token ([go-live.md, 6a](go-live.md#6a-start-the-nightly-runs-from-the-database-owner-about-15-minutes)) and the first encrypted backup with a restore drill (#2, #120, #352); move to Pro before the public launch (#17).
- **The POS:** change the tea shop's POS password and update the secrets the same day (#3); individual cashier logins and the phone-capture habit (#11).
- **Legal and paperwork:** the legal form, revenue band and registered name of each brand (#7); the privacy notice and the information-protection rules (#12); the legal read on data transfer, the programme notification and consent (#15); the business details the staff and privacy notices need (#354); rehearse the breach runbook against the clock (#313).
- **Zalo:** the Zalo account, OAs, Zalo Apps and Mini Apps and their verification (#8); the staff list, OA follows and the first permission requests (#13); ZBS funding and templates (#16, #332); hosting the Zalo Graph relay in Vietnam (#336).
- **The owner's plan:** the payment gateway and the bank-confirmation service (#327); the e-invoice provider and the e-mail service, with the accountant (#328); the rules for cash, shifts and the daily reconciliation (#329); the rules for customer messages and offers (#331); the website's forms (#333); domain and hosting of the counter (#334); the phase 1 pilot and its acceptance (#335).
- **iPOS and loyalty:** the iPOS questions and the security findings (#9); e-invoice registration (#10); the loyalty settings and programme decisions (#14).

## Picking the work up on another machine

1. Install Node 22 or later, pnpm 9, Docker with at least 8 GB of memory for the Supabase stack, and git.
2. Clone the repository, run `pnpm install`, then `pnpm db:start`. The first start applies every migration and the seed.
3. Copy two things from the old machine through a private channel, never through this repository:
   - the `.env` file, with the variables listed in [secrets.md](secrets.md);
   - the whole `docs/private/` folder. `scripts/check-public-safe.mjs` reads the shop identifiers and forbidden terms from it and only checks the generic patterns without it; `scripts/check-shown-names.mjs` reads the retired-names list from it.
4. Write `apps/web/.env.local` from `pnpm db:status` as [web-app.md](web-app.md) describes, then `pnpm --filter @fnb/web dev`. The counter and the Mini Apps start the same way ([development.md](development.md)).
5. To check reports against real numbers, reload the real data with `IPOS_REAL_API=on pnpm db:load-real --email <you@example.com>` (`fnb bootstrap`; [sync.md](sync.md), "Load the full history in one command"). Keep iPOS calls to a minimum: the mock connector serves every test.
6. Confirm with `pnpm lint`, `pnpm typecheck` and the tests of the package you work on; the full suites run on GitHub in the pull request.

Rules that keep the work safe:

- Once real data is loaded, never run `supabase db reset` on that stack: it wipes the local tenant. Apply new migrations with `pnpm exec supabase migration up`, and build a throwaway stack for anything that needs a reset.
- Run the CLI with `CI=1` whenever its output is shared; it then masks and numbers accounts.
- No shop name, person, account e-mail, key or revenue figure goes into a tracked file, and the brand's retired name is never shown anywhere. Run `node scripts/check-public-safe.mjs` before every commit.
- Never print or copy credential values from `.env`.
