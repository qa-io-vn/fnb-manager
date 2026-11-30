// B6 and the seller's screen in the ordering build (VITE_ORDERING=on) on the ordering projects: a 360 px phone in light
// and dark, and an iPhone in WebKit. The owner's decision of 2026-11-30 keeps one stamp card, the phone programme's:
// Tích điểm is its card, and every "Xem thẻ" and "Mã thành viên" opens its card and its code, the one the staff app
// reads (fnb-member, 6 digits; apps/zalo-staff/src/loyalty/model.ts). The data is the demo world with the brand's
// settings: `stampcard=off` (stamp_card_settings.enabled false) and `staff=1` (store mau-1 records points through
// staff, with the counter QR). ISTQB: the use case end to end (Tích điểm → Tham gia → the card → a receipt claim → Xem
// thẻ → a counter claim → Xem thẻ → Mã thành viên), the decision table of the Zalo account's card (off: no strip, no
// row, its path says so), and error guessing for the code (never the 8-digit stamp code nor a fnb-stamp payload).
// With REVIEW_SCREENS_DIR set, the light and dark projects save the screens at 390 px for review.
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

async function checkScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectPricesOnlyWhereAllowed(page, { allowed: true });
}

async function tab(page: Page, name: string): Promise<void> {
	await page.getByRole("navigation").getByText(name, { exact: true }).click();
}

test.beforeEach(async ({ page }) => {
	await watchCustomerPage(page);
});

test("B6: Tích điểm → Tham gia → the programme's card → a receipt and a counter claim → Xem thẻ → Mã thành viên, the staff app's code", async ({
	page,
}) => {
	await page.goto("./?staff=1&stampcard=off");
	await expect(page.getByTestId("home")).toBeVisible();
	// the Zalo account's card is off: no strip on the home
	await expect(page.getByTestId("hero-line")).toHaveAttribute(
		"data-line",
		"ordering.heroLine",
	);
	await expect(page.getByTestId("loyalty-strip")).toHaveCount(0);
	await tab(page, "Tích điểm");
	await expect(page.getByTestId("join-prompt")).toBeVisible();
	await expect(page.getByTestId("zalo-card-link")).toHaveCount(0);
	await checkScreen(page);
	await keepReviewScreen(page, "card-tab-visitor");

	await page.getByRole("button", { name: "Tham gia thành viên" }).click();
	await expect(
		page.getByRole("heading", { name: "Tham gia thành viên" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Tiếp tục" }).click();
	await page.getByRole("checkbox").check();
	await page.getByRole("button", { name: "Tham gia" }).click();
	await expect(
		page.getByRole("heading", { name: "Chào mừng bạn!" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Bỏ qua" }).click();
	// joined: Tích điểm is the programme's card
	await expect(page.getByTestId("member-card")).toBeVisible();
	await expect(page.getByTestId("stamp-count")).toHaveText("1/10 dấu");
	await checkScreen(page);
	await keepReviewScreen(page, "card-tab-member");

	// a receipt claim at the store that takes them → Xem thẻ thành viên → the programme's card
	await page.getByRole("button", { name: "Nhận điểm từ hóa đơn" }).click();
	const form = page.getByTestId("claim-form");
	await form.getByTestId("claim-store").selectOption("mau-2");
	await form.getByTestId("claim-receipt").fill("1234");
	await form.getByTestId("claim-amount").fill("50000");
	await form.getByRole("button", { name: "Gửi hóa đơn" }).click();
	await expect(page.getByTestId("claim-result")).toHaveAttribute(
		"data-state",
		"pending",
	);
	await page.getByRole("button", { name: "Xem thẻ thành viên" }).click();
	await expect(page.getByTestId("member-card")).toBeVisible();
	await expect(page.getByTestId("claim-item")).toHaveCount(1);

	// a counter claim with the counter's QR → Xem thẻ thành viên → the programme's card
	await page.getByRole("button", { name: "Nhận điểm từ hóa đơn" }).click();
	await page
		.getByTestId("claim-counter-entry")
		.getByRole("button", { name: "Quét mã tại quầy" })
		.click();
	await page.getByTestId("counter-scan-button").click();
	const counter = page.getByTestId("counter-form");
	await counter.getByTestId("counter-bill-no").fill("HD0600");
	await counter.getByTestId("counter-total").fill("45000");
	await counter.getByRole("button", { name: "Gửi hóa đơn" }).click();
	await expect(page.getByTestId("counter-result")).toHaveAttribute(
		"data-state",
		"confirmed",
	);
	await page.getByRole("button", { name: "Xem thẻ thành viên" }).click();
	await expect(page.getByTestId("member-card")).toBeVisible();
	await expect(page.getByTestId("stamp-count")).toHaveText("2/10 dấu");

	// Mã thành viên: the programme's code, 6 digits, which the staff app reads; never the Zalo card's 8 digits
	await page.getByRole("button", { name: "Mã thành viên" }).click();
	await expect(page.getByTestId("member-code-screen")).toBeVisible();
	await page.getByTestId("code-store-picker").selectOption("mau-1");
	await expect(page.getByTestId("member-code")).toHaveText(/^\d{6}$/);
	await expect(page.getByTestId("member-qr")).toBeVisible();
	await expect(page.getByTestId("stamp-number")).toHaveCount(0);
	expect(await page.content()).not.toContain("fnb-stamp:");
	await checkScreen(page);
	await keepReviewScreen(page, "member-code");
	// the session, and the Wi-Fi the store publishes kept for the offline state (C13); nothing of the customer's own
	expect(await nativeStorageKeys(page)).toEqual([
		"fnb.customer-session",
		"fnb.store-wifi",
	]);
});

test("B6: the Zalo account's card switched off says so on its own path and offers the programme's card", async ({
	page,
}) => {
	await page.goto("./?stampcard=off&route=/the-zalo");
	const off = page.getByTestId("stamp-screen");
	await expect(off).toHaveAttribute("data-enabled", "false");
	await expect(off).toContainText(
		"Quán không dùng thẻ tích dấu theo tài khoản Zalo.",
	);
	await expect(off.getByTestId("stamps-off-card")).toHaveText(
		"Xem thẻ thành viên",
	);
	await checkScreen(page);
	await keepReviewScreen(page, "zalo-card-off");
});

test("the seller's screen names the ways the store sells and the Mini App's version", async ({
	page,
}) => {
	await page.goto("./?delivery=free&tables=none");
	await expect(page.getByTestId("home-tile-delivery")).toBeVisible();
	await tab(page, "Tôi");
	await page.locator("[data-testid=account-row][data-row=seller]").click();
	await expect(
		page.getByRole("heading", { name: "Thông tin người bán" }),
	).toBeVisible();
	await expect(page.getByTestId("seller-goods")).toHaveText(
		"Đồ uống và món ăn pha chế tại quán, giao tận nơi.",
	);
	await expect(
		page.locator("[data-testid=seller-field][data-field=version] dd"),
	).toHaveText(/^\d+\.\d+\.\d+(\+[0-9a-f]{4,40})?$/);
	await checkScreen(page);
	await keepReviewScreen(page, "seller");
});
