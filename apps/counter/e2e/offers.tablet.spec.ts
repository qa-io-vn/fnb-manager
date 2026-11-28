import type { Page } from "@playwright/test";
import {
	issueVoucher,
	placeCustomerOrder,
	seedCustomer,
	TEA,
} from "../test/support/seed";
import {
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/offers (C13 at the counter, ADR-074; GA-029 "staff see the discount", acceptance criterion 6), on the
// tablets at 1280 and 1024 in Chromium and 1280 in WebKit; the order placed the server's way (the customer's placement
// with one of their vouchers).
// - use case: an app order with a voucher reaches the queue with its discounted total; its detail shows the subtotal,
//   "Ưu đãi {offer}" with the discount and the total; "Thu tiền" asks the discounted total; the printed ticket carries
//   the same three lines; completion leaves the voucher used;
// - regression: an order without a voucher shows neither the subtotal nor an offer line;
// - accessibility: the offer line's words keep a contrast of 4.5:1 or more, the page has no horizontal scroll.

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
});

function card(page: Page, id: string) {
	return page.locator(`[data-testid="order-card"][data-order-id="${id}"]`);
}

test("@criterion-6 an app order with a voucher shows its offer and discount on the detail and the ticket, and is paid at its discounted total", async ({
	page,
	seeded,
	db,
}) => {
	await page.addInitScript(() => {
		window.print = () => {
			const scope = window as unknown as { printed?: number };
			scope.printed = (scope.printed ?? 0) + 1;
		};
	});
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	const customer = await seedCustomer(db, seeded);
	const voucher = await issueVoucher(db, seeded, customer, {
		name: "Ưu đãi cuối tuần",
		amount: 5000,
		minBill: 20000,
	});
	const placed = await placeCustomerOrder(db, seeded, customer, {
		table: seeded.tables.t2,
		lines: [{ size: seeded.sizes.tea, qty: 1 }],
		expectedTotal: TEA - 5000,
		voucher,
	});
	expect(placed.state).toBe("placed");
	const id = placed.order?.id ?? "";
	await expect(card(page, id)).toBeVisible({ timeout: 10_000 });

	await card(page, id).getByTestId("open-order").click();
	await expect(page.getByTestId("order-subtotal")).toHaveAttribute(
		"data-price",
		String(TEA),
	);
	const offer = page.getByTestId("order-offer");
	await expect(offer).toContainText("Ưu đãi Ưu đãi cuối tuần");
	await expect(page.getByTestId("order-discount")).toHaveAttribute(
		"data-price",
		"-5000",
	);
	await expect(page.getByTestId("order-discount")).toContainText("−5.000đ");
	await expect(page.getByTestId("order-total")).toHaveAttribute(
		"data-price",
		String(TEA - 5000),
	);
	expect(
		await contrastOf(offer.locator("span").first()),
	).toBeGreaterThanOrEqual(4.5);
	await expectNoHorizontalScroll(page);

	await page.getByTestId("print-ticket").click();
	await expect
		.poll(() =>
			page.evaluate(
				() => (window as unknown as { printed?: number }).printed ?? 0,
			),
		)
		.toBe(1);
	const ticket = page.getByTestId("print-ticket-view");
	await expect(ticket).toContainText(
		`Tạm tính: ${TEA.toLocaleString("de-DE")}đ`,
	);
	await expect(ticket).toContainText("Ưu đãi Ưu đãi cuối tuần: −5.000đ");
	await expect(ticket).toContainText(
		`Tổng cộng: ${(TEA - 5000).toLocaleString("de-DE")}đ`,
	);

	await page.getByTestId("open-pay").click();
	await expect(page.getByTestId("pay-submit")).toContainText(
		`${(TEA - 5000).toLocaleString("de-DE")}đ`,
	);
	await page.getByTestId("pay-given").fill(String(TEA - 5000));
	await page.getByTestId("pay-submit").click();
	await expect(page.getByTestId("payment-status")).toContainText("Đã thu tiền");
	await page.getByTestId("act-start").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"preparing",
	);
	await page.getByTestId("act-done").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"serving",
	);
	await page.getByTestId("act-complete").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"completed",
	);
	await expect
		.poll(
			async () =>
				(
					await db<
						{ status: string }[]
					>`select status from public.offer_vouchers where id = ${voucher}`
				)[0]?.status,
		)
		.toBe("used");
});

test("an order without a voucher shows no subtotal and no offer line", async ({
	page,
	seeded,
	db,
}) => {
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	const customer = await seedCustomer(db, seeded);
	const placed = await placeCustomerOrder(db, seeded, customer, {
		table: seeded.tables.t2,
		lines: [{ size: seeded.sizes.tea, qty: 1 }],
		expectedTotal: TEA,
	});
	const id = placed.order?.id ?? "";
	await expect(card(page, id)).toBeVisible({ timeout: 10_000 });
	await card(page, id).getByTestId("open-order").click();
	await expect(page.getByTestId("order-total")).toHaveAttribute(
		"data-price",
		String(TEA),
	);
	await expect(page.getByTestId("order-offer")).toHaveCount(0);
	await expect(page.getByTestId("order-subtotal")).toHaveCount(0);
});
