// Deep dive C12 on the ordering build (VITE_ORDERING=on), in the ordering projects: light, dark and WebKit (the file
// name ends in ordering.spec.ts, which those projects run). Design spec 6.1 item 1: with an order open, the strip above
// the tabs hides on the menu while the basket bar shows, and the basket bar carries the order on its left, opening
// C06. Adding the first item used to show three bars for a moment and log "at most 2 bars … found 3", because the
// strip said its new height only through a ResizeObserver; the shell now owns the swap. ISTQB: a state transition
// (order open → menu → first item → the order on the basket bar → C06) and error guessing for the console error.
import {
	checkMiniAppScreen,
	expectPricesOnlyWhereAllowed,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, test } from "@playwright/test";
import { watchCustomerPage } from "./customer-checks";

const TABLE = "?store=mau-1&src=table&t=demo-table-12";

test.beforeEach(async ({ page }) => {
	await watchCustomerPage(page, null);
});

test("an open order moves from the strip to the basket bar with the first item, with two bars and no error", async ({
	page,
}) => {
	const barErrors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error" && message.text().includes("bars"))
			barErrors.push(message.text());
	});
	await page.goto(`./${TABLE}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	const add = page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" });
	await add.click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await page.getByTestId("cart-continue").click();
	const submit = page.getByTestId("checkout-submit");
	await expect(submit).toBeEnabled();
	await submit.click();
	await expect(page.getByTestId("order")).toBeVisible();

	await page
		.getByRole("navigation")
		.getByText("Thực đơn", { exact: true })
		.click();
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	const strip = page.getByTestId("active-order-strip");
	await expect(strip).toBeVisible();
	const orderId = await strip.getAttribute("data-order-id");

	await add.click();
	const bar = page.getByTestId("cart-bar");
	await expect(bar).toBeVisible();
	await expect(page.getByTestId("above-tabs")).toBeHidden();
	const link = bar.getByRole("link");
	await expect(link).toHaveAttribute("data-order-id", orderId ?? "");
	await expect(link).toHaveAccessibleName(
		/^Đơn #\d+\s*,\s*Mời thanh toán tại quầy$/,
	);
	await expect(bar.getByRole("button")).toHaveCount(1);
	// beside the order, the basket's words stack: the order, the count and total, and "Xem giỏ" never overlap or clip
	await expect(bar.getByRole("button")).toHaveAttribute(
		"data-layout",
		"stacked",
	);
	const layout = await bar.evaluate((element) => {
		const parts = [
			element.querySelector('[data-testid="cart-bar-order"]'),
			...element.querySelectorAll("button[data-layout] > span"),
		].filter((part): part is Element => part !== null);
		const boxes = parts.map((part) => part.getBoundingClientRect());
		const overlapping = boxes.flatMap((box, index) =>
			boxes
				.slice(index + 1)
				.filter(
					(other) =>
						box.left < other.right - 0.5 &&
						other.left < box.right - 0.5 &&
						box.top < other.bottom - 0.5 &&
						other.top < box.bottom - 0.5,
				)
				.map(() => index),
		);
		const clipped = parts
			.slice(1)
			.filter((part) => part.scrollWidth > part.clientWidth + 1).length;
		return { parts: parts.length, overlapping, clipped };
	});
	expect(layout).toEqual({ parts: 3, overlapping: [], clipped: 0 });
	await expect(page.getByTestId("shell")).toHaveAttribute(
		"data-bottom-bars",
		"2",
	);
	// the bar is whole on a phone: the order and the basket side by side, nothing cut off under the tab bar
	const barBox = await bar.boundingBox();
	const tabsBox = await page.locator(".zaui-bottom-navigation").boundingBox();
	expect((barBox?.y ?? 0) + (barBox?.height ?? 0)).toBeLessThanOrEqual(
		(tabsBox?.y ?? 0) + 1,
	);
	await checkMiniAppScreen(page);
	await expectPricesOnlyWhereAllowed(page, { allowed: true });
	expect(barErrors).toEqual([]);

	await link.click();
	await expect(page.getByTestId("order")).toBeVisible();
	await expect(page.getByTestId("ordering-menu")).toHaveCount(0);
});
