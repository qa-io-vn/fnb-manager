# Counter app (`@fnb/counter`)

Vite + React + TypeScript single-page app of the native till: a tablet fixed at the counter, which managers also open on their phones. Staff sign in with Zalo's web login; the design and the decisions are in [the counter's deep dive](../../docs/deep-dives/counter-app.md) and ADR-066.

## Commands

```sh
pnpm --filter @fnb/counter dev            # http://127.0.0.1:5761
pnpm --filter @fnb/counter build          # vite build, then scripts/check-bundle.mjs
pnpm --filter @fnb/counter typecheck
pnpm --filter @fnb/counter test           # Vitest with jsdom
node scripts/with-local-stack.mjs npx playwright test   # from apps/counter, with the local Supabase stack running
node scripts/with-local-stack.mjs npx playwright test --project=pages-chromium --project=pages-webkit   # only the Pages folder (below)
```

`scripts/check-bundle.mjs` fails a build whose bundle holds a secret key, a service-role or non-anon token, a private key, an e-mail address or a non-synthetic UUID; `node scripts/check-bundle.mjs <folder>` checks another build folder. The end-to-end suite and its fixed ports (5762, 5767, 5768, 5769, 5771, 5772 and 5796) are described in the deep dive, section 8.

## Delivery (ADR-078)

The shop's own staff deliver; the customer pays the shipper (cash, or the counter's VietQR on a staff phone at the door) and the counter records it. The screens:

- **The queue**: a delivery carries the chip "Giao hàng · {zone}" and goes Mới → Đang pha → Xong ("Bắt đầu giao", never "Hoàn thành") → **Đang giao** (a fourth chip on a phone, a row under the three lanes on a tablet, shown while one is on its way) → closed ("Đã giao" once paid; a tap on an unpaid card opens "Thu tiền" first). Failed deliveries are among the day's closed orders.
- **The order** (`src/orders/delivery-ui.tsx`): the address and the receiver large, "Gọi" (`tel:` only from an E.164 Vietnamese mobile), "Mở bản đồ" (Google Maps' search, a new tab without the opener), copy buttons and the shipper's note, only while `counter_order`'s `delivery_contact` is visible (open and 24 hours after the end; masked then blanked after). The fee line reads "Phí giao hàng" or "Miễn phí giao" (never "0đ"). "Bắt đầu giao" sends no shipper (the person who presses it goes) unless "Người khác đi giao" picks one from `counter_delivery_shippers`; "Giao không thành công" takes a reason, "other" with at most 100 characters and no phone number; a delivery paid at the door that fails owes its money back (a due refund, settled in the same step as a paid cancellation, or later with "Hoàn tiền" on the order). The contact also hides on screen at `visible_until`, and the order is read again a second later. The cancel dialog offers "Ngoài khu vực giao" for deliveries only. The ticket prints "Giao hàng · {zone}" and the fee, never the address or the phone.
- **Quản lý → Thực đơn và giá → Giao hàng** (`/quan-ly/giao-hang`, loaded when opened): the switch "Nhận đơn giao hàng" (`store_ordering_settings.order_types`), the zones (`delivery_zones`, never deleted, switched off and on) with the form checking the table's bounds, and the warnings while delivery is on without an active zone or without the counter among the store's ways to pay.

Suites: `counter:unit/delivery` and `counter:unit/delivery-settings`, `counter:component/delivery`, `counter:component/delivery-queue` and `counter:component/delivery-settings-page` (Vitest), `counter:integration/delivery` (the local stack), and `e2e/delivery.tablet.spec.ts` and `e2e/delivery.phone.spec.ts`. `DELIVERY_SHOTS_DIR=<folder>` makes the phone spec (Chromium) save the review's screens there.

## Base path and GitHub Pages

`VITE_BASE_PATH` sets the folder the build is served from. It defaults to `/`, which is right for development, the tests and a host of its own. The value is normalised (`repo/counter`, `/repo//counter/` and `/repo/counter/` are the same) and a value that could leave the host or never sign in fails the build: a scheme or host, a dot or `..` segment, a query, a hash, a space, a percent sign, a dot in a name, or more than 100 characters. The base path reaches the asset addresses, the manifest, the service worker's scope and caches, the address Zalo returns to and the address printed in the clock-in QR code. Routing uses the hash (`#/…`), so a path is always a real file and no `404.html` is needed or shipped.

`.github/workflows/deploy-web.yml` builds both apps into the one Pages artifact: the manager app at the root and the counter in `counter/`, so `https://<owner>.github.io/<repository>/counter/` (or `https://<your domain>/counter/`). Its base path is `<Pages base path>/counter/`, so nothing names the `github.io` host. On Git Bash for Windows a value such as `VITE_BASE_PATH=/repo/counter/` typed in the shell is rewritten to a Windows path (the build then stops with a message that names it); set `MSYS_NO_PATHCONV=1` first.

## Two shops' counters on one host: where the sign-in is kept

A browser keeps storage per origin, not per folder. Two shops' counters of one system served from two folders of one host (`https://<host>/<shop-a>/` and `https://<host>/<shop-b>/`) therefore share it, so the names of the keys carry both the system and the brand (`src/lib/counter-keys.ts`):

| Key | Holds |
|---|---|
| `fnb-counter-auth.<system>.<brand>` (and supabase-js's `-user` and `-code-verifier` beside it) | the Supabase session |
| `fnb-counter-member.<system>.<brand>` | the member of the last sign-in, with the system and the brand whose counter saved it |
| `fnb-counter-store.<system>.<brand>` | the store chosen on this device |
| `fnb-counter-keys.<system>.<brand>` | what the build decided about the keys of before, once (below) |
| `fnb-counter-login.<system>.<brand>` (the tab's storage) | a Zalo sign-in that was started and has not come back: its state and its PKCE verifier, removed at the return |

Only the language of the screen (`fnb-counter-lang`) is kept for the origin, whichever counter set it.

`<system>` is `VITE_SYSTEM_ID` (`default` when unset or not a valid id) and `<brand>` is the brand key the build signs in with (`VITE_BRAND_KEY`, `brand-1` when unset). A shop sets nothing for this: the brand key is the one the sign-in function is asked for, so a build cannot leave it out and still sign in to its own shop. Three checks stand behind the names at every start, and each failure reads as signed out: the member value must name this build's system and brand, it must be the member of the session's own user, and the session must have been issued by this system's Auth (two systems that both leave `VITE_SYSTEM_ID` out and use the same brand key share their names; they then replace each other's sign-in, but neither starts as the other's member).

**The keys of before.** Builds before 2026-12-10 kept the sign-in under `fnb-counter-auth.<system>` (and the first builds under `fnb-counter-auth`), with no brand in the name or in the value, so nothing in them says which shop's counter saved them. A build with the new names looks at them once, at its first start on a device, and takes them over (the session, the member and the chosen store move to its own names, the member bound to its system and brand) only when all of this holds:

1. it has no session of its own yet;
2. the saved session was issued by this system's Auth;
3. the device shows that no other counter can have saved it. The service worker keeps each counter's app shell in a cache of the origin (`public/sw.js`, the family `fnb-counter-shell-`), so the folders in it are the counters that ran on the device. This build's folder must be there, and no other, apart from counters that were new to the device when their own build with the new names first started (they never ran a build of before here, and say so under their `fnb-counter-keys` key).

Otherwise the keys of before are not taken (another shop's counter, whose build may not be updated yet, may still read them), the person signs in once more, and no later start takes them.

A sign-in that nobody takes over does not stay on the device for good: it is a session with its refresh token under a name no build reads any more. It is removed

- once every counter the device shows has settled, at the start of the last one to do so or at the next start of any of them (each has looked at the names of before by then, and a counter that is not on the device cannot take them at all);
- when the person it belongs to signs out of the counter, whichever build saved it.

Only a session this system's Auth issued is removed, with the member and the chosen store beside it. On a device that keeps no record of its counters, and while a counter the device shows has not started its new build, it stays until that sign-out.

| Device | After the update |
|---|---|
| A till that only ever opened its own shop's counter (every one-shop host, and a shop's tablet on a shared host) | stays signed in: the keys of before move to the brand's names |
| The same till, later, when a second shop's counter comes to the host | stays signed in; the second shop's counter starts signed out |
| A phone that opened two shops' counters of before on one host | both ask for the sign-in once; the sign-in of before is removed when the second has started |
| A new shop's counter, first opened on a device where another shop is signed in | starts signed out, and the other shop's till still takes its own sign-in over |
| A browser that keeps no app shell (no service worker or cache storage, an address that is not secure) | asks for the sign-in once; the sign-in of before goes when its person signs out |

**The worker and the page it keeps.** The record of the counters a device installed is the app shell each counter's worker keeps, so two rules hold it true. A build asks for its worker only after it has settled the keys of before (`src/main.tsx`, `onKeysSettled`): a counter that is new to the device reads the record before its own worker writes to it, in every browser. And the start waits at most two seconds for the device's answer; without one nothing of before is taken.

The worker keeps the page of the build that last answered, never an older one: it stores the app's page again each time the network answers it, and a worker that installs asks the network for its shell past the browser's own cache. `public/sw.js` changed with this, so every device installs the new worker at its first start with the network after the update, and that replaces the page the worker of before kept. Until that first start, a tablet without its network still starts the build of before from the kept page, with that build's shared names: let each tablet start once with its network after an update. The cache's name stays `fnb-counter-shell-v1`: every counter of a host keeps its shell in that one cache, and a worker with another name would remove the others'.

A build whose API address is no address says it is not set up, instead of showing the loading line for ever.

One thing the device cannot show: a counter folder that changed its brand key. Sign out on its devices before such a change.

Suites: `counter:unit/counter-keys` and `counter:component/session-two-shops` (`src/lib/counter-keys.test.ts`, `src/lib/session.test.tsx`: the decision tables over system, brand, the names and the counters a device installed, with the real session provider and supabase-js client on one storage), `counter:component/app-start` (`src/app.test.tsx`), `counter:unit/zalo-login` for the key of a started sign-in, and `e2e/two-counters.pages.spec.ts` on the Pages projects, which builds a second counter (brand-2, `/fnb-manager/counter-two/`) beside the first and starts both on the one origin in a real browser, without a local stack. Its cases that read only what a start left in the storage run in Chromium and WebKit; the ones that read the screen of a page a worker controls run in Chromium. For the case of a device that kept the page of a build of before, the stand-in (`e2e/support/pages-site.ts`) answers a browser that carries the cookie `counter_build=before` with the worker as it was shipped until this change (`e2e/support/worker-of-before.js`, kept byte for byte) and a page of its own; taking the cookie away is the deploy of today's build at the same addresses.

## The staff notice on the sign-in screen (Markdown)

The owner writes the staff notice on the management site (Cài đặt → Pháp lý), whose editor asks for Markdown (`##` for headings, `-` for lists, `**bold**`). A person who must accept it sees it on the counter's blocked screen, drawn by `src/auth/notice-body.tsx` from the counter's own small reader, `src/lib/markdown.ts` (no dependency; about 5 kB of the main chunk, 2 kB gzipped). What a notice may hold:

| Written | Drawn |
|---|---|
| `#` to `######` and a space | a heading, the top level used as `h3` (the notice's title is the `h2`), none below `h6`; hashes with nothing after them are shown as typed |
| `-`, `*` or `+` and a space | a bullet list |
| `1.` or `1)` and a space | a numbered list that keeps its first number |
| lines, a blank line | a paragraph; a line break inside it stays a line break |
| `**bold**`, `__bold__`, `*italic*`, `_italic_` | bold and italic, one inside the other up to three deep; two asterisks, words without an asterisk and two asterisks are bold as the preview reads them, spaces inside included (`** bold **`) |
| `` `code` `` | code |
| `\*` (a backslash before a mark) | the mark itself |
| `[words](https://…)` | a link that opens in a new tab without the opener; only `https`, with a host, without credentials. The host it opens is shown after its words, `words (host)`, unless the words are that address themselves |
| the characters that turn the direction of text around (overrides, embeddings, isolates, marks) | dropped: a notice is shown in the order it is stored |
| `[words](anything else)`, `![words](address)` | the words alone: no link for `javascript:`, `data:`, `http:`, `mailto:` or a path, and never an image |
| HTML, tables, quotes, rules | the characters as typed |

The reader turns the text into data and the screen makes a fixed list of elements from it (`h3` to `h6`, `p`, `ul`, `ol`, `li`, `strong`, `em`, `code`, `a`, `br`, and a `span` for a link's host), so nothing typed into a notice becomes markup, a script, an image or an event handler. The box is the small scrolling one it was; a long word wraps inside it.

The notice sits on the step where staff type an email and a PIN, so a link never hides where it goes: its host is read from its address (an international name in the form the browser asks for, so a look-alike letter shows), and words stored backwards behind a direction override are drawn as they are stored.

The management site's preview (`apps/web/src/settings/legal/markdown.ts`) reads the same blocks, and the three marks its hint names (`##`, `-`, `**`) read the same in both. It differs in these details: it joins a paragraph's lines with a space where the counter keeps the line break (as before, and as the staff Mini App does), it opens `http://` and `mailto:` links, it reads neither `__bold__`, emphasis inside emphasis nor a backslash before a mark, it shows no host beside a link and keeps the direction characters, and four or more asterisks in a row are split differently.

Suites: `counter:unit/markdown` (`src/lib/markdown.test.ts`), `counter:component/notice-body` (`src/auth/notice-body.test.tsx`), `counter:component/blocked-notice` (in `src/auth/sign-in.test.tsx`) and `e2e/staff-notice.pages.spec.ts` on the Pages projects, which needs no local stack: the sign-in function's answers are given in the test.

## The brand's name

A build with no brand file shows no invented name. `COUNTER_APP_CONFIG` names a brand's generated `app-config.json` (private, never in the repository): its title is the brand's name on the sign-in screen and in the top bar, and it always wins. Without it the repository's synthetic configuration is used, whose title is an invented shop name that serves local work and the tests. The public deploy has no brand file, so `COUNTER_NEUTRAL_BRAND=1` (set in `deploy-web.yml` and in the counter build step of `ci.yml`) leaves the title out of the build:

- before the sign-in the heading reads "Quầy · Nội bộ" ("Counter · Staff" in English) and the document title stays "Quầy";
- after it, the top bar, the customer preview of an order and the printed ticket show the display name of the brand of the current store, as the owner edits it in the web app's settings (`public.brands.display_name`). It is read with `counter_brand(p_store)`, which an owner, manager or staff member may call for a store in their scope, though only managers read the table `brands`;
- while the name loads, when the call fails and for a store of no brand, nothing is drawn in its place (no spinner, no banner); a name that could not be read is asked again every minute.

The flag takes `1` or `true` (on) and `0`, `false`, empty or unset (off); any other value fails the build, so a typo cannot keep the invented name. Without the flag nothing changes: local work, the two synthetic builds of the end-to-end suite and their screens keep the synthetic title and make no call for the name.

## Sign-in at a Pages address

The sign-in function (`counter-session`) sends a person to Zalo only for a return address on its list, byte for byte. For the counter at its Pages address the owner sets two things, written with the slash at the end:

1. The Supabase Edge Function secret `COUNTER_REDIRECT_URIS`: the counter's address, for example `https://<owner>.github.io/<repository>/counter/`, several separated by commas. The function accepts only `https` addresses whose path holds letters, digits, `-`, `_` and `/`, and lets in the origins of the listed addresses for the browser's calls (also the payment function's).
2. The Zalo developer console, the brand's Zalo App, the Zalo Login settings: the same address as a callback URL.

Without the first, the browser's call is refused and the screen says "Chưa đăng nhập được" or "Không có mạng"; without the second, Zalo's own page refuses. The steps for the owner are in [go-live.md](../../docs/go-live.md#5a-open-the-counter-app-on-the-tablet-owner-about-10-minutes).
