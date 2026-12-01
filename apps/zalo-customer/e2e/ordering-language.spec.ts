// The customer's language and the English menu (ADR-080, screens 28 and 29) in the ordering build (VITE_ORDERING=on)
// on the ordering projects: a 360 px phone in light and dark, and an iPhone in WebKit. The data is the demo world, whose
// menu is bilingual with English left out on purpose here and there; the test stands in for the menu editor through
// the demo till (DEMO_TILL_GLOBAL: archive, the profile's language). ISTQB: use cases end to end by keyboard with the
// names a screen reader reads (Tôi → Cài đặt → English and back to Theo Zalo; the menu, an item, the basket, the
// confirmation and the order in English); state transitions of the choice (the whole app at once, the basket kept);
// equivalence partitions of each menu text in English (English present, missing and marked lang="vi", none); the
// marks; an item archived while it is in the basket, refused at placement in the words of a removed item; error
// guessing: what the phone keeps is the code only, nothing goes to web storage. Every frame goes through the screen
// checks: axe (contrast, names, lang), 44 px targets, no outbound link, no overflow, prices only as PriceText.
import {
	checkMiniAppScreen,
	expectPricesOnlyWhereAllowed,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import {
	keepReviewScreen,
	nativeStorageKeys,
	watchCustomerPage,
} from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const TABLE = "?store=mau-1&src=table&t=demo-table-12";
const ITEMS = {
	milkCoffee: "dddddddd-0000-4000-8000-000000000001",
	blackCoffee: "dddddddd-0000-4000-8000-000000000002",
	bacXiu: "dddddddd-0000-4000-8000-000000000003",
	peachTea: "dddddddd-0000-4000-8000-000000000004",
	bananaCake: "dddddddd-0000-4000-8000-000000000006",
	water: "dddddddd-0000-4000-8000-000000000007",
	eggCoffee: "dddddddd-0000-4000-8000-000000000008",
} as const;
const CATEGORIES = {
	coffee: "cccccccc-0000-4000-8000-000000000001",
	bakery: "cccccccc-0000-4000-8000-000000000003",
} as const;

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

async function checkScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectPricesOnlyWhereAllowed(page, { allowed: true });
}

function row(page: Page, id: string) {
	return page.locator(`[data-testid=menu-item][data-item-id="${id}"]`);
}

async function openMenu(page: Page, extra = ""): Promise<void> {
	await page.goto(`./${TABLE}${extra}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await expect(page.getByTestId("menu-item").first()).toBeVisible();
}

async function openSettings(page: Page, me: string): Promise<void> {
	await page.getByRole("navigation").getByText(me, { exact: true }).click();
	await page.locator("[data-testid=account-row][data-row=settings]").click();
	await expect(page.getByTestId("settings-language")).toBeVisible();
}

async function tabs(page: Page): Promise<string[]> {
	return page
		.getByRole("navigation")
		.getByRole("button")
		.evaluateAll((buttons) =>
			buttons.map((button) => button.textContent?.trim() ?? ""),
		);
}

test.beforeEach(async ({ page }) => {
	await watchCustomerPage(page, null);
});

test("screen 28: a member switches the whole app to English by keyboard, keeps the basket, and follows Zalo again", async ({
	page,
}) => {
	await openMenu(page, "&member=1");
	await page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }).click();
	await expect(page.getByTestId("cart-bar")).toBeVisible();
	await openSettings(page, "Tôi");
	// the heading carries both languages; a screen reader reads two words
	await expect(
		page.getByRole("heading", { name: "Ngôn ngữ Language", exact: true }),
	).toBeVisible();
	const follow = page.getByRole("radio", { name: /^Theo Zalo/ });
	await expect(follow).toBeChecked();
	await expect(page.getByTestId("settings-language")).toContainText(
		"Đang là Tiếng Việt",
	);
	await checkScreen(page);
	await keepReviewScreen(page, "language-setting");

	const english = page.getByRole("radio", { name: /^English/ });
	await english.focus();
	await page.keyboard.press("Space");
	await expect(english).toBeChecked();
	// the whole app at once, the same screen still open
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await expect(
		page.getByRole("heading", { level: 1, name: "Settings" }),
	).toBeVisible();
	expect(await tabs(page)).toEqual(["Home", "Menu", "Stamps", "Me"]);
	await expect(page.getByTestId("language-announce")).toHaveText(
		"Switched to English.",
	);
	// kept on the phone (its code only) and on the member's profile
	expect(await nativeStorageKeys(page)).toContain("fnb.language");
	await expect
		.poll(() => till(page, "profileLanguage"))
		.toEqual({ language: "en", saves: 1 });
	await checkScreen(page);
	await keepReviewScreen(page, "language-setting-english");

	// the basket survived and reads in English
	await page.getByRole("navigation").getByText("Menu", { exact: true }).click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await expect(page.getByTestId("cart-line-name")).toHaveText("Black coffee");
	await checkScreen(page);
	// the basket is a flow screen without the tabs: back to the menu first
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.getByTestId("ordering-menu")).toBeVisible();

	await openSettings(page, "Me");
	await page.getByRole("radio", { name: /^Follow Zalo/ }).check();
	await expect(page.locator("html")).toHaveAttribute("lang", "vi");
	expect(await tabs(page)).toEqual([
		"Trang chủ",
		"Thực đơn",
		"Tích điểm",
		"Tôi",
	]);
	await expect
		.poll(() => till(page, "profileLanguage"))
		.toEqual({ language: "follow_zalo", saves: 2 });
});

test("screen 29: the menu in English with Zalo in English, field by field, the marks, nothing archived or hidden", async ({
	page,
}) => {
	await openMenu(page, "&lang=en");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	const coffee = page.locator(
		`[data-testid=menu-section][data-section="${CATEGORIES.coffee}"]`,
	);
	await expect(coffee.getByRole("heading", { level: 2 })).toHaveText("Coffee");
	await expect(coffee.getByTestId("menu-section-subtitle")).toHaveText(
		"Vietnamese phin coffee",
	);
	await expect(coffee.getByTestId("menu-section-tagline")).toHaveText(
		"Slow drip, worth the wait",
	);
	// a group without an English name reads the Vietnamese one, marked for a screen reader
	const bakery = page
		.locator(`[data-testid=menu-section][data-section="${CATEGORIES.bakery}"]`)
		.getByRole("heading", { level: 2 });
	await expect(bakery).toHaveText("Bánh");
	await expect(bakery).toHaveAttribute("lang", "vi");

	const milk = row(page, ITEMS.milkCoffee);
	await expect(milk.getByTestId("menu-item-name")).toHaveText(
		"Iced milk coffee",
	);
	await expect(milk.getByTestId("menu-item-vi-name")).toHaveText("Cà phê sữa");
	await expect(milk.getByTestId("menu-item-vi-name")).toHaveAttribute(
		"lang",
		"vi",
	);
	await expect(milk.getByTestId("menu-item-badge")).toHaveText("★Best seller");
	await expect(
		row(page, ITEMS.bacXiu).getByTestId("menu-item-badge"),
	).toHaveText("✦Must try");
	await expect(
		row(page, ITEMS.peachTea).getByTestId("menu-item-badge"),
	).toHaveText("New");
	const cake = row(page, ITEMS.bananaCake).getByTestId("menu-item-name");
	await expect(cake).toHaveText("Bánh chuối");
	await expect(cake).toHaveAttribute("lang", "vi");
	// archived and hidden from the app: never listed, never found
	await expect(row(page, ITEMS.eggCoffee)).toHaveCount(0);
	await expect(row(page, ITEMS.water)).toHaveCount(0);
	await checkScreen(page);
	await keepReviewScreen(page, "menu-english");

	await page.getByRole("searchbox", { name: "Search the menu" }).fill("egg");
	await expect(page.getByText('No item matches "egg".')).toBeVisible();
	await page
		.getByRole("searchbox", { name: "Search the menu" })
		.fill("tra dao");
	await expect(page.getByTestId("menu-item")).toHaveCount(1);
	await expect(row(page, ITEMS.peachTea)).toBeVisible();
	await page.getByRole("searchbox", { name: "Search the menu" }).fill("");

	await row(page, ITEMS.bacXiu).getByRole("button").first().click();
	await expect(page.getByTestId("item-name")).toHaveText("Milky white coffee");
	await expect(page.getByTestId("item-vi-name")).toHaveText("Bạc xỉu");
	await expect(page.getByRole("radio", { name: /^Medium/ })).toBeChecked();
	await expect(page.getByRole("group", { name: /^Add-ons/ })).toBeVisible();
	await expect(
		page
			.getByRole("checkbox", { name: /^Kem muối/ })
			.locator("xpath=..")
			.locator("[lang=vi]"),
	).toHaveText("Kem muối");
	await checkScreen(page);
	await keepReviewScreen(page, "item-english");
});

test("an English order view: the basket, the confirmation and the order keep the English names", async ({
	page,
}) => {
	await openMenu(page, "&lang=en");
	await row(page, ITEMS.bacXiu).getByRole("button").first().click();
	await page.getByRole("radio", { name: /^Large/ }).check();
	await page.getByRole("checkbox", { name: /^Extra shot/ }).check();
	await page.getByTestId("item-add").click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await expect(page.getByTestId("cart-line-name")).toHaveText(
		"Milky white coffee",
	);
	await expect(page.getByTestId("cart-line")).toContainText(
		"Large · Regular · Extra shot",
	);
	await checkScreen(page);
	await page.getByTestId("cart-continue").click();
	const submit = page.getByTestId("checkout-submit");
	await expect(submit).toBeEnabled();
	await expect(page.getByTestId("checkout-line-name")).toHaveText(
		"Milky white coffee",
	);
	await expect(page.getByTestId("checkout-total")).toHaveAttribute(
		"data-price",
		"59000",
	);
	await checkScreen(page);
	await submit.click();
	await expect(page.getByTestId("order")).toBeVisible();
	const line = page.getByTestId("order-line");
	await expect(line.getByTestId("order-line-name")).toHaveText(
		"Milky white coffee",
	);
	await expect(line).toContainText("Milky white coffee (Large) ×1");
	await expect(line.getByTestId("order-line-options")).toHaveText(
		"Regular · Extra shot",
	);
	await checkScreen(page);
	await keepReviewScreen(page, "order-english");
});

test("an item archived while it is in the basket is refused at placement in the words of a removed item", async ({
	page,
}) => {
	await openMenu(page, "&lang=en");
	await page
		.getByRole("button", { name: "Add Black coffee to the basket" })
		.click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await page.getByTestId("cart-continue").click();
	const submit = page.getByTestId("checkout-submit");
	await expect(submit).toBeEnabled();
	// "Xóa món" in the menu editor, before the app's poll sees it
	await till(page, "archive", ITEMS.blackCoffee);
	await submit.click();
	const problem = page.getByTestId("checkout-problem");
	await expect(problem).toHaveAttribute("data-problem", "item_unavailable");
	await expect(problem).toContainText(
		"An item was just taken off the menu. Go back to the basket, remove it and order again.",
	);
	await expect(problem).not.toContainText(/sold out/i);
	expect(await till(page, "placements")).toBe(0);
	await checkScreen(page);

	await page.getByTestId("checkout-back-to-cart").click();
	const removed = page.getByTestId("cart-removed");
	await expect(removed).toHaveAttribute("data-reason", "removed");
	await expect(removed).toContainText(
		"Black coffee is no longer on the menu and cannot be ordered.",
	);
	await expect(page.getByTestId("cart-continue")).toBeDisabled();
	await expect(page.getByTestId("cart-blocked")).toHaveText(
		"Remove the item that is no longer on the menu before ordering.",
	);
	await checkScreen(page);
	await page.getByRole("button", { name: "Remove Black coffee" }).click();
	await expect(page.getByTestId("cart-empty")).toBeVisible();
});
