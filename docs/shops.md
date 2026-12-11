# Shops and systems

One codebase serves several shops. Each shop is described by a private folder of the owner (one private repository per shop); the code never names a real shop, so every example here is synthetic. A **system** is one Supabase project with its own GitHub Environment (`system-p1`, and `system-p2` since 2026-12-03); one system can hold several shops as separate tenants.

## The shop folder

A shop folder holds two files the shared code reads:

- `shop.json`: `brandKey` (brand-1 …), `tenantSlug`, `system` (p1, p2 …), `systemHost` (this shop's folder describes the system's project too), `codeRef` (what the system last ran: main, release-<name> or a commit), `status` (active or planned), `modes` (delivery, table, takeaway, pickup), `pos` (ipos, native or none), `origins` (manager, counter, order and website addresses, https only) and `zalo` (the file names of the brand file and the two copy packs). An optional `todo` lists open points in words.
- `secrets.names.json`: `{"secrets": [{"name", "store", "note"?}]}`. A name is UPPER_SNAKE; the store is `environment:system-p<n>`, `repository`, `supabase-functions` or `local`. **Values never go in this file**, nor in any repository: they live in GitHub Environment secrets and in Supabase.

Synthetic examples: [apps/jobs/test/fixtures/shops](../apps/jobs/test/fixtures/shops).

## fnb shop check

```
fnb shop check --shop <folder> [--shop <folder> …]
```

It refuses an unknown field, a system id that is not p<n>, an active shop on a system missing from [config/systems.json](../config/systems.json) (a shop on a system that does not exist yet stays planned), an active shop without a mode or tenant slug, a mode twice, one address twice, a secret placed in another system's environment, a name listed twice in one store, and any string shaped like a secret (a JWT, a key prefix, a hex or mixed base64 run, a private key, a database URL with a password). A note in the names file may not hold a URL, domain, email, phone, UUID or long id. With several folders it also refuses one brand key, or one counter, order or website address, in two shops (the manager page is shared). Messages name the file and the field, never the value.

A folder is read only from outside the repository, from below `docs/private/` where git ignores it, or from the synthetic fixtures. CI runs the check on the fixtures.

## config/systems.json

The deployed systems, and nothing else: `{"systems": [{"id": "p1", "environment": "system-p1"}]}`. It names no brand, POS or mode; the brands of a system come from that system's database rows.

## Linked shop folders and what the CLI may read

On the owner's PC each shop repository is linked into the checkout at `docs/private/shops/<brand-key>` (a junction on Windows), by the private workspace's link script. git ignores the links (`.gitignore` has `/docs/private/shops` without a trailing slash, since git sees a link as a file) and CI asserts it with `git check-ignore`.

Commands that read a private file (`fnb zalo config set --file`, `fnb zalo oa-menu set --file`, `fnb shop check --shop`) accept a path outside the repository or below an ignored `docs/private/`, for example `fnb zalo config set --tenant <slug> --file docs/private/shops/brand-3/zalo/brand-3.json`. They refuse:

- a path into a `.git` or `.local` folder, also when a link leads there under another name;
- an environment file (`.env`, `.env.*`, `*.env`, any case);
- a path that climbs with `..`;
- a link inside a linked folder that leads out of it;
- a file the public repository tracks, also below `docs/private/` (a force-added file).

The refusal names the reason, never the path.

## GitHub Environments per system

Every job that holds a system's secrets runs in that system's GitHub Environment (`environment: ${{ matrix.environment }}`, one leg per system, see below) on backup (`dump`), notify (`tick`), migrate (`migrate`), deploy-functions (`deploy`), sync (`sync`), zalo-tokens (`tokens`), deploy-mini-apps (`deploy`) and notify-on-failure (`alert`, always in `system-p1`, see below). The Environment deploys from `main` only, so a branch cannot run a workflow that reads a system's secrets. The pull request's migration dry run is a job of its own outside the Environment: it reads the repository-level `SUPABASE_DB_URL` while that copy exists and skips once it is deleted. CI, regression, security, deploy-web and the cron probes hold no system secret and run in no Environment. [scripts/system-workflows.test.mjs](../scripts/system-workflows.test.mjs) asserts this list.

While the move is soaking, the repository-level secrets stay: a job in an Environment sees the Environment's secrets and, where the Environment has no secret of that name, the repository's, so nothing changes until the owner copies the values into `system-p1`. The repository-level copies are deleted after one week of green nightly runs.

**Log hygiene.** GitHub masks secrets, but not variables (`vars.*`), values read from rows, or parts of a value. GitHub also prints each step's env, job-level env included, at the top of the step's log, so no job holds a variable in its job-level env, and before a job's mask step a variable reaches a step only as a presence flag (`vars.X != ''`, "true" or "false"). The mask step, [scripts/mask-values.mjs](../scripts/mask-values.mjs), is the first step that holds the value (`::add-mask::` for the value, its host and its project ref); it also references the `SUPABASE_PROJECT_ID` secret, so GitHub hides the project ref in that step's own env header. The sync legs read no variable. deploy-mini-apps also masks the Mini App id and token it reads from the rows. The no-echo lint in [scripts/check-workflow-secrets.mjs](../scripts/check-workflow-secrets.mjs) fails a workflow whose echo or printf prints a value that comes from a secret or a variable (by env name, job- or step-level), unless the line masks it or writes it into a pipe or a file of the job; a `${{ secrets.… }}` or `${{ vars.… }}` inside a run block fails too.

**deploy-web's variables.** deploy-web holds no secret and masks nothing: its build steps take the project URL, the publishable key and, for the manager build, the systems list `WEB_SYSTEMS_JSON` as public variables, and GitHub prints them once in each build step's env header. All of it ships in the public page anyway, the labels of the list included, so a label names no shop while the repository is public. One mistake would matter: a secret key pasted into the list would stand in that header before the build could refuse it. The job's first step therefore sees the variable only through `contains(…)` expressions that answer "true" or "false" (`sb_secret_`, `service_role`, and `service_role` as the payload of a legacy JWT encodes it) and stops the run before any step holds the list. It knows those keys only: any other secret pasted there (a database URL, an access token) is refused by the build, after the header showed it. [scripts/deploy-web-systems.test.mjs](../scripts/deploy-web-systems.test.mjs) asserts the guard, its place before every other step, and the environment of the two builds.

## One leg per system

Each of those workflows starts with a `plan` job that checks out only [config/systems.json](../config/systems.json) and [scripts/system-plan.mjs](../scripts/system-plan.mjs) and writes the matrix: one leg per deployed system, `{id, environment}`. A manual run has a `system` choice (`all` or one id; migrate runs p1 unless another is chosen). A leg runs in `system-<id>` and fails on its own (`fail-fast: false`), so p2 failing does not stop p1.

**Failure alerts go through p1 only.** notify-on-failure has no plan job and no matrix: its one `alert` job runs in `system-p1`, whichever system's leg failed (the alert names the workflow and the run; the run's legs name their system). One alert per failure, no p1 events in a database shared with other businesses, and a broken config/systems.json cannot silence the alert that reports it.

**The iPOS sync runs on p1 only.** system-plan.mjs leaves every system but p1 out of the sync matrix and refuses `--system p2` for sync; the sync workflow offers only `all` and `p1`, and its leg's first step stops any other system before a POS call.

**Per-leg checks.** Every leg with a database first runs `fnb system capabilities --system <id>`: it reads `public.app_capabilities()` and fails when the database answers another system id (the leg's Environment points at the wrong project). A schema behind the code, a system without an id, or a database without the function is a warning; the migrate leg runs it with `--strict` after applying, so there none may remain, and the backup leg runs it with `--require-id`, so a database that names no system is never dumped into a system's backup repository (it then records the id, the schema version and the row counts with `fnb system snapshot` before the first dump and after the last). The Zalo legs (zalo-tokens, deploy-mini-apps) also run `fnb system check-secrets`, as their last step and whatever the earlier steps did (`!cancelled()`), so a misplaced secret turns the leg red but never stops the OA token refresh, the rotation or a deploy. The check passes only the presence of each `ZALO_APP_SECRET_BRAND_<n>` (`secrets.X != ''`, never the value): a secret that no row of the system names fails (brand-3's secret planted in p1 fails); an active row whose secret is missing is only a warning, because the Zalo App secrets are Edge Function secrets of the system's Supabase project and neither leg reads them from GitHub (`--require-present` makes it a failure).

## The system id and fnb shop up

Each system knows its own id. The migration `20261203110000_system_identity` adds the one-row table `app.system_info`, `app.set_system_id(id)` (written once: the same id again changes nothing, another id is refused, and a trigger refuses an update or a delete) and `public.app_capabilities()`, which answers `{schema_version, features, system: {id}}` (the service role only). The migrate leg runs `fnb system identify --system <its id>` after applying, so the first migrate names a system, and then `fnb system capabilities --strict`.

`fnb shop up --shop docs/private/shops/<brand-key> [--apply] [--only <step>[,…]]` brings one shop up on its system. It is a dry run unless `--apply`, and every step is idempotent: check, migrations, functions, rows, zalo, mini-apps, builds, web-systems. The check always runs. Migrations, functions, the Mini App and counter builds go through their workflows on the shop's system: the command names them and checks what it can (the schema version against the code, the tenant row); it applies the Zalo rows itself from the shop's `zalo/` file, which must be for the shop's brand. `--apply` needs the shop `active` and stops at the first step that fails.

**The system-identity guard.** Before a step that reaches the database (migrations, rows, zalo), the command reads the connected database's `app_capabilities()` and refuses, with nothing changed, when its system id is not the manifest's `system`, when it has no id, or when it has no `app_capabilities()`. A wrong `DATABASE_URL` in a `.env` therefore cannot write one system's shop into the other. A dry run without a database lists the steps only.

## One manager page for every system

The owner's manager page lists every system it should open in `VITE_SYSTEMS` (one entry per system: `id` as in [config/systems.json](../config/systems.json), a label, the project URL and its publishable key; see [web-app.md](web-app.md#several-systems-the-shop-switcher-design-part-1-phases-1a-to-1d)). The page keeps one session per system and a shop switcher in its top bar; a shop is (system, tenant), so a system with several tenants shows them all. Each system's own logins sign in to it: a login of p1 knows nothing of p2. Nothing secret is in the list; the build refuses a secret key.

**The deployed list.** deploy-web gives the manager build `VITE_SYSTEMS` from the repository variable `WEB_SYSTEMS_JSON` ([secrets.md](secrets.md#github-actions-variables-public-by-design) has its shape, [go-live.md](go-live.md#5c-a-second-system-on-the-manager-page-owner-about-15-minutes) the owner's steps). While the variable is unset, empty or only white space the workflow takes `VITE_SYSTEMS` out of the build's environment and the page is the one system of `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, as before. Those two variables stay set beside the list: the entry whose URL is `SUPABASE_URL` is the single project of before, so its members stay signed in and their device keeps its saved choices (language, period, and the shop and stores it had open), wherever that entry stands in the list; a device with no saved choice opens that entry too. Give the entry the same publishable key as `SUPABASE_PUBLISHABLE_KEY`: the page takes a listed system's key from the list alone. The build's last line (`systems check: …`) says how many systems it listed and which entry that project is, and is a warning when it is none of them or when that entry's key is not the variable's. Taking the list away again signs that project's members out once on each device that opened the listed page ([go-live.md](go-live.md#5c-a-second-system-on-the-manager-page-owner-about-15-minutes), step 2). A list the build cannot read (not JSON, an unknown field, a URL that is not https, a repeated id or project, a secret key) fails the run and names the entry and the field, never the value. The counter build never reads the list: it stays one system per build.

**Each system's Auth settings.** Every project has its own: the Site URL is the manager page's address with the system's id, `https://manager.<domain>/?system=<id>`, and the redirect list stays empty (the Site URL alone makes the page's addresses valid return addresses; a cloud project gets no `localhost` entry). The reset link of a system then comes back to the page with that id. Auth itself does not keep a link to its own system's id; the page does: it hands a code only to the system named beside it, and another system cannot exchange it. Under Authentication → Sign In / Providers → Email, each project also requires the current password for a password change and a recent sign-in ("Secure password change") ([go-live.md](go-live.md#5b-sign-in-settings-and-notifications-owner-about-20-minutes), step 4). A member's first sign-in uses no e-mail link: the owner creates the login with a password, and the member opens the page at `?system=<id>` ([decisions.md ADR-088](decisions.md#adr-088--a-members-first-sign-in-on-the-manager-page-uses-a-password-the-owner-sets-not-an-invitation-link-each-systems-site-url-names-the-system)).

On the owner's PC both shops' pages are shown with [apps/web/scripts/systems-demo.mjs](../apps/web/scripts/systems-demo.mjs), two local stacks and one dev server.
