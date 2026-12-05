# @fnb/ordering

Customer ordering without a platform: phase 2C of the design proposal "multi-system and web ordering" (2.2a, 2.8). The
customer Zalo Mini App (`apps/zalo-customer`) uses it today; the web ordering app (`apps/order-web`, phase 2D) will use it
next. Nothing here imports `zmp-sdk` or `zmp-ui`, nor `@fnb/zalo-mini/react` (whose boot imports `zmp-sdk`), nor a
`virtual:` module of the Mini App build: only the Zalo-free parts of `@fnb/zalo-mini` (the root, `/ordering`,
`/loyalty`, `/i18n`, `/ui-kit`). `test/boundaries.test.ts` checks it, and checks that nothing is kept on the device
except through the Platform's storage port.

## Entry points

| Import | What |
|---|---|
| `@fnb/ordering` | the seams, the ordering data (`OrderingProvider`, `useOrdering`, `useMenuPoll`), the mode modules, the logic, the shared pieces (`parts`, `states`, `ui`, `offline`, the legal popup, the shop's sheets) |
| `@fnb/ordering/screens/<name>` | one screen each, for a host to load lazily: `menu-screen`, `item-screen`, `cart-screen`, `checkout-screen`, `order-screen`, `orders-screen`, `pickup-screen` |
| `@fnb/ordering/i18n` | `orderingCatalogs` (the screens' messages, vi and en) and `orderingHostCatalogs` (the few host messages they share: loading, retry, back, offline, the legal popup; the Mini App has them already, a web host loads these) |

`package.json` declares `fnb.catalogs: ["src/i18n"]`: `catalogFolders` of `@fnb/zalo-mini/vite` follows it, so a
brand's copy pack is checked against the screens' messages and a Mini App build without ordering leaves them out.

## The seams a host app fills

Three providers, given once at the root of the ordering shell, outside `OrderingProvider`:

```tsx
<PlatformProvider platform={platform}>          {/* the device */}
  <OrderingHostProvider host={host}>            {/* the app */}
    <OrderingProvider>{routes}</OrderingProvider>
  </OrderingHostProvider>
</PlatformProvider>
```

### Platform (`src/platform/`), read with `usePlatform()`

`storage` (Zalo's Native Storage vs the browser's), `openExternal`, `share`, `vibrate`, `scanQr` (Zalo's camera, or
`null` on the web: the table scan then reads as failed), `navigationChrome` (`host`: ZaUI's header; `plain`: the screen
draws its own), and `payment` (`methods` the platform can take and the `checkout` port: Zalo's Checkout SDK or its
stand-in in the Mini App, `noCheckoutPort()` and `["counter"]` on the web). `platformMethods(offered, payment)` gives
the ways a customer may choose.

### Host (`src/host/host.tsx`), read with `useOrderingHost()` and its narrower hooks

```ts
interface OrderingHost {
  customer: OrderingCustomer;   // useOrderingCustomer()
  storeLink: OrderingStoreLink;
  source: OrderingSource;
  config: OrderingConfig;       // useOrderingConfig()
  legal: OrderingLegal;
  slots: OrderingSlots;         // useOrderingSlots()
}
```

| Field | What the screens read | Mini App | Web (2D) |
|---|---|---|---|
| `customer` | `sessionState`, `session` (its `accessToken` becomes the `DataAuth`), `home` (`Load<CustomerHome>`: stores, legal texts), `recover(error) → Failure`, `reloadHome()`, `retrySession()` | its customer data (`data/customer-data.tsx`) | the guest session of ADR-086 and its brand's home |
| `storeLink` | `currentStore` (the store code), `opening` (`{ data }` of the link that opened the app: a table QR's token) | `data/store-link.tsx` (Zalo's OpenApp) | the URL |
| `source` | the `OrderingSource` (below) | `zaloOrderingSource(useDataEndpoint())` | `restOrderingSource({ rest })` |
| `config` | `channel` (`zalo` / `web`, the `DataAuth` channel), `onlinePayments` (the online ways can be chosen; off, they show disabled and takeaway is not offered) | `flag.ts`'s `ONLINE_PAYMENT_ENABLED`, read at render so the tests' `vi.mock("./flag")` holds | its own setting |
| `legal` | `appName`, in the legal popup's title (`useLegalPopup()`) | `config.app.title` of `virtual:mini-app-config` | the brand's name |
| `slots` | the member-only extras, each optional (below) | all given | left out |

`OrderingSlots`, each optional; a screen without one shows nothing in its place:

| Slot | Without it |
|---|---|
| `offers: { pickPath, refusalText(refusal, detail, t) }` | the basket shows no "Dùng ưu đãi" and carries no offer; a refused offer reads as the server's plain reason (`useOfferRefusalText()`) |
| `favourites: { useItemFavourite(itemId, name) → { star, note } }` | the item screen shows no star (a hook, called once per item screen) |
| `orderCards: { Stamps?, InvoiceEntry? }` (components of `{ order }`) | the order screen shows no stamps card and no company-invoice entry |
| `offlineWifi(storeCode) → OfflineWifi \| null` | the offline state shows no Wi-Fi card |

The inbox badge is not a slot: none of the moved screens shows it (it is in the Mini App's home and Tôi tabs).

### OrderingSource (`src/source.ts`)

The ordering functions of the database for one session, with the data client injected (`restOrderingSource({ rest,
payments? })`) and a `DataAuth` that says whose session it is (`channel`: `zalo` for the Mini App's customer session,
`web` for a web guest of ADR-086) and carries its access token. The sign-in itself stays in the host app.

## What else is in it

- **The mode modules** (`src/modes/`): `table`, `delivery`, `takeaway`, each an `OrderingMode` with its entry, its
  fields at confirm, its status steps (the order view's timeline) and its payment words under the brand copy keys
  `ordering.payment.line`, `ordering.payment.status_unpaid`, `ordering.payment.confirm_note`,
  `ordering.refusal.no_staff_online` (defaults per mode, the brand's copy pack wins: `paymentWords`). `modeShown`
  is the decision of 2.2a (brand × origin × store order types × ordering live × delivery ready); `registerModes`
  registers a build's modes. Each module also carries its logic: `table-link.ts`; `delivery.ts`, the delivery form
  (`delivery-form.tsx`) and the delivery details kept on the device (`memory.ts`, through the storage port only);
  `takeaway.ts`.
- **The mode-agnostic logic**: the basket (`cart.ts`), the order's view and status steps (`order-view.ts`), the menu
  search (`search.ts`) and words (`menu-text.tsx`), "Đặt lại" (`reorder.ts`), the payment step (`payment-step.ts`,
  with `methodSelectable`) and the Checkout port (`payment-port.ts`), the shop's calendar and clock (`time.ts`), the
  failure of a load (`failure.ts`), the offer the basket carries (`cart-offer.ts`), the store's details
  (`store-info.ts`), the price mark of a message (`price-mark.ts`).
- **The ordering data** (`ordering-data.tsx`): the store, the table, the menu and its poll, the basket, the placement,
  the orders, the fulfilment; over the Host and the Platform only.
- **The screens** (`src/screens/`) and their shared pieces: `parts.tsx`, `states.tsx` (closed, offline, the table
  context and its scan), `copy-action.tsx`, `reorder-report.tsx`, `call-shop.tsx`, `store-sheets.tsx`, `ui.tsx`
  (Loading, Failed, the buttons' classes…), `offline.tsx` (one offline state per app), `use-now.ts`, the legal popup
  (`legal/`).

## The extraction: which files of the customer Mini App moved and which stay

Checked against `grep -rl "zmp-sdk" apps/zalo-customer/src` on 2026-12-06 (19 files at `61e909c`). Nothing that imports
it moved. The Mini App's own Platform and Host add files that import it or `virtual:` and stay (`ordering/zalo-platform.ts`,
`ordering/zalo-storage.ts`, `ordering/zalo-host.tsx`).

### The 19 files the grep finds

| File | Why it stays (or moves) |
|---|---|
| `counter/zalo-scan.ts` | Zalo's camera (`scanQRCode`); reached through `Platform.scanQr` |
| `data/source.ts` | the Zalo sign-in (`getAccessToken`) and the demo world; the session becomes a `DataAuth` |
| `data/store-link.tsx` | Zalo's OpenApp event and route parameters (the store and table links); given as `host.storeLink` |
| `join/join-flow.tsx` | member-only: joining with the phone number (`getPhoneNumber`, `followOA`) |
| `ordering/data-export.tsx` | member-only: "Tải dữ liệu của tôi" (C19); names `zmp-sdk` in a comment only |
| `ordering/inbox-screen.tsx` | member-only: the inbox (`followOA`) |
| `ordering/payment-port.ts` | names `zmp-sdk` in a comment only: **moved** (`src/payment-port.ts`); its `zaloCheckoutPort`, which loads `zalo-checkout.ts` inside Zalo, stays in `ordering/zalo-platform.ts` |
| `ordering/delivery-memory.ts` | split: the logic **moved** (`src/modes/delivery/memory.ts`); its Native Storage stays as the `storage` port (`ordering/zalo-storage.ts`, bound in `ordering/delivery-memory.ts`) |
| `ordering/wifi-memory.ts` | the store's Wi-Fi kept on the phone for the offline state (C16); given as the `offlineWifi` slot |
| `ordering/zalo-checkout.ts` | Zalo's Checkout SDK, loaded only inside Zalo; behind `Platform.payment.checkout` |
| `probe/probe.tsx` | the Development build's phone probe |
| `test/render-app.tsx`, `test/render-ordering.tsx` | the Mini App's test harness (Native Storage of the mocked SDK) |
| `join/join-flow.test.tsx`, `ordering/delivery-flow.test.tsx`, `ordering/delivery.test.ts`, `ordering/language-flow.test.tsx`, `ordering/offline-wifi.test.tsx`, `ordering/wifi-memory.test.ts` | the Mini App's tests, which read the mocked Native Storage |

So 17 of the 19 import `zmp-sdk` and none of those moved as it is (`delivery-memory.ts` moved only without its import);
2 name it in a comment only. `grep -rlE "zmp-(sdk|ui)|virtual:" packages/ordering/src` finds nothing.

### Moved to `@fnb/ordering` (with `git mv`, history follows)

From `apps/zalo-customer/src/`:

| From | To `packages/ordering/src/` | Note |
|---|---|---|
| `ordering/cart.ts` | `cart.ts` | |
| `ordering/order-view.ts` | `order-view.ts` | |
| `ordering/search.ts` | `search.ts` | |
| `ordering/menu-text.tsx` | `menu-text.tsx` | imports `/i18n` and `/ui-kit` instead of `/react` |
| `ordering/reorder.ts` | `reorder.ts` | |
| `ordering/payment-step.ts` | `payment-step.ts` | `methodSelectable` joined it from `flag.ts` |
| `ordering/payment-port.ts` | `payment-port.ts` | `zaloCheckoutPort` left in the Mini App; `noCheckoutPort` added for the web |
| `ordering/table-link.ts` | `modes/table/table-link.ts` | |
| `ordering/delivery.ts` | `modes/delivery/delivery.ts` | |
| `ordering/delivery-memory.ts` | `modes/delivery/memory.ts` | the logic, over the storage port |
| `ordering/takeaway.ts` | `modes/takeaway/takeaway.ts` | |
| (part of `data/dates.ts`) | `time.ts` | the calendar and clock; `data/dates.ts` re-exports them and keeps the loyalty rules |
| `ordering/ordering-data.tsx` | `ordering-data.tsx` | reads the Host (customer, store link, source, config) instead of the Mini App's modules |
| `ordering/menu-screen.tsx`, `item-screen.tsx`, `cart-screen.tsx`, `checkout-screen.tsx`, `order-screen.tsx`, `orders-screen.tsx`, `pickup-screen.tsx` | `screens/` | `config.onlinePayments` instead of `flag.ts`; the member extras through the slots; checkout keeps the delivery details through the storage port |
| `ordering/delivery-form.tsx` | `modes/delivery/delivery-form.tsx` | |
| `ordering/parts.tsx`, `states.tsx`, `copy-action.tsx`, `reorder-report.tsx`, `call-shop.tsx`, `store-sheets.tsx` | same names | `states.tsx` scans with `Platform.scanQr` and shows the `offlineWifi` slot |
| `ui.tsx` | `ui.tsx` | `failureKey` exported as `loadFailureKey` (the delivery module has its own `failureKey`); `Failed` shows a `detail` whenever given: the Mini App's `ui.tsx` passes it in a Development build only |
| `data/offline.tsx`, `data/use-now.ts` | `offline.tsx`, `use-now.ts` | |
| `legal/markdown.tsx` | `legal/markdown.tsx` | |
| (parts of `legal/legal-popups.tsx`) | `legal/legal.tsx`, `legal/use-legal-popup.tsx` | the texts as data; the app name from `host.legal` |
| (parts of `data/source.ts`, `data/customer-data.tsx`, `ordering/offers.ts`, `ordering/inbox.ts`, `ordering/me.ts`, `home/model.ts`, `ordering/wifi-memory.ts`) | `failure.ts`, `cart-offer.ts`, `price-mark.ts`, `store-info.ts` | `Failure`, `Load`, `CartOffer`, `PRICE_MARK`, `spansText`, `storeByCode`, `shownPhone`, `OpenState`, the Wi-Fi card's types; the old modules re-export them |
| (the screens' keys of `ordering/i18n/*.json`) | `i18n/*.json` | the member's keys stay; the Mini App's ordering catalogue merges both |

Each Mini App module that moved whole and that its other files import keeps a thin re-export (`ui.tsx`,
`data/offline.tsx`, `data/use-now.ts`, `legal/markdown.tsx`); the rest import `@fnb/ordering`. The Mini App's tests stay
in the Mini App, importing from `@fnb/ordering` (`active-order-strip.test.tsx` mocks `@fnb/ordering` around the real
module), so its unit suite keeps the same files and counts; the package has its own tests (`test/`).

### Stays in the Mini App

- **Member-only** (a web guest has no membership, ADR-086), some given to the screens as slots: `offers.ts`
  (`offers.refusalText`), `favourites.tsx` (`favourites.useItemFavourite`), `till-stamps.tsx` (`orderCards.Stamps`),
  `invoice-entry.tsx` (`orderCards.InvoiceEntry`), `wifi-memory.ts` (`offlineWifi`); and `account-screen.tsx`,
  `card-tab.tsx`, `company-invoice-screen.tsx`, `company-invoice.ts`, `data-export.tsx`, `data-policy-screen.tsx`,
  `favourites-screen.tsx`, `feedback-screen.tsx`, `inbox-bell.tsx`, `inbox-screen.tsx`, `inbox.ts`, `me.ts`,
  `member-code-screen.tsx`, `offers-screen.tsx`, `requests-screen.tsx`, `saved-companies.tsx`, `seller-screen.tsx`,
  `stamp-card-screen.tsx`, `stamp-card.tsx`, `stamp-code.ts`, and the loyalty app outside `src/ordering` (`bills`,
  `claim`, `counter`, `home`, `join`, `wallet`, `settings`).
- **Paying online in Zalo**: `pay-screen.tsx`, `payment-screen.tsx`, `counter-switch.tsx`, `stand-in-sheet.tsx`,
  `transfer-panel.tsx` (the Checkout SDK and its stand-in, the VietQR panel; the web takes the counter only for now),
  and `active-order-strip.tsx` (above the Mini App's tabs).
- **The Mini App's shell, platform and host**: `ordering-app.tsx` (its routes and tabs, loading each screen from
  `@fnb/ordering/screens/*`, with `PlatformProvider` and `ZaloOrderingHost` at the root), `zalo-host.tsx` (the Host),
  `zalo-platform.ts`, `zalo-storage.ts`, `zalo-checkout.ts`, `source.ts` (its `OrderingSource` over the demo world or
  the Data API, and its Checkout port), `delivery-memory.ts` (the storage binding), `flag.ts` (the build flags, read
  by `zalo-host.tsx`; it re-exports `methodSelectable`), `home-screen.tsx`, `home-tiles.ts`, `settings-route.tsx`,
  `find-us-card.tsx`, `legal/legal-popups.tsx` (the loyalty screens' legal popup, over the package's view),
  `i18n/` (the member's keys), and every file of the `zmp-sdk` list above.
