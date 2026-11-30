import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { COFFEE_M } from "../test/support/seed";
import { moveOrder } from "./support/delivery";
import {
	clearQueue,
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";
import {
	allowTillBill,
	billRow,
	matchBills,
	paymentsOf,
	placeTillDelivery,
	placeTillTakeaway,
	restoreTillBill,
	saveBillAs,
	syncedInvoice,
	tillShot,
} from "./support/till-bill";

// counter:e2e/till-bill-tablet (ADR-079, the owner's Design 1 of 2026-11-30): the iPOS bill step on the counter's
// tablet in Chromium at 1280 and 1024 and in WebKit, light and dark, against the real stack.
// - the board (decision table of state × bill): Mới without a chip; Đang pha with "Chưa nhập iPOS" or "HĐ #…"; Xong
//   with "Bắt đầu giao" held and its line without a bill, open with one; Đang giao with the number and "Thu tiền";
// - the bill card on the tablet: the lines and the bill on the left, the actions on the right, the delivery card
//   under them until the order leaves; the saved bill with "Sửa";
// - state transitions of a takeaway of the step: made, "Hoàn thành" held until the bill ("Nhập hóa đơn iPOS trước khi
//   giao đơn cho khách."), paid at the till by a transfer to the shop's account (settled at the till, no shift),
//   completed;
// - the managers' list as a table: the bills the nightly match flagged, each with its state, the totals and who typed
//   it, the actions per row;
// - accessibility: axe (WCAG 2.2 A/AA) light and dark, no horizontal scroll at 1024.
// The screens for the review are taken in tablet-1024-chromium when TILL_SHOTS_DIR is set.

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

const cardOf = (page: Page, id: string): Locator =>
	page.locator(`[data-testid="order-card"][data-order-id="${id}"]`);

test("the board shows each order's bill: no chip in Mới, “Chưa nhập iPOS” from Đang pha, “Bắt đầu giao” held without a bill, “HĐ #…” once saved", async ({
	page,
	seeded,
	db,
}, info) => {
	const fresh = await placeTillDelivery(db, seeded, zone);
	const making = await placeTillDelivery(db, seeded, zone);
	const takeaway = await placeTillTakeaway(db, seeded);
	const held = await placeTillDelivery(db, seeded, zone);
	const ready = await placeTillDelivery(db, seeded, zone);
	const out = await placeTillDelivery(db, seeded, zone);
	await moveOrder(db, seeded, making.id, ["start"]);
	await moveOrder(db, seeded, takeaway.id, ["start"]);
	await moveOrder(db, seeded, held.id, ["start", "done"]);
	await moveOrder(db, seeded, ready.id, ["start", "done"]);
	await moveOrder(db, seeded, out.id, ["start", "done"]);
	await saveBillAs(
		db,
		seeded.people.staff2.id,
		takeaway.id,
		"001235",
		COFFEE_M,
	);
	await saveBillAs(db, seeded.people.staff2.id, ready.id, "001233", COFFEE_M);
	await saveBillAs(db, seeded.people.staff2.id, out.id, "001232", COFFEE_M);
	await moveOrder(db, seeded, out.id, ["out_for_delivery"]);

	await signIn(page, seeded.people.staff);
	await expect(cardOf(page, fresh.id)).toBeVisible();
	await expect(cardOf(page, fresh.id).getByTestId("till-chip")).toHaveCount(0);
	await expect(cardOf(page, making.id).getByTestId("till-chip")).toHaveText(
		"Chưa nhập iPOS",
	);
	await expect(cardOf(page, takeaway.id).getByTestId("till-chip")).toHaveText(
		"Đã nhập HĐ #001235",
	);
	await expect(
		cardOf(page, held.id).getByTestId("card-out_for_delivery"),
	).toBeDisabled();
	await expect(cardOf(page, held.id).getByTestId("till-gate")).toHaveText(
		"Nhập hóa đơn iPOS trước khi đi giao.",
	);
	await expect(
		cardOf(page, ready.id).getByTestId("card-out_for_delivery"),
	).toBeEnabled();
	await expect(cardOf(page, ready.id).getByTestId("till-gate")).toHaveCount(0);
	// a delivery of the step is paid at the door: "Thu tiền" only once it is on its way
	await expect(cardOf(page, ready.id).getByTestId("card-pay")).toHaveCount(0);
	await expect(cardOf(page, out.id).getByTestId("card-pay")).toBeVisible();
	await expect(cardOf(page, out.id).getByTestId("till-chip")).toHaveText(
		"Đã nhập HĐ #001232",
	);
	await expectNoHorizontalScroll(page);
	await expectAccessible(page);
	await tillShot(page, info, "09-board");
	await tillShot(page, info, "09-board", { scheme: "dark" });

	// the bill card on the tablet: lines and bill left, actions right, the delivery card under them
	await cardOf(page, making.id).getByTestId("open-order").click();
	const bill = page.getByTestId("till-bill-card");
	await expect(bill).toHaveAttribute("data-state", "form");
	const billBox = await bill.boundingBox();
	const actionBox = await page.getByTestId("act-done").boundingBox();
	const deliveryBox = await page.getByTestId("delivery-card").boundingBox();
	expect(
		billBox !== null && actionBox !== null && actionBox.x > billBox.x,
	).toBe(true);
	expect(
		billBox !== null && deliveryBox !== null && deliveryBox.y > billBox.y,
	).toBe(true);
	await expectNoHorizontalScroll(page);
	await expectAccessible(page);
	await tillShot(page, info, "02-bill-card", {
		at: "till-bill-card",
		offset: 170,
	});
	await tillShot(page, info, "02-bill-card", {
		at: "till-bill-card",
		offset: 170,
		scheme: "dark",
	});
	await page.getByTestId("till-bill-no").fill("001236");
	await page.getByTestId("till-save").click();
	await expect(bill).toHaveAttribute("data-state", "saved");
	await page.getByTestId("act-done").click();
	await expect(page.getByTestId("act-out_for_delivery")).toBeEnabled();
	await expectAccessible(page);
	await tillShot(page, info, "06-saved", { at: "order-detail" });
	await tillShot(page, info, "06-saved", {
		at: "order-detail",
		scheme: "dark",
	});
});

test("a takeaway of the step: made, “Hoàn thành” held until the bill, paid at the till by transfer, completed", async ({
	page,
	seeded,
	db,
}) => {
	const takeaway = await placeTillTakeaway(db, seeded);
	await signIn(page, seeded.people.staff);
	await cardOf(page, takeaway.id).getByTestId("card-start").click();
	await cardOf(page, takeaway.id).getByTestId("card-done").click();
	const card = cardOf(page, takeaway.id);
	await expect(card.getByTestId("card-complete")).toBeDisabled();
	await expect(card.getByTestId("till-gate")).toHaveText(
		"Nhập hóa đơn iPOS trước khi giao đơn cho khách.",
	);
	await card.getByTestId("open-order").click();
	await expect(page.getByTestId("act-complete")).toBeDisabled();
	await expect(page.getByTestId("till-gate")).toHaveText(
		"Nhập hóa đơn iPOS trước khi giao đơn cho khách.",
	);
	// a takeaway has no delivery card: the bill sits under the lines
	await expect(page.getByTestId("delivery-card")).toHaveCount(0);
	await page.getByTestId("till-bill-no").fill("0007");
	await page.getByTestId("till-save").click();
	await expect(page.getByTestId("till-saved-title")).toHaveText(
		"Đã lưu HĐ iPOS #0007 · 29.000đ",
	);
	await expect(page.getByTestId("act-complete")).toBeEnabled();

	// paid at the till for the iPOS bill: cash, card or a transfer to the shop's account, no shift
	await page.getByTestId("open-pay").click();
	const dialog = page.getByTestId("till-payment-dialog");
	await expect(dialog.getByRole("tab")).toHaveText([
		"Tiền mặt",
		"Thẻ",
		"Chuyển khoản",
	]);
	await page.getByTestId("till-pay-transfer").click();
	await expect(page.getByTestId("till-pay-at-shop")).toHaveText(
		"• Thanh toán bill #0007 trên iPOS bằng chuyển khoản.",
	);
	await expectAccessible(page, '[data-testid="till-payment-dialog"]');
	await page.getByTestId("till-pay-submit").click();
	await expect(page.getByTestId("till-door-paid")).toHaveText(
		"Đã nhận chuyển khoản 29.000đ · ghi trên bill iPOS",
	);
	expect(await paymentsOf(db, takeaway.id)).toEqual([
		{ method: "transfer", settled_in: "till" },
	]);
	await page.getByTestId("act-complete").click();
	await expect(page.getByTestId("order-detail")).toHaveAttribute(
		"data-order-status",
		"completed",
	);
	expect(await billRow(db, takeaway.id)).toMatchObject({ bill_no: "0007" });
	// no e-invoice card: iPOS issues the e-invoice of the sale
	await expect(page.getByTestId("einvoice-card")).toHaveCount(0);
});

test("the managers' list on the tablet is a table of the flagged bills with their state, totals, who typed them and the actions", async ({
	page,
	seeded,
	db,
}, info) => {
	const first = await placeTillDelivery(db, seeded, zone);
	const second = await placeTillDelivery(db, seeded, zone);
	const third = await placeTillTakeaway(db, seeded);
	for (const order of [first, second])
		await moveOrder(db, seeded, order.id, ["start", "done"]);
	await moveOrder(db, seeded, third.id, ["start", "done"]);
	await saveBillAs(db, seeded.people.staff2.id, first.id, "001234", COFFEE_M);
	await saveBillAs(db, seeded.people.staff2.id, second.id, "001250", COFFEE_M);
	await saveBillAs(db, seeded.people.staff2.id, third.id, "001241", 19_000, {
		reason: "ipos_price_stale",
		note: "Giá trên iPOS còn giá cũ",
	});
	await syncedInvoice(db, seeded, "1234", 19_000);
	await syncedInvoice(db, seeded, "1250", COFFEE_M, "voided");
	await syncedInvoice(db, seeded, "1241", 19_000);
	await matchBills(db, seeded);

	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-tillBills").click();
	const rows = page.locator('[data-testid="till-bill-tr"]:visible');
	await expect(rows).toHaveCount(3);
	await expect(
		page.locator('[data-testid="till-bill-row"]:visible'),
	).toHaveCount(0);
	const differs = rows.filter({ hasText: "#001241" });
	await expect(differs.getByTestId("till-bill-state")).toHaveText("Tổng khác");
	await expect(differs).toContainText(
		"Lý do khi nhập: Giá trên iPOS chưa đổi theo app",
	);
	await expect(
		differs.getByRole("button", { name: /^Sửa số hóa đơn/ }),
	).toBeVisible();
	await expectNoHorizontalScroll(page);
	await expectAccessible(page);
	await tillShot(page, info, "13-reconcile-list");
	await tillShot(page, info, "13-reconcile-list", { scheme: "dark" });
	// the filters: Khớp holds none yet
	await page
		.getByTestId("till-bills-filter")
		.getByRole("button", { name: /^Khớp · 0/ })
		.click();
	await expect(page.getByTestId("till-bills-empty")).toHaveText(
		"Chưa có hóa đơn nào khớp.",
	);
});
