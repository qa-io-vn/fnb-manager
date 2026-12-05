import { expect, type Page, test } from "@playwright/test";
import {
	addToBasket,
	fillDetails,
	openShop,
	seededShop,
	toConfirm,
} from "./support/site";

// No screen of the flow scrolls sideways on a phone of 360 or 390 px (the project names the width).

async function noOverflow(page: Page, screen: string) {
	const widths = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		view: window.innerWidth,
	}));
	expect(widths.scroll, `${screen} scrolls sideways`).toBeLessThanOrEqual(
		widths.view,
	);
}

test("landing, menu, basket, details and confirm fit the width", async ({
	page,
}) => {
	const shop = seededShop();
	await openShop(page, shop);
	await noOverflow(page, "landing");
	await page.getByTestId("landing-menu").click();
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await noOverflow(page, "menu");
	await addToBasket(page, "Cà phê sữa");
	await page.getByTestId("cart-bar-count").click();
	await expect(page.getByTestId("cart")).toBeVisible();
	await noOverflow(page, "basket");
	await page.getByTestId("cart-continue").click();
	await expect(page.getByTestId("details")).toBeVisible();
	await noOverflow(page, "details");
	await fillDetails(page, shop.farZone.name);
	await toConfirm(page).catch(() => undefined);
	await expect(page.getByTestId("confirm")).toBeVisible();
	await noOverflow(page, "confirm");
});
