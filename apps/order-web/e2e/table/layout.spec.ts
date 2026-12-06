import { expect, type Page, test } from "@playwright/test";
import {
	addDish,
	closeRounds,
	placeRound,
	scan,
	tableShop,
	toConfirm,
	toMenu,
} from "./site";

// No screen of the table flow scrolls sideways on a phone of 360 or 390 px.

async function noOverflow(page: Page, screen: string) {
	const widths = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		view: window.innerWidth,
	}));
	expect(widths.scroll, `${screen} scrolls sideways`).toBeLessThanOrEqual(
		widths.view,
	);
}

for (const width of [360, 390] as const) {
	test(`no screen scrolls sideways at ${width} px`, async ({ page }) => {
		const shop = tableShop();
		await closeRounds(shop);
		await page.setViewportSize({ width, height: 800 });
		await scan(page, shop, 0);
		await noOverflow(page, "landing");
		await toMenu(page);
		await noOverflow(page, "menu");
		await addDish(page, "Ốc hương xào bơ");
		await toConfirm(page);
		await noOverflow(page, "confirm");
		await page.goto("/#/gio-hang");
		await expect(page.getByTestId("cart")).toBeVisible();
		await noOverflow(page, "cart");
		await placeRound(page, ["Trà tắc"]);
		await noOverflow(page, "round");
		await page.goto("/#/ban");
		await expect(page.getByTestId("tab-title")).toBeVisible();
		await noOverflow(page, "tab");
		await page.getByTestId("call-open").last().click();
		await expect(page.getByTestId("call-sheet")).toBeVisible();
		await noOverflow(page, "call sheet");
	});
}
