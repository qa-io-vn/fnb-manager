// Delivery (ADR-078; C05 "Giao hàng", C06, C14) in the ordering build without online payment, the shop's build where
// a delivery is paid at the door (the delivery projects: 360 px light, 390 px dark and WebKit as an iPhone); beside
// takeaway in the build that pays online, see ordering-delivery-choice.spec.ts. The data is the demo world:
// `?delivery=on` gives store mau-1 three zones (Khu gần 15 000 free from 150 000; Khu giữa free with a minimum of
// 60 000; Khu xa 25 000 with a minimum of 80 000), `?delivery=free` one free zone; the test acts as the counter through
// the demo till.
// ISTQB: use cases end to end (D-E1 choose a zone, fill the fields, order, follow the order to "Đang giao" and "Đã
// giao"; D-E3 the owner's single free zone), boundary of the minimum (D-E2), error guessing (the fields say what is
// wrong before sending; D-E4 deliveries paused while the customer is on C05; markup in the address shown as text), the
// save tick (D-E5: unticked by default, kept when ticked, forgotten when unticked), a paid delivery that fails (D-E6:
// the money handed back, the inbox naming the amount), and each frame checked by the shared screen checks (targets
// of 44 px, axe, no horizontal overflow, no outbound link, no web storage, prices only in PriceText). With
// DELIVERY_SCREENS_DIR set, the 360 px light project also saves the screens for review.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	checkMiniAppScreen,
	expectNoHorizontalOverflow,
	expectPricesOnlyWhereAllowed,
	expectTargetsAtLeast44,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import {
	keepReviewScreen,
	nativeStorageKeys,
	watchCustomerPage,
} from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const ZONES = "?delivery=on";
const FREE = "?delivery=free";
const NEAR = "dddddddd-0000-4000-8000-0000000000d1";
const MIDDLE = "dddddddd-0000-4000-8000-0000000000d2";
const FAR = "dddddddd-0000-4000-8000-0000000000d3";
const NOW = new Date("2026-11-30T10:00:00+07:00");
const MEMORY_KEY = "fnb.delivery-details";
/** a poll of the order is every 3 seconds: a change is seen within two */
const POLLED = { timeout: 8000 };

async function till(
	page: Page,
	method: string,
	...args: unknown[]
): Promise<unknown> {
	return page.evaluate(
		({ name, method, args }) => {
			const target = (
				window as unknown as Record<
					string,
					Record<string, (...a: unknown[]) => unknown>
				>
			)[name];
			if (target === undefined) throw new Error("no demo till on the page");
			return target[method]?.(...args);
		},
		{ name: TILL, method, args },
	);
}

async function checkOrderingScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectPricesOnlyWhereAllowed(page, { allowed: true });
	await expectNoHorizontalOverflow(page);
	await expectTargetsAtLeast44(page);
}

/**
 * Saves a screen for review when DELIVERY_SCREENS_DIR is set, from the 360 px light project only: the phone made as tall
 * as the screen's scrolling content, so the whole screen is in one picture, then given its size back.
 */
async function keepScreen(page: Page, name: string): Promise<void> {
	const folder = process.env.DELIVERY_SCREENS_DIR;
	const size = page.viewportSize();
	if (
		!folder ||
		size === null ||
		test.info().project.name !== "delivery-360-light"
	)
		return;
	mkdirSync(folder, { recursive: true });
	const height = await page.evaluate(() =>
		Math.max(
			...[...document.querySelectorAll("*")].map(
				(element) => element.scrollHeight,
			),
		),
	);
	await page.setViewportSize({
		width: size.width,
		height: Math.min(height + 120, 4000),
	});
	await page.evaluate(() => window.scrollTo(0, 0));
	await page.screenshot({ path: join(folder, name) });
	await page.setViewportSize(size);
}

function zone(page: Page, id: string) {
	return page.locator(`[data-testid=delivery-zone][data-zone-id="${id}"]`);
}

async function addCake(page: Page): Promise<void> {
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page.getByRole("button", { name: "Thêm Bánh chuối vào giỏ" }).click();
	await expect(page.getByTestId("cart-bar")).toBeVisible();
}

async function toCheckout(page: Page, search: string): Promise<void> {
	await page.goto(`./${search}`);
	await page.getByTestId("home-tile-menu").click();
	await expect(page.getByTestId("delivery-banner")).toHaveText(
		"Giao hàng tận nơi",
	);
	await addCake(page);
	await checkOrderingScreen(page);
	await page.getByTestId("cart-bar").getByRole("button").click();
	await expect(page.getByTestId("cart-delivery")).toHaveText(
		"Giao hàng · Giao tới địa chỉ của bạn",
	);
	await checkOrderingScreen(page);
	await page.getByTestId("cart-continue").click();
	await expect(page.getByTestId("checkout-delivery")).toBeVisible();
	await expect(page.getByTestId("checkout-total")).toHaveAttribute(
		"data-price",
		"25000",
	);
}

async function fillDelivery(page: Page, address: string): Promise<void> {
	await page.getByTestId("delivery-address").fill(address);
	await page.getByTestId("delivery-phone").fill("0912 345 678");
	await page.getByTestId("delivery-note").fill("Gọi trước khi tới");
}

test.describe("delivery, paid at the door", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, NOW);
	});

	test("D-E1: the fields say what is wrong first; a zone, the fields, the order, then Đang giao and Đã giao", async ({
		page,
	}) => {
		await toCheckout(page, ZONES);
		await expect(page.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"delivery",
		);
		await expect(page.locator("[data-testid=delivery-zone]")).toHaveCount(3);
		await expect(page.getByTestId("delivery-name")).toHaveValue("Khách thử");
		await expect(page.getByTestId("checkout-delivery-pay")).toContainText(
			"Trả khi nhận hàng",
		);
		await expect(page.locator("[data-testid=payment-method]")).toHaveCount(0);
		await checkOrderingScreen(page);

		// nothing filled: the zone, the address and the phone say so, and the zone takes the focus
		const submit = page.getByTestId("checkout-submit");
		await expect(submit).toBeEnabled();
		await submit.click();
		await expect(page.getByTestId("delivery-zone-error")).toHaveText(
			"Bạn chọn khu vực giao.",
		);
		await expect(page.getByTestId("delivery-address-error")).toHaveText(
			"Bạn nhập địa chỉ nhận hàng.",
		);
		await expect(page.getByTestId("delivery-receiverPhone-error")).toHaveText(
			"Bạn nhập số điện thoại người nhận.",
		);
		await expect(zone(page, NEAR).getByRole("radio")).toBeFocused();
		await checkOrderingScreen(page);
		expect(await till(page, "placements")).toBe(0);

		await zone(page, NEAR).click();
		await expect(zone(page, NEAR)).toHaveAttribute("data-selected", "true");
		await expect(page.getByTestId("checkout-fee")).toHaveAttribute(
			"data-price",
			"15000",
		);
		await expect(page.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"40000",
		);
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await page.getByTestId("delivery-phone").fill("028 3800 0318");
		await page.getByTestId("delivery-note").focus();
		await expect(
			page.getByTestId("delivery-receiverPhone-error"),
		).toContainText("Số này chưa đúng.");
		await page.getByTestId("delivery-phone").fill("0912 345 678");
		await page.getByTestId("delivery-note").focus();
		await expect(page.getByTestId("delivery-receiverPhone-error")).toHaveCount(
			0,
		);
		// "Lưu thông tin giao cho lần sau" is unticked by default
		await expect(page.getByTestId("delivery-save")).not.toBeChecked();
		await checkOrderingScreen(page);
		await keepScreen(page, "customer-checkout-delivery.png");

		await submit.click();
		const order = page.getByTestId("order");
		await expect(order).toHaveAttribute("data-status", "accepted");
		await expect(order).toHaveAttribute("data-payment", "unpaid");
		await expect(page.getByTestId("order-headline")).toHaveText(
			"Quán đã nhận đơn giao hàng",
		);
		await expect(page.getByTestId("order-delivery-zone")).toHaveText(
			"Giao hàng · Khu gần",
		);
		await expect(page.getByTestId("order-delivery-receiver")).toHaveText(
			"Khách thử · 0912 345 678",
		);
		await expect(page.getByTestId("order-fee")).toHaveAttribute(
			"data-price",
			"15000",
		);
		await checkOrderingScreen(page);
		expect(await till(page, "placements")).toBe(1);
		expect(await nativeStorageKeys(page)).not.toContain(MEMORY_KEY);

		await till(page, "act", "start");
		await till(page, "act", "done");
		await till(page, "act", "ship");
		await expect(order).toHaveAttribute(
			"data-status",
			"out_for_delivery",
			POLLED,
		);
		await expect(page.getByTestId("order-headline")).toHaveText("Đang giao");
		await expect(page.getByTestId("order-delivery-eta")).toContainText(
			"Dự kiến giao lúc",
		);
		await checkOrderingScreen(page);
		await keepScreen(page, "customer-order-out-for-delivery.png");

		await till(page, "act", "deliver");
		await expect(order).toHaveAttribute("data-status", "completed", POLLED);
		await expect(page.getByTestId("order-headline")).toHaveText("Đã giao");
		await checkOrderingScreen(page);
	});

	test("D-E2: a zone the basket is under tells its minimum and does not send", async ({
		page,
	}) => {
		await toCheckout(page, ZONES);
		await zone(page, FAR).click();
		const notice = page.getByTestId("checkout-below-minimum");
		await expect(notice).toContainText("Đơn giao tới Khu xa tối thiểu");
		await expect(notice.locator("[data-price]")).toHaveAttribute(
			"data-price",
			"80000",
		);
		await expect(page.getByTestId("checkout-submit")).toBeDisabled();
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await checkOrderingScreen(page);
		await keepScreen(page, "customer-checkout-min-order.png");
		// the free zone with its own minimum: still under it; then a zone without one
		await zone(page, MIDDLE).click();
		await expect(notice).toContainText("Đơn giao tới Khu giữa tối thiểu");
		await zone(page, NEAR).click();
		await expect(notice).toHaveCount(0);
		await expect(page.getByTestId("checkout-submit")).toBeEnabled();
		expect(await till(page, "placements")).toBe(0);
	});

	test("D-E3: the owner's single free zone is a fixed line with Miễn phí giao; markup in the address stays text", async ({
		page,
	}) => {
		let dialogs = 0;
		page.on("dialog", (dialog) => {
			dialogs += 1;
			void dialog.dismiss();
		});
		await toCheckout(page, FREE);
		await expect(page.locator("[data-testid=delivery-zone]")).toHaveCount(0);
		const fixed = page.getByTestId("delivery-zone-fixed");
		await expect(fixed).toContainText("Trong khu");
		await expect(fixed.getByTestId("delivery-zone-fee")).toHaveText(
			"Miễn phí giao",
		);
		await expect(fixed.getByTestId("delivery-zone-free-from")).toHaveCount(0);
		await expect(fixed.getByTestId("delivery-zone-minimum")).toHaveCount(0);
		await expect(page.getByTestId("checkout-delivery-fee")).toHaveAttribute(
			"data-free",
			"true",
		);
		await expect(page.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"25000",
		);
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await checkOrderingScreen(page);
		await keepScreen(page, "customer-checkout-single-free-zone.png");

		await page
			.getByTestId("delivery-address")
			.fill("<img src=x onerror=alert(1)>");
		await page.getByTestId("checkout-submit").click();
		await expect(page.getByTestId("order")).toBeVisible();
		await expect(page.getByTestId("order-delivery-address")).toHaveText(
			"<img src=x onerror=alert(1)>",
		);
		await expect(page.locator("img[src=x]")).toHaveCount(0);
		await expect(page.getByTestId("order-delivery-fee")).toHaveText(
			"Phí giao hàngMiễn phí giao",
		);
		await checkOrderingScreen(page);
		expect(dialogs).toBe(0);
	});

	test("D-E4: deliveries paused while the customer is on C05 show Chưa nhận giao hàng and the reason, and do not send", async ({
		page,
	}) => {
		await toCheckout(page, ZONES);
		await zone(page, NEAR).click();
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await expect(page.getByTestId("checkout-submit")).toBeEnabled();
		await till(page, "setDeliveryOrdering", "paused");
		// the zone changes: the basket is checked again, with delivery's state now
		await zone(page, MIDDLE).click();
		await expect(page.getByTestId("fulfilment-delivery-off")).toHaveText(
			"Chưa nhận giao hàng · Quán tạm dừng nhận đơn giao hàng, bạn thử lại sau ít phút.",
		);
		await expect(page.getByTestId("checkout-submit")).toBeDisabled();
		await checkOrderingScreen(page);
		expect(await till(page, "placements")).toBe(0);
	});

	test("D-E5: ticked, the details are kept on the phone and fill the next delivery; unticked, they are forgotten", async ({
		page,
	}) => {
		await toCheckout(page, FREE);
		await fillDelivery(page, "Tòa Mẫu B, căn 3.01");
		await page.getByTestId("delivery-save").check();
		await page.getByTestId("checkout-submit").click();
		const order = page.getByTestId("order");
		await expect(order).toBeVisible();
		expect(await nativeStorageKeys(page)).toContain(MEMORY_KEY);
		// the first delivery is delivered, so no order in progress shares the bottom with the basket bar
		for (const action of ["start", "done", "ship", "deliver"])
			await till(page, "act", action);
		await expect(order).toHaveAttribute("data-status", "completed", POLLED);
		await page.getByTestId("order-again").click();
		await expect(page.getByTestId("active-order-strip")).toHaveCount(0);
		await addCake(page);
		await page.getByTestId("cart-bar").getByRole("button").click();
		await page.getByTestId("cart-continue").click();
		await expect(page.getByTestId("delivery-address")).toHaveValue(
			"Tòa Mẫu B, căn 3.01",
		);
		await expect(page.getByTestId("delivery-save")).toBeChecked();
		await page.getByTestId("delivery-save").uncheck();
		expect(await nativeStorageKeys(page)).not.toContain(MEMORY_KEY);
		await checkOrderingScreen(page);
	});

	test("D-E6: a delivery paid at the door that fails says the money is handed back; the inbox names the amount", async ({
		page,
	}) => {
		await toCheckout(page, FREE);
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await page.getByTestId("checkout-submit").click();
		const order = page.getByTestId("order");
		await expect(order).toHaveAttribute("data-status", "accepted");
		for (const action of ["start", "done", "ship", "pay"])
			await till(page, "act", action);
		await till(page, "failDelivery", "refused");
		await expect(order).toHaveAttribute(
			"data-payment",
			"refund_pending",
			POLLED,
		);
		await expect(page.getByTestId("order-headline")).toHaveText(
			"Giao không thành công",
		);
		await expect(page.getByTestId("order-delivery-refund")).toHaveText(
			"Quán hoàn tiền cho bạn theo cách bạn đã trả.",
		);
		await checkOrderingScreen(page);
		// the inbox, reached in the app (a reload would start the demo world again)
		await page
			.getByRole("navigation")
			.getByText("Trang chủ", { exact: true })
			.click();
		await page.getByTestId("inbox-bell").click();
		const row = page.locator(
			"[data-testid=inbox-row][data-kind=order_delivery_failed]",
		);
		await expect(row).toContainText("Người nhận đã không nhận đơn.");
		await expect(row.locator("[data-price]")).toHaveAttribute(
			"data-price",
			"25000",
		);
		await checkOrderingScreen(page);
	});
});

// Phase 1 of the owner's plan (2026-11-30), on the delivery projects: C9 the home of a store that delivers, C14 delivery
// following the store's polled state (the menu and C05), C11 "Gọi cho quán" where a delivery needs the shop. With
// REVIEW_SCREENS_DIR set, the light and dark projects also save these screens at 390 px for review.
test.describe("the owner's delivery, phase 1", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, NOW);
		// the clipboard of the test browser: what the app copies is kept on the page
		await page.addInitScript(() => {
			const kept: string[] = [];
			Object.assign(window, { __COPIED__: kept });
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: {
					writeText: (text: string) => {
						kept.push(text);
						return Promise.resolve();
					},
				},
			});
		});
	});

	test("C9: a store that delivers and has no tables: Giao tận nơi first, no table promise, the tile opens the menu with delivery", async ({
		page,
	}) => {
		await page.goto("./?delivery=free&tables=none");
		const tile = page.getByTestId("home-tile-delivery");
		await expect(tile).toContainText("Giao tận nơi");
		await expect(tile).toContainText("Trong khu · Miễn phí giao");
		await expect(page.getByTestId("home-tile-table")).toHaveCount(0);
		await expect(page.getByTestId("hero-line")).toHaveText(
			"Đặt món trong ứng dụng, quán giao tận nơi.",
		);
		await expect(page.getByTestId("home")).not.toContainText("Quét mã");
		await checkOrderingScreen(page);
		await keepReviewScreen(page, "home-delivery");
		await tile.click();
		await expect(page.getByTestId("delivery-banner")).toHaveText(
			"Giao hàng tận nơi",
		);
		await checkOrderingScreen(page);
	});

	test("C9: beside the table's tile where the store takes table orders; a pause shows on the delivery tile", async ({
		page,
	}) => {
		await page.goto(`./${ZONES}&ordering=paused`);
		const tiles = page.getByTestId("home-tiles").getByRole("button");
		await expect(tiles).toHaveCount(3);
		await expect(tiles.nth(0)).toHaveAttribute(
			"data-testid",
			"home-tile-delivery",
		);
		await expect(tiles.nth(1)).toHaveAttribute(
			"data-testid",
			"home-tile-table",
		);
		await expect(page.getByTestId("home-tile-delivery")).toContainText(
			"3 khu vực · Có phí giao",
		);
		await expect(page.getByTestId("home-tile-delivery-hold")).toHaveText(
			"Tạm dừng nhận đơn giao",
		);
		await checkOrderingScreen(page);
		await keepReviewScreen(page, "home-delivery-tables-paused");
	});

	test("C14: opened before the store opened, deliveries open with the store; on C05 a pause disables Đặt món and its end enables it", async ({
		page,
	}) => {
		await page.goto("./?delivery=free&tables=none&ordering=closed_now");
		await page.getByTestId("closed-menu").click();
		await expect(page.getByTestId("ordering-closed")).toBeVisible();
		await expect(page.getByTestId("menu-item-add")).toHaveCount(0);
		// the store opens at 07:00: the version poll says so, no new read of the menu
		await till(page, "setOrdering", null);
		await expect(page.getByTestId("ordering-closed")).toHaveCount(0, POLLED);
		await expect(page.getByTestId("delivery-banner")).toBeVisible();
		await addCake(page);
		await page.getByTestId("cart-bar").getByRole("button").click();
		await page.getByTestId("cart-continue").click();
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		const submit = page.getByTestId("checkout-submit");
		await expect(submit).toBeEnabled();
		// the store pauses while the customer confirms: seen by the poll, without a tap
		await till(page, "setOrdering", "paused");
		await expect(page.getByTestId("fulfilment-delivery-off")).toHaveText(
			"Chưa nhận giao hàng · Quán tạm dừng nhận đơn giao hàng, bạn thử lại sau ít phút.",
			POLLED,
		);
		await expect(submit).toBeDisabled();
		await checkOrderingScreen(page);
		await keepReviewScreen(page, "checkout-delivery-paused");
		await till(page, "setOrdering", null);
		await expect(submit).toBeEnabled(POLLED);
		expect(await till(page, "placements")).toBe(0);
	});

	test("C11: Gọi cho quán on C06 for a delivery and under a refusal on C05 copies the shop's number; nothing opens a call", async ({
		page,
	}) => {
		await toCheckout(page, FREE);
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await expect(page.getByTestId("checkout-submit")).toBeEnabled();
		// the shop switched paying at the door off: nothing to change in the app, so the shop's number is offered
		await till(page, "setCounterPayment", false);
		await page.getByTestId("checkout-submit").click();
		const problem = page.getByTestId("checkout-problem");
		await expect(problem).toHaveAttribute(
			"data-problem",
			"payment_not_allowed",
		);
		await expect(problem.getByTestId("checkout-call-shop")).toHaveText(
			"Gọi cho quán",
		);
		await checkOrderingScreen(page);
		await keepReviewScreen(page, "checkout-call-shop");
		await problem.getByTestId("checkout-call-shop").click();
		await expect(page.getByTestId("sheet-phone-number")).toHaveText(
			"0900 000 321",
		);
		await page
			.getByTestId("sheet-phone")
			.getByRole("button", { name: /Đóng/ })
			.click();
		// the shop switches it on again: the poll on C05 sees it and the basket is checked again
		await till(page, "setCounterPayment", true);
		await expect(page.getByTestId("checkout-submit")).toBeEnabled(POLLED);
		await page.getByTestId("checkout-submit").click();
		await expect(page.getByTestId("order")).toBeVisible();
		await expect(page.getByTestId("order-call-shop")).toHaveText(
			"Gọi cho quán",
		);
		await keepReviewScreen(page, "order-delivery-actions");
		await page.getByTestId("order-call-shop").click();
		const sheet = page.getByTestId("sheet-phone");
		await expect(sheet.getByTestId("sheet-phone-number")).toHaveText(
			"0900 000 321",
		);
		await sheet.getByTestId("copy-action").click();
		await expect(sheet.getByTestId("copy-result")).toHaveText("Đã sao chép");
		expect(
			await page.evaluate(
				() => (window as unknown as { __COPIED__: string[] }).__COPIED__,
			),
		).toEqual(["0900000321"]);
		await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
		await checkOrderingScreen(page);
		await keepReviewScreen(page, "order-call-shop");
	});
});
