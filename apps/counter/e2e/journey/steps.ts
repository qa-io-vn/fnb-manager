import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { JOURNEY_FILE, JOURNEY_SITE_ORIGIN } from "./ports";
import type { JourneyShop, JourneyTable } from "./seed";

// What the journey specs share: the seeded shop (or the reason the suite is skipped), the guest's steps on the ordering
// site (scan a card, choose dishes, send a round) and the staff's view of an order at the counter.

export function journeyShop(): JourneyShop {
	const seeded = JSON.parse(
		readFileSync(
			join(import.meta.dirname, "..", ".cache", JOURNEY_FILE),
			"utf8",
		),
	) as { readonly skip: string | null; readonly shop?: JourneyShop };
	test.skip(seeded.skip !== null, seeded.skip ?? "");
	if (seeded.shop === undefined) throw new Error("no journey shop was seeded");
	return seeded.shop;
}

/** A guest's phone: a fresh browser context (its own storage, so its own guest) at the ordering site's address. */
export function guestPhone(
	browser: Browser,
	setting: "light" | "dark" = "light",
): Promise<BrowserContext> {
	return browser.newContext({
		baseURL: JOURNEY_SITE_ORIGIN,
		viewport: { width: 390, height: 844 },
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: setting,
		isMobile: browser.browserType().name() !== "firefox",
		hasTouch: true,
	});
}

/** Scans a table's card: the landing names the table. */
export async function scan(
	guest: Page,
	shop: JourneyShop,
	table: JourneyTable,
): Promise<void> {
	await guest.goto(`/#/s/${shop.storeCode}?t=${table.token}`);
	await expect(guest.getByTestId("landing-table")).toContainText(table.label);
}

export async function toMenu(guest: Page): Promise<void> {
	if (!guest.url().includes("#/thuc-don")) await guest.goto("/#/thuc-don");
	await expect(guest.getByTestId("menu-item").first()).toBeVisible();
}

function dish(guest: Page, name: string): Locator {
	return guest.getByTestId("menu-item").filter({ hasText: name });
}

/** A dish with nothing to choose: the plus on the menu puts one in the basket. */
export async function addPlain(guest: Page, name: string): Promise<void> {
	await toMenu(guest);
	await dish(guest, name).getByTestId("menu-item-add").click();
	await expect(guest.getByTestId("cart-bar-count")).toBeVisible();
}

/** A dish with a required choice: the plus opens the dish, where the guest picks the way, the number and a note. */
export async function addChosen(
	guest: Page,
	name: string,
	choice: {
		readonly way: string;
		readonly quantity?: number;
		readonly note?: string;
	},
): Promise<void> {
	await toMenu(guest);
	await dish(guest, name).getByTestId("menu-item-add").click();
	await expect(guest.getByTestId("item")).toBeVisible();
	// the way is a radio button drawn over its own label
	await guest.getByRole("radio", { name: choice.way }).check();
	for (let more = 1; more < (choice.quantity ?? 1); more += 1)
		await guest.getByTestId("item-qty-plus").click();
	if (choice.note !== undefined)
		await guest.getByTestId("item-note").fill(choice.note);
	await guest.getByTestId("item-add").click();
	await expect(guest.getByTestId("cart-bar-count")).toBeVisible();
}

export async function toConfirm(guest: Page): Promise<void> {
	await guest.getByTestId("cart-bar-count").click();
	await expect(guest.getByTestId("cart")).toBeVisible();
	await guest.getByTestId("cart-continue").click();
	await expect(guest.getByTestId("confirm")).toBeVisible();
	await expect(guest.getByTestId("confirm-total")).toBeVisible();
}

/** Sends the round on the confirm screen; answers the order's id, read from the round's address. */
export async function send(guest: Page): Promise<string> {
	await guest.getByTestId("confirm-submit").click();
	await expect(guest.getByTestId("order")).toBeVisible();
	const match = /#\/don\/([0-9a-f-]{36})/.exec(guest.url());
	if (match?.[1] === undefined)
		throw new Error(`not on a round: ${guest.url()}`);
	return match[1];
}

/** The order's card in the counter's queue. */
export function card(counter: Page, order: string): Locator {
	return counter.locator(
		`[data-testid="order-card"][data-order-id="${order}"]`,
	);
}

export function tile(counter: Page, label: string): Locator {
	return counter.locator(`[data-testid="table-tile"][data-table="${label}"]`);
}

/** How many times the counter has rung since the page opened (the app counts each chime on the document). */
export async function chimes(counter: Page): Promise<number> {
	return Number(
		await counter.evaluate(
			() => document.documentElement.dataset.chimes ?? "0",
		),
	);
}
