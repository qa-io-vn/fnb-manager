// Delivery beside takeaway (ADR-078, C05 "Nhận món") in the build that pays online, since takeaway is prepaid (the
// project delivery-choice-light, 360 px light). The data is the demo world with `?payments=online&takeaway=on`, and
// `delivery=on` for three zones. ISTQB: a decision table of the options away from a table (takeaway offered x delivery
// offered): D-E5 "Giao hàng" disabled with "Chưa nhận giao hàng" where the store does not deliver; D-E6 "Giao hàng"
// chosen over "Mang đi", the delivery block in place of the pick-up time and the online ways, the order paid at the door
// and never online; each frame checked by the shared screen checks.
import {
	checkMiniAppScreen,
	expectPricesOnlyWhereAllowed,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import { watchCustomerPage } from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const NEAR = "abababab-0000-4000-8000-0000000000d1";
const NOW = new Date("2026-11-30T10:00:00+07:00");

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
}

function zone(page: Page, id: string) {
	return page.locator(`[data-testid=delivery-zone][data-zone-id="${id}"]`);
}

async function addCake(page: Page): Promise<void> {
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page.getByRole("button", { name: "Thêm Bánh chuối vào giỏ" }).click();
	await expect(page.getByTestId("cart-bar")).toBeVisible();
}

async function fillDelivery(page: Page, address: string): Promise<void> {
	await page.getByTestId("delivery-address").fill(address);
	await page.getByTestId("delivery-phone").fill("0912 345 678");
	await page.getByTestId("delivery-note").fill("Gọi trước khi tới");
}

test.describe("delivery beside takeaway (the build that pays online)", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, NOW);
	});

	async function toTakeawayCheckout(page: Page, search: string) {
		await page.goto(`./${search}`);
		await page.getByTestId("home-tile-takeaway").click();
		await addCake(page);
		await page.getByTestId("cart-bar").getByRole("button").click();
		await page.getByTestId("cart-continue").click();
		await expect(page.getByTestId("checkout")).toBeVisible();
	}

	test("D-E5: a store that does not deliver shows Giao hàng disabled with Chưa nhận giao hàng", async ({
		page,
	}) => {
		await toTakeawayCheckout(page, "?payments=online&takeaway=on");
		await expect(page.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"takeaway",
		);
		const option = page.getByTestId("fulfilment-delivery");
		await expect(option).toHaveAttribute("data-disabled", "true");
		await expect(option.getByRole("radio")).toBeDisabled();
		await expect(page.getByTestId("fulfilment-delivery-off")).toHaveText(
			"Chưa nhận giao hàng",
		);
		await checkOrderingScreen(page);
	});

	test("D-E6: Giao hàng chosen over Mang đi is paid at the door, never online", async ({
		page,
	}) => {
		await toTakeawayCheckout(page, "?payments=online&takeaway=on&delivery=on");
		await page.getByTestId("fulfilment-delivery").click();
		await expect(page.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"delivery",
		);
		await expect(page.getByTestId("checkout-pickup")).toHaveCount(0);
		await expect(page.locator("[data-testid=payment-method]")).toHaveCount(0);
		await zone(page, NEAR).click();
		await fillDelivery(page, "Tòa Mẫu A, căn 12.05");
		await expect(page.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"40000",
		);
		await checkOrderingScreen(page);
		await page.getByTestId("checkout-submit").click();
		const order = page.getByTestId("order");
		await expect(order).toHaveAttribute("data-status", "accepted");
		await expect(order).toHaveAttribute("data-payment", "unpaid");
		await expect(page.getByTestId("pay-step")).toHaveCount(0);
		expect(await till(page, "attempts")).toBe(0);
		await checkOrderingScreen(page);
	});
});
