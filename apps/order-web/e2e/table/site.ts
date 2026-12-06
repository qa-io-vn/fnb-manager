import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { connect } from "../support/seed";
import { TABLE_SEEDED_FILE, TABLE_SITE_PORT } from "./ports";
import type { SeededTableShop } from "./seed";

// What the table specs share: the seeded shop (or the reason the suite is skipped), the database, and the guest's
// steps: scan a card, add dishes, place a round.

export function tableShop(): SeededTableShop {
	const seeded = JSON.parse(
		readFileSync(
			join(import.meta.dirname, "..", ".cache", TABLE_SEEDED_FILE),
			"utf8",
		),
	) as { readonly skip: string | null; readonly shop?: SeededTableShop };
	test.skip(seeded.skip !== null, seeded.skip ?? "");
	if (seeded.shop === undefined) throw new Error("no table shop was seeded");
	return seeded.shop;
}

export function database() {
	const url = process.env.ORDER_WEB_DATABASE_URL;
	if (url === undefined || url === "")
		throw new Error("ORDER_WEB_DATABASE_URL is not set");
	return connect(url);
}

export const REVIEW_TABLE_DIR = join(
	import.meta.dirname,
	"..",
	"..",
	"test-results",
	process.env.ORDER_WEB_REVIEW_NAME ?? "review-table-synthetic",
);

export function cardLink(shop: SeededTableShop, table = 0): string {
	const card = shop.tables[table];
	if (card === undefined) throw new Error(`no table ${table}`);
	return `/#/s/${shop.storeCode}?t=${card.token}`;
}

/** Scans a table's card: the landing names the table. */
export async function scan(
	page: Page,
	shop: SeededTableShop,
	table = 0,
): Promise<void> {
	await page.goto(cardLink(shop, table));
	await expect(page.getByTestId("landing-table")).toContainText(
		shop.tables[table]?.label ?? "",
	);
}

export async function toMenu(page: Page): Promise<void> {
	await page.getByTestId("landing-menu").click();
	await expect(page.getByTestId("menu-item").first()).toBeVisible();
}

export async function addDish(page: Page, name: string): Promise<void> {
	const item = page.getByTestId("menu-item").filter({ hasText: name });
	await item.getByTestId("menu-item-add").click();
	await expect(page.getByTestId("cart-bar-count")).toBeVisible();
}

export async function toConfirm(page: Page): Promise<void> {
	await page.getByTestId("cart-bar-count").click();
	await expect(page.getByTestId("cart")).toBeVisible();
	await page.getByTestId("cart-continue").click();
	await expect(page.getByTestId("confirm")).toBeVisible();
	await expect(page.getByTestId("confirm-total")).toBeVisible();
}

/** Places a round of the dishes from the menu; answers the order's id. */
export async function placeRound(
	page: Page,
	dishes: readonly string[],
): Promise<string> {
	if (!page.url().includes("#/thuc-don")) await page.goto("/#/thuc-don");
	for (const dish of dishes) await addDish(page, dish);
	await toConfirm(page);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	const match = /#\/don\/([0-9a-f-]{36})/.exec(page.url());
	if (match?.[1] === undefined)
		throw new Error(`not on a round: ${page.url()}`);
	return match[1];
}

/** Another phone: a fresh browser context (its own storage, so its own guest) at the suite's address. */
export function phoneContext(browser: Browser): Promise<BrowserContext> {
	return browser.newContext({
		baseURL: `http://127.0.0.1:${TABLE_SITE_PORT}`,
		viewport: { width: 390, height: 844 },
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: "light",
		isMobile: browser.browserType().name() !== "firefox",
		hasTouch: true,
	});
}

/** Every open round of the seeded shop settled, so the cap and the tab start empty. */
export async function closeRounds(shop: SeededTableShop): Promise<void> {
	const sql = database();
	try {
		await sql`delete from public.orders where tenant_id = ${shop.tenantId}`;
		await sql`update public.table_calls set acknowledged_at = now() where tenant_id = ${shop.tenantId} and acknowledged_at is null`;
	} finally {
		await sql.end();
	}
}
