# Manual data

What the owner types in because the POS does not know it: item costs, monthly targets and payment fees. All three live on one settings page, **Cài đặt → Dữ liệu nhập tay** (`#/cai-dat/du-lieu-nhap-tay`), with one tab each:

| Tab | Route | Table | State |
|---|---|---|---|
| Giá vốn (item costs) | `?tab=gia-von`, the default | `item_costs` | built (#161), with the CSV template and import (#162) |
| Mục tiêu (targets) | `?tab=muc-tieu` | `targets` | built (#163) |
| Phí thanh toán (payment fees) | `?tab=phi` | `payment_fee_rates` | built (#163) |

The page is `apps/web/src/pages/settings/du-lieu-nhap-tay-page.tsx`. Its tabs are declared once in `MANUAL_TABS`, and each tab is a component of `TAB_SECTIONS`: `CostsTab` and `TargetsTab` (`src/settings/manual/`), and `FeesTab` (`src/settings/fees/`). An unknown `tab` opens Giá vốn. The reports link here: the margin card's "Nhập giá vốn" to `?tab=gia-von`, Tháng's "Đặt mục tiêu tháng" to `?tab=muc-tieu`, the fee estimate's link to `?tab=phi`.

The business's legal texts are typed in too, on their own page, **Cài đặt → Pháp lý** (`#/cai-dat/phap-ly`): see [Legal documents](#legal-documents-settings--pháp-lý).

How the pages read and write is in [settings.md](settings.md): `ManualSettingsSource`, `useSettingsMutation` and the error codes. The tables and their policies are in [schema.md](schema.md#item_costs), with the write rules of every table under [who can write what](schema.md#who-can-write-what).

## Item costs

### What a cost row is

A row of `item_costs` holds the cost of one unit of one item, from one date on, for one scope:

- **Scope.** `store_id` null is a cost for every store of the business ("Tất cả cửa hàng"); a store id is that store's own cost. Both may exist for the same item and date; they are two rows (the key is `tenant_id, store_id, item_external_id, effective_from` with nulls not distinct).
- **Item.** `item_external_id`, the item key the sales lines carry. A cost is not tied to a POS account, so an item code shared by two accounts shares its cost.
- **Date.** `effective_from`, the first business date the cost applies to. It applies until the next row of the same scope and item starts.

### Which cost a day gets

The thematic reports (Thực đơn's `item_margins` and `menu_engineering`) cost each store-day on its own business date (decision D15 of the phase 10 build spec; [metrics.md](metrics.md#menu)). Phase 8's `menu_matrix` is the exception: it applies the one cost in force on its as-of date to its whole window, and no page of phase 10 calls it. For a store-day the thematic reports take:

1. the store's own row in force on that date (the latest `effective_from` on or before it), if there is one;
2. otherwise the row for all stores in force on that date;
3. otherwise the day has no cost, and the margin leaves it out (`cost_coverage` says how much revenue the margin rests on).

So a store's own cost wins over the cost for all stores from its own date, whichever started later, and a change never rewrites the days before its date; it does rewrite the past days from its date on, which is why the tab names them. Costs are read when a report is asked for, so a saved cost needs no catch-up.

### The Giá vốn tab

- **Áp dụng cho.** "Tất cả cửa hàng" or one of the stores the member sees. Owners and managers who see every store open on "Tất cả cửa hàng"; a manager or owner limited to some stores opens on the first of them. The choice is locked while changes are unsaved ("Lưu hoặc hủy các thay đổi trước khi đổi phạm vi.").
- **The list.** First the items sold over the last 90 days that end on the last complete day (`item_summary` over the scope's stores), by revenue; then the rest of the catalogue of the scope's POS accounts, active items first, then by name; modifiers are never listed; last, items that only have a cost in this scope (an item gone from the catalogue keeps its cost and can be deleted). For a store, only its own POS account's catalogue is listed. While the 90 days load the list waits; if they fail, the list comes in name order with a "Thử lại". The list shows 25 items at a time ("Xem thêm 25 món"). **Tìm món** filters by name, size, item code or category, Vietnamese marks optional.
- **Each item** shows its size, category, list price and 90-day revenue, then today's cost in the scope with its date and its share of the list price, and the audit line of that row. Today is the store's local date, or the business's for "Tất cả cửa hàng". In a store whose own cost has not started, today's cost is the one for all stores, marked "theo Tất cả cửa hàng".
- **A new cost.** "Giá vốn mới" (`MoneyField`: whole đồng, the numeric keyboard, `50.000` after leaving the field) and "Áp dụng từ ngày", always shown:
  - an item without a row in the scope and, for a store, without a cost for all stores defaults to **01/01/2023**, the first date the app accepts, with "Áp dụng cho toàn bộ lịch sử bán." A cost saved today then shows on every range at once; dated today it would show nothing until tomorrow, because ranges end on the last complete day;
  - an item with a row in the scope defaults to **today**, with "Từ ngày này trở đi; các ngày trước giữ giá vốn cũ.";
  - in a store, an item that only has a cost for all stores also defaults to **today**, with "Từ ngày này trở đi; các ngày trước giữ giá vốn chung.", so a store's first own cost never rewrites its history by surprise. Picking an earlier date says "Thay giá vốn chung ở cửa hàng này từ ngày này trở đi, kể cả các ngày đã qua.": those past days of this store then use the store's cost (`dateHintOf` in `src/settings/manual/costs.ts`);
  - when a later row of the scope exists, the hint names the last day the new cost covers ("… đến hết 31/05/2026 …"), since the later row takes over from its own date;
  - a date that already has a row says "Thay giá vốn đang có từ đúng ngày này.": saving updates that row (one upsert on the key); any other date adds a row.
- **Checks before a save.** The limits come from the phase 10 build spec and are enforced in the app today: a cost from 0 to 100,000,000 ₫ in whole đồng (`itemCost` in `src/settings/validation.ts`) and a date from 01/01/2023 to the end of next year. `item_costs.cost_amount` is `numeric(14,2)`; the database check `item_costs_amount_whole_dong` (whole đồng from 0 to 100,000,000, landing with #162) refuses the same values with `23514`, which the page words as "Không lưu được: có giá vốn không chẵn đồng hoặc nằm ngoài khoảng cho phép." (`CONSTRAINT_MESSAGE_KEYS` in `src/settings/use-settings-mutation.ts`). The demo holds item costs to the same range and reports a refusal under the same constraint name. A negative cost reads "Nhập giá trị từ 0 ₫ trở lên.", a fraction of a đồng (`25000,5`, `8333.33`) "Nhập số tiền chẵn đồng, không có phần lẻ." and is never rounded; a changed date without a cost asks for the cost. Lưu stays unavailable until every unsaved row passes.
- **Unsaved rows stay in view.** An item with a typed cost or a changed date counts as unsaved: it locks the scope, and it stays on the list whatever the search or the page of 25 ("Kèm n món có thay đổi chưa lưu…"), so a blocked Lưu always shows why.
- **Saving** sends every typed cost of the scope in one `saveItemCosts` call, one statement, so all are saved or none. The saved rows replace the cached list at once, the typed fields empty, and `useSettingsMutation` drops the tenant's cached analytics: Thực đơn's margin card and matrix use the new costs the next time they show, an in-app navigation back to a page opened before the save included. After a lost connection, "Thử lại" sends the same rows again.
- **History.** "Lịch sử giá vốn (n)" opens the rows of the scope, newest first, with the one in force marked "đang áp dụng" and each row's audit line. "Xóa" deletes a row at once and says so ("Đã xóa giá vốn từ … của …."); the days it covered fall back to the earlier row, or to the cost for all stores. A refused delete says so in its own words ("Không xóa được: …"), and after a lost connection "Thử lại" sends it again.

### The cost CSV: template and import

The box **Nhập giá vốn bằng tệp CSV** sits under **Áp dụng cho** (`CostImportPanel` in `src/settings/manual/cost-import-panel.tsx`; the rules are pure functions in `src/settings/manual/cost-import.ts`).

**Tải mẫu** downloads the list of the selected scope (every item of the tab, whatever the search or the page of 25) as `gia-von-<scope>-<YYYY-MM-DD>.csv`, where the scope is `tat-ca-cua-hang`, the store code in ASCII, or `cua-hang` for a store without a code. It is written by `buildCsv` in the device's dialect (comma by default, semicolon with decimal commas when chosen on Ngưỡng báo cáo), UTF-8 with the BOM and CRLF, formula-neutralised, with ASCII headers so a file re-saved in a legacy code page still imports:

| Column | Holds | On import |
|---|---|---|
| `ma_mon` | the item code (`item_external_id`) | required; a leading `'` added by the formula protection is dropped. The code must name an item the tab lists for the row's scope, as `costItemsOf` does: an item of the catalogue that is not a modifier, from the store's own POS account for a store or from any account for all stores; or an item sold over the 90 days the tab read, which counts for all stores and for the page's own scope (the sales are read for that scope only); or an item already costed in that scope. A code the business has but the scope does not list (a topping, an item gone from the catalogue, another account's item) is `unknown_item` with "… không có trong danh sách giá vốn của …" |
| `ten_mon`, `size` | the item's name and size | ignored: a spreadsheet saved in an old encoding may mangle them |
| `ma_cua_hang` | the scope's store code; empty for "Tất cả cửa hàng" or a store without a code | empty means the scope selected on the page; otherwise the code must name exactly one store the member sees, compared trimmed and upper-cased (the codes are read from the store profiles, so a code changed on Cửa hàng counts at once) |
| `gia_von` | the scope's own cost in force today, in plain digits; empty when the item has none (a cost a store only inherits from all stores stays empty) | whole đồng for VND: `25000`, `25.000`, `25,000`, `25 000`, `1.250.000`, with or without `₫`, `đ` or `VND`; `8333,33`, `25.000,5`, `8333.33`, `25.5` and `25000,00` are refused, never read as another amount (`parseMoneyCell`) |
| `tu_ngay` | the ISO date of that cost; empty when the item has none | `YYYY-MM-DD`, or `d/M/yyyy` read in the order the file proves |

Only `ma_mon` and `gia_von` are required; columns are found by their header in any order, and other columns are ignored. **Nhập từ CSV** (owners and managers who may write the selected scope; everyone else only downloads) reads the file with `parseCsv` (either delimiter, with or without a BOM; at most 2 MB) and opens the preview:

- **Rows.** Each row carries the number of the line it starts on in the file (`parseCsv` returns it), so blank lines and line breaks inside a quoted name do not shift it. A row with neither a cost nor a date is skipped and counted ("Bỏ trống giá vốn và ngày"). A blank date stands for 01/01/2023 when the item has no cost in that scope yet; for a store, a cost for all stores counts as a cost, as it does for the tab's default date, so a blank date never rewrites a store's history by surprise. Otherwise a blank date is `invalid_date`: "Món đã có giá vốn ở phạm vi này; …" for the scope's own cost, and "Cửa hàng này đang theo giá vốn chung của Tất cả cửa hàng; …" for a store that only inherits one. Dates outside 01/01/2023 to the end of next year are refused. The summary names the scope the rows without a store code go to ("Không ghi mã cửa hàng, nhập cho …").
- **Outcomes**, one per row, in this order: `unknown_item`, `unknown_store`, `ambiguous_store`, `out_of_scope` (a store the member may not write, `useSettingsAccess("manualData", storeId)`'s rule), `invalid_cost` (blank, not money, a fraction of a đồng with "Giá vốn tính bằng đồng, không có phần lẻ.", negative, over 100,000,000 ₫, including an amount of more than 15 digits), `invalid_date`, then `unchanged` (the same cost is already saved from that date in that scope: not sent again, counted but not listed), `cost_above_price` (above the list price of the store's POS account, or the lowest one for all stores: a warning, the row is saved) and `ok`. Two rows that could be saved with the same item, scope and date are `duplicate_in_file`: both are shown, and the later one is used. A refused row never takes part, so a broken later row cannot discard a good earlier one.
- **Dates.** `detectDateOrder` over the dates of the rows that could be saved (a row refused for its item, store, scope or cost does not vote): when some date proves day first or month first, the file is read that way. When the dates conflict, the more frequent order wins and the rows written in the other one are `invalid_date`; on a tie the choice below decides. When no date proves an order and some date reads differently both ways (`03/04/2026`), **Thứ tự ngày** offers Ngày/Tháng/Năm (the default) or Tháng/Ngày/Năm, and changing it reads the file again.
- **The preview** counts the rows to save, the warnings, the unchanged, the rows to fix, the duplicates and the blank rows, then lists every other row 100 at a time with its row number (the header is row 1), the item's name from the catalogue, the store, the cost in full (`25.000 ₫`) and the date as dd/MM/yyyy, and its outcome in words. The scope is locked while the preview is open.
- **Lưu {count} dòng** sends every `ok` and `cost_above_price` row in one `saveItemCosts` call, one upsert on scope, item and date, so all are saved or none. More than 2,000 rows to save are refused before anything is sent ("Mỗi lần nhập tối đa 2.000 dòng; hãy chia tệp."). After a failure the preview stays with the reason. After a lost connection it adds "Không dòng nào được lưu; bản xem trước vẫn ở đây để bạn thử lại." and Lưu sends the same rows again; after a refusal it adds "Không dòng nào được lưu; sửa tệp rồi nhập lại." and Lưu stays unavailable, since the same rows would be refused again, until the date order changes or another file is chosen. After a success it closes with "Đã lưu n giá vốn từ tệp …", the saved rows replace the cached list and `useSettingsMutation` drops the cached analytics, as a save on the tab does.
- **Focus and files.** The preview's title takes the focus when it opens; cancelling or saving returns it to "Nhập từ CSV". The file field is cleared as soon as a file is read, so the same file, corrected, can be chosen again.

So a template downloaded and imported unchanged saves nothing, and a template with one edited cost saves exactly that row.

### Who may change what

| Scope | May save and delete | Everyone else |
|---|---|---|
| Tất cả cửa hàng | owners and managers who see every store (`useSettingsAccess("manualData", null)`) | a store-limited owner or manager reads it with "chọn cửa hàng của bạn để nhập giá vốn riêng"; staff and viewers read it with `settings.manual.readOnly.role` |
| One store | owners and managers with that store in scope (`useSettingsAccess("manualData", storeId)`) | staff and viewers read it; other members do not see the store |

A read-only scope shows every value and the history, with no field, no "Xóa" and no save bar. Row-level security decides regardless (`can_manage_store_scope`, pgTAP 05 and 07), and the trigger stamps `created_by` and `updated_by` with the writer.

### In the demo

The demo starts without any cost, so Thực đơn's margin card asks for costs. A cost saved on the tab goes into the session's `DemoSettingsStore`, which the demo engine's `item_margins` and `menu_engineering` read, so the card lists the costed items at the next view; a reload starts again without costs.

## Monthly targets

### What a target row is

A row of `targets` holds one store's net revenue target for one period: `store_id` (always a store; there is no target for all stores), `period_kind` (`month` or `week`) and `period_start`, unique on the three. Tháng reads the monthly rows through `store_targets` and `month_pace` (`target_net_amount`); no report reads weekly rows yet, so the tab neither shows nor writes them.

### The Mục tiêu tab

- **Cửa hàng.** One store at a time. An owner or manager limited to some stores opens on the first of them; everyone else on the first store. The choice is locked while changes are unsaved ("Lưu hoặc hủy các thay đổi trước khi đổi cửa hàng.").
- **The months.** From three months before the store's current month to two months after it (`targetMonthsOf` in `src/settings/manual/targets.ts`): six rows, the current month (that of the store-local today) marked "tháng này". Each shows its saved target ("Mục tiêu: 150.000.000 ₫") or "Chưa đặt mục tiêu.", the audit line, and for writers a `MoneyField` "Mục tiêu doanh thu thuần" holding the saved amount.
- **This month's pace.** Under the current month, "Tiến độ tháng này" shows the net revenue up to the last complete day and both whole-month forecasts, each with its share of the saved target ("208.534.166 ₫ · 99,3% mục tiêu"). The current month is that of the store's business date (`storeBusinessDate`, so a store whose day starts after midnight agrees with Tháng). The numbers are `month_pace([store], month start, as of)` with the store's as-of day, the call Tháng makes for one store (`useMonthPace` in `src/settings/manual/use-month-pace.ts`, through the cached analytics path), so the tab and Tháng agree and a save's `invalidateAnalytics` reads it again. Before a day of the month has closed it says "chưa có ngày nào khép lại"; a forecast without data says "chưa đủ dữ liệu để dự báo". The link "Xem tiến độ trong Báo cáo tháng" opens `#/bao-cao/thang?month=YYYY-MM&store=<id>` (`monthReportPath`).
- **Checks before a save.** A target is 1 to 999,999,999,999 ₫ in whole đồng (`targetAmount` in `src/settings/validation.ts`: the build spec's 1 to 1,000,000,000,000, capped at what `numeric(14,2)` holds). "0" reads "Nhập giá trị từ 1 ₫ trở lên.", a fraction "Nhập số tiền chẵn đồng, không có phần lẻ.", and a saved target cannot be emptied ("Ô này không được để trống."; the hint says so), since the sources have no delete for targets. These are the limits of the database check `targets_amount_whole_dong` (a whole amount of at least 1 ₫; the column caps the rest); a refusal by it reads "Không lưu được: mục tiêu phải là số đồng chẵn, từ 1 ₫ trở lên.", and the demo store refuses the same values under the same name. Retyping the saved amount is no change. Each amount field is named after its month for screen readers ("Mục tiêu doanh thu thuần cho tháng 11/2026").
- **Saving** sends the changed months of the store in one `saveTargets` call (one upsert on `store_id, period_kind, period_start`) through `useSettingsMutation` without `touchesMappings`: targets are read at query time, so no catch-up starts. The saved rows replace the cached `targets` at once, and the tenant's cached analytics are dropped, so Tháng's target progress card shows the target on its next view, an in-app navigation back included.

## Payment fee rates

### What a fee rate row is

A row of `payment_fee_rates` holds the fee of one payment method from one date on, for one scope: `store_id` null for every store, or one store; `payment_method_external_id`; `fee_pct` (`1.100` is 1.1 %) and `fixed_fee_amount` per payment; `effective_from`. The key is `tenant_id, store_id, payment_method_external_id, effective_from` with nulls not distinct. As with costs (D15), a store's own rate wins over the rate for all stores from its own date, and a rate applies until the next row of its scope. The refresh writes each day's estimate into `agg_payment_daily.fee_estimate_amount`, so a rate reaches Thanh toán once the affected days are refreshed: the write trigger widens the tenant's pending range to the whole history (D5, [settings.md](settings.md)).

### The Phí thanh toán tab

The component is `FeesTab` in `src/settings/fees/fees-tab.tsx` (helpers in `fees.ts`, one method in `fee-row.tsx`).

- **Áp dụng cho.** "Tất cả cửa hàng" or one store, with the default and the lock of Giá vốn.
- **The methods** come from `paymentMethods`: for all stores every POS account's methods, each method key once; for a store its own POS account's. They are grouped by their kind in effect (Tiền mặt, Ví điện tử, Chuyển khoản, Thẻ, Voucher, Khác) and ordered by name; a method that only has a rate is listed under Khác by its key. Each shows today's rate in the scope with its date ("Phí hôm nay: 1,1%, từ 01/01/2023", or "… cộng 1.000 ₫ mỗi lần thanh toán"), "theo Tất cả cửa hàng" when a store inherits it, and the audit line.
- **A new rate.** "Tỷ lệ phí mới" (`PercentField`, the decimal keyboard), "Phí cố định mỗi lần" (`MoneyField`; empty means 0) and "Áp dụng từ ngày", always shown, with the dates of D15 and the hints of Giá vốn in the words of fees (`rateDateHintOf`): a method's first rate in a scope, with no rate for all stores behind it, defaults to **01/01/2023** ("Áp dụng cho toàn bộ lịch sử bán."); a later rate, or a store's first own rate over a rate for all stores, defaults to the store-local **today** ("Từ ngày này trở đi; các ngày trước giữ mức phí cũ." or "… giữ mức phí chung."); dating a store's rate back says it replaces the shared rate on those past days; a later row names the last day covered ("… đến hết 03/11/2026 …"); a date that has a row says "Thay mức phí đang có từ đúng ngày này."
- **Checks before a save.** The rate from 0 to 20 % with up to three decimals (`percentage()` with `PERCENT_LIMIT`: "Nhập giá trị từ 0% đến 20%.", "Chỉ nhập tối đa 3 chữ số sau dấu phẩy."), the fixed fee from 0 to 100,000 ₫ in whole đồng (`feeFixedAmount`), the date from 01/01/2023 to the end of next year; a fixed fee or a changed date without a rate asks for the rate. These are the limits of the database check `payment_fee_rates_within_limits`; a refusal by it reads "Không lưu được: tỷ lệ phí phải từ 0% đến 20% và phí cố định là số đồng chẵn từ 0 đến 100.000 ₫.", and the demo store refuses the same values under the same name. Lưu stays unavailable until every unsaved method passes. Each field is named after its method for screen readers ("Tỷ lệ phí mới cho Ví điện tử QR").
- **Saving** sends every typed rate of the scope in one `saveFeeRates` call through `useSettingsMutation` with `touchesMappings`: the cached `feeRates` take the saved rows at once, the analytics are dropped, and the catch-up starts for members who may refresh. The tab says "Ước tính phí của các ngày đã qua sẽ được tính lại theo mức phí này." (a status line) and the catch-up banner, "Số liệu đang cập nhật theo thay đổi cài đặt …", shows the progress; once the runner has finished, Thanh toán's fee card shows the estimate on its next view. After a lost connection "Thử lại" sends the same rows again; a failed save starts nothing.
- **History.** "Lịch sử phí (n)" lists the rows of the scope, newest first, the one in force marked "đang áp dụng", each with its audit line. Rates are not deleted from the tab; a new row from a date replaces them from then on.

### Who may change targets and fees

As for costs (`useSettingsAccess("manualData", storeId)`): a store's targets and rates need an owner or manager with the store in scope, the rates for all stores an owner or manager who sees every store. A store-limited manager reads the rates for all stores with "Mức phí cho tất cả cửa hàng chỉ chủ hoặc quản lý …"; staff and viewers read everything with a note and no field or save bar. Row-level security decides regardless (pgTAP 05, 07 and 10).

### In the demo

The demo starts with no fee rate and with monthly targets for `MOCK-S1` only. A fee rate saved on the tab goes into the session's `DemoSettingsStore`, which re-ingests at once, so Thanh toán shows the estimate at the next view and the catch-up banner never shows. A saved target goes into the same store, whose rows the demo engine's `store_targets` and `month_pace` read (the sample targets of `MOCK-S1` are its first rows), so Tháng shows the target's progress at the next view.

## Legal documents (Settings → Pháp lý)

The business's legal texts, kept as numbered versions in `legal_documents` (migration `settings_writes_and_legal`, hardened by `settings_writes_hardening`; ADR-021). A version's text never changes once it is published, so `consent_records.policy_version` (phases 14 to 19) always points at the words a person saw and the dates they were in force. The platform writes no legal wording: the owner writes or commissions the texts and publishes them when they are ready (#12).

### Kinds and languages

| Kind (`legal_document_kind`) | On the page | Read later by |
|---|---|---|
| `privacy_notice` | Thông báo bảo mật | the Mini Apps, before any staff or customer data is processed (FR-CMP-17; phases 14a and 18a) |
| `data_protection_rules` | Quy định bảo vệ thông tin | the Mini Apps, next to the privacy notice (FR-CMP-17) |
| `mini_app_terms` | Điều khoản Mini App | the Mini Apps' terms popup (ADR-022) |
| `staff_notice` | Thông báo cho nhân viên | the staff Mini App (phase 14a) |
| `loyalty_consent_text` | Nội dung đồng ý tích điểm | the consent screen for the `loyalty` purpose (FR-CMP-01) |
| `marketing_consent_text` | Nội dung đồng ý nhận tin quảng cáo | the consent screen for the `marketing` purpose (FR-CMP-01) |

Each kind has one list per language, `vi` and `en`. At most one version of a kind and language is published at a time (`legal_documents_one_published_key`).

### Versions

- **The label** (`version`) is what a consent record stores. It starts with a lower-case letter or a digit and holds only lower-case letters, digits, dots and hyphens, at most 40 characters (`^[a-z0-9][a-z0-9.-]{0,39}$`), and is unique per tenant, kind and language.
- **The suggestion.** The editor proposes `<kind>-YYYY-MM` with hyphens and the month of the tenant's current day, such as `privacy-notice-2026-11`, and adds `.2`, `.3`, … when that label is taken in the list. The owner may type another label.
- **The text** is a title of 1 to 200 characters and a Markdown body of 1 to 100,000 characters. The page's preview reads headings (`#` to `######` and a space; a closing run of `#` is dropped only when a space precedes it, so `# C#` stays "C#"), paragraphs, `-`, `*` or `+` bullets, numbered lists (which run on across blank lines and keep their first number, so clause 3 after a paragraph stays 3), `**bold**`, `*italic*` or `_italic_`, `` `code` `` and links; a link opens only when it starts with `https://`, `http://` or `mailto:` (any other, such as `javascript:`, `data:` or `//host`, shows as plain text), and the text is never read as HTML. Any 100,000 characters read in linear time. The published staff notice is also drawn where staff read it: the counter's sign-in screen draws the same headings, lists, bold, italic and code with a reader of its own ([the counter deep dive](deep-dives/counter-app.md#1-sign-in-zalos-web-login)), keeps a line break inside a paragraph where the preview joins the lines with a space, and opens only `https://` links (the words of any other link are shown without it).
- **The skeleton.** "Tạo bản nháp từ khung" fills an empty body with six headings in the document's language and no legal wording: purpose, data collected, retention, people's rights and how to use them, contact, and processors and hosting abroad (from [the personal-data deep dive](deep-dives/vietnam-legal-requirements.md#1-personal-data-pdpl-2025-decree-3562025-decree-3302026)). It is the demo engine's `legalDraftSkeleton`, held equal by `web:settings/legal/legal-rules`.

### Publication and retirement

```mermaid
stateDiagram-v2
    [*] --> draft: insert (status draft only)
    draft --> draft: edit title, body, version
    draft --> [*]: delete
    draft --> published: publish_legal_document()
    published --> retired: retire_legal_document(), or the next version's publication
```

- **Drafts.** An owner with an unlimited scope inserts drafts and edits their title, body and label; a draft can be deleted. A row inserted with `status = 'published'` or a `published_at` is refused (`42501`), and so is a change to `status` or a date by hand (column grants).
- **Publishing.** `publish_legal_document(id)` checks the caller, retires the version in force of the same kind and language and publishes the draft, in one call and under one lock, with `published_at` and `retired_at` set to the database's `now()`. The browser never sends a date.
- **Retiring.** `retire_legal_document(id)` withdraws the version in force without a replacement; the kind and language then have no version in force until the next publication.
- **A change made elsewhere.** Publishing a version that is no longer a draft, or retiring one that is no longer in force, is refused with `22023`, as happens after another tab's change or a retry whose first answer was lost. The page then says the text was published or withdrawn elsewhere and reads the list again.
- **Frozen.** A published or retired version's title, body, label, kind and language never change (`55000`), it never moves back, and it is never deleted from the browser. The page shows no edit control on it, and a refused write says `settings.legal.frozen`.
- **Who.** Writing, publishing and retiring need an owner with an unlimited scope, because the texts also govern managers and staff (`R-FX09` in [requirements.md](requirements.md) records the difference from FR-SET-10's acceptance line). Every data member reads the texts; the page shows the others `settings.legal.readOnly`.

### In the demo

The demo store (`DemoSettingsStore`) keeps the same kinds, languages, label, length and lifecycle rules and starts with one draft Vietnamese privacy notice built from the skeleton. Its dates are the browser's clock at the moment of the write, and a reload starts again from that draft.

### Later

The consent ledger (`consent_records`) and data-subject requests are listed on their own page in phase 17a; the Pháp lý page names that slot. Showing the texts inside the Mini Apps belongs to phases 14a and 18a.

## Tests

| Test | What it proves |
|---|---|
| `web:settings/manual/costs` | the list order (sellers by revenue, the rest of the catalogue, cost-only items; no modifiers; one POS account per store), the search, the precedence of a store's own row, the default dates (a store's first own cost dated today when a cost for all stores exists), the date hints (keeping or replacing the cost for all stores, the last day before a later row), the cost reading (whole đồng, negatives, fractions, the limit), a changed date without a cost counted as unsaved, the rows sent, the cached rows after a save or a delete |
| `web:settings/manual/cost-import` | the template (today's own cost and its ISO date, a store's code, inherited costs left blank, the BOM and a strict UTF-8 decode in both dialects, the ASCII file name); reading comma and semicolon files with and without a BOM, headers in any order, missing columns and an open quote; every accepted and refused way of writing a VND amount; the date order proved, ambiguous with the choice, conflicting with the rarer order refused and a tie asking; every outcome; blank store codes and blank dates in a tenant and a store scope, the inherited case worded apart, the rows without a code counted; items by code only, and only those the tab lists for the row's scope (no modifier, nothing out of the catalogue or of another account unless sold or costed there); unchanged rows; a refused later row never discarding a good earlier one; row numbers past blank lines and quoted line breaks; only rows that could be saved voting on the date order; more than 15 digits refused as over the limit; a template re-imported unchanged and with one edit in both dialects; the 2,000-row limit; the demo source refusing the whole batch under `item_costs_amount_whole_dong` and the preview never sending such an amount |
| `web:settings/manual/costs-tab` | a first cost dated 01/01/2023 and a later one today, the earlier days kept; a store showing the cost for all stores until its own, dated today by default and replacing the shared cost on past days only when dated back; unsaved rows kept on the list through a search and locking the scope; the refusals and nothing sent; the history and a delete; delete refusals in their own words and the retry; a store-limited manager writing their store and reading the costs for all stores, with no 90-day read for all stores before the membership is known; staff read-only; a lost connection and "Thử lại"; the 90-day order, its loading and failure; the CSV import (#162): the template in the device's dialect with the store code from the store profiles, re-imported unchanged as nothing to save with the scope locked; the preview's rows and outcomes and one save call; a refused save (`item_costs_amount_whole_dong`) keeping the preview, writing nothing, saying so once and offering no retry; a lost connection keeping the preview and saving on the next try; the file field cleared after reading, the focus on the preview's title and back on "Nhập từ CSV"; more than 2,000 rows refused before sending; the date-order choice; an unreadable file; staff downloading only; a store outside a store-limited manager's scope |
| `web:settings/manual/use-item-sales`, `web:pages/settings/du-lieu-nhap-tay-page`, `web:settings/access` | the 90-day window and order, the hook's loading, ready, failed and retried reads, no read without a store, a failed analytics source; the three tabs and their components; the `manualData` access rules |
| `e2e:demo/settings-gia-von` | the A3 flow on store 1: Thực đơn open for store 1 first, five costs for that store dated 01/01/2023 (asserted before saving), back through the app's links, the margin card lists exactly those five with their unit costs while the matrix stays "tạm tính"; a later cost dated today leaving the margin on the earlier cost; the refusals; a store's own cost dated back over a cost for all stores showing on Thực đơn for that store while the other store keeps the shared cost; the search, axe at 360 and 1280 px in light and dark, English without raw keys; the cost CSV (#162): the template downloaded with the BOM and the saved costs, re-imported unchanged without anything to save, and with one edited cost saving exactly that row; the device's semicolon dialect, a semicolon file without a BOM showing a fractional cost, unknown store and item codes and a cost above the price, the date-order choice re-reading a date, axe on the preview at 360 and 1280 px in light and dark, English without raw keys |
| `web:settings/manual/targets-tab`, `web:settings/manual/use-month-pace` | the month window (three back, two ahead, the current month marked), the default store of a store-limited manager, a saved target upserted on store, kind and start with its audit line, retyping the saved amount as no change, zero, a fraction, the limit and an emptied target refused with nothing sent, the pace block (net so far and both forecasts against the target, no closed day, no forecast, loading, failure and retry), the link's URL, staff read-only, a lost connection and "Thử lại", each field named after its month, a `targets_amount_whole_dong` refusal in its own words and the demo store refusing 0 and a fraction under that name; the hook's `month_pace` call for one store up to the as-of day |
| `web:settings/fees/fees-tab` | the methods grouped by kind, once each, a store listing its own POS account's; a first rate dated 01/01/2023 and a later one today with the earlier days kept; the date hints; 21 %, four decimals, a fixed fee above 100.000 ₫ or with a fraction, and a fixed fee without a rate refused with nothing sent; the catch-up started after every save and not after a failed one; a store inheriting the rate for all stores; a store-limited manager and staff read-only; the fixed-fee limits; each field named after its method; a `payment_fee_rates_within_limits` refusal in its own words, and the demo store refusing 21 %, 100.001 ₫ and a fraction under that name |
| `e2e:demo/settings-muc-tieu` | the A4 flow for `MOCK-S2`: Tháng open first, its link to the tab, the six months, a target saved with this month's pace on the tab, the link back to Tháng showing the progress, the amount needed per remaining day and both forecasts against the target; the refusals and the locked store; axe at 360 and 1280 px in light and dark, English without raw keys |
| `demo-analytics:unit/source`, `demo-analytics:parity/overrides` | the demo engine's `store_targets` and `month_pace` read the settings store's targets: the sample targets by default, a saved target once saved; parity seeds the SQL `targets` from the same rows and the settings variant saves a target for `MOCK-S2` that `store_targets` and `month_pace` must read alike (its `month_pace` total equal to the saved amount); `demo-analytics:unit/settings` holds the demo store to `payment_fee_rates_within_limits` and `targets_amount_whole_dong` |
| `e2e:demo/settings-phi` | Thanh toán open first, a rate for the e-wallet dated 01/01/2023, the fee estimate after an in-app navigation; 21 % and the other refusals; a later rate dated today with its history and hints, a store's own rate dated back; axe, English |
| `web:settings/legal/legal-rules`, `web:settings/legal/markdown`, `web:settings/legal/markdown-preview`, `web:settings/legal/legal-editor`, `web:pages/settings/phap-ly-page`, `e2e:demo/settings-phap-ly` | the legal documents: see [settings.md](settings.md#tests) |
| `e2e:live/settings-manual` | on the fixture tenant: the A3 flow through the real tables for store 1 (the five costs alone on the margin card, the drinks "tạm tính" while one drink lacks a cost, a later cost dated today leaving the margin on the earlier cost); a store-limited manager saving their store's cost and reading the cost for all stores without a control; a small CSV import through the real tables (#162): two valid rows saved in one upsert, one of them for store 2 through a lower-case code with a blank first date, the unknown item and the fractional cost writing nothing; the legal lifecycle through the functions and the Pháp lý page; A4 through the real tables (Tháng open for store 1, a monthly target saved on the tab, its link back showing the progress, the amount needed per remaining day and both forecasts against the target); a 21 % fee refused and a 2 % rate for all stores starting the catch-up, whose banner clears before Thanh toán shows the estimate |
