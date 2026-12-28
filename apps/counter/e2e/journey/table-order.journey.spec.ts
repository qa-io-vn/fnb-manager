import {
	clearQueue,
	contrastOf,
	expect,
	nav,
	openShiftFor,
	signIn,
	test,
} from "../support/fixtures";
import {
	ICED_TEA,
	ICED_TEA_PRICE,
	SNAIL,
	SNAIL_PRICE,
	WAY_GROUP,
} from "./seed";
import {
	addChosen,
	addPlain,
	card,
	chimes,
	guestPhone,
	journeyShop,
	scan,
	send,
	tile,
	toConfirm,
	toMenu,
} from "./steps";

// counter:e2e/journey/table-order: ordering at the table, both sides in one test. A guest's phone opens the table's
// card on the ordering site and sends a round; the counter's tablet, signed in as staff, is told about it and works
// it; each side then sees what the other did. The cases are the plan's (T1 to T5 and T7): a round arriving with its
// table, dishes, cooking way and note, and followed through to "Hoàn tất" (J1); two rounds of one table paid in one
// bill (J2); a call for the bill and "Tới ngay" (J3); a guest cancelling before the kitchen starts (J4); and ordering
// closing when no counter is open, where the store asks for staff presence (J5). T6 (a wrong or old card) and T8 (the
// table's cap of open rounds) need one side only: apps/order-web/e2e/table/gate.spec.ts holds them. J1 saves both
// sides' screens for the review in test-results/journey/. J6 is the regression of a defect J1's screens showed: a
// message that could not be read in the brand's evening on a phone set to light.

const SHOTS = "test-results/journey";

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await db`delete from public.table_calls where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.table_settlements where tenant_id = ${seeded.tenantId}`;
	await db`update public.store_ordering_settings set staff_presence_required = false, web_paused_until = null, web_paused_by = null
		where tenant_id = ${seeded.tenantId}`;
});

test("J1 (T1, T2): a guest's round reaches the counter with its table, dishes, cooking way and note, and the guest follows it to the end", async ({
	page,
	browser,
	seeded,
	db,
}, testInfo) => {
	const shots = `${SHOTS}/${testInfo.project.name}`;
	const shop = journeyShop();
	const table = shop.tables.t2;
	const total = 2 * SNAIL_PRICE + ICED_TEA_PRICE;
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	await page.getByTestId("sound-chip").click();
	const rungBefore = await chimes(page);
	const phone = await guestPhone(browser);
	try {
		const guest = await phone.newPage();
		await scan(guest, shop, table);
		await expect(guest.getByTestId("landing-accepting")).toHaveAttribute(
			"data-accepting",
			"yes",
		);
		await guest.getByTestId("landing-menu").click();
		await toMenu(guest);
		// a dish with cooking ways cannot go into the basket without one
		await guest
			.getByTestId("menu-item")
			.filter({ hasText: SNAIL })
			.getByTestId("menu-item-add")
			.click();
		await expect(guest.getByTestId("item")).toBeVisible();
		await expect(guest.getByTestId("item-group")).toContainText(WAY_GROUP);
		await guest.getByTestId("item-add").click();
		await expect(guest.getByTestId("item-missing-required")).toBeVisible();
		await guest.screenshot({ path: `${shots}/0-guest-dish-needs-way.png` });
		await guest.goBack();
		await addChosen(guest, SNAIL, {
			way: "Hấp sả",
			quantity: 2,
			note: "ít cay",
		});
		await guest.screenshot({ path: `${shots}/1-guest-menu.png` });
		await addPlain(guest, ICED_TEA);
		await toConfirm(guest);
		await expect(guest.getByTestId("confirm-table")).toHaveText(
			`Đơn của ${table.label}`,
		);
		await expect(guest.getByTestId("confirm")).toContainText("Hấp sả");
		await expect(guest.getByTestId("confirm-total")).toHaveAttribute(
			"data-total",
			String(total),
		);
		await guest.screenshot({ path: `${shots}/2-guest-confirm.png` });
		const order = await send(guest);
		// nobody at the counter has taken it on yet: the guest reads that it was sent, not that the kitchen has it
		await expect(guest.getByTestId("order-headline")).toHaveText("Đã gửi đơn");
		await expect(guest.getByTestId("round-steps")).toHaveAttribute(
			"data-step",
			"placed",
		);

		// the counter is told: the notice, the chime, the card with everything the kitchen needs
		const notice = page.locator(
			`[data-testid="new-order-notice"][data-order-id="${order}"]`,
		);
		await expect(notice).toBeVisible({ timeout: 6_000 });
		await expect(notice.getByTestId("new-order-notice-detail")).toContainText(
			`${table.label} · 3 món`,
		);
		await expect.poll(() => chimes(page)).toBeGreaterThan(rungBefore);
		const placed = card(page, order);
		await expect(placed).toBeVisible();
		await expect(placed).toContainText(table.label);
		await expect(placed).toContainText(`2× ${SNAIL}`);
		await expect(placed).toContainText("Hấp sả");
		await expect(placed).toContainText("ít cay");
		await expect(placed).toContainText(ICED_TEA);
		await expect(placed).toContainText("Chưa thu tiền");
		await expect(placed.getByTestId("web-tag")).toBeVisible();
		await expect(page.getByTestId("rail-orders")).toContainText("1");
		await page.screenshot({ path: `${shots}/3-counter-new-order.png` });

		// the kitchen starts: the guest sees it and can no longer cancel
		await placed.getByTestId("open-order").click();
		await page.getByTestId("act-start").click();
		await expect(page.getByTestId("order-detail")).toHaveAttribute(
			"data-order-status",
			"preparing",
		);
		await expect(guest.getByTestId("round-steps")).toHaveAttribute(
			"data-step",
			"preparing",
		);
		// only now does the guest read that the kitchen has the order
		await expect(guest.getByTestId("order-headline")).toHaveText(
			"Bếp đã nhận đơn",
		);
		await expect(guest.getByTestId("round-cancel")).toHaveCount(0);
		// and the counter's notice of this order is gone with the tap, before its time is up
		await expect(notice).toHaveCount(0);
		await page.screenshot({ path: `${shots}/4-counter-order-open.png` });
		await guest.screenshot({ path: `${shots}/5-guest-being-made.png` });

		// the dishes go out to the table
		await page.getByTestId("act-done").click();
		await expect(page.getByTestId("order-detail")).toHaveAttribute(
			"data-order-status",
			"serving",
		);
		await expect(guest.getByTestId("round-steps")).toHaveAttribute(
			"data-step",
			"serving",
		);

		// the table pays at the counter, the round is done on both sides
		await page.getByTestId("open-pay").click();
		await page.getByTestId("pay-given").fill("300000");
		await expect(page.getByTestId("pay-change")).toContainText("55.000đ");
		await page.getByTestId("pay-submit").click();
		await expect(page.getByTestId("payment-status")).toContainText(
			"Đã thu tiền",
		);
		await page.getByTestId("act-complete").click();
		await expect(page.getByTestId("order-detail")).toHaveAttribute(
			"data-order-status",
			"completed",
		);
		await expect(guest.getByTestId("round-steps")).toHaveAttribute(
			"data-step",
			"completed",
		);
		const [row] = await db<
			{ status: string; payment_status: string; channel: string }[]
		>`select status::text, payment_status::text, channel from public.orders where id = ${order}`;
		expect(row).toEqual({
			status: "completed",
			payment_status: "paid",
			channel: "web",
		});
		const lines = await db<
			{
				item_name: string;
				quantity: number;
				note: string | null;
				way: string;
			}[]
		>`select item_name, quantity, note, coalesce(options -> 0 ->> 'name', '') as way
			from public.order_lines where order_id = ${order} order by line_no`;
		expect(lines).toEqual([
			{ item_name: SNAIL, quantity: 2, note: "ít cay", way: "Hấp sả" },
			{ item_name: ICED_TEA, quantity: 1, note: null, way: "" },
		]);
	} finally {
		await phone.close();
	}
});

test("J2 (T3): two rounds of one table are paid in one bill at the counter, and the guest's tab shows them paid", async ({
	page,
	browser,
	seeded,
	db,
}) => {
	const shop = journeyShop();
	const table = shop.tables.t1;
	const total = SNAIL_PRICE + ICED_TEA_PRICE;
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	const phone = await guestPhone(browser);
	try {
		const guest = await phone.newPage();
		await scan(guest, shop, table);
		await addChosen(guest, SNAIL, { way: "Xào bơ tỏi" });
		await toConfirm(guest);
		const first = await send(guest);
		await addPlain(guest, ICED_TEA);
		await toConfirm(guest);
		const second = await send(guest);

		// the first round is made and brought out before the table asks to pay
		await expect(card(page, second)).toBeVisible({ timeout: 6_000 });
		await card(page, first).getByTestId("open-order").click();
		await page.getByTestId("act-start").click();
		await page.getByTestId("act-done").click();
		await expect(page.getByTestId("order-detail")).toHaveAttribute(
			"data-order-status",
			"serving",
		);

		await nav(page, "tables").click();
		const seat = tile(page, table.label);
		await expect(seat.getByTestId("web-tag")).toBeVisible();
		await expect(seat.getByTestId("table-unpaid")).toContainText("125.000");
		await seat.getByTestId("open-table-bill").click();
		const bill = page.getByTestId("table-bill-dialog");
		await expect(bill.getByTestId("bill-round")).toHaveCount(2);
		await expect(bill).toContainText(SNAIL);
		await expect(bill).toContainText(ICED_TEA);
		await expect(bill.getByTestId("bill-settle")).toContainText("125.000");
		await bill.getByTestId(`bill-quick-1-${total}`).click();
		await bill.getByTestId("bill-settle").click();
		await expect(page.getByTestId("toast")).toContainText("Đã thu 125.000");
		await expect(bill).toHaveCount(0);

		// the guest's phone: both rounds paid, nothing left to pay
		await guest.goto("/#/ban");
		await expect(guest.getByTestId("tab-title")).toHaveText(
			`${table.label} đã gọi`,
		);
		await expect(guest.getByTestId("tab-round")).toHaveCount(2);
		await expect(
			guest.locator('[data-testid="tab-round"][data-paid="yes"]'),
		).toHaveCount(2);
		await expect(guest.getByTestId("tab-totals")).toHaveAttribute(
			"data-unpaid",
			"0",
		);
		const orders = await db<
			{ id: string; status: string; payment_status: string }[]
		>`select id::text, status::text, payment_status::text from public.orders where id in (${first}, ${second})`;
		expect(orders.find((order) => order.id === first)).toMatchObject({
			status: "completed",
			payment_status: "paid",
		});
		expect(orders.find((order) => order.id === second)).toMatchObject({
			payment_status: "paid",
		});
	} finally {
		await phone.close();
	}
});

test("J3 (T4): a guest calls for the bill, the counter rings and shows the table, and 'Tới ngay' clears it on the guest's phone", async ({
	page,
	browser,
	seeded,
}) => {
	const shop = journeyShop();
	const table = shop.tables.t3;
	await signIn(page, seeded.people.staff);
	await page.getByTestId("sound-chip").click();
	await nav(page, "tables").click();
	const seat = tile(page, table.label);
	await expect(seat).toHaveAttribute("data-state", "free");
	const rungBefore = await chimes(page);
	const phone = await guestPhone(browser);
	try {
		const guest = await phone.newPage();
		await scan(guest, shop, table);
		await guest.getByTestId("call-open").click();
		await expect(guest.getByTestId("call-sheet")).toBeVisible();
		await guest
			.locator('[data-testid="call-reason"][data-reason="bill"]')
			.click();
		await expect(guest.getByTestId("call-called")).toHaveText(
			"Đã gọi · Tính tiền",
		);
		await guest.getByTestId("call-close").click();

		await expect(seat).toHaveAttribute("data-state", "calling", {
			timeout: 6_000,
		});
		await expect(nav(page, "tables")).toContainText("1");
		await expect.poll(() => chimes(page)).toBeGreaterThan(rungBefore);
		const row = page.locator(
			`[data-testid="call-row"][data-table="${table.label}"]`,
		);
		await expect(row).toContainText(`${table.label} · Tính tiền`);

		await guest.goto("/#/ban");
		await expect(guest.getByTestId("tab-call")).toHaveText(
			"Đã gọi · Tính tiền",
		);
		await seat.getByTestId("ack-call").click();
		await expect(seat).not.toHaveAttribute("data-state", "calling");
		await expect(guest.getByTestId("tab-call")).toHaveCount(0);
	} finally {
		await phone.close();
	}
});

test("J4 (T5): a guest cancels a round before the kitchen starts, and it leaves the counter's queue as cancelled", async ({
	page,
	browser,
	seeded,
	db,
}) => {
	const shop = journeyShop();
	const table = shop.tables.t2;
	await signIn(page, seeded.people.staff);
	const phone = await guestPhone(browser);
	try {
		const guest = await phone.newPage();
		await scan(guest, shop, table);
		await addPlain(guest, ICED_TEA);
		await toConfirm(guest);
		const order = await send(guest);
		await expect(card(page, order)).toBeVisible({ timeout: 6_000 });

		await guest.getByTestId("round-cancel").click();
		await expect(guest.getByTestId("round-cancel-ask")).toBeVisible();
		await guest.getByTestId("round-cancel-confirm").click();
		await expect(guest.getByTestId("order-headline")).toHaveText("Đơn đã huỷ");
		await expect(guest.getByTestId("round-cancel")).toHaveCount(0);

		await expect(card(page, order)).toHaveCount(0, { timeout: 6_000 });
		const closed = page.getByTestId("closed-today");
		await closed.locator("summary").click();
		await expect(closed.getByTestId("closed-order")).toContainText(table.label);
		await expect(closed).toContainText("Đã hủy");
		const [row] = await db<{ status: string; payment_status: string }[]>`
			select status::text, payment_status::text from public.orders where id = ${order}`;
		expect(row?.status).toBe("cancelled");
		expect(row?.payment_status).not.toBe("paid");
	} finally {
		await phone.close();
	}
});

test("J5 (T7): where the store asks for staff presence, guests can order only while a counter is open", async ({
	page,
	browser,
	seeded,
	db,
}) => {
	const shop = journeyShop();
	const table = shop.tables.t3;
	await db`update public.store_ordering_settings set staff_presence_required = true where store_id = ${seeded.storeA}`;
	const lastSeen = async (seconds: number) => {
		await db`update app.ordering_presence set seen_at = now() - make_interval(secs => ${seconds}) where store_id = ${seeded.storeA}`;
	};
	const accepting = async (guest: typeof page) => {
		await guest.goto(`/#/s/${shop.storeCode}`);
		await guest.reload();
		return guest.getByTestId("landing-accepting");
	};
	await signIn(page, seeded.people.staff);
	await expect(page.getByTestId("lane-new")).toBeVisible();
	const phone = await guestPhone(browser);
	try {
		const guest = await phone.newPage();
		await scan(guest, shop, table);
		await expect(guest.getByTestId("landing-accepting")).toHaveAttribute(
			"data-accepting",
			"yes",
		);
		await addPlain(guest, ICED_TEA);
		await toConfirm(guest);

		// the counter closes; its last sign of life is just inside the three minutes: still open
		await page.goto("about:blank");
		await lastSeen(170);
		const other = await phone.newPage();
		await expect(await accepting(other)).toHaveAttribute(
			"data-accepting",
			"yes",
		);
		// three minutes without a counter: closed, with the reason, and a round is refused
		await lastSeen(181);
		await expect(await accepting(other)).toHaveAttribute(
			"data-accepting",
			"no",
		);
		await other.close();
		await guest.getByTestId("confirm-submit").click();
		await expect(guest.getByTestId("confirm-problem")).toHaveAttribute(
			"data-refusal",
			"no_staff_online",
		);
		const [none] = await db<{ n: number }[]>`
			select count(*)::int as n from public.orders where tenant_id = ${seeded.tenantId}`;
		expect(none?.n).toBe(0);

		// the counter opens again: the same basket goes through
		await page.goto("/");
		await expect(page.getByTestId("lane-new")).toBeVisible();
		await expect
			.poll(async () => {
				const [row] = await db<{ fresh: boolean }[]>`
					select coalesce(max(seen_at) > now() - interval '60 seconds', false) as fresh
					from app.ordering_presence where store_id = ${seeded.storeA}`;
				return row?.fresh ?? false;
			})
			.toBe(true);
		// the confirm screen asks again when it is opened: back to the basket and on
		await guest.goto("/#/gio-hang");
		await guest.getByTestId("cart-continue").click();
		await expect(guest.getByTestId("confirm-submit")).toBeEnabled();
		const order = await send(guest);
		await expect(card(page, order)).toBeVisible({ timeout: 6_000 });
		await expect(card(page, order)).toContainText(table.label);
	} finally {
		await phone.close();
		await db`update public.store_ordering_settings set staff_presence_required = false where store_id = ${seeded.storeA}`;
	}
});

// The page's scheme is the brand's (dark from its evening hour, whatever the phone says), so a message's box and its
// words must both follow the page, not the phone: each look on a phone set the other way.
for (const look of [
	{ scheme: "dark", phone: "light", at: "2026-12-26T20:00:00+07:00" },
	{ scheme: "light", phone: "dark", at: "2026-12-26T12:00:00+07:00" },
] as const) {
	test(`J6: 'Chọn cách nấu trước khi thêm' can be read in the ${look.scheme} look on a phone set to ${look.phone}`, async ({
		browser,
	}, testInfo) => {
		const shop = journeyShop();
		const phone = await guestPhone(browser, look.phone);
		try {
			const guest = await phone.newPage();
			await guest.clock.setFixedTime(new Date(look.at));
			await scan(guest, shop, shop.tables.t1);
			await expect(guest.locator("html")).toHaveAttribute(
				"data-scheme",
				look.scheme,
			);
			await toMenu(guest);
			await guest
				.getByTestId("menu-item")
				.filter({ hasText: SNAIL })
				.getByTestId("menu-item-add")
				.click();
			await guest.getByTestId("item-add").click();
			const message = guest.getByTestId("item-missing-required");
			await expect(message).toBeVisible();
			await guest.screenshot({
				path: `${SHOTS}/${testInfo.project.name}/6-message-${look.scheme}-look.png`,
			});
			// WCAG AA for body text
			expect(await contrastOf(message)).toBeGreaterThanOrEqual(4.5);
		} finally {
			await phone.close();
		}
	});
}
