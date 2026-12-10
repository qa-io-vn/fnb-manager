# Ordering site (`@fnb/order-web`)

Purpose and audience: a brand's ordering page on the web, for a guest without Zalo (ADR-086). One build per brand, served at the brand's own origin; delivery mode and table mode, one mode per build. For developers of the page and for whoever prepares a brand's build. The screens of the menu, the item, the basket and the order's status are `@fnb/ordering`'s ([its README](../../packages/ordering/README.md)); this app adds the guest's session, the landing, the delivery details, the confirm screens and the table's own screens.

Last updated 2026-12-10 (the shop's contact under a delivery refusal: `webOrdering.contact`; after its review: no opening told during a closure, a refused landing that asks again at the opening, the contact on a landing without a store, and a real contact kept out of the repository).

## Commands

```sh
pnpm --filter @fnb/order-web dev          # http://127.0.0.1:5781, the synthetic brand-1
pnpm --filter @fnb/order-web build        # vite build into dist/
pnpm --filter @fnb/order-web typecheck
pnpm --filter @fnb/order-web test         # Vitest with jsdom
# the next four from apps/order-web
node scripts/build-brand.mjs --brand <key> --config <app-config.json> [--web-ordering <file.json>] [--kit <dir>] [--out <dir>]
node scripts/with-local-stack.mjs npx playwright test                                 # the delivery suite
node scripts/with-local-stack.mjs npx playwright test -c playwright.table.config.ts   # the table suite
npx playwright test e2e/closed-shop.spec.ts --project=phone-390-chromium              # needs no stack (below)
```

The two end-to-end suites build the site (its Content-Security-Policy included) and run it against a local Supabase stack and the real `web-order-session` function; without a stack the cases that need the seeded shop are skipped. `E2E_PORT_OFFSET` moves every port of a suite (5782 to 5784 for delivery, 5785 to 5787 for the table).

## A brand's build

`scripts/build-brand.mjs` builds one brand's site from the brand's generated customer `app-config.json` (`fnb zalo app-config --brand <key> --app customer`; private, never in the repository) and, when given, a `webOrdering` file of its own. `.github/workflows/order-web.yml` does the same on request and takes `config/web-ordering/<brand>.json` when the repository has it. The project's address and publishable key come from the environment.

**A shop's real contact never goes into the repository.** The repository is public, and a phone number, a Zalo chat or a website names the shop. A tracked `config/web-ordering/<brand>.json` never holds a `contact`: `node scripts/check-public-safe.mjs` (CI runs it) refuses one that does. A store's name in `stores` is a real name as well; only the local gate, which has the private name lists, can catch that one. A brand with a contact keeps its `webOrdering` file with its other private files (under `docs/private/`, which Git ignores) and builds on a machine that has them:

```sh
# from apps/order-web; the two files are private and stay outside Git
node scripts/build-brand.mjs --brand <key> --config <app-config.json> --web-ordering <private webOrdering file> --out <dir>
```

The workflow therefore builds a site without the contact. Giving it one (for example the section as a repository secret that a step writes to a file for `--web-ordering`) is a decision for the repository's owner and is not built.

| Variable | What it sets |
|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | The brand's project (https; loopback http for a local stack). Without them the page says it cannot order |
| `VITE_ORDER_SESSION_URL` | The `web-order-session` function when it is not served by the project (a test stack) |
| `VITE_BRAND_KEY` | The brand's key (`brand-1` by default); it prefixes what the page keeps in the browser |
| `ORDER_WEB_APP_CONFIG` | The brand's `app-config.json`: its name, theme, copy pack and, optionally, its `webOrdering` section |
| `ORDER_WEB_WEB_ORDERING` | A file holding the `webOrdering` section alone; it wins over the app config's |
| `ORDER_WEB_KIT` | The brand's design kit folder (palette, marks, dish drawings, fonts) |
| `ORDER_WEB_NEUTRAL_BRAND` | `1` builds a site without a brand's name, theme or copy pack |

## `webOrdering`

The section is checked when the site is built (`vite/web-ordering.ts`): an unknown key or a wrong value fails the build and names every problem at once. Everything in it is public: it is compiled into the page.

| Key | Rule | Default |
|---|---|---|
| `modes` | A non-empty list of `delivery` and `table` (`takeaway` has no screens yet) | `["delivery"]` |
| `entry` | The mode this build serves; one of `modes` | the first of `modes` |
| `stores` | Up to 20 of `{ "code", "name" }`: a store's customer code (1 to 40 of `A-Z a-z 0-9 _ -`) and its name (1 to 80 characters). One store opens at once; several are listed for the guest to choose | none (the store comes from the address) |
| `darkFrom` | `HH:MM` from `12:00` to `23:59`: from then until 05:00 the page shows the brand's dark palette | follows the phone |
| `contact.zalo` | The shop's Zalo chat: an `https://zalo.me/<id>` address. No other scheme or host, no port, no user name or password, at most 200 characters | none |
| `contact.phone` | The shop's phone: 8 to 15 digits with an optional leading `+`, nothing else (no space, dot or dash). Not a `0` right after the `+`, and not zeros alone: both can only be a typing mistake | none |
| `contact.website` | The shop's own website: an `https://` address on a host with a name (two labels or more, so not an IP address, not `localhost`, no dot at the end), without a user name or password, at most 200 characters | none |

[`web-ordering.example.json`](web-ordering.example.json) is a complete section (a unit test builds from it):

```json
{
	"modes": ["delivery"],
	"entry": "delivery",
	"stores": [{ "code": "s-1", "name": "Shop one" }],
	"darkFrom": null,
	"contact": {
		"zalo": "https://zalo.me/0900000000",
		"phone": "0900000000",
		"website": "https://example.com/"
	}
}
```

### The shop's contact

`contact` is what a guest is offered when the page cannot take a delivery: a button that opens the shop's Zalo chat (a new tab), a `tel:` link with the number, a link back to the shop's website, and one line of hours when the refusal already tells them. Each field is optional and stands alone; `null` is the same as leaving it out. A brand that gives none has the page as it was before the section existed: the refusal's words and nothing under them (`src/screens/landing-screen.test.tsx` and `src/screens/confirm-screen.test.tsx` hold that).

The rules live in `src/contact.ts` and are applied twice: when the site is built, so a `javascript:`, `data:` or `http:` address, a chat on another host than `zalo.me`, or a phone with anything but digits fails the build; and again by the page before it draws an address, so a value that did not pass is never an `href`. A build error names the field and its rule, never the value; an unknown key or mode is shown quoted, with a line break or any character outside printable ASCII written as an escape and cut at 40 characters, so nothing in the file can start a line of its own in the build's log. The addresses are stored as a browser normalises them (`https://example.com` becomes `https://example.com/`). A link that leaves the page for another site carries `rel="noopener noreferrer"`, and the page's `referrer` policy is `no-referrer`. They are links only: the Content-Security-Policy is unchanged and the page still asks no host but its own, the brand's project and the session function (`e2e/closed-shop.spec.ts` fails on any other request).

The line of hours comes from the store's ordering state, which the gate's `not_accepting` refusal and the basket check already carry (`opens_at`, `closes_at`, `reason`, `closure_ends_on`); no call is made for it (`src/shop-hours.ts`). It reads "Mở lại lúc 07:00 ngày mai" while the next opening is ahead, or "Quán đang mở cửa đến 22:00" while the shop is open but takes no web delivery (its counter is not signed in, a pause), and is left out otherwise. The refusal carries the next opening and the closing time, not the day's whole opening hours, so those are not shown. The line is part of the contact: a brand without one does not get it.

Three rules keep the line true:

- **A closure.** The server names the next opening from the regular opening hours alone, so during a closure (`reason` `closed_today`, a holiday or a day off of up to 62 days) the opening it names may fall inside the closure. The page tells an opening only when the closure's last day (`closure_ends_on`) is before the day of that opening at the shop; with a later last day, or one it cannot read, it tells none, and it never says "open until" on a day off. The page cannot see a closure that starts tomorrow (the evening before, the state says `closed_now`): only the server can, and until `app.ordering_next_opening` skips closure dates the line can name an opening that a closure starting the next day cancels. The customer Mini App's closed screen reads the same field and has the same limit.
- **The clock.** The line names an instant, so it reads the clock every 30 seconds and when the page is shown again: "ngày mai" becomes "hôm nay" after the shop's midnight, and the line goes once the instant has passed.
- **A landing left open.** Once the opening a `not_accepting` refusal names has passed, the landing asks the gate again, by itself and once for that instant; a page in the background waits until it is shown. An answer that names the same opening again (a phone whose clock runs ahead of the shop's) is not asked about twice, so the gate's limits are never spent in a loop. This holds for a brand without a contact too: its sentence is as stale as the line.

## Refusals

Every refusal is shown as words with one next step (`src/refusals.ts`; a decision table in `src/refusals.test.ts` covers every code). The words are message keys, so a brand's copy pack can say them its own way.

Delivery mode:

| Refusal | Where | Next step | Shop's contact |
|---|---|---|---|
| `not_accepting` (the store takes no delivery now: closed, paused, its counter not open) | the gate | none for the guest; the page asks the gate again once the opening named has passed | yes, with the line of hours |
| `mode_not_offered`, `blocked` | the gate | none on the page | yes |
| `store_unknown` | the gate | open the page from the shop's link | yes |
| no store at all (the bare address of a build that names none, a code that is no code) | the landing, before any gate | open the page from the shop's link | yes |
| `busy_try_later`, `rate_limited`, `over_capacity`, a server failure | the gate, a placement | at the gate "Thử lại" once the wait is over; at a placement "Gọi cho quán" | yes |
| no network | the gate | "Thử lại" | no |
| the store's state at confirm (`closed_now`, `paused`, `no_staff_online`, …) | confirm | "Gọi cho quán" (the store's own number, when it set one) | yes, with the line of hours |
| `too_many_open_orders` | a placement | "Xem đơn đang giao" | yes |
| `gate_expired` | a placement | the page passes the gate again; the guest taps once more | no |
| a delivery field, the basket (`below_minimum`, an item gone, a price changed), the privacy notice | a placement | back to the field or the basket, or the notice read again | no |

A guest with a kept session who opens the landing while the store takes no delivery sees "Quán chưa nhận đơn giao lúc này" above the menu button, with the contact under it. On the confirm screen the store's own number ("Gọi cho quán", from the store's record) stays the one to call where the store set one; the brand's `contact.phone` is shown there only when it did not.

Table mode shows no contact: a guest at a table is in the shop. Every table refusal names the staff ("vui lòng gọi nhân viên") or the table's QR ("Quét lại mã QR trên bàn"), and "Gọi nhân viên" stays on offer; none sends the guest away, and a test keeps it so. A table build may still carry `contact` (a brand with both modes shares one section).

## Tests

- Unit and component (Vitest): `src/contact.test.ts` (the three rules: equivalence classes, boundaries, the refused schemes and hosts), `src/shop-hours.test.ts` (the hours a refusal tells, with the decision table of a closure), `vite/web-ordering.test.ts` and `vite/order-web-config.test.ts` (the section on its way into a build), `src/shop-contact.test.tsx` (each field present or absent, the hours and their clock, the links' attributes), `src/screens/landing-screen.test.tsx` and `src/screens/confirm-screen.test.tsx` (the screens with and without a contact, a landing without a store, a refused landing left open past the opening), beside the session, basket, storage, scheme and table suites.
- Browser (Playwright): `e2e/delivery.spec.ts`, `e2e/layout.spec.ts`, `e2e/security.spec.ts` and `e2e/table/` need the local stack. `e2e/closed-shop.spec.ts` does not: the suite's build carries the synthetic contact of `e2e/fixtures/web-ordering.delivery.json`, the test answers the gate itself and refuses every request that goes anywhere else, so it runs wherever the browsers are installed (15 cases: the closed shop and its links, each refusal, a closure, a landing without a store, and a landing left open overnight with the page's clock moved). `node --test scripts/check-public-safe.test.mjs` at the repository's root holds the scan rule that keeps a contact out of `config/web-ordering/`.
