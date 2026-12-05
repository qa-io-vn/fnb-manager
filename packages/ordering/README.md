# @fnb/ordering

Customer ordering without a platform: phase 2C of the design proposal "multi-system and web ordering" (2.2a, 2.8). The
customer Zalo Mini App (`apps/zalo-customer`) uses it today; the web ordering app (`apps/order-web`, phase 2D) will use it
next. Nothing here imports `zmp-sdk` or `zmp-ui`, nor `@fnb/zalo-mini/react` (whose boot imports `zmp-sdk`): only the
Zalo-free parts of `@fnb/zalo-mini` (the root, `/ordering`, `/loyalty`, `/i18n`, `/ui-kit`). `test/boundaries.test.ts`
checks it, and checks that nothing is kept on the device except through the Platform's storage port.

## What is in it

- **The seams a host app fills**
  - `OrderingSource` (`src/source.ts`): the ordering functions of the database for one session, with the data client
    injected (`restOrderingSource({ rest, payments? })`) and a `DataAuth` that says whose session it is (`channel`:
    `zalo` for the Mini App's customer session, `web` for a web guest of ADR-086) and carries its access token. The
    sign-in itself stays in the host app.
  - `Platform` (`src/platform/`), given once at the root with `<PlatformProvider platform={…}>` and read with
    `usePlatform()`: `storage` (Zalo's Native Storage vs the browser's), `openExternal`, `share`, `vibrate`, `scanQr`
    (Zalo's camera, or `null` on the web), `navigationChrome` (`host`: ZaUI's header; `plain`: the screen draws its
    own), and `payment` (`methods` the platform can take and the `checkout` port: Zalo's Checkout SDK or its stand-in
    in the Mini App, `noCheckoutPort()` and `["counter"]` on the web). `platformMethods(offered, payment)` gives the
    ways a customer may choose.
- **The mode modules** (`src/modes/`): `table`, `delivery`, `takeaway`, each an `OrderingMode` with its entry, its
  fields at confirm, its status steps (the order view's timeline) and its payment words under the brand copy keys
  `ordering.payment.line`, `ordering.payment.status_unpaid`, `ordering.payment.confirm_note`,
  `ordering.refusal.no_staff_online` (defaults per mode, the brand's copy pack wins: `paymentWords`). `modeShown`
  is the decision of 2.2a (brand × origin × store order types × ordering live × delivery ready); `registerModes`
  registers a build's modes. Each module also carries its logic: `table-link.ts`; `delivery.ts` and the delivery
  details kept on the device (`memory.ts`, through the storage port only); `takeaway.ts`.
- **The mode-agnostic logic**: the basket (`cart.ts`), the order's view and status steps (`order-view.ts`), the menu
  search (`search.ts`) and words (`menu-text.tsx`), "Đặt lại" (`reorder.ts`), the payment step (`payment-step.ts`) and
  the Checkout port (`payment-port.ts`), the shop's calendar and clock (`time.ts`).

## The extraction: which files of the customer Mini App move and which stay

Checked against a fresh `grep -rl "zmp-sdk" apps/zalo-customer/src` on 2026-12-06 (19 files at `61e909c`). Nothing that
imports it moves. The Mini App's own Platform implementation adds two more that import it and stay
(`ordering/zalo-platform.ts`, `ordering/zalo-storage.ts`).

### The 19 files the grep finds

| File | Why it stays (or moves) |
|---|---|
| `counter/zalo-scan.ts` | Zalo's camera (`scanQRCode`); reached through `Platform.scanQr` |
| `data/source.ts` | the Zalo sign-in (`getAccessToken`) and the demo world; the session becomes a `DataAuth` |
| `data/store-link.tsx` | Zalo's OpenApp event and route parameters (the store and table links) |
| `join/join-flow.tsx` | member-only: joining with the phone number (`getPhoneNumber`, `followOA`) |
| `ordering/data-export.tsx` | member-only: "Tải dữ liệu của tôi" (C19); names `zmp-sdk` in a comment only |
| `ordering/inbox-screen.tsx` | member-only: the inbox (`followOA`) |
| `ordering/payment-port.ts` | names `zmp-sdk` in a comment only: **moves** (`src/payment-port.ts`); its `zaloCheckoutPort`, which loads `zalo-checkout.ts` inside Zalo, stays in `ordering/zalo-platform.ts` |
| `ordering/delivery-memory.ts` | split: the logic **moves** (`src/modes/delivery/memory.ts`); its Native Storage stays as the `storage` port (`ordering/zalo-storage.ts`, bound in `ordering/delivery-memory.ts`) |
| `ordering/wifi-memory.ts` | the store's Wi-Fi kept on the phone for the offline state (C16) |
| `ordering/zalo-checkout.ts` | Zalo's Checkout SDK, loaded only inside Zalo; behind `Platform.payment.checkout` |
| `probe/probe.tsx` | the Development build's phone probe |
| `test/render-app.tsx`, `test/render-ordering.tsx` | the Mini App's test harness (Native Storage of the mocked SDK) |
| `join/join-flow.test.tsx`, `ordering/delivery-flow.test.tsx`, `ordering/delivery.test.ts`, `ordering/language-flow.test.tsx`, `ordering/offline-wifi.test.tsx`, `ordering/wifi-memory.test.ts` | the Mini App's tests, which read the mocked Native Storage |

So 17 of the 19 import `zmp-sdk` and none of those moves as it is (`delivery-memory.ts` moves only without its import);
2 name it in a comment only. After the extraction `grep -rlE "zmp-(sdk|ui)" packages/ordering/src` finds nothing.

### Moved to `@fnb/ordering` in this phase (with `git mv`, history follows)

| From `apps/zalo-customer/src/ordering/` | To `packages/ordering/src/` | Note |
|---|---|---|
| `cart.ts` | `cart.ts` | |
| `order-view.ts` | `order-view.ts` | |
| `search.ts` | `search.ts` | |
| `menu-text.tsx` | `menu-text.tsx` | imports `/i18n` and `/ui-kit` instead of `/react` |
| `reorder.ts` | `reorder.ts` | |
| `payment-step.ts` | `payment-step.ts` | |
| `payment-port.ts` | `payment-port.ts` | `zaloCheckoutPort` left in the Mini App; `noCheckoutPort` added for the web |
| `table-link.ts` | `modes/table/table-link.ts` | |
| `delivery.ts` | `modes/delivery/delivery.ts` | |
| `delivery-memory.ts` | `modes/delivery/memory.ts` | the logic, over the storage port |
| `takeaway.ts` | `modes/takeaway/takeaway.ts` | |
| (part of `data/dates.ts`) | `time.ts` | the calendar and clock the ordering logic uses; `data/dates.ts` re-exports them and keeps the loyalty rules |

Their tests stay in the Mini App, importing from `@fnb/ordering`, so its unit suite keeps the same files and counts;
the package has its own tests (`test/`).

### To move next (2C continued): the ordering data and screens

These are ordering files and belong in the package, but each still reads a Mini App module that must first sit behind
a seam. They stay until then:

| File | What it still needs from the Mini App |
|---|---|
| `ordering-data.tsx` (the ordering data hooks) | the customer session, home and failure recovery (`data/customer-data`), the store link (`data/store-link`, `zmp-sdk`), `data/offline`, the build flags (`flag.ts`), the offer type (`offers.ts`); it already reads the Platform (storage, checkout) and an `OrderingSource` |
| `menu-screen.tsx`, `item-screen.tsx`, `cart-screen.tsx`, `checkout-screen.tsx`, `order-screen.tsx` | `ordering-data.tsx`; `ui.tsx` (Loading, Failed, CheckControl), `data/offline`, `data/use-now`, `legal/legal-popups` (the build's `virtual:mini-app-config`), member offers (`offers.ts`, `inbox.ts`), favourites (`favourites.tsx`), the shop's sheets (`call-shop.tsx`, `store-sheets.tsx`, `me.ts`, `home/model`), the ordering catalogue (`i18n/*.json`, to be split) |
| `delivery-form.tsx` (into `modes/delivery`), `pickup-screen.tsx` (into `modes/takeaway`) | `ui.tsx`, `data/customer-data`, `data/use-now`, `home/model`, `inbox.ts` |
| `parts.tsx`, `states.tsx`, `call-shop.tsx`, `store-sheets.tsx`, `active-order-strip.tsx`, `reorder-report.tsx`, `till-stamps.tsx`, `invoice-entry.tsx`, `pay-screen.tsx`, `payment-screen.tsx`, `counter-switch.tsx`, `stand-in-sheet.tsx`, `transfer-panel.tsx`, `copy-action.tsx` | the screens' shared pieces; `call-shop.tsx` and `store-sheets.tsx` read the shop's details (`me.ts`, `home/model`); `states.tsx` reads the camera (`counter/scan`) and the Wi-Fi memory |
| `orders-screen.tsx` | "Đơn của tôi": `ordering-data.tsx`, `ui.tsx`, `data/customer-data`, `data/use-now`, `reorder-report.tsx`, `states.tsx` |
| `flag.ts` | the Mini App's build flags (`VITE_ORDERING`, `VITE_ONLINE_PAYMENT`), mocked by its tests (`vi.mock("./flag")`); becomes configuration given to the package |

### Stays in the Mini App for good

- **Member-only** (a web guest has no membership, ADR-086): `account-screen.tsx`, `card-tab.tsx`,
  `company-invoice-screen.tsx`, `company-invoice.ts`, `data-export.tsx`, `data-policy-screen.tsx`,
  `favourites-screen.tsx`, `favourites.tsx`, `feedback-screen.tsx`, `inbox-bell.tsx`, `inbox-screen.tsx`, `inbox.ts`,
  `me.ts`, `member-code-screen.tsx`, `offers-screen.tsx`, `offers.ts`, `requests-screen.tsx`, `saved-companies.tsx`,
  `seller-screen.tsx`, `stamp-card-screen.tsx`, `stamp-card.tsx`, `stamp-code.ts`, and the loyalty app outside
  `src/ordering` (`bills`, `claim`, `counter`, `home`, `join`, `wallet`, `settings`).
- **The Mini App's shell and platform**: `ordering-app.tsx` (its routes, tabs and the `PlatformProvider` at the root),
  `home-screen.tsx`, `home-tiles.ts`, `settings-route.tsx`, `find-us-card.tsx`, `source.ts` (its
  `OrderingSource` over the demo world or the Data API, and its Checkout port), `zalo-platform.ts`, `zalo-storage.ts`, `zalo-checkout.ts`,
  `delivery-memory.ts` (the storage binding), `wifi-memory.ts`,
  `i18n/` (until its ordering keys are split), and every file of the `zmp-sdk` list above.
