import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
	allowDelivery,
	COFFEE_M,
	DEFAULT_ZONE,
	restoreDelivery,
} from "../test/support/seed";
import {
	ADDRESS,
	moveOrder,
	orderRow,
	paidAtTheDoor,
	placeDelivery,
	RECEIVER,
	refundsOf,
	tapTargets,
} from "./support/delivery";
import {
	asMember,
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/delivery (ADR-078) on the tablets at 1280 and 1024 in Chromium and 1280 in WebKit, against the real stack
// (the delivery placed the customer app's way, the counter's own calls).
// - state transitions on the queue: a delivery arrives in Mới with the chime like any order, is made, waits under Xong
//   with "Bắt đầu giao" (never "Hoàn thành"), moves to the row "Đang giao" under the three lanes, "Đã giao" on an
//   unpaid card opens "Thu tiền" first, then closes it; the row is not drawn while nothing is on its way;
// - the contact's window on the order: visible while open, masked 24 hours after the end (the hints, no link, no
//   copy), blanked once purged; markup in the address as text;
// - use case (manager): the "Giao hàng" card on Thực đơn và giá leads to the settings; the boundary values refused under
//   their fields (a fee of 1.5, 241 minutes, 51 areas), the bounds saved (fee 1,000,000, 240 minutes); a zone switched
//   off and on; the keyboard reaches every field; readable in light and dark;
// - authorisation: staff write no zone and no order type (RLS: no row), whatever the page shows;
// - state transition of the money (ADR-078 amended): a delivery paid at the door then failed by a cashier on shift is
//   refunded in the same step (the due refund settled in cash) → "Đã hoàn tiền", and listed among the day's closed orders.

let zone = "";

test.beforeEach(async ({ db, seeded, page }) => {
	await clearQueue(db, seeded);
	await restoreDelivery(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
	[zone = ""] = await allowDelivery(db, seeded);
	await page.addInitScript(() => {
		window.print = () => undefined;
	});
});

test.afterEach(async ({ db, seeded }) => {
	await db`delete from public.orders where tenant_id = ${seeded.tenantId}`;
	await restoreDelivery(db, seeded);
});

function card(page: Page, id: string) {
	return page.locator(`[data-testid="order-card"][data-order-id="${id}"]`);
}

async function chimes(page: Page): Promise<number> {
	return Number(
		(await page.evaluate(() => document.documentElement.dataset.chimes)) ?? "0",
	);
}

test("a delivery goes through the lanes to 'Đang giao' and is delivered once paid; the row shows only while one is on its way", async ({
	page,
	seeded,
	db,
}) => {
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	await page.getByTestId("sound-chip").click();
	await expect(page.getByTestId("lane-new")).toBeVisible();
	await expect(page.getByTestId("lane-delivering")).toBeHidden();
	const before = await chimes(page);
	const placed = await placeDelivery(db, seeded, zone);

	// it arrives in Mới like any order, with the chime
	const arrived = page
		.getByTestId("lane-new")
		.locator(`[data-order-id="${placed.id}"]`);
	await expect(arrived).toBeVisible({ timeout: 10_000 });
	await expect.poll(() => chimes(page)).toBeGreaterThan(before);
	await expect(arrived.getByTestId("delivery-chip")).toHaveText(
		`Giao hàng · ${DEFAULT_ZONE.name}`,
	);
	await expect(arrived.getByTestId("open-order")).toContainText("Giao hàng");
	await arrived.getByTestId("card-start").click();
	await card(page, placed.id).getByTestId("card-done").click();
	const ready = page
		.getByTestId("lane-done")
		.locator(`[data-order-id="${placed.id}"]`);
	await expect(ready.getByTestId("card-out_for_delivery")).toHaveText(
		"Bắt đầu giao",
	);
	await expect(ready.getByTestId("card-complete")).toHaveCount(0);
	await expect(page.getByTestId("lane-delivering")).toBeHidden();

	await ready.getByTestId("card-out_for_delivery").click();
	const row = page.getByTestId("lane-delivering");
	await expect(row).toBeVisible();
	await expect(row.getByRole("heading")).toHaveText("Đang giao · 1");
	const out = row.locator(`[data-order-id="${placed.id}"]`);
	await expect(out.getByTestId("order-status")).toHaveText("Đang giao");
	await expect(out.getByTestId("payment-status")).toHaveText("Chưa thu tiền");
	await expect(out.getByTestId("card-eta")).toContainText("Dự kiến tới");
	expect((await orderRow(db, placed.id)).shipper).toBe(
		seeded.people.staff.name,
	);
	await expectNoHorizontalScroll(page);

	// "Đã giao" on an unpaid card asks for the money first
	await out.getByTestId("card-delivered").click();
	const pay = page.getByTestId("payment-dialog");
	await expect(pay).toBeVisible();
	await pay.getByTestId(`pay-quick-${COFFEE_M + DEFAULT_ZONE.fee}`).click();
	await pay.getByTestId("pay-submit").click();
	await expect(pay).toHaveCount(0);
	await expect(out.getByTestId("payment-status")).toHaveCount(0);
	await out.getByTestId("card-delivered").click();
	await expect(row).toBeHidden();
	await page.getByTestId("closed-today").locator("summary").click();
	await expect(page.getByTestId("closed-today")).toContainText(
		`Giao hàng ${placed.displayNo}`,
	);
	expect(await orderRow(db, placed.id)).toMatchObject({
		status: "completed",
		payment_status: "paid",
	});
});

test("a delivery paid at the door then failed is refunded in the same step by a cashier on shift", async ({
	page,
	seeded,
	db,
}) => {
	const placed = await placeDelivery(db, seeded, zone);
	await moveOrder(db, seeded, placed.id, ["start", "done", "out_for_delivery"]);
	await paidAtTheDoor(db, seeded, placed.id);
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	await card(page, placed.id).getByTestId("open-order").click();
	await page.getByTestId("open-delivery-failed").click();
	const dialog = page.getByTestId("delivery-failed-dialog");
	await expect(dialog.getByTestId("delivery-failed-refund")).toBeVisible();
	await dialog.getByTestId("delivery-failed-reason-address_wrong").check();
	await dialog.getByTestId("delivery-failed-submit").click();
	await expect(page.getByTestId("toast")).toContainText(
		"giao không thành công và hoàn 44.000đ.",
	);
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"delivery_failed",
	);
	await expect(page.getByTestId("payment-status")).toHaveText("Đã hoàn tiền");
	await expect(page.getByTestId("delivery-failure")).toHaveText(
		"Giao không thành công · Sai địa chỉ, không tìm được",
	);
	await expect(page.getByTestId("delivery-refund-owed")).toHaveCount(0);
	await expect(page.getByTestId("open-refund")).toHaveCount(0);
	expect(await orderRow(db, placed.id)).toMatchObject({
		status: "delivery_failed",
		payment_status: "refunded",
	});
	expect(await refundsOf(db, placed.id)).toEqual([
		{ status: "succeeded", amount: COFFEE_M + DEFAULT_ZONE.fee },
	]);
	await page.getByTestId("back-to-queue").click();
	await page.getByTestId("closed-today").locator("summary").click();
	await expect(page.getByTestId("closed-today")).toContainText(
		`Giao hàng ${placed.displayNo}`,
	);
	await expect(page.getByTestId("closed-today")).toContainText("Đã hoàn tiền");
	await expectNoHorizontalScroll(page);
});

test("the order shows the contact while open, the hints 24 hours after the end, that it was deleted once purged", async ({
	page,
	seeded,
	db,
}) => {
	const placed = await placeDelivery(db, seeded, zone);
	await signIn(page, seeded.people.staff);
	await card(page, placed.id).getByTestId("open-order").click();
	await expect(page.getByTestId("delivery-address")).toHaveText(ADDRESS);
	await expect(page.getByTestId("delivery-receiver")).toHaveText(RECEIVER);
	await expect(page.getByTestId("delivery-call")).toBeVisible();
	await expectNoHorizontalScroll(page);
	expect(await tapTargets(page, '[data-testid="delivery-card"]')).toEqual([]);

	// cancelled more than 24 hours ago: masked
	await asMember(db, seeded.people.staff.id, async (tx) => {
		const [row] = await tx<
			{ version: number }[]
		>`select version from public.orders where id = ${placed.id}`;
		await tx`select app.counter_order_act(${placed.id}::uuid, 'cancel', ${row?.version ?? 0}::int, 'customer_request', now())`;
	});
	await db`update public.orders set cancelled_at = now() - interval '25 hours' where id = ${placed.id}`;
	await page.reload();
	await expect(page.getByTestId("delivery-card")).toHaveAttribute(
		"data-contact",
		"masked",
	);
	await expect(page.getByTestId("delivery-masked")).toContainText(
		"Người nhận C… · số máy …678",
	);
	await expect(page.getByTestId("delivery-address")).toHaveCount(0);
	await expect(page.getByTestId("delivery-card").locator("a")).toHaveCount(0);
	await expect(page.getByTestId("delivery-card")).not.toContainText("ngõ Mẫu");

	// blanked as the purge blanks it (only this order: the stack is shared)
	await db`update app.order_deliveries set address = null, note = null, receiver_name = null, receiver_phone = null,
		blanked_at = now() where order_id = ${placed.id}`;
	await page.reload();
	await expect(page.getByTestId("delivery-blanked")).toHaveText(
		"Địa chỉ và số điện thoại của đơn này đã được xóa.",
	);
	const results = await new AxeBuilder({ page })
		.include('[data-testid="order-detail"]')
		.withTags(["wcag2a", "wcag2aa"])
		.analyze();
	expect(results.violations.map((violation) => violation.id)).toEqual([]);
});

test("a manager sets the zones from Thực đơn và giá: bounds refused under their fields, the bounds saved, a zone off and on; staff write nothing", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-menu").click();
	// the menu editor (ADR-080) has the delivery and takeaway settings on its tab "Giao hàng, mang đi"
	await page
		.getByTestId("menu-tabs")
		.getByRole("button", { name: "Giao hàng, mang đi" })
		.click();
	const entry = page.getByTestId("delivery-settings-entry");
	await expect(entry.getByRole("heading", { name: "Giao hàng" })).toBeVisible();
	await entry.getByRole("link", { name: "Cài đặt giao hàng" }).click();
	const settings = page.getByTestId("delivery-settings");
	await expect(settings.getByRole("switch")).toBeChecked();
	await expect(page.getByTestId("zone-row")).toHaveCount(1);
	await expect(page.getByTestId("zone-terms")).toHaveText(
		"Phí giao 15.000đ · Miễn phí giao từ 200.000đ · ~30 phút",
	);

	await page.getByTestId("zone-add").click();
	const form = page.getByTestId("zone-form");
	const name = form.getByLabel("Tên khu vực");
	await name.fill("Khu biên");
	await form
		.getByLabel("Các nơi giao tới")
		.fill(Array.from({ length: 51 }, (_, i) => `Nơi ${i + 1}`).join("\n"));
	await form.getByLabel("Phí giao (đồng)").fill("1.5");
	await form.getByLabel("Thời gian giao (phút)").fill("241");
	await form.getByTestId("zone-save").click();
	await expect(form.getByTestId("zone-areas-error")).toHaveText(
		"Ghi từ 1 đến 50 nơi giao, mỗi dòng một nơi.",
	);
	await expect(form.getByTestId("zone-fee-error")).toHaveText(
		"Phí giao là số đồng tròn từ 0 đến 1.000.000.",
	);
	await expect(form.getByTestId("zone-eta-error")).toHaveText(
		"Thời gian giao là số phút từ 5 đến 240.",
	);
	await expect(form.getByLabel("Các nơi giao tới")).toBeFocused();
	const [none] = await db<{ n: number }[]>`
		select count(*)::int as n from public.delivery_zones where store_id = ${seeded.storeA}`;
	expect(none?.n).toBe(1);

	// the bounds themselves, with the keyboard
	await form
		.getByLabel("Các nơi giao tới")
		.fill(Array.from({ length: 50 }, (_, i) => `Nơi ${i + 1}`).join("\n"));
	await form.getByLabel("Các nơi giao tới").press("Tab");
	await expect(form.getByLabel("Phí giao (đồng)")).toBeFocused();
	await form.getByLabel("Phí giao (đồng)").fill("1.000.000");
	await form.getByLabel("Thời gian giao (phút)").fill("240");
	await form.getByLabel("Thời gian giao (phút)").press("Enter");
	await expect(page.getByTestId("zone-row")).toHaveCount(2);
	const [saved] = await db<{ fee: number; eta: number; areas: number }[]>`
		select fee::int as fee, eta_minutes as eta, cardinality(area_names) as areas
		from public.delivery_zones where store_id = ${seeded.storeA} and name = 'Khu biên'`;
	expect(saved).toEqual({ fee: 1_000_000, eta: 240, areas: 50 });
	await expectNoHorizontalScroll(page);
	expect(await tapTargets(page, '[data-testid="delivery-settings"]')).toEqual(
		[],
	);

	// the first zone off: the other is still on, no warning; then on again
	const first = page.getByTestId("zone-row").first();
	await first
		.getByRole("button", { name: `Tắt khu vực ${DEFAULT_ZONE.name}` })
		.click();
	await expect(first.getByTestId("zone-state")).toHaveText("Đã tắt");
	await expect(page.getByTestId("delivery-no-zone")).toHaveCount(0);
	await first
		.getByRole("button", { name: `Bật khu vực ${DEFAULT_ZONE.name}` })
		.click();
	await expect(first.getByTestId("zone-state")).toHaveText("Đang bật");

	// light, then dark: the words stay readable
	for (const testId of ["zone-terms", "zone-areas", "delivery-switch-state"])
		expect(
			await contrastOf(page.getByTestId(testId).first()),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	await page.emulateMedia({ colorScheme: "dark" });
	for (const testId of ["zone-terms", "zone-areas", "delivery-switch-state"])
		expect(
			await contrastOf(page.getByTestId(testId).first()),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	await page.emulateMedia({ colorScheme: "light" });

	// staff: RLS writes no zone and no order type for them
	const zones = await asMember(db, seeded.people.staff.id, async (tx) => {
		await tx`set local role authenticated`;
		return await tx`update public.delivery_zones set fee = 1 where store_id = ${seeded.storeA} returning 1`;
	});
	expect(zones).toHaveLength(0);
	const types = await asMember(db, seeded.people.staff.id, async (tx) => {
		await tx`set local role authenticated`;
		return await tx`update public.store_ordering_settings set order_types = array['table'] where store_id = ${seeded.storeA} returning 1`;
	});
	expect(types).toHaveLength(0);
});
