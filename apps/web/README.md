# Web app (`@fnb/web`)

Vite + React + TypeScript single-page app for managers, deployed to GitHub Pages. The contract is `docs/web-app.md`; metric definitions are in `docs/metrics.md`.

## Modes

- **Live** — when `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are both non-empty at build time. Users sign in with e-mail and password (PKCE flow, persisted session) and every number is read as the signed-in user through row-level security.
- **Demo** — when either value is empty (the Pages build before the repository variables exist). There is no login; a fixed demo tenant with the two stores of `@fnb/demo-analytics` (an established one and a young one) is generated in the browser from a fixed seed, anchored to today in Asia/Ho_Chi_Minh. The periodic reports run the TypeScript port of the report functions in `@fnb/demo-analytics` over the same generated days. A live build also offers "Xem bản demo" on the login page for the browser session. The demo module and the generator load through a dynamic import and never call the network; a demo build adds `modulepreload` links for that module and every chunk it imports to `index.html`, so they download alongside the entry chunk.

## Commands

```sh
pnpm --filter @fnb/web dev          # serves against the values in apps/web/.env.local (copy .env.example)
pnpm --filter @fnb/web build        # vite build, then the bundle and size checks below
pnpm --filter @fnb/web test         # Vitest with jsdom
pnpm --filter @fnb/web test:e2e     # Playwright: live project on :5191 (local stack), demo project on :5192, pages project on :5193
E2E_PORT_OFFSET=10 pnpm --filter @fnb/web exec playwright test --project=demo e2e/demo/report-day.spec.ts
pnpm --filter @fnb/web e2e:install  # once: the Chromium build Playwright needs
pnpm --filter @fnb/web icons:render # redraws the PNG icons and favicon.ico from public/favicon.svg
```

`VITE_BASE_PATH` sets the base path (default `/`); routing uses the hash (`#/…`), so no `404.html` is needed. The build writes `dist/version.json`; the app compares it on window focus and offers "Có phiên bản mới — tải lại". `E2E_PORT_OFFSET` adds to the three ports, to the Pages build folder and to the results folder (`node_modules/.cache/playwright-results-<offset>`), so several specs can run side by side without clearing each other's traces, and naming `--project` starts only that project's server. The pages project builds the demo under `/fnb-manager/` into `node_modules/.cache/pages-demo-<offset>`, serves it with `vite preview` and checks that the favicon, touch icon, manifest and manifest icons resolve under that base path.

## Icons, manifest and print

`public/favicon.svg` is the only drawn icon. After changing it, run `icons:render` and commit the regenerated `favicon.ico`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` and `icon-maskable-512.png`; the script uses the Chromium that Playwright installs and adds no dependency. `public/manifest.webmanifest` uses relative `start_url` and `scope`, so it works under any base path, and takes its colours from the `--surface` token (checked by `src/shell/install-assets.test.ts`). There is no service worker. The print stylesheet at the end of `src/styles.css` prints A4 pages black on white without navigation, banners or buttons.

## Lighthouse

Lighthouse is not a dependency. Measure the Pages demo the way `deploy-web.yml` builds it, with the mobile defaults and Playwright's Chromium, then rebuild the default `dist`:

```sh
VITE_BASE_PATH=/fnb-manager/ VITE_SUPABASE_URL= VITE_SUPABASE_PUBLISHABLE_KEY= pnpm --filter @fnb/web build
VITE_BASE_PATH=/fnb-manager/ pnpm --filter @fnb/web preview      # serves http://localhost:4173/fnb-manager/
CHROME_PATH="$(cd apps/web && node --input-type=module -e "import { chromium } from '@playwright/test'; console.log(chromium.executablePath())")" \
  pnpm dlx lighthouse@13.5.0 http://localhost:4173/fnb-manager/ --only-categories=performance,accessibility,best-practices,seo --chrome-flags="--headless=new"
pnpm --filter @fnb/web build
```

The phase 6 targets are performance ≥ 85 and accessibility ≥ 90. SEO stays low on purpose: the app sends `noindex`.

### The deployed app

The Playwright project `deployed` exists only when `PAGES_URL` is set, and no workflow sets it: `PAGES_URL=<the Pages URL> DEPLOYED_API_URL=<the project's API URL> pnpm --filter @fnb/web exec playwright test --project=deployed`. It never signs in and starts no server. `e2e/deployed/live-site.spec.ts` opens the signed-out pages (login, password reset request, a deep link to Cài đặt that lands on login) and checks each at 1280 and 360 px and in dark mode with `checkPage`, the robots `noindex` tag, no console or page error, and no request to a host other than the Pages host and the API host. It was proven against a local live-mode build served by `vite preview` (3 of 3); the run against the real site, the Lighthouse figures of the live app (the same recipe on the Pages URL, median of three, Hôm nay through the developer tools panel signed in as a throwaway viewer) and its largest contentful paint beside the demo's are recorded after go-live (OC-10).

## Build checks

All four run after every `build`, in this order, and each can be run alone on an existing `dist`.

- `scripts/check-bundle.mjs` scans every text file in `dist` for e-mail addresses, UUIDs that are not synthetic (`aaaaaaaa-…` style or nil), JWTs, `sb_secret_` keys and 32-hex strings, and fails on any hit without printing the value. In a live build the publishable key and the Supabase URL used for that build (read with Vite's `loadEnv`, so environment variables win over `.env.local`) are allowed by exact match only; over a list (`VITE_SYSTEMS`) so are each listed system's URL, publishable key and default tenant id, and the line counts them (`6 configured value(s) allowed by exact match` for two systems beside the two single-system variables).
- `scripts/check-csp.mjs` checks the Content Security Policy `meta` tag of `dist/index.html`: exactly one, ahead of every script; no inline script or style; no `unsafe-inline`, `unsafe-eval` or wildcard source; and `connect-src` names `'self'` plus exactly the origin of the build's `VITE_SUPABASE_URL`, or of every listed system over a list (`connect-src 'self' and the 2 listed system origin(s)`), and nothing else in the demo. The policy text comes from `src/lib/content-security-policy.ts` ([security.md](../../docs/security.md#content-security-policy-2026-11-20)); every Playwright spec imports `test` from `e2e/support/policy-test.ts`, which fails a test on any policy violation.
- `scripts/check-size.mjs` reads `dist/.vite/manifest.json` and fails when the JavaScript outside the lazily loaded chunks exceeds 400 kB gzipped. The lazy patterns (`scripts/lazy-chunks.mjs`) are the ECharts view, the demo row and analytics sources, the live analytics source, the report pages, the theme pages, the settings route, each settings page, the two settings sources, the manual, staff and notification sources (demo and live) with the demo digests, which load only with the settings, the export page and fflate (loaded when an export starts), the three pages a signed-out visitor opens (sign-in, reset request, new password), the switcher's menu and sheet and the preferences migration, and each must match at least one chunk. supabase-js loads through a dynamic import only in a configured build; the check still counts it as initial JS, and so it does the live analytics source and everything it loads. zod stays out of the entry chunk: the packages are marked free of side effects, and the business-date rules read the ISO date pattern from a module without zod. It loads with the report pages, the analytics sources and the live row source.
- `scripts/check-systems.mjs` prints one line about the systems of the build and never fails it: `systems check: 2 listed systems; entry 1 of 2 is the single project of before the list, so its members stay signed in` for a list (`VITE_SYSTEMS`), or that the build has one system from the two single-system variables, or none (the demo). The line holds counts and an entry's place only, never an id, a label, a URL or a key. It is a warning (`::warning::` on GitHub Actions) in two cases: no listed entry has the URL of `VITE_SUPABASE_URL`, so that project's members would sign in again, or that entry's key is not `VITE_SUPABASE_PUBLISHABLE_KEY`, so one of the two is an old key after a rotation. The warning names each of the two with its repository variable (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`) and compares the single project's entry only: the key of any other entry is checked by signing in at `?system=<id>`. A list the build cannot read never gets this far: `vite build` itself fails on it and names the entry and the field.

## Layout of `src`

| Folder | Content |
|---|---|
| `data/` | `RowSource` interface, the Supabase implementation (lazily loaded; sales tables paged by keys that survive a re-sync, small tables with `.range()` and a stable order) and the provider; the `AnalyticsSource` provider and its Supabase implementation (`supabase.rpc()` through `@fnb/reports`) |
| `demo/` | The demo `RowSource` and the demo `AnalyticsSource` (both dynamically imported, sharing one cache of generated days) |
| `reports/` | The periodic report page: routes and deep links, tabs, period navigator, loading (`use-report.ts`), the card adapter from `CardModel` to `ReportCard` props and typed-value formatting |
| `pages/reports/` | One lazily loaded page per report (`day`, `week`, `month`, `year`) |
| `themes/`, `pages/themes/` | The thematic reports: `ThemePage`, the eight tabs (`theme-tabs.tsx`), the range picker, the address (`theme-route.ts`: `range` or `from` and `to`, and `store`) and the context (`use-theme-context.ts`); one lazily loaded page per built theme and `later/later-page.tsx` for the themes of 10b. Loading is phase 9's, generalised in `reports/use-cards-load.ts` |
| `metrics/` | The one metrics module for Hôm nay (`today.ts`), sentence templates selection, verification and the registry |
| `components/report-card/` | `ReportCard` and its parts; ECharts is lazy-loaded from `echarts-view.tsx`; `table-scroller.tsx` keeps wide tables scrolling inside their card |
| `shell/`, `auth/`, `pages/`, `state/` | Layout, sign-in screens, routes and preferences |
| `settings/` | The Settings section's data: `SettingsSource` (Supabase and demo), who may write (`access.ts`), `useSettingsMutation` and the page list (`pages.ts`) |
| `settings/validation.ts`, `settings/number-text.ts` | zod schemas that mirror the database checks (`reportSettingsSchema` from `REPORT_SETTING_LIMITS` in `@fnb/reports`, the opening-hours shape) and the building blocks the 10b forms compose (whole-đồng money, a percentage with up to three decimals, an integer range, a date from 2023-01-01 to the end of next year); every issue is a key under `settings.validation.*`. `number-text.ts` reads and writes numbers with the money locale's separators (`50.000`, `0,5`), takes grouping only in groups of three, and never rounds on blur |
| `settings/thresholds/`, `pages/settings/bao-cao-page.tsx` | Settings → Ngưỡng báo cáo: the threshold fields and how each is shown (`fields.ts`), `ThresholdsForm` (defaults in the hints, validation before saving, restore defaults, audit line), `DeviceCsvChoice` (this device's CSV format) and the lazily loaded page that wires them to the settings source |
| `settings/roles/`, `pages/settings/phan-loai-page.tsx` | Settings → Phân loại: the roles model (`roles.ts`: drafts, changed rows, suggestions, 28-day usage), `useRoleUsage` (`item_summary` per POS account) and `RolesForm`, on the lazily loaded page with its three tabs |
| `settings/catch-up/` | The catch-up after a mapping change: `runCatchUp` (newest 92 pending days at a time until nothing is pending), `CatchUpProvider` (the app's one runner, mounted in the shell; it also drops cached analytics when the pending range moves), `useAnalyticsCatchUp` (what a page reads: status, days a report can show, run state) and `CatchUpBanner`, shown on every theme and settings page |
| `settings/forms/` | The shared form controls: `Field` (label, hint, error and read-only state tied to the control), `MoneyField`, `PercentField`, `IntegerField`, `DateField`, `SelectField`, `OpeningHoursEditor` (with the pure `opening-hours.ts` that reads and writes the `stores.opening_hours` shape), `SaveBar`, `RestoreDefaultsButton` and `AuditLine` |
| `exports/`, `pages/exports/` | Xuất dữ liệu (`#/xuat-du-lieu`): the export engine (`plan`, `columns`, `reader` under the 1,000-row cap, `totals` proving each file against `export_control_totals`, `writers`, `archive` with fflate, `estimate`, `guide`, `run`; a fake PostgREST and the fixture shared with pgTAP under `exports/testing/`) and the page with its two tabs (`docs/exports.md`) |
| `datapack/`, `pages/exports/pack-*.tsx` | Gói dữ liệu cho AI (`#/xuat-du-lieu?tab=goi`, optionally `&asOf=`, `&horizon=`, `&lang=`, `&focus=`): `browser-pack.ts`, loaded only when a pack is built, runs `buildDataPack` of `@fnb/datapack` over the page's report source with `pack_fence` as the fence (none in the demo, whose packs are samples), then `validatePack`, and returns the canonical text, the chat bundle, the tables and the gaps with the setting that fixes each; `pack-files.ts` names the files (`goi-du-lieu_<as_of>_<tat-ca or labels>_<8 hex>.json`); `pack-cache.ts` keeps up to five packs on the device as `fnb.pack.<pack_id>` for the plan paste box, drops them after 14 days and on sign-out, and remembers the owner's note per tenant (`fnb.pack.owner-note.<tenant>`); the tab offers the file ("Tải gói dữ liệu cho AI"), the copy ("Sao chép gói + prompt", with a manual-copy dialog when the browser refuses) and, where files can be shared, "Chia sẻ" (`docs/strategy.md`) |
| `i18n/` | `messages/<area>.vi.json` and `messages/<area>.en.json` (`core`, `metrics`, `reports`, `report-day`, `report-week`, `report-month`, `report-year`, `themes`, one `theme-<name>` per thematic report, `settings` and `settings-thresholds`), merged by `catalog.ts`, and `t()`; tests fail on a missing or misplaced key, a key in two files, JSX text that bypasses `t()`, and any key a report produces on the demo engine without a translation |
