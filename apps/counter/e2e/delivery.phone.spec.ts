import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
	bankTransfer,
	dropPaymentRows,
	vietqrProvider,
} from "../test/support/payment-exceptions";
import {
	allowDelivery,
	COFFEE_M,
	DEFAULT_ZONE,
	restoreDelivery,
} from "../test/support/seed";
import {
	ADDRESS,
	moveOrder,
	NOTE,
	orderRow,
	PHONE_E164,
	PLAIN_ADDRESS,
	paidAtTheDoor,
	paidByVietQr,
	placeDelivery,
	RECEIVER,
	refundMethodsOf,
	refundsOf,
	shot,
	tapTargets,
} from "./support/delivery";
import {
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/delivery-phone (ADR-078: the shop's own staff deliver, the customer pays at the door, the counter records
// it), on a staff member's phone in Chromium (Pixel 7) and WebKit (iPhone 14), against the real stack: the delivery is
// placed the customer app's way (customer_place_order with the published privacy notice), the money is cash on shift
// or the counter's VietQR settled as bank-webhook settles it.
// - use case: the shipper finds the ready delivery under Xong with its zone chip, opens it, reads the address and the
//   receiver large, has "Gọi" (tel: the E.164 phone), "Mở bản đồ" (Google Maps in a new tab without the opener) and the
//   copy buttons, starts it ("Bắt đầu giao": the person who pressed it is the shipper), is told "Đã giao" waits for the
//   money, takes the cash, marks it delivered; the printed ticket names the zone and never the address or the phone;
// - use case: at the door the customer pays by VietQR on the phone while the order is on its way; "Đã giao" then;
// - state transition and error guessing: "Giao không thành công" refuses words with a phone number, records another
//   reason, and the order is among the day's closed ones; a delivery is cancelled as "Ngoài khu vực giao";
// - use case (manager): Quản lý → Thực đơn và giá → Giao hàng: the switch, the warning without a zone, a free zone shown
//   "Miễn phí giao", the form's refusals under their fields (61 characters, 4 minutes), a second zone;
// - accessibility on the phone: no horizontal scroll, every button and link of the delivery card and the settings 44 px
//   or more, axe finds no WCAG A/AA violation, the words readable (4.5:1); markup in the address shown as text;
// - state transition of the money (ADR-078 amended): a delivery paid at the door then failed owes its money back: the
//   dialog says so and tries the refund at once; off shift it stays owed ("Còn phải hoàn …" on the order, "Chờ hoàn
//   tiền"), and "Hoàn tiền" settles it once the person is on shift → refunded;
// - equivalence partition of the payment method: paid by the counter's VietQR at the door, the failure tells staff to
//   transfer the amount back from the shop's account before confirming (never cash from the drawer), and the refund is
//   done at once with no shift → "Đã hoàn tiền".
// The screens for the review are taken in phone-chromium when DELIVERY_SHOTS_DIR is set.

let zone = "";

test.beforeEach(async ({ db, seeded, page }) => {
	await clearQueue(db, seeded);
	await dropPaymentRows(db, seeded.tenantId);
	await restoreDelivery(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
	[zone = ""] = await allowDelivery(db, seeded);
	await page.addInitScript(() => {
		window.print = () => {
			const scope = window as unknown as { printed?: number };
			scope.printed = (scope.printed ?? 0) + 1;
		};
	});
});

test.afterEach(async ({ db, seeded }) => {
	await dropPaymentRows(db, seeded.tenantId);
	await db`delete from public.orders where tenant_id = ${seeded.tenantId}`;
	await restoreDelivery(db, seeded);
});

async function expectAccessible(page: Page, scope: string) {
	const results = await new AxeBuilder({ page })
		.include(scope)
		.withTags(["wcag2a", "wcag2aa"])
		.analyze();
	expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

/** The queue on a phone: the lane's chip, then the order's card in it. */
async function openFromLane(page: Page, lane: string, id: string) {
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

test("the shipper starts a ready delivery from the phone, calls and maps from it, takes the cash at the door and marks it delivered", async ({
	page,
	seeded,
	db,
	browserName,
	context,
}, info) => {
	const placed = await placeDelivery(db, seeded, zone, PLAIN_ADDRESS);
	await moveOrder(db, seeded, placed.id, ["start", "done"]);
	await openShiftFor(db, seeded, seeded.people.staff.id);
	if (browserName === "chromium")
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);

	await signIn(page, seeded.people.staff);
	await expect(page.getByTestId("lane-tabs")).toContainText("Đang giao · 0");
	const card = await openFromLane(page, "Xong", placed.id);
	await expect(card.getByTestId("delivery-chip")).toHaveText(
		`Giao hàng · ${DEFAULT_ZONE.name}`,
	);
	await expect(card.getByTestId("payment-status")).toHaveText("Chưa thu tiền");
	await expect(card.getByTestId("card-out_for_delivery")).toHaveText(
		"Bắt đầu giao",
	);
	await expect(card.getByTestId("card-complete")).toHaveCount(0);
	// the card never shows the address or the receiver
	await expect(card).not.toContainText("ngõ Mẫu");
	await expect(card).not.toContainText(RECEIVER);
	await expectNoHorizontalScroll(page);

	await card.getByTestId("open-order").click();
	const delivery = page.getByTestId("delivery-card");
	await expect(delivery).toHaveAttribute("data-contact", "visible");
	await expect(page.getByTestId("delivery-address")).toHaveText(PLAIN_ADDRESS);
	await expect(page.getByTestId("delivery-receiver")).toHaveText(RECEIVER);
	await expect(page.getByTestId("delivery-phone")).toHaveText("0912 345 678");
	await expect(page.getByTestId("delivery-note")).toContainText(NOTE);
	await expect(page.getByTestId("delivery-call")).toHaveAttribute(
		"href",
		`tel:${PHONE_E164}`,
	);
	const map = page.getByTestId("delivery-map");
	await expect(map).toHaveAttribute(
		"href",
		`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(PLAIN_ADDRESS)}`,
	);
	await expect(map).toHaveAttribute("target", "_blank");
	await expect(map).toHaveAttribute("rel", "noopener noreferrer");
	// the address and the receiver are large on the phone: 24 px and bold
	expect(
		await page
			.getByTestId("delivery-address")
			.evaluate((element) =>
				Number.parseFloat(getComputedStyle(element).fontSize),
			),
	).toBeGreaterThanOrEqual(24);
	await expect(page.getByTestId("order-delivery-fee-row")).toContainText(
		"Phí giao hàng15.000đ",
	);

	await page.getByTestId("delivery-copy-address").click();
	await expect(page.getByTestId("toast")).toContainText(
		browserName === "chromium" ? "Đã chép địa chỉ." : /chép/,
	);
	if (browserName === "chromium")
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			PLAIN_ADDRESS,
		);

	// "Bắt đầu giao": the person who pressed it goes
	await page.getByTestId("act-out_for_delivery").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"out_for_delivery",
	);
	await expect(page.getByTestId("delivery-facts")).toContainText(
		`Người giao: ${seeded.people.staff.name}`,
	);
	expect((await orderRow(db, placed.id)).shipper).toBe(
		seeded.people.staff.name,
	);
	await expect(page.getByTestId("act-delivered")).toBeDisabled();
	await expect(page.getByTestId("delivery-pay-first")).toHaveText(
		"Chưa thu tiền: thu tiền khách trả rồi mới bấm Đã giao được.",
	);
	await expectNoHorizontalScroll(page);
	expect(await tapTargets(page, '[data-testid="delivery-card"]')).toEqual([]);
	expect(await tapTargets(page, '[data-testid="delivery-actions"]')).toEqual(
		[],
	);
	await expectAccessible(page, '[data-testid="delivery-card"]');
	expect(
		await contrastOf(page.getByTestId("delivery-address")),
	).toBeGreaterThanOrEqual(4.5);
	await shot(page, info, "counter-delivery-detail.png", {
		at: "delivery-card",
	});

	// the ticket names the zone, never the address, the receiver or the phone
	await page.getByTestId("print-ticket").click();
	await expect(page.getByTestId("print-ticket-view")).toContainText(
		`Giao hàng · ${DEFAULT_ZONE.name} ${placed.displayNo}`,
	);
	const ticket =
		(await page.getByTestId("print-ticket-view").textContent()) ?? "";
	for (const secret of ["ngõ Mẫu", RECEIVER, "912", NOTE])
		expect(ticket).not.toContain(secret);

	// the money at the door, in cash; then "Đã giao"
	await page.getByTestId("open-pay").click();
	await page.getByTestId(`pay-quick-${COFFEE_M + DEFAULT_ZONE.fee}`).click();
	await page.getByTestId("pay-submit").click();
	await expect(page.getByTestId("payment-status")).toHaveText("Đã thu tiền");
	await expect(page.getByTestId("act-delivered")).toBeEnabled();
	await page.getByTestId("act-delivered").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"completed",
	);
	expect(await orderRow(db, placed.id)).toMatchObject({
		status: "completed",
		payment_status: "paid",
	});
	// the contact stays for 24 hours after the end, and the screen says until when
	await expect(page.getByTestId("delivery-visible-until")).toContainText(
		"24 giờ sau khi đơn kết thúc",
	);
});

test("at the door the customer pays by the counter's VietQR on the phone while the order is on its way", async ({
	page,
	seeded,
	db,
}) => {
	const provider = await vietqrProvider(
		db,
		seeded.tenantId,
		seeded.brandId,
		seeded.storeA,
	);
	const placed = await placeDelivery(db, seeded, zone);
	await moveOrder(db, seeded, placed.id, ["start", "done", "out_for_delivery"]);
	await signIn(page, seeded.people.staff);
	const card = await openFromLane(page, "Đang giao", placed.id);
	await expect(card.getByTestId("card-delivered")).toHaveText("Đã giao");
	await card.getByTestId("open-order").click();
	await page.getByTestId("open-pay").click();
	await page.getByTestId("pay-vietqr").click();
	await expect(page.getByTestId("vietqr")).toBeVisible();
	await expectNoHorizontalScroll(page);
	const reference =
		(await page.getByTestId("vietqr").getAttribute("data-reference")) ?? "";
	expect(reference).not.toBe("");
	const settled = await bankTransfer(
		db,
		provider,
		COFFEE_M + DEFAULT_ZONE.fee,
		[reference],
	);
	expect(settled.outcome).toBe("confirmed");
	await expect(page.getByTestId("payment-status")).toHaveText("Đã thu tiền", {
		timeout: 15_000,
	});
	await page.getByTestId("act-delivered").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"completed",
	);
	expect((await orderRow(db, placed.id)).status).toBe("completed");
});

test("'Giao không thành công' refuses a phone number in the words and records the reason; a delivery is cancelled as outside the area", async ({
	page,
	seeded,
	db,
}) => {
	const failing = await placeDelivery(db, seeded, zone);
	await moveOrder(db, seeded, failing.id, [
		"start",
		"done",
		"out_for_delivery",
	]);
	const outside = await placeDelivery(db, seeded, zone);
	await signIn(page, seeded.people.staff);
	const card = await openFromLane(page, "Đang giao", failing.id);
	await card.getByTestId("open-order").click();
	// markup in the address is shown as the same text, and the map link carries it encoded
	await expect(page.getByTestId("delivery-address")).toHaveText(ADDRESS);
	await expect(page.getByTestId("delivery-card").locator("b")).toHaveCount(0);
	await expect(page.getByTestId("delivery-map")).toHaveAttribute(
		"href",
		`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ADDRESS)}`,
	);
	await page.getByTestId("open-delivery-failed").click();
	const dialog = page.getByTestId("delivery-failed-dialog");
	await expect(dialog).toBeVisible();
	await dialog.getByText("Lý do khác (ghi rõ)").click();
	const words = dialog.getByLabel("Ghi rõ điều đã xảy ra");
	await words.fill("Khách dặn gọi 0912 345 678");
	await expect(dialog.getByTestId("delivery-failed-error")).toHaveText(
		"Không ghi số điện thoại vào lý do.",
	);
	await dialog.getByTestId("delivery-failed-submit").click();
	expect((await orderRow(db, failing.id)).status).toBe("out_for_delivery");
	await expectNoHorizontalScroll(page);
	expect(
		await tapTargets(page, '[data-testid="delivery-failed-dialog"]'),
	).toEqual([]);
	await expectAccessible(page, '[data-testid="delivery-failed-dialog"]');
	await words.fill("Cổng khóa, bảo vệ không cho vào");
	await dialog.getByTestId("delivery-failed-submit").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"delivery_failed",
	);
	await expect(page.getByTestId("delivery-failure")).toHaveText(
		"Giao không thành công · Lý do khác: Cổng khóa, bảo vệ không cho vào",
	);
	await expect(page.getByTestId("open-pay")).toHaveCount(0);
	expect((await orderRow(db, failing.id)).status).toBe("delivery_failed");

	// the other delivery, not started: "Ngoài khu vực giao" is among the reasons
	await page.getByTestId("back-to-queue").click();
	await expect(page.getByTestId("closed-today")).toContainText(
		"Đã xong, đã hủy và giao không thành công hôm nay · 1",
	);
	const fresh = await openFromLane(page, "Mới", outside.id);
	await fresh.getByTestId("open-order").click();
	await page.getByTestId("open-cancel").click();
	await page.getByTestId("cancel-reason-outside_delivery_area").check();
	await page.getByTestId("cancel-submit").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"cancelled",
	);
	const [cancelled] = await db<{ cancel_reason: string }[]>`
		select cancel_reason from public.orders where id = ${outside.id}`;
	expect(cancelled?.cancel_reason).toBe("outside_delivery_area");
});

test("a delivery paid at the door then failed owes its money back: kept owed off shift, settled with 'Hoàn tiền' on shift", async ({
	page,
	seeded,
	db,
}, info) => {
	const placed = await placeDelivery(db, seeded, zone, PLAIN_ADDRESS);
	await moveOrder(db, seeded, placed.id, ["start", "done", "out_for_delivery"]);
	await paidAtTheDoor(db, seeded, placed.id);
	await signIn(page, seeded.people.staff);
	const card = await openFromLane(page, "Đang giao", placed.id);
	await card.getByTestId("open-order").click();
	await expect(page.getByTestId("act-delivered")).toBeEnabled();
	await page.getByTestId("open-delivery-failed").click();
	const dialog = page.getByTestId("delivery-failed-dialog");
	const total = COFFEE_M + DEFAULT_ZONE.fee;
	await expect(dialog.getByTestId("delivery-failed-refund")).toContainText(
		"Đơn đã thu 44.000đ: hoàn toàn bộ cho khách ngay trong bước này.",
	);
	await expect(dialog).not.toContainText("hủy lần thu tiền");
	await dialog.getByText("Khách không nhận đơn").click();
	await expect(dialog.getByTestId("delivery-failed-submit")).toHaveText(
		"Báo không thành công và hoàn 44.000đ",
	);
	await expectNoHorizontalScroll(page);
	await dialog.getByTestId("delivery-failed-submit").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"delivery_failed",
	);
	// no shift on this phone: the cash could not leave a drawer, so the refund stays owed
	await expect(page.getByTestId("toast")).toContainText(
		"Còn phải hoàn 44.000đ: mở đơn để hoàn.",
	);
	await expect(page.getByTestId("payment-status")).toHaveText("Chờ hoàn tiền");
	await expect(page.getByTestId("delivery-refund-owed")).toHaveText(
		"Còn phải hoàn 44.000đ cho khách. Bấm “Hoàn tiền” khi trả lại tiền.",
	);
	await expect(page.getByTestId("open-refund")).toHaveText("Hoàn tiền 44.000đ");
	expect(await refundsOf(db, placed.id)).toEqual([
		{ status: "due", amount: total },
	]);
	expect(await tapTargets(page, '[data-testid="delivery-card"]')).toEqual([]);
	await expectAccessible(page, '[data-testid="delivery-card"]');
	await shot(page, info, "counter-delivery-failed-refund.png", {
		at: "delivery-card",
	});

	// on shift, "Hoàn tiền" settles the due refund in full
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await page.getByTestId("open-refund").click();
	const refundDialog = page.getByTestId("refund-dialog");
	await expect(refundDialog.getByTestId("refund-amount")).toHaveValue(
		String(total),
	);
	await refundDialog.getByTestId("refund-reason").fill("Khách không nhận đơn");
	await refundDialog.getByTestId("refund-submit").click();
	await expect(page.getByTestId("payment-status")).toHaveText("Đã hoàn tiền");
	await expect(page.getByTestId("delivery-refund-owed")).toHaveCount(0);
	expect(await orderRow(db, placed.id)).toMatchObject({
		status: "delivery_failed",
		payment_status: "refunded",
	});
	expect(await refundsOf(db, placed.id)).toEqual([
		{ status: "succeeded", amount: total },
	]);
});

test("a delivery paid by VietQR at the door then failed: transfer it back from the shop's account, refunded at once with no shift", async ({
	page,
	seeded,
	db,
}) => {
	const provider = await vietqrProvider(
		db,
		seeded.tenantId,
		seeded.brandId,
		seeded.storeA,
	);
	const placed = await placeDelivery(db, seeded, zone, PLAIN_ADDRESS);
	await moveOrder(db, seeded, placed.id, ["start", "done", "out_for_delivery"]);
	await paidByVietQr(db, seeded, placed.id, provider);
	await signIn(page, seeded.people.staff);
	const card = await openFromLane(page, "Đang giao", placed.id);
	await card.getByTestId("open-order").click();
	await page.getByTestId("open-delivery-failed").click();
	const dialog = page.getByTestId("delivery-failed-dialog");
	await expect(dialog.getByTestId("delivery-failed-vietqr")).toHaveText(
		"Chuyển khoản trả lại 44.000đ cho khách từ tài khoản của quán rồi bấm xác nhận.",
	);
	await expect(dialog.getByTestId("delivery-failed-refund")).not.toContainText(
		"két",
	);
	await dialog.getByText("Không liên lạc được người nhận").click();
	await expectNoHorizontalScroll(page);
	await dialog.getByTestId("delivery-failed-submit").click();
	await expect(page.getByTestId("toast")).toContainText(
		"giao không thành công và hoàn 44.000đ.",
	);
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"delivery_failed",
	);
	await expect(page.getByTestId("payment-status")).toHaveText("Đã hoàn tiền");
	await expect(page.getByTestId("delivery-refund-owed")).toHaveCount(0);
	await expect(page.getByTestId("open-refund")).toHaveCount(0);
	expect(await refundMethodsOf(db, placed.id)).toEqual([
		{ status: "succeeded", method: "vietqr" },
	]);
	const [shifts] = await db<{ n: number }[]>`
		select count(*)::int as n from public.staff_shifts where user_id = ${seeded.people.staff.id} and status = 'open'`;
	expect(shifts?.n).toBe(0);
});

test("a manager sets delivery on the phone: the switch, the warning, a free zone shown 'Miễn phí giao', the form's refusals and a second zone", async ({
	page,
	seeded,
	db,
}, info) => {
	await restoreDelivery(db, seeded);
	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-menu").click();
	// the menu editor (ADR-080) has the delivery and takeaway settings on its tab "Giao hàng, mang đi"
	await page
		.getByTestId("menu-tabs")
		.getByRole("button", { name: "Giao hàng, mang đi" })
		.click();
	await page.getByTestId("delivery-settings-open").click();
	const settings = page.getByTestId("delivery-settings");
	await expect(
		settings.getByRole("heading", { name: "Giao hàng", exact: true }),
	).toBeVisible();
	const toggle = settings.getByRole("switch", { name: "Nhận đơn giao hàng" });
	await expect(toggle).not.toBeChecked();
	await toggle.click();
	await expect(toggle).toBeChecked();
	await expect(page.getByTestId("delivery-no-zone")).toHaveText(
		"Khách chưa thấy giao hàng: thêm hoặc bật một khu vực.",
	);

	// a free zone
	await page.getByTestId("zone-add").click();
	const form = page.getByTestId("zone-form");
	await form.getByLabel("Tên khu vực").fill("Phường Mẫu 1");
	await form
		.getByLabel("Các nơi giao tới")
		.fill("Phố Mẫu\nNgõ Mẫu 12\nTòa nhà Mẫu A");
	await form.getByLabel("Phí giao (đồng)").fill("0");
	await form.getByLabel("Thời gian giao (phút)").fill("25");
	await form.getByTestId("zone-save").click();
	await expect(page.getByTestId("zone-row")).toHaveCount(1);
	await expect(page.getByTestId("zone-terms")).toHaveText(
		"Miễn phí giao · ~25 phút",
	);
	await expect(page.getByTestId("delivery-no-zone")).toHaveCount(0);
	await expectNoHorizontalScroll(page);
	await shot(page, info, "counter-settings-single-free-zone.png", {
		whole: true,
	});

	// the form's refusals, under their fields, nothing written
	await page.getByTestId("zone-add").click();
	await form.getByLabel("Tên khu vực").fill("N".repeat(61));
	await form.getByLabel("Thời gian giao (phút)").fill("4");
	await form.getByTestId("zone-save").click();
	await expect(form.getByTestId("zone-name-error")).toHaveText(
		"Tên khu vực có 1 đến 60 ký tự, trên một dòng.",
	);
	await expect(form.getByTestId("zone-eta-error")).toHaveText(
		"Thời gian giao là số phút từ 5 đến 240.",
	);
	await expect(form.getByLabel("Tên khu vực")).toBeFocused();
	await expectNoHorizontalScroll(page);
	expect(await tapTargets(page, '[data-testid="delivery-settings"]')).toEqual(
		[],
	);
	await expectAccessible(page, '[data-testid="delivery-settings"]');

	// a second zone with a fee, free from and a minimum, the form open for the review's screen
	await form.getByLabel("Tên khu vực").fill("Phường Mẫu 2");
	await form
		.getByLabel("Các nơi giao tới")
		.fill("Đường Mẫu Hai\nKhu đô thị Mẫu");
	await form.getByLabel("Phí giao (đồng)").fill("20.000");
	await form.getByLabel("Miễn phí giao từ (đồng)").fill("300.000");
	await form.getByLabel("Đơn tối thiểu (đồng)").fill("60.000");
	await form.getByLabel("Thời gian giao (phút)").fill("40");
	await shot(page, info, "counter-settings-zones.png", { whole: true });
	await form.getByTestId("zone-save").click();
	await expect(page.getByTestId("zone-row")).toHaveCount(2);
	await expect(page.getByTestId("zone-terms").nth(1)).toHaveText(
		"Phí giao 20.000đ · Miễn phí giao từ 300.000đ · Đơn tối thiểu 60.000đ · ~40 phút",
	);
	const zones = await db<{ name: string; fee: number; active: boolean }[]>`
		select name, fee::int as fee, active from public.delivery_zones where store_id = ${seeded.storeA} order by sort_order`;
	expect(zones).toEqual([
		{ name: "Phường Mẫu 1", fee: 0, active: true },
		{ name: "Phường Mẫu 2", fee: 20_000, active: true },
	]);
	const [types] = await db<{ order_types: string[] }[]>`
		select order_types from public.store_ordering_settings where store_id = ${seeded.storeA}`;
	expect(types?.order_types).toContain("delivery");
});
