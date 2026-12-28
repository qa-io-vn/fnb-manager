import {
	COFFEE_M,
	placeCustomerOrder,
	seedCustomer,
} from "../test/support/seed";
import {
	clearQueue,
	expect,
	expectNoHorizontalScroll,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";
import { E2E_BRAND_URL } from "./support/ports";

// counter:e2e/voice-phone (the brand design v2 on the manager's phone, on the build of the synthetic brand-3, whose
// counter pack has longer words): the new-order notice stands above the bottom tabs and never over them, the lane
// chips carry the third column's name, the order's preview and the line at the table fit the width, the top bar does
// not scroll sideways, and the phone's tap targets keep their size (44 px).
// Equivalence partitions: the queue with an order arriving (the notice), the order (the preview), the top bar. Boundary:
// the narrowest phone of the projects (390 px, the iPhone) and the widest (412 px, the Pixel).

test.use({ baseURL: E2E_BRAND_URL });

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
});

async function placeTableOrder(
	db: Parameters<typeof placeCustomerOrder>[0],
	seeded: Parameters<typeof placeCustomerOrder>[1],
): Promise<string> {
	const customer = await seedCustomer(db, seeded);
	const answer = await placeCustomerOrder(db, seeded, customer, {
		table: seeded.tables.t2,
		lines: [{ size: seeded.sizes.coffeeM, qty: 1 }],
		expectedTotal: COFFEE_M,
	});
	expect(answer.state).toBe("placed");
	return answer.order?.id ?? "";
}

test("an order arrives: the notice stands above the tabs, the chips name the third column, nothing scrolls sideways", async ({
	page,
	seeded,
	db,
}) => {
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	await expectNoHorizontalScroll(page);
	await expect(page.getByTestId("lane-tabs")).toContainText("Trao tay đây · 0");
	await expect(page.getByTestId("ordering-chip")).toContainText(
		"Mẫu ba đây! Đang nhận đơn",
	);
	await placeTableOrder(db, seeded);
	const notice = page.getByTestId("new-order-notice");
	await expect(notice).toBeVisible({ timeout: 8_000 });
	await expect(notice).toContainText("Đơn mới đây!");
	await expect(page.getByTestId("new-order-notice-detail")).toContainText(
		"Bàn 2 · 1 món",
	);
	const tabs = page.locator('[data-testid^="tab-"]').first();
	const noticeBox = await notice.boundingBox();
	const tabsBox = await tabs.boundingBox();
	expect(noticeBox).not.toBeNull();
	expect(tabsBox).not.toBeNull();
	if (noticeBox !== null && tabsBox !== null) {
		expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(tabsBox.y);
		// on a phone it drops in over the top bar: the lanes and the new order's own buttons stay free under it
		const lanes = await page.getByTestId("lane-tabs").boundingBox();
		expect(lanes).not.toBeNull();
		expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(lanes?.y ?? 0);
		const start = await page
			.getByTestId("order-card")
			.first()
			.getByTestId("card-start")
			.boundingBox();
		expect(start).not.toBeNull();
		expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(start?.y ?? 0);
		const viewport = page.viewportSize();
		expect(noticeBox.x).toBeGreaterThanOrEqual(0);
		expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(
			viewport?.width ?? 0,
		);
	}
	const open = page.getByTestId("new-order-notice-open");
	const openBox = await open.boundingBox();
	expect(openBox?.height ?? 0).toBeGreaterThanOrEqual(44);
	await expectNoHorizontalScroll(page);
	await open.click();
	await expect(page.getByTestId("order-detail")).toBeVisible();
});

test("an order: what the customer will be told and the line at the table fit the phone", async ({
	page,
	seeded,
	db,
}) => {
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	const id = await placeTableOrder(db, seeded);
	await expect(
		page.locator(`[data-testid="order-card"][data-order-id="${id}"]`),
	).toBeVisible({ timeout: 8_000 });
	await page
		.locator(`[data-testid="order-card"][data-order-id="${id}"]`)
		.getByTestId("open-order")
		.click();
	const preview = page.getByTestId("customer-preview");
	await expect(preview).toBeVisible();
	await expect(page.getByTestId("customer-preview-tile")).toContainText("đây!");
	await expect(page.getByTestId("customer-preview-body")).toContainText(
		"Mẫu ba mang ra Bàn 2 ngay.",
	);
	await expect(page.getByTestId("table-line")).toContainText(
		"Khi mang ra bàn, nói",
	);
	await expectNoHorizontalScroll(page);
	const previewBox = await preview.boundingBox();
	const viewport = page.viewportSize();
	expect(previewBox).not.toBeNull();
	if (previewBox !== null) {
		expect(previewBox.x).toBeGreaterThanOrEqual(0);
		expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(
			viewport?.width ?? 0,
		);
	}
	// the tile is art and carries no price: the totals' card holds none
	const totals = page
		.getByTestId("order-total")
		.locator("xpath=ancestor::section[1]");
	await expect(totals.locator("[data-art]")).toHaveCount(0);
});
