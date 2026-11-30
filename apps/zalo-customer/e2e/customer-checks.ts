import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	MOCK_CALLS_GLOBAL,
	MOCK_STORAGE_KEYS_GLOBAL,
} from "@fnb/zalo-mini/testing/constants";
import {
	checkMiniAppScreen,
	expectPricesOnlyWhereAllowed,
	watchMiniAppPage,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";

export const SHOP_NOW = new Date("2026-11-19T10:00:00+07:00");
export const PROGRAMME = "Thành viên Quán Mẫu Một";
const INDEXED_DB_GLOBAL = "__CUSTOMER_INDEXED_DB__";

export async function watchCustomerPage(
	page: Page,
	clock: Date | null = SHOP_NOW,
): Promise<void> {
	await watchMiniAppPage(page);
	if (clock !== null) await page.clock.install({ time: clock });
	await page.addInitScript((name) => {
		const touched: string[] = [];
		Object.assign(window, { [name]: touched });
		const descriptor =
			Object.getOwnPropertyDescriptor(window, "indexedDB") ??
			Object.getOwnPropertyDescriptor(Window.prototype, "indexedDB");
		Object.defineProperty(window, "indexedDB", {
			configurable: true,
			get() {
				touched.push("indexedDB");
				return descriptor?.get?.call(window);
			},
		});
	}, INDEXED_DB_GLOBAL);
}

// No price anywhere: the customer app shows none until ordering exists. The shared check, with ordering not allowed.
export async function expectNoPrice(page: Page): Promise<void> {
	await expectPricesOnlyWhereAllowed(page, { allowed: false });
}

export async function checkCustomerScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectNoPrice(page);
	const indexedDb = await page.evaluate(
		(name) => (window as unknown as Record<string, unknown>)[name],
		INDEXED_DB_GLOBAL,
	);
	expect(indexedDb, "IndexedDB use").toEqual([]);
}

export async function nativeStorageKeys(page: Page): Promise<string[]> {
	return page.evaluate(
		(name) =>
			((window as unknown as Record<string, unknown>)[name] as string[]) ?? [],
		MOCK_STORAGE_KEYS_GLOBAL,
	);
}

export async function sdkCalls(page: Page): Promise<string[]> {
	return page.evaluate((name) => {
		const calls = (window as unknown as Record<string, unknown>)[name];
		return Array.isArray(calls)
			? calls.map((call: { api?: unknown }) => String(call.api))
			: [];
	}, MOCK_CALLS_GLOBAL);
}

export async function sdkCall(
	page: Page,
	api: string,
): Promise<unknown | undefined> {
	return page.evaluate(
		({ name, wanted }) => {
			const calls = (window as unknown as Record<string, unknown>)[name];
			return Array.isArray(calls)
				? calls.find((call: { api?: unknown }) => call.api === wanted)?.args
				: undefined;
		},
		{ name: MOCK_CALLS_GLOBAL, wanted: api },
	);
}

export async function openHome(page: Page, search = ""): Promise<void> {
	await page.goto(`./${search}`);
	await expect(page.getByRole("heading", { name: PROGRAMME })).toBeVisible();
}

export async function openTab(page: Page, name: string): Promise<void> {
	await page.getByRole("navigation").getByText(name, { exact: true }).click();
}

/** The width review screens are taken at: a common phone (the owner's screens are reviewed at 390). */
const REVIEW_WIDTH = 390;

/**
 * Saves a screen for review when REVIEW_SCREENS_DIR is set: customer-<name>-<light|dark>.png at 390 px wide, the phone
 * made as tall as the screen's content so the whole screen is in one picture, then given its size back. Only from a
 * Chromium project (WebKit repeats the same screens), and once per colour scheme. Nothing happens without the folder.
 */
export async function keepReviewScreen(
	page: Page,
	name: string,
): Promise<void> {
	const folder = process.env.REVIEW_SCREENS_DIR;
	const size = page.viewportSize();
	const project = test.info().project;
	if (!folder || size === null || project.name.includes("webkit")) return;
	const scheme = project.use.colorScheme === "dark" ? "dark" : "light";
	mkdirSync(folder, { recursive: true });
	await page.setViewportSize({ width: REVIEW_WIDTH, height: size.height });
	const height = await page.evaluate(() =>
		Math.max(
			...[...document.querySelectorAll("*")].map(
				(element) => element.scrollHeight,
			),
		),
	);
	await page.setViewportSize({
		width: REVIEW_WIDTH,
		height: Math.min(Math.max(height + 120, size.height), 4000),
	});
	await page.evaluate(() => window.scrollTo(0, 0));
	await page.screenshot({
		path: join(folder, `customer-${name}-${scheme}.png`),
		animations: "disabled",
	});
	await page.setViewportSize(size);
}
