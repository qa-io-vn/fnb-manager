import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	addDish,
	closeRounds,
	REVIEW_TABLE_DIR,
	scan,
	tableShop,
	toConfirm,
	toMenu,
} from "./site";

// Screens of the table build at 390 px for a visual review against the brand kit's prototypes (not a pixel gate): the
// day (12:00, the light palette) and the evening (19:00, past darkFrom: the dark palette whatever the phone says).
// The suite's own build is synthetic (e2e/fixtures/kit); a review build of a brand names its private files through
// ORDER_WEB_REVIEW_APP_CONFIG and ORDER_WEB_REVIEW_KIT, and ORDER_WEB_REVIEW_NAME names the folder.

const TIMES = {
	light: "2026-12-06T12:00:00+07:00",
	dark: "2026-12-06T19:00:00+07:00",
} as const;

async function shot(page: Page, scheme: string, name: string) {
	await page.waitForTimeout(300);
	await page.screenshot({
		path: join(REVIEW_TABLE_DIR, `${name}-${scheme}.png`),
		fullPage: true,
	});
}

for (const scheme of ["light", "dark"] as const) {
	test(`review screens, ${scheme}`, async ({ page }) => {
		const shop = tableShop();
		await closeRounds(shop);
		mkdirSync(REVIEW_TABLE_DIR, { recursive: true });
		await page.clock.setFixedTime(new Date(TIMES[scheme]));
		await scan(page, shop, 0);
		await expect(page.locator("html")).toHaveAttribute("data-scheme", scheme);
		await shot(page, scheme, "1-landing");
		await toMenu(page);
		await addDish(page, "Ốc hương xào bơ");
		await addDish(page, "Sò điệp nướng");
		await shot(page, scheme, "2-menu");
		await page.getByTestId("cart-bar-count").click();
		await expect(page.getByTestId("cart")).toBeVisible();
		await shot(page, scheme, "3-cart");
		await page.goto("/#/thuc-don");
		await toConfirm(page);
		await shot(page, scheme, "4-confirm");
		await page.getByTestId("confirm-submit").click();
		await expect(page.getByTestId("order")).toBeVisible();
		await shot(page, scheme, "5-status");
		await page.goto("/#/ban");
		await expect(page.getByTestId("tab-title")).toBeVisible();
		await shot(page, scheme, "6-tab");
		await page.getByTestId("call-open").click();
		await page
			.locator('[data-testid="call-reason"][data-reason="bill"]')
			.click();
		await expect(page.getByTestId("call-called")).toBeVisible();
		await page.screenshot({
			path: join(REVIEW_TABLE_DIR, `7-call-sheet-${scheme}.png`),
		});
	});
}
