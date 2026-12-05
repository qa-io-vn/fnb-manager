import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { SEEDED_FILE } from "./ports";
import type { SeededShop } from "./seed";
import { connect } from "./seed";

// What every spec needs: the seeded shop (or the reason the suite is skipped), the database for the cases that move
// time, and the steps of the flow as a guest takes them.

export function seededShop(): SeededShop {
	const seeded = JSON.parse(
		readFileSync(
			join(import.meta.dirname, "..", ".cache", SEEDED_FILE),
			"utf8",
		),
	) as {
		readonly skip: string | null;
		readonly shop?: SeededShop;
	};
	test.skip(seeded.skip !== null, seeded.skip ?? "");
	if (seeded.shop === undefined) throw new Error("no shop was seeded");
	return seeded.shop;
}

export function database() {
	const url = process.env.ORDER_WEB_DATABASE_URL;
	if (url === undefined || url === "")
		throw new Error("ORDER_WEB_DATABASE_URL is not set");
	return connect(url);
}

export const REVIEW_DIR = join(
	import.meta.dirname,
	"..",
	"..",
	"test-results",
	"review",
);

export async function openShop(page: Page, shop: SeededShop): Promise<void> {
	await page.goto(`/#/giao-hang/${shop.storeCode}`);
	await expect(page.getByTestId("landing-store")).toBeVisible();
}

export async function addToBasket(page: Page, name: string): Promise<void> {
	if (!page.url().includes("#/thuc-don")) {
		await page.getByTestId("landing-menu").click();
	}
	const item = page.getByTestId("menu-item").filter({ hasText: name });
	await item.getByTestId("menu-item-add").click();
	await expect(page.getByTestId("cart-bar-count")).toBeVisible();
}

export async function toDetails(page: Page): Promise<void> {
	await page.getByTestId("cart-bar-count").click();
	await expect(page.getByTestId("cart")).toBeVisible();
	await page.getByTestId("cart-continue").click();
	await expect(page.getByTestId("details")).toBeVisible();
}

export async function fillDetails(
	page: Page,
	zone: string,
	details: { readonly phone?: string } = {},
): Promise<void> {
	await page.getByTestId("delivery-zone").filter({ hasText: zone }).click();
	await page.getByTestId("delivery-address").fill("12 Synthetic lane, floor 3");
	await page.getByTestId("delivery-name").fill("Khách thử");
	await page.getByTestId("delivery-phone").fill(details.phone ?? "0901234567");
}

export async function toConfirm(page: Page): Promise<void> {
	await page.getByTestId("details-continue").click();
	await expect(page.getByTestId("confirm")).toBeVisible();
	await expect(page.getByTestId("confirm-total")).toBeVisible();
}

/** The whole flow to an order placed; answers the order's id. */
export async function placeDelivery(
	page: Page,
	shop: SeededShop,
	item = "Cà phê sữa",
): Promise<string> {
	await openShop(page, shop);
	await addToBasket(page, item);
	await toDetails(page);
	await fillDetails(page, shop.nearZone.name);
	await toConfirm(page);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	const match = /#\/don\/([0-9a-f-]{36})/.exec(page.url());
	if (match?.[1] === undefined)
		throw new Error(`not on an order: ${page.url()}`);
	return match[1];
}

/** The keys of a brand left in the browser's storages. */
export async function brandKeys(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		[window.localStorage, window.sessionStorage].flatMap((storage) =>
			Array.from(
				{ length: storage.length },
				(_, index) => storage.key(index) ?? "",
			).filter((key) => key.startsWith("fnb.order.")),
		),
	);
}
