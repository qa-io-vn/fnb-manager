// The iPOS bill step (ADR-079, the owner's Design 1 of 2026-11-30, screen 15) in the ordering build, the shop's build
// where a delivery is paid at the door (the delivery projects: 360 px light, 390 px dark and WebKit as an iPhone). The
// data is the demo world: `?delivery=free&till=ipos` gives store mau-1 one free zone and an iPOS till with the bill
// step; the test acts as the counter through the demo till (start, done, the bill saved, out, delivered) and as the
// nightly match (the stamps held, then credited).
// ISTQB: use case end to end (T-E1: a member orders a delivery, sees it is paid at the door, follows it to "Đang giao"
// with the stamps waiting for the bill, and sees the stamps credited once delivered), state transitions of the stamps'
// line (waiting → credited; held → credited), the gate seen from the customer's side (the order stays "Món xong, chờ
// giao" until the shop saves its bill), equivalence partition of the customer (T-E2: a visitor is told they have not
// joined), a takeaway at the same store (T-E3, review fix 1: offered in this build without online payment, paid at the
// counter when it is picked up, followed through the counter's steps to "Hoàn thành"), and each frame checked by the
// shared screen checks (targets of 44 px, axe, no horizontal overflow, no outbound link, no web storage, prices only in
// PriceText). With TILL_SHOTS_DIR set, the 360 px light project (made 390
// wide) and the 390 px dark project save screen 15 for the review.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	checkMiniAppScreen,
	expectNoHorizontalOverflow,
	expectPricesOnlyWhereAllowed,
	expectTargetsAtLeast44,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import { watchCustomerPage } from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const NOW = new Date("2026-11-30T10:00:00+07:00");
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

/** Screen 15 for the review: 390 px wide, light (from the 360 px light project) or dark (the 390 px dark project). */
async function keepTillScreen(page: Page, name: string): Promise<void> {
	const folder = process.env.TILL_SHOTS_DIR;
	const project = test.info().project.name;
	if (
		!folder ||
		(project !== "delivery-360-light" && project !== "delivery-390-dark")
	)
		return;
	mkdirSync(folder, { recursive: true });
	const size = page.viewportSize();
	await page.setViewportSize({ width: 390, height: 844 });
	// the order from its top: the state, the steps and the stamps
	await page.evaluate(() => window.scrollTo(0, 0));
	await page.waitForTimeout(300);
	const scheme = project === "delivery-390-dark" ? "dark" : "light";
	await page.screenshot({
		path: join(folder, `${name}-mini-app-${scheme}.png`),
	});
	if (size !== null) await page.setViewportSize(size);
}

/** A delivery of a black coffee to the one free zone, placed as the customer places it. */
async function orderDelivery(page: Page, search: string): Promise<void> {
	await page.goto(`./${search}`);
	await page.getByTestId("home-tile-menu").click();
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }).click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await page.getByTestId("cart-continue").click();
	await expect(page.getByTestId("checkout-delivery")).toBeVisible();
	// the store of the step is paid at the door: no other way to pay is offered
	await expect(page.getByTestId("checkout-delivery-pay")).toContainText(
		"Trả khi nhận hàng",
	);
	await expect(page.locator("[data-testid=payment-method]")).toHaveCount(0);
	await page.getByTestId("delivery-address").fill("Tòa Mẫu A, căn 12.05");
	await page.getByTestId("delivery-phone").fill("0912 345 678");
	await checkOrderingScreen(page);
	await page.getByTestId("checkout-submit").click();
	await expect(page.getByTestId("order")).toHaveAttribute(
		"data-status",
		"accepted",
	);
}

test.describe("the iPOS bill step, from the customer's side", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, NOW);
	});

	test("T-E1: a member's delivery: paid at the door, held until the bill, the stamps waiting, then credited once delivered", async ({
		page,
	}) => {
		await orderDelivery(page, "?delivery=free&till=ipos&member=1");
		const order = page.getByTestId("order");
		await expect(page.getByTestId("order-delivery-pay")).toHaveText(
			"Trả khi nhận hàng: tiền mặt hoặc chuyển khoản cho người giao.",
		);
		const line = page.getByTestId("order-stamps-line");
		await expect(line).toHaveAttribute("data-state", "waiting");
		await expect(line).toHaveText(
			"Dấu của đơn này vào Thẻ tích dấu sau khi giao xong và quán khớp hóa đơn.",
		);
		await expect(page.getByTestId("order-stamps-sub")).toHaveText(
			"Thường vài phút sau khi giao, chậm nhất sáng hôm sau. Bạn không cần đọc số điện thoại.",
		);
		await checkOrderingScreen(page);

		// made; "Bắt đầu giao" waits for the shop's iPOS bill
		await till(page, "act", "start");
		await till(page, "act", "done");
		expect(await till(page, "act", "ship")).toBe("ready");
		await expect(order).toHaveAttribute("data-status", "ready", POLLED);
		await expect(page.getByTestId("order-headline")).toHaveText(
			"Món xong rồi, sắp giao tới bạn",
		);
		expect(await till(page, "saveBill", "001234")).toBe(true);
		expect(await till(page, "act", "ship")).toBe("out_for_delivery");
		await expect(order).toHaveAttribute(
			"data-status",
			"out_for_delivery",
			POLLED,
		);
		await expect(page.getByTestId("order-headline")).toHaveText("Đang giao");
		await expect(line).toHaveAttribute("data-state", "waiting");
		// the customer never reads the bill
		await expect(page.getByTestId("order")).not.toContainText("001234");
		await checkOrderingScreen(page);
		await keepTillScreen(page, "15-customer-order-stamps");

		await till(page, "act", "deliver");
		await expect(order).toHaveAttribute("data-status", "completed", POLLED);
		await expect(line).toHaveAttribute("data-state", "credited", POLLED);
		await expect(line).toHaveText("Đã cộng 1 dấu vào Thẻ tích dấu.");
		await expect(page.getByTestId("order-stamps-sub")).toHaveCount(0);
		await checkOrderingScreen(page);
	});

	test("T-E1b: a bill the nightly match flags holds the stamps until the shop confirms them", async ({
		page,
	}) => {
		await orderDelivery(page, "?delivery=free&till=ipos&member=1");
		await till(page, "act", "start");
		await till(page, "act", "done");
		await till(page, "saveBill", "001234");
		await till(page, "act", "ship");
		await till(page, "act", "deliver");
		await till(page, "matchBill", "held");
		const line = page.getByTestId("order-stamps-line");
		await expect(line).toHaveAttribute("data-state", "held", POLLED);
		await expect(line).toHaveText(
			"Quán đang đối chiếu hóa đơn của đơn này. Dấu vào Thẻ tích dấu khi quán xác nhận.",
		);
		await checkOrderingScreen(page);
	});

	test("T-E3: a member's takeaway: offered without online payment, paid at the counter on pick-up, followed to Hoàn thành", async ({
		page,
	}) => {
		await page.goto("./?takeaway=on&till=ipos&member=1");
		const tile = page.getByTestId("home-tile-takeaway");
		await expect(tile).toContainText("Mang đi");
		await tile.click();
		await expect(page.getByTestId("ordering-menu")).toBeVisible();
		await page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }).click();
		await page.getByTestId("cart-bar").getByRole("button").click();
		await expect(page.getByTestId("cart-takeaway")).toHaveText(
			"Mang đi · Lấy tại quầy",
		);
		await page.getByTestId("cart-continue").click();
		await expect(page.getByTestId("checkout")).toBeVisible();
		// the counter is the only way, chosen, worded for the pick-up; nothing online is offered or promised
		const ways = page.locator("[data-testid=payment-method]");
		await expect(ways).toHaveCount(1);
		await expect(ways.first()).toHaveAttribute("data-method", "counter");
		await expect(ways.first()).toHaveAttribute("data-selected", "true");
		await expect(ways.first()).toContainText(
			"Trả khi đến lấy món: tiền mặt, thẻ hoặc chuyển khoản.",
		);
		await expect(page.getByTestId("checkout-takeaway-at-counter")).toHaveText(
			"Quán nhận đơn và pha ngay. Bạn trả tiền tại quầy khi đến lấy món.",
		);
		await expect(page.getByTestId("checkout-takeaway-prepaid")).toHaveCount(0);
		await checkOrderingScreen(page);
		await page.getByTestId("checkout-pickup-change").click();
		await expect(page.getByTestId("pickup-prepay")).toHaveAttribute(
			"data-pay",
			"counter",
		);
		await expect(page.getByTestId("pickup-prepay")).toHaveText(
			"Trả tiền tại quầy khi lấy món. Quán pha kịp giờ bạn chọn.",
		);
		await page.getByTestId("pickup-asap").click();
		await page.getByTestId("pickup-continue").click();
		const submit = page.getByTestId("checkout-submit");
		await expect(submit).toBeEnabled();
		await expect(submit).toContainText("Đặt món");
		await checkOrderingScreen(page);
		await submit.click();

		const order = page.getByTestId("order");
		await expect(order).toHaveAttribute("data-status", "accepted");
		await expect(order).toHaveAttribute("data-payment", "unpaid");
		await expect(page.getByTestId("pay-step")).toHaveCount(0);
		await expect(page.getByTestId("order-takeaway-pay")).toHaveText(
			"Trả tại quầy khi lấy món: tiền mặt, thẻ hoặc chuyển khoản.",
		);
		const line = page.getByTestId("order-stamps-line");
		await expect(line).toHaveAttribute("data-state", "waiting");
		await expect(line).toHaveText(
			"Dấu của đơn này vào Thẻ tích dấu sau khi bạn nhận đơn và quán khớp hóa đơn.",
		);
		await checkOrderingScreen(page);

		// the counter: started unpaid, made; "Hoàn thành" waits for the bill and the money taken at the till
		await till(page, "act", "start");
		await till(page, "act", "done");
		expect(await till(page, "act", "complete")).toBe("ready");
		await expect(order).toHaveAttribute("data-status", "ready", POLLED);
		expect(await till(page, "saveBill", "001235")).toBe(true);
		await till(page, "act", "pay");
		expect(await till(page, "act", "complete")).toBe("completed");
		await expect(order).toHaveAttribute("data-status", "completed", POLLED);
		await expect(order).toHaveAttribute("data-payment", "paid");
		await expect(page.getByTestId("order-takeaway-pay")).toHaveCount(0);
		await expect(line).toHaveAttribute("data-state", "credited", POLLED);
		await expect(line).toHaveText("Đã cộng 1 dấu vào Thẻ tích dấu.");
		// the customer never reads the bill, and the shop's till issues its invoice (no company invoice of the app's)
		await expect(order).not.toContainText("001235");
		await expect(page.getByTestId("order-invoice-till")).toHaveText(
			"Hóa đơn của đơn này do máy tính tiền của quán xuất. Cần hóa đơn công ty, bạn hỏi nhân viên ở quầy.",
		);
		await expect(page.getByTestId("order-invoice-ask")).toHaveCount(0);
		await checkOrderingScreen(page);
	});

	test("T-E2: a visitor is told they have not joined the stamp card, and nothing more", async ({
		page,
	}) => {
		await orderDelivery(page, "?delivery=free&till=ipos");
		const line = page.getByTestId("order-stamps-line");
		await expect(line).toHaveAttribute("data-state", "not_member");
		await expect(line).toHaveText(
			"Bạn chưa tham gia Thẻ tích dấu, nên đơn này chưa được tích dấu.",
		);
		await checkOrderingScreen(page);
	});
});
