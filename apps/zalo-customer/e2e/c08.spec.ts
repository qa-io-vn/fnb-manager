// C08 Tôi, the v2 home (C01) and the ready moment of C06 in the ordering build (VITE_ORDERING=on) on the ordering
// projects: a 360 px phone in light and dark, and an iPhone in WebKit (ADR-076, ADR-077; the synthetic brand-1, which
// has no copy pack, so every text is the neutral one). The data is the demo world; the test stands in for the counter
// and the managers through the demo till. ISTQB: use cases end to end by keyboard with the names a screen reader
// reads (Tôi → a sheet → copy; an item's star → the favourites; a feedback → the store's answer); a decision table of
// the store's rows (everything set, nothing set); boundary values of the favourites (the 50th taken, the 51st put back
// with the limit in words); state transitions of an order up to the ready moment; error guessing for what a browser
// can reach (markup in a feedback and an answer, no link, call or map opened). Every frame goes through the screen
// checks: contrast with axe, 44 px targets, no text under 12 px, prices only as PriceText, no art beside a price or on
// an error.
import {
	checkMiniAppScreen,
	expectNoArtNearPrices,
	expectNoArtOnErrors,
	expectPricesOnlyWhereAllowed,
	expectTextAtLeast12,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import { watchCustomerPage } from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const COPIED = "__ME_COPIED__";
const TABLE = "?store=mau-1&src=table&t=demo-table-12";
const MILK_COFFEE = "dddddddd-0000-4000-8000-000000000001";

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
	await expectTextAtLeast12(page);
	await expectNoArtNearPrices(page);
	await expectNoArtOnErrors(page);
}

async function tab(page: Page, name: string): Promise<void> {
	await page.getByRole("navigation").getByText(name, { exact: true }).click();
}

async function openMe(page: Page, search = ""): Promise<void> {
	await page.goto(`./${search}`);
	await expect(page.getByTestId("home")).toBeVisible();
	await tab(page, "Tôi");
	await expect(page.getByTestId("account")).toBeVisible();
}

function row(page: Page, name: string) {
	return page.locator(`[data-testid=account-row][data-row=${name}]`);
}

async function copied(page: Page): Promise<string[]> {
	return page.evaluate(
		(name) => (window as unknown as Record<string, string[]>)[name] ?? [],
		COPIED,
	);
}

test.beforeEach(async ({ page }) => {
	await watchCustomerPage(page, null);
	// the clipboard of the test browser: what the app copies is kept on the page
	await page.addInitScript((name) => {
		const kept: string[] = [];
		Object.assign(window, { [name]: kept });
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: (text: string) => {
					kept.push(text);
					return Promise.resolve();
				},
			},
		});
	}, COPIED);
});

test("C01: the greeting card answers, the table is a pin, and the two tiles open the menu by keyboard", async ({
	page,
}) => {
	await page.goto(`./${TABLE}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await tab(page, "Trang chủ");
	await expect(
		page.getByRole("heading", {
			level: 1,
			name: "Chào Khách thử, Mừng bạn ghé quán",
		}),
	).toBeVisible();
	await expect(page.getByTestId("hero-line")).toHaveText(
		"Bàn 12 của bạn. Gọi món trong ứng dụng, quán mang ra tận bàn.",
	);
	const pin = page.getByTestId("table-pin");
	await expect(pin).toHaveText("12");
	await expect(pin).toHaveAttribute("aria-hidden", "true");
	// the number in the pin is bold and large enough for the brand's colour on a light ground
	expect(
		await pin
			.locator("span")
			.nth(1)
			.evaluate((element) =>
				Number.parseFloat(getComputedStyle(element).fontSize),
			),
	).toBeGreaterThanOrEqual(24);
	await expect(page.getByTestId("loyalty-strip")).toContainText(
		"Còn 9 dấu nữa là đủ 9 dấu, có quà",
	);
	await checkScreen(page);
	const tile = page.getByRole("button", { name: /^Gọi tại bàn/ });
	await expect(tile).toContainText("Bàn 12 · Tầng 1");
	await tile.focus();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
});

test("C08: Tôi shows the customer, the store and every row; the sheets copy and nothing leaves the app", async ({
	page,
}) => {
	await openMe(page, "?member=1");
	await expect(page.getByTestId("account-name")).toHaveText("Khách thử");
	await expect(page.getByTestId("account-sub")).toHaveText(
		/^•••• ••• 789 · thành viên từ \d{2}\/\d{4}$/,
	);
	const card = page.getByRole("region", { name: "Tìm quán" });
	await expect(card.getByTestId("find-us-place")).toHaveText(
		"Cửa hàng Mẫu 1 · 12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
	);
	await expect(card.getByText("Quán ở đây")).toBeVisible();
	await expect(page.getByTestId("account-row")).toHaveCount(13);
	for (const group of ["Của bạn", "Quán", "Khác"]) {
		await expect(
			page.getByRole("region", { name: group, exact: true }),
		).toBeVisible();
	}
	await expect(row(page, "wifi")).toContainText("Wi-Fi: QuanMau-Khach");
	await checkScreen(page);

	// directions: a sheet with the address and a copy action, by keyboard
	const directions = page.getByRole("button", { name: "Chỉ đường" });
	await directions.focus();
	await page.keyboard.press("Enter");
	const address = page.getByRole("dialog", { name: "Chỉ đường tới quán" });
	await expect(address).toContainText(
		"12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
	);
	await checkScreen(page);
	await address.getByRole("button", { name: "Sao chép địa chỉ" }).click();
	await expect(address.getByRole("status")).toHaveText("Đã sao chép");
	await address.getByRole("button", { name: "Đóng" }).click();

	// the phone: the number as people read it, copied without spaces
	await row(page, "phone").click();
	const phone = page.getByRole("dialog", { name: "Gọi cho quán" });
	await expect(phone.getByTestId("sheet-phone-number")).toHaveText(
		"0900 000 321",
	);
	await checkScreen(page);
	await phone.getByRole("button", { name: "Sao chép số" }).click();
	await expect(phone.getByRole("status")).toHaveText("Đã sao chép");
	await phone.getByRole("button", { name: "Đóng" }).click();

	// the Wi-Fi: the network and the password
	await row(page, "wifi").click();
	const wifi = page.getByRole("dialog", { name: "Wi-Fi của quán" });
	await expect(wifi.getByTestId("sheet-wifi-password")).toHaveText(
		"camonban2026",
	);
	await checkScreen(page);
	await wifi.getByRole("button", { name: "Sao chép mật khẩu" }).click();
	await expect(wifi.getByRole("status")).toHaveText("Đã sao chép");
	expect(await copied(page)).toEqual([
		"12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
		"0900000321",
		"camonban2026",
	]);
	// no link, no call: the page holds no address to follow
	await expect(page.locator("a[href]")).toHaveCount(0);
});

test("C08: a store that told its customers nothing shows no phone and no Wi-Fi, and an open network has no password to copy", async ({
	page,
}) => {
	await openMe(page, "?info=none");
	await expect(row(page, "phone")).toHaveCount(0);
	await expect(row(page, "wifi")).toHaveCount(0);
	// the seller's row stays: the tenant's name and the store's address are known
	await expect(page.getByTestId("account-row")).toHaveCount(11);
	await expect(page.getByTestId("account-sub")).toHaveText(
		"Chưa là thành viên",
	);
	await checkScreen(page);
	await row(page, "seller").click();
	await expect(
		page.locator("[data-testid=seller-field][data-field=phone] dd"),
	).toHaveText("Quán chưa công bố");
	await checkScreen(page);

	await openMe(page, "?info=open_wifi");
	await expect(row(page, "wifi")).toContainText("Không cần mật khẩu");
	await row(page, "wifi").click();
	const wifi = page.getByRole("dialog", { name: "Wi-Fi của quán" });
	await expect(wifi).toContainText("Mạng này không cần mật khẩu.");
	await expect(wifi.getByTestId("copy-action")).toHaveCount(0);
	await checkScreen(page);
});

test("favourites: the star on an item by keyboard, the list under Tôi, and the limit of 50 in words", async ({
	page,
}) => {
	await page.goto(`./${TABLE}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page
		.locator(`[data-testid=menu-item][data-item-id="${MILK_COFFEE}"]`)
		.getByRole("button")
		.first()
		.click();
	const star = page.getByRole("button", { name: "Yêu thích Cà phê sữa" });
	await expect(star).toHaveAttribute("aria-pressed", "false");
	await star.focus();
	await page.keyboard.press("Enter");
	await expect(star).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("favourite-note")).toHaveText(
		"Đã lưu vào món yêu thích",
	);
	await checkScreen(page);
	await page.getByRole("button", { name: "Quay lại" }).click();
	await tab(page, "Tôi");
	await expect(row(page, "favourites")).toContainText("1 món");
	await row(page, "favourites").click();
	await expect(
		page.getByRole("heading", { name: "Món yêu thích" }),
	).toBeVisible();
	const entry = page.getByTestId("favourite-row");
	await expect(entry).toHaveCount(1);
	await expect(entry.locator("[data-price]")).toHaveAttribute(
		"data-price",
		"35000",
	);
	await expect(page.getByTestId("favourites-count")).toHaveText("1/50 món");
	await checkScreen(page);
	// remove it, then fill the list to the limit and try the 51st
	await entry.getByRole("button", { name: "Yêu thích Cà phê sữa" }).click();
	await expect(page.getByTestId("favourites-count")).toHaveText("0/50 món");
	expect(await till(page, "fillFavourites", 50)).toBe(50);
	await tab(page, "Thực đơn");
	await page
		.locator(`[data-testid=menu-item][data-item-id="${MILK_COFFEE}"]`)
		.getByRole("button")
		.first()
		.click();
	await page.getByRole("button", { name: "Yêu thích Cà phê sữa" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"Bạn đã lưu đủ 50 món. Bỏ bớt một món để lưu món mới.",
	);
	await expect(
		page.getByRole("button", { name: "Yêu thích Cà phê sữa" }),
	).toHaveAttribute("aria-pressed", "false");
	await checkScreen(page);
});

test("feedback: a text with markup is sent once, listed as text, and the store's answer is read as text", async ({
	page,
}) => {
	await openMe(page);
	await row(page, "feedback").click();
	await expect(
		page.getByRole("heading", { name: "Góp ý cho quán" }),
	).toBeVisible();
	await checkScreen(page);
	const hostile = '<img src=x onerror="window.__hit = 1"><b>Quán ồn quá</b>';
	const text = page.getByRole("textbox", { name: "Bạn muốn nói gì với quán?" });
	// nothing typed: held back in words
	await page.getByRole("button", { name: "Gửi góp ý" }).click();
	await expect(page.getByTestId("feedback-count")).toHaveText(
		"Bạn viết góp ý trước khi gửi.",
	);
	await checkScreen(page);
	await text.fill(hostile);
	await page.getByRole("button", { name: "5 sao" }).click();
	await page.getByRole("button", { name: "Gửi góp ý" }).dblclick();
	await expect(page.getByTestId("feedback-done")).toHaveText(
		"Cảm ơn bạn. Quán đã nhận góp ý.",
	);
	expect(await till(page, "feedbackSent")).toBe(1);
	const entry = page.getByTestId("feedback-row");
	await expect(entry).toHaveCount(1);
	await expect(entry.getByTestId("feedback-row-text")).toHaveText(hostile);
	await expect(entry.locator("img, b")).toHaveCount(0);
	await expect(entry).toContainText("Đã gửi");
	await checkScreen(page);
	// the store reads and answers; the customer comes back to it
	await till(
		page,
		"answerFeedback",
		"<i>Cảm ơn bạn</i>, quán sẽ vặn nhỏ nhạc.",
	);
	await page.getByRole("button", { name: "Quay lại" }).click();
	await row(page, "feedback").click();
	const answer = page.getByTestId("feedback-answer");
	await expect(answer).toContainText(
		"<i>Cảm ơn bạn</i>, quán sẽ vặn nhỏ nhạc.",
	);
	await expect(answer.locator("i")).toHaveCount(0);
	await expect(page.getByTestId("feedback-row")).toContainText(
		"Quán đã trả lời",
	);
	expect(
		await page.evaluate(() => (window as unknown as { __hit?: number }).__hit),
	).toBeUndefined();
	await checkScreen(page);
});

test("the seller's information and the settings stay a tap away from Tôi", async ({
	page,
}) => {
	await openMe(page, "?member=1&marketing=1");
	await row(page, "seller").click();
	await expect(
		page.getByRole("heading", { name: "Thông tin người bán" }),
	).toBeVisible();
	await expect(
		page.locator("[data-testid=seller-field][data-field=name] dd"),
	).toHaveText("Hộ kinh doanh Quán Mẫu");
	await expect(
		page.locator("[data-testid=seller-field][data-field=phone] dd"),
	).toHaveText("0900 000 321");
	await checkScreen(page);
	await tab(page, "Tôi");
	await row(page, "settings").click();
	await expect(page.getByTestId("settings-marketing")).toBeVisible();
	await expect(page.getByTestId("settings-delete")).toBeVisible();
	await checkScreen(page);
	await tab(page, "Tôi");
	await row(page, "offers").click();
	await expect(page.getByTestId("offers")).toBeVisible();
});

test("C06: when the order is on its way the moment card says so, apart from the prices; the two buttons stay", async ({
	page,
}) => {
	await page.goto(`./${TABLE}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }).click();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await page.getByTestId("cart-continue").click();
	const submit = page.getByTestId("checkout-submit");
	await expect(submit).toBeEnabled();
	await submit.click();
	await expect(page.getByTestId("order")).toBeVisible();
	await expect(page.getByTestId("order-moment")).toHaveCount(0);
	await till(page, "act", "pay");
	await till(page, "act", "start");
	await till(page, "act", "done");
	const moment = page.getByTestId("order-moment");
	await expect(moment).toBeVisible();
	await expect(moment.getByTestId("order-number")).toHaveText(
		"Mang ra bàn · Bàn 12",
	);
	await expect(moment.getByTestId("order-moment-tile")).toHaveText(
		"Món của bạnxong rồi!",
	);
	await expect(moment.getByTestId("order-moment-body")).toHaveText(
		"Cà phê đen. Nhân viên đang mang ra Bàn 12.",
	);
	// the headline is read out; the tile repeats it for the eye
	await expect(
		page.getByRole("heading", { level: 1, name: "Quán đang mang ra Bàn 12" }),
	).toBeAttached();
	await expect(moment.locator("[data-price]")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Gọi nhân viên" }),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Gọi thêm" })).toBeVisible();
	await checkScreen(page);
});
