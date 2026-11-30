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
