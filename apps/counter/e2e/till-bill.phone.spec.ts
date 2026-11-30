import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { COFFEE_M } from "../test/support/seed";
import { moveOrder, tapTargets } from "./support/delivery";
import {
	clearQueue,
	expect,
	expectNoHorizontalScroll,
	nav,
	refusalOf,
	signIn,
	test,
} from "./support/fixtures";
import {
	allowTillBill,
	billJpeg,
	billRow,
	matchBills,
	paymentsOf,
	placeTillDelivery,
	restoreTillBill,
	saveBillAs,
	seedMember,
	syncedInvoice,
	syntheticPhone,
	tillShot,
	uniqueBillNo,
} from "./support/till-bill";

// counter:e2e/till-bill-phone (ADR-079, the owner's Design 1 of 2026-11-30): the iPOS bill step on a staff member's
// phone in Chromium (Pixel 7) and WebKit (iPhone 14), light and dark, against the real stack. Store A's till is iPOS
// with the step required; the delivery is placed the customer app's way by a member of the phone programme.
// - use case and state transitions, the whole path: new → making ("Chưa nhập iPOS" from Đang pha, none in Mới) →
//   made ("Xong" never blocked) → the bill typed with its photo from the camera and saved → "Bắt đầu giao" → paid at
//   the door in cash (the iPOS bill's money, no shift, never the drawer) → "Đã giao"; the layout of Design 1 (the lines
//   and the bill before the delivery card until it leaves, the delivery card on top once it is on its way); the
//   database holds the number as printed with its photo, a payment settled at the till, the order's one bill capture
//   on the phone programme and no native invoice;
// - boundary values of the tolerance: a total 1.000đ under the order's saves without a reason, 1.001đ under asks for a
//   reason, a short note and the confirmation, each refused under its field first;
// - the blocked path and roles (decision table): staff see "Bắt đầu giao" held with "Nhập hóa đơn iPOS trước khi đi
//   giao." and no "Nhập sau"; a manager lets it go with a reason (a phone number in the reason refused), the order
//   keeps "Chưa nhập iPOS" and leaves;
// - the managers' list on the phone: a bill whose total differs on iPOS is counted on Quản lý, corrected from the
//   suggestions of the synced data and matched at once;
// - accessibility: axe (WCAG 2.2 A/AA) on every screen in light and dark, no horizontal scroll, tap targets of 44 px.
// The screens for the review are taken in phone-chromium when TILL_SHOTS_DIR is set.

let zone = "";

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await restoreTillBill(db, seeded);
	zone = await allowTillBill(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await restoreTillBill(db, seeded);
});

async function expectAccessible(page: Page, scope = "#main") {
	for (const scheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		const results = await new AxeBuilder({ page })
			.include(scope)
			// "Bắt đầu pha" (button.warning) is ink on the warning fill at about 2.8:1: a known finding of the design review,
			// fixed by another stream, so its buttons are left out here
			.exclude('[data-testid="card-start"], [data-testid="act-start"]')
			.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
			.analyze();
		expect(
			results.violations.map(
				(violation) =>
					`${scheme}: ${violation.id} ${violation.nodes[0]?.target}`,
			),
		).toEqual([]);
	}
	await page.emulateMedia({ colorScheme: "light" });
}

async function openFromLane(
	page: Page,
	lane: string,
	id: string,
): Promise<Locator> {
	await page
		.getByTestId("lane-tabs")
		.getByRole("button", { name: new RegExp(`^${lane} · `) })
		.click();
	const card = page.locator(
		`[data-testid="order-card"][data-order-id="${id}"]`,
	);
	await expect(card).toBeVisible();
	return card;
}

/** Whether the first element is drawn above the second on the page. */
async function above(first: Locator, second: Locator): Promise<boolean> {
	const a = await first.boundingBox();
	const b = await second.boundingBox();
	return a !== null && b !== null && a.y < b.y;
}

const billCard = (page: Page) => page.getByTestId("till-bill-card");

test("a member's delivery goes from new to delivered: made, rung up on iPOS, the bill typed with its photo, out, paid at the door, delivered", async ({
	page,
	seeded,
	db,
}, info) => {
	// a member of the phone programme earns once per bill key and phone: a number and a phone of this run only
	const BILL = uniqueBillNo();
	const member = await seedMember(db, seeded, syntheticPhone());
	const placed = await placeTillDelivery(db, seeded, zone, member);

	await signIn(page, seeded.people.staff);
	// Mới: no chip yet, nothing is made
	let card = await openFromLane(page, "Mới", placed.id);
	await expect(card.getByTestId("till-chip")).toHaveCount(0);
	await card.getByTestId("card-start").click();
	// Đang pha: the chip until a number is saved
	card = await openFromLane(page, "Đang pha", placed.id);
	await expect(card.getByTestId("till-chip")).toHaveText("Chưa nhập iPOS");
	await expectNoHorizontalScroll(page);
	await tillShot(page, info, "08-board");
	await tillShot(page, info, "08-board", { scheme: "dark" });
	await expectAccessible(page);

	await card.getByTestId("open-order").click();
	const bill = billCard(page);
	await expect(bill).toHaveAttribute("data-state", "form");
	await expect(page.getByTestId("till-chip")).toHaveText("Chưa nhập iPOS");
	// Design 1: before it leaves, the lines and the bill come first, the delivery card last
	expect(await above(bill, page.getByTestId("delivery-card"))).toBe(true);
	await expect(page.getByTestId("till-how-to")).toHaveText(
		"Bấm đơn này trên iPOS, chọn nguồn đơn “Mini App”, đóng bill ngay bằng “Thu khi giao”, in bill rồi nhập số in trên bill.",
	);
	await expect(page.getByTestId("till-total")).toHaveValue("29.000");
	await expect(page.getByTestId("till-member-line")).toHaveText(
		"Khách là thành viên: quán tích dấu cho khách sau khi giao xong và hóa đơn khớp.",
	);
	await expectNoHorizontalScroll(page);
	expect(await tapTargets(page, '[data-testid="till-bill-card"]')).toEqual([]);
	await expectAccessible(page);
	await tillShot(page, info, "01-bill-card", { at: "till-bill-card" });
	await tillShot(page, info, "01-bill-card", {
		at: "till-bill-card",
		scheme: "dark",
	});

	// "Xong" is never blocked by the bill
	await page.getByTestId("act-done").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"ready",
	);
	// ready without a bill: "Bắt đầu giao" held, staff get no "Nhập sau"
	await expect(page.getByTestId("act-out_for_delivery")).toBeDisabled();
	await expect(page.getByTestId("pick-shipper")).toBeDisabled();
	await expect(page.getByTestId("till-gate")).toHaveText(
		"Nhập hóa đơn iPOS trước khi đi giao.",
	);
	await expect(page.getByTestId("till-later-open")).toHaveCount(0);
	await tillShot(page, info, "07-start-blocked", {
		at: "till-total",
		offset: 40,
	});
	await tillShot(page, info, "07-start-blocked", {
		at: "till-total",
		offset: 40,
		scheme: "dark",
	});
	await expectAccessible(page);

	// the number as printed, the photo from the camera
	await page.getByTestId("till-bill-no").fill(BILL);
	await page.getByTestId("till-photo-input").setInputFiles({
		name: "bill.jpg",
		mimeType: "image/jpeg",
		buffer: await billJpeg(page),
	});
	await expect(page.getByTestId("till-photo")).toHaveAttribute(
		"data-state",
		"ready",
	);
	await expect(page.getByTestId("till-photo-thumb")).toBeVisible();
	await expect(page.getByTestId("till-photo")).toContainText(
		"Chỉ quản lý xem lại. Tự xóa sau 30 ngày.",
	);
	await expectAccessible(page);
	await tillShot(page, info, "03-typed-photo", { at: "till-bill-card" });
	await tillShot(page, info, "03-typed-photo", {
		at: "till-bill-card",
		scheme: "dark",
	});
	await page.getByTestId("till-save").click();
	await expect(bill).toHaveAttribute("data-state", "saved");
	await expect(page.getByTestId("till-saved-title")).toHaveText(
		`Đã lưu HĐ iPOS #${BILL} · 29.000đ`,
	);
	await expect(page.getByTestId("till-saved-by")).toContainText(
		`${seeded.people.staff.name} nhập lúc`,
	);
	await expect(page.getByTestId("till-saved-by")).toContainText("có ảnh bill");
	await expect(page.getByTestId("till-edit-window")).toContainText(
		"Sau đó chỉ quản lý sửa.",
	);
	await expect(page.getByTestId("till-stamps")).toHaveAttribute(
		"data-state",
		"waiting",
	);
	// the photo is never shown back to staff once saved
	await expect(page.getByTestId("till-photo-thumb")).toHaveCount(0);
	expect(await billRow(db, placed.id)).toMatchObject({
		bill_no: BILL,
		bill_total: COFFEE_M,
		photo: true,
		difference_reason: null,
	});
	await expect(page.getByTestId("act-out_for_delivery")).toBeEnabled();
	await expect(page.getByTestId("till-gate")).toHaveCount(0);
	await expectAccessible(page);
	await tillShot(page, info, "05-saved", { at: "till-bill-card", offset: 200 });
	await tillShot(page, info, "05-saved", {
		at: "till-bill-card",
		offset: 200,
		scheme: "dark",
	});

	await page.getByTestId("act-out_for_delivery").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"out_for_delivery",
	);
	// on its way: the delivery card is back on top, for the door
	expect(await above(page.getByTestId("delivery-card"), bill)).toBe(true);

	// at the door: cash for the iPOS bill, no shift needed, never the drawer
	await page.getByTestId("open-pay").click();
	const dialog = page.getByTestId("till-payment-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole("tab")).toHaveText([
		"Tiền mặt",
		"Chuyển khoản",
	]);
	await expect(page.getByTestId("till-pay-belongs")).toContainText(
		`Tiền này thuộc bill iPOS #${BILL}`,
	);
	// the bill was closed on iPOS at once with "Thu khi giao": the dialog says where the cash goes, never to pay again
	await expect(page.getByTestId("till-pay-at-shop")).toHaveText(
		"• Về quán: đưa tiền mặt cho thu ngân bỏ vào két iPOS.",
	);
	await expect(page.getByTestId("till-pay-closed")).toHaveText(
		`• Bill #${BILL} đã đóng trên iPOS bằng “Thu khi giao”: không thanh toán lại trên iPOS.`,
	);
	await expect(page.getByTestId("till-pay-submit")).toBeDisabled();
	await page.getByTestId("till-pay-given").fill("50000");
	await expect(page.getByTestId("till-pay-change")).toContainText("21.000đ");
	await expectAccessible(page, '[data-testid="till-payment-dialog"]');
	await tillShot(page, info, "10-door-payment");
	await tillShot(page, info, "10-door-payment", { scheme: "dark" });
	await page.getByTestId("till-pay-submit").click();
	await expect(page.getByTestId("till-door-paid")).toHaveText(
		"Đã thu tiền mặt 29.000đ · tiền vào két iPOS",
	);
	expect(await paymentsOf(db, placed.id)).toEqual([
		{ method: "cash", settled_in: "till" },
	]);
	await expect(page.getByTestId("act-delivered")).toBeEnabled();
	await tillShot(page, info, "11-door-paid", { at: "till-bill-card" });
	await tillShot(page, info, "11-door-paid", {
		at: "till-bill-card",
		scheme: "dark",
	});
	await page.getByTestId("act-delivered").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"completed",
	);
	// one capture on the phone programme for the order's membership; no native invoice of the sale
	const [capture] = await db<{ source: string }[]>`
		select source from public.bill_captures where order_id = ${placed.id}`;
	expect(capture?.source).toBe("online_order");
	const [native] = await db<{ count: number }[]>`
		select count(*)::int as count from public.invoices where external_id = ${`native-${placed.id}`}`;
	expect(native?.count).toBe(0);
	// the log tells the bill's steps with who and the number
	await expect(page.getByTestId("order-log")).toContainText(
		`nhập hóa đơn iPOS · #${BILL} · 29.000đ`,
	);
	await expectAccessible(page);
});

test("a bill total 1.000đ off saves as it is; 1.001đ off needs a reason, a short note and the confirmation", async ({
	page,
	seeded,
	db,
}, info) => {
	const placed = await placeTillDelivery(db, seeded, zone);
	await moveOrder(db, seeded, placed.id, ["start"]);
	await signIn(page, seeded.people.staff);
	await page.goto(`/#/don/${placed.id}`);
	await page.getByTestId("till-bill-no").fill("002001");

	// boundary: 28.000đ against 29.000đ is within the tolerance
	await page.getByTestId("till-total").fill("28.000");
	await expect(page.getByTestId("till-differs")).toHaveCount(0);
	await expect(page.getByTestId("till-save")).toHaveText("Lưu hóa đơn");

	// 27.999đ is 1.001đ under: a reason, a note and the confirmation
	await page.getByTestId("till-total").fill("27.999");
	const differs = page.getByTestId("till-differs");
	await expect(differs).toContainText(
		"Bill 27.999đ, đơn 29.000đ: chênh −1.001đ.",
	);
	await expect(differs).toContainText("Khách vẫn trả 29.000đ.");
	await expect(page.getByTestId("till-save")).toHaveText(
		"Lưu với tổng 27.999đ",
	);
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-error-reason")).toHaveText(
		"Chọn lý do tổng khác.",
	);
	await page.getByTestId("till-reason-ipos_price_stale").check();
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-error-note")).toHaveText(
		"Ghi ngắn vì sao tổng khác.",
	);
	await expect(page.getByTestId("till-note")).toBeFocused();
	// error guessing: a phone number in the note
	await page.getByTestId("till-note").fill("Khách dặn gọi 0912 345 678");
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-error-note")).toHaveText(
		"Không ghi số điện thoại vào ghi chú.",
	);
	await page.getByTestId("till-note").fill("Giá trên iPOS còn giá cũ");
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-error-confirm")).toBeVisible();
	await expectAccessible(page);
	await page.getByTestId("till-confirm").check();
	await tillShot(page, info, "04-total-differs", {
		at: "till-total",
		offset: 36,
	});
	await tillShot(page, info, "04-total-differs", {
		at: "till-total",
		offset: 36,
		scheme: "dark",
	});
	await page.getByTestId("till-save").click();
	await expect(billCard(page)).toHaveAttribute("data-state", "saved");
	await expect(page.getByTestId("till-saved-differs")).toHaveText(
		"Tổng bill 27.999đ, đơn 29.000đ · Giá trên iPOS chưa đổi theo app: “Giá trên iPOS còn giá cũ”",
	);
	expect(await billRow(db, placed.id)).toMatchObject({
		bill_no: "002001",
		bill_total: 27_999,
		difference_reason: "ipos_price_stale",
	});

	// "Sửa" within the day: the total corrected to the order's, the reason no longer kept
	await page.getByTestId("till-edit").click();
	await page.getByTestId("till-total").fill("29.000");
	await expect(page.getByTestId("till-differs")).toHaveCount(0);
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-saved-by")).toContainText("sửa lúc");
	expect(await billRow(db, placed.id)).toMatchObject({
		bill_total: COFFEE_M,
		difference_reason: null,
	});
});

test("a ready delivery without its bill is held for staff; a manager lets it go with a reason and it keeps its chip", async ({
	page,
	seeded,
	db,
}) => {
	const placed = await placeTillDelivery(db, seeded, zone);
	await moveOrder(db, seeded, placed.id, ["start", "done"]);

	await signIn(page, seeded.people.staff);
	let card = await openFromLane(page, "Xong", placed.id);
	await expect(card.getByTestId("card-out_for_delivery")).toBeDisabled();
	await expect(card.getByTestId("till-gate")).toHaveText(
		"Nhập hóa đơn iPOS trước khi đi giao.",
	);
	await expect(card.getByTestId("till-chip")).toHaveText("Chưa nhập iPOS");

	// the manager on their phone
	await signIn(page, seeded.people.manager);
	card = await openFromLane(page, "Xong", placed.id);
	await card.getByTestId("open-order").click();
	await page.getByTestId("till-later-open").click();
	const dialog = page.getByTestId("till-later-dialog");
	await expect(dialog).toBeVisible();
	await page.getByTestId("till-later-reason").fill("Gọi 0912 345 678");
	await page.getByTestId("till-later-submit").click();
	await expect(page.getByTestId("till-later-error")).toHaveText(
		"Không ghi số điện thoại vào lý do.",
	);
	await expectAccessible(page, '[data-testid="till-later-dialog"]');
	await page.getByTestId("till-later-reason").fill("iPOS đang lỗi mạng");
	await page.getByTestId("till-later-submit").click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId("act-out_for_delivery")).toBeEnabled();
	await expect(page.getByTestId("till-chip")).toHaveText("Chưa nhập iPOS");
	await expect(page.getByTestId("till-later-line")).toContainText(
		"(Nhập sau): “iPOS đang lỗi mạng”",
	);
	expect(await billRow(db, placed.id)).toMatchObject({
		bill_no: null,
		later: true,
	});
	await page.getByTestId("act-out_for_delivery").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"out_for_delivery",
	);
	// still "Chưa nhập iPOS" until a number is saved; the number may follow on the way
	await expect(page.getByTestId("till-chip")).toHaveText("Chưa nhập iPOS");
	await page.getByTestId("till-bill-no").fill("003001");
	await page.getByTestId("till-save").click();
	await expect(billCard(page)).toHaveAttribute("data-state", "saved");
	await expect(page.getByTestId("till-chip")).toHaveCount(0);
});

test("Quản lý counts the bills to check; a manager corrects a number from the synced suggestions and it matches at once", async ({
	page,
	seeded,
	db,
}, info) => {
	const first = await placeTillDelivery(db, seeded, zone);
	const second = await placeTillDelivery(db, seeded, zone);
	await moveOrder(db, seeded, first.id, ["start", "done"]);
	await moveOrder(db, seeded, second.id, ["start", "done"]);
	await saveBillAs(db, seeded.people.staff2.id, first.id, "001234", COFFEE_M);
	await saveBillAs(db, seeded.people.staff2.id, second.id, "001250", COFFEE_M);
	// iPOS holds bill 1234 at another total, bill 1250 voided, and an unlinked app bill 1243 of the order's total
	await syncedInvoice(db, seeded, "1234", 19_000);
	await syncedInvoice(db, seeded, "1250", COFFEE_M, "voided");
	await syncedInvoice(db, seeded, "1243", COFFEE_M);
	await matchBills(db, seeded);

	await signIn(page, seeded.people.manager);
	// the Quản lý tab counts these two among whatever else waits for a manager (earlier suites' requests, money)
	await expect(nav(page, "manager")).toContainText(/\d+ mới/);
	const badge = Number(
		/(\d+) mới/.exec((await nav(page, "manager").textContent()) ?? "")?.[1] ??
			"0",
	);
	expect(badge).toBeGreaterThanOrEqual(2);
	await nav(page, "manager").click();
	await expect(page.getByTestId("manager-tillBills-open")).toHaveText(
		"2 cần xem",
	);
	await page.getByTestId("manager-tillBills").click();
	const rows = page.locator('[data-testid="till-bill-row"]:visible');
	await expect(rows).toHaveCount(2);
	await expect(page.getByTestId("till-bills-filter")).toContainText(
		"Cần xem · 2",
	);
	const differs = rows.filter({ hasText: "#001234" });
	await expect(differs.getByTestId("till-bill-state")).toHaveText("Tổng khác");
	await expect(differs.getByTestId("till-bill-ipos")).toHaveText(
		"19.000đ (−10.000đ)",
	);
	await expect(
		rows.filter({ hasText: "#001250" }).getByTestId("till-bill-state"),
	).toHaveText("Bill đã hủy trên iPOS");
	await expectNoHorizontalScroll(page);
	await expectAccessible(page);
	await tillShot(page, info, "12-reconcile-list");
	await tillShot(page, info, "12-reconcile-list", { scheme: "dark" });

	await differs.getByTestId("till-bill-fix").click();
	const fix = page.getByTestId("till-fix-dialog");
	await expect(fix).toBeVisible();
	await expect(page.getByTestId("till-fix-lead")).toContainText(
		"Đã nhập #001234 · tổng đơn 29.000đ",
	);
	await expect(page.getByTestId("till-fix-candidate")).toHaveCount(1);
	await expect(page.getByTestId("till-fix-candidate")).toBeChecked();
	await expect(page.getByTestId("till-fix-number")).toHaveValue("1243");
	await expectAccessible(page, '[data-testid="till-fix-dialog"]');
	await tillShot(page, info, "14-reconcile-fix");
	await tillShot(page, info, "14-reconcile-fix", { scheme: "dark" });
	await page.getByTestId("till-fix-submit").click();
	await expect(fix).toHaveCount(0);
	await expect(rows).toHaveCount(1);
	expect(await billRow(db, first.id)).toMatchObject({
		bill_no: "1243",
		match_state: "matched",
	});

	// "Đã kiểm tra" with a note on the voided bill
	await rows.first().getByTestId("till-bill-check").click();
	await page.getByTestId("till-check-submit").click();
	await expect(page.getByTestId("till-check-error")).toHaveText(
		"Ghi ngắn điều đã kiểm tra.",
	);
	await page
		.getByTestId("till-check-note")
		.fill("Thu ngân hủy nhầm, đã lập lại bill");
	await page.getByTestId("till-check-submit").click();
	await expect(page.getByTestId("till-bills-empty")).toHaveText(
		"Không có hóa đơn nào cần xem.",
	);
	await expect(page.getByTestId("till-bills-filter")).toContainText(
		"Đã kiểm tra · 1",
	);
	// staff (and the staff of another store) are refused the list by the database, whatever the screen
	for (const person of [seeded.people.staff, seeded.people.staffB])
		expect(
			await refusalOf(
				db,
				person.id,
				(tx) =>
					tx`select public.manager_till_bill_queue(${seeded.storeA}::uuid, 'open')`,
			),
		).toBe("42501");
	// and a staff member opening the address sees the managers' note
	await signIn(page, seeded.people.staff);
	await page.goto("/#/quan-ly/hoa-don-ipos");
	await expect(page.getByTestId("managers-only")).toBeVisible();
	await expect(page.getByTestId("till-bills-page")).toHaveCount(0);
});
