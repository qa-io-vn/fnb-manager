// C13 Ưu đãi của tôi and the basket's offer in the ordering build (VITE_ORDERING=on) on the ordering projects: a 360 px
// phone in light and dark, and an iPhone in WebKit (design spec C13, C04, C05; GA-067 to GA-070; ADR-074). The data is
// the demo world, which prices a voucher as pgTAP 311 proves the server does, at a fixed clock: Monday 30/11/2026 08:30
// (the morning offer's window, Monday to Friday before 10:00, is open) or 10:30 (closed).
// ISTQB: use case end to end by keyboard with the names a screen reader reads (C13 → the code field → "Áp dụng" → the
// new card → "Dùng cho đơn đang đặt" → C04's discount line → C05 → C06 with its discount); state transitions of the
// code field (refused under the field, then locked after ten wrong codes with the minutes); the decision table of the
// basket's offer (applied, refused by its window with the window in words and the order blocked, removed); equivalence
// partitions of the empty state; C12's offer item opening C13. Every frame goes through the shared screen checks
// (contrast with axe in light and dark, 44-pixel targets, no text below 12 px, prices only as PriceText).
import {
	checkMiniAppScreen,
	expectPricesOnlyWhereAllowed,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import { watchCustomerPage } from "./customer-checks";

const TILL = "__FNB_DEMO_TILL__";
const TABLE = "?store=mau-1&src=table&t=demo-table-12";
const MONDAY_MORNING = new Date("2026-11-30T08:30:00+07:00");
const MONDAY_LATE = new Date("2026-11-30T10:30:00+07:00");

async function checkOrderingScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectPricesOnlyWhereAllowed(page, { allowed: true });
}

async function basket(page: Page): Promise<void> {
	await page.goto(`./${TABLE}`);
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await page.getByRole("button", { name: "Thêm Bánh chuối vào giỏ" }).click();
	await page.getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }).click();
	await expect(page.getByTestId("cart-bar")).toBeVisible();
	await page.getByTestId("cart-bar").getByRole("button").click();
	await expect(page.getByTestId("cart-total")).toHaveAttribute(
		"data-price",
		"54000",
	);
}

test.describe("in the morning window", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, MONDAY_MORNING);
	});

	test("C13 by keyboard: a code adds its offer, Dùng ngay puts a gift on the basket, C05 and C06 carry its discount (GA-067, GA-070)", async ({
		page,
	}) => {
		await basket(page);
		await page.getByTestId("cart-offer-pick").focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("offers")).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "Ưu đãi", level: 1 }),
		).toBeVisible();
		const cards = page.getByTestId("offer-card");
		await expect(cards).toHaveCount(3);
		await expect(cards.nth(0)).toHaveAttribute("data-kind", "once");
		await expect(cards.nth(1)).toHaveAttribute("data-kind", "window");
		await expect(cards.nth(2)).toHaveAttribute("data-state", "used");
		await expect(
			page.getByRole("article", { name: "Cà phê sáng sớm" }),
		).toContainText("Ghé trước 10:00, thứ Hai – thứ Sáu");
		await checkOrderingScreen(page);

		// the field by its label, Áp dụng waiting for four characters, the result read with the field
		const field = page.getByLabel("Nhập mã ưu đãi");
		await field.focus();
		await page.keyboard.type("don");
		await expect(page.getByTestId("offer-code-apply")).toBeDisabled();
		await page.keyboard.type("lon");
		await page.keyboard.press("Enter");
		const result = page.getByTestId("offer-code-result");
		await expect(result).toHaveAttribute("data-result", "ok");
		await expect(result).toHaveText(
			'Đã thêm ưu đãi "Ưu đãi đơn lớn" vào ví của bạn.',
		);
		await expect(field).toHaveAttribute(
			"aria-describedby",
			(await result.getAttribute("id")) ?? "",
		);
		await expect(
			page.getByRole("article", { name: "Ưu đãi đơn lớn" }),
		).toBeVisible();
		await checkOrderingScreen(page);

		const use = page.getByRole("button", {
			name: "Dùng cho đơn đang đặt: Mừng khách mới",
		});
		await use.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("cart-offer-applied")).toHaveText(
			"Đã chọn Mừng khách mới cho đơn đang đặt.",
		);
		await expect(page.getByTestId("cart-offer")).toContainText(
			"Ưu đãi Mừng khách mới",
		);
		await expect(page.getByTestId("cart-discount")).toHaveAttribute(
			"data-price",
			"-25000",
		);
		await expect(page.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"29000",
		);
		await expect(
			page.getByRole("button", { name: "Bỏ ưu đãi Mừng khách mới" }),
		).toBeVisible();
		await checkOrderingScreen(page);

		await page.getByTestId("cart-continue").click();
		const submit = page.getByTestId("checkout-submit");
		await expect(submit).toBeEnabled();
		await expect(page.getByTestId("checkout-discount")).toHaveAttribute(
			"data-price",
			"-25000",
		);
		await expect(submit).toHaveAccessibleName(/29\.000 đồng/);
		await checkOrderingScreen(page);
		await submit.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("order")).toBeVisible();
		await expect(page.getByTestId("order-offer")).toContainText(
			"Ưu đãi Mừng khách mới",
		);
		await expect(page.getByTestId("order-discount")).toHaveAttribute(
			"data-price",
			"-25000",
		);
		await expect(page.getByTestId("order-total")).toHaveAttribute(
			"data-price",
			"29000",
		);
		await checkOrderingScreen(page);
	});

	test("C13: a wrong code is told under the field, and the tenth locks the field for 15 minutes", async ({
		page,
	}) => {
		await page.goto("./?route=/uu-dai");
		await expect(page.getByTestId("offers")).toBeVisible();
		const field = page.getByLabel("Nhập mã ưu đãi");
		const result = page.getByTestId("offer-code-result");
		for (let miss = 1; miss <= 9; miss += 1) {
			await field.fill(`SAI${String(miss).padStart(4, "0")}`);
			await page.getByTestId("offer-code-apply").click();
			await expect(result).toHaveAttribute("data-result", "invalid");
			await expect(result).toHaveText("Mã không đúng hoặc đã hết hạn.");
		}
		await expect(result).toHaveAttribute("role", "alert");
		await checkOrderingScreen(page);
		await field.fill("SAI0010");
		await page.getByTestId("offer-code-apply").click();
		await expect(result).toHaveAttribute("data-result", "locked");
		await expect(result).toHaveText(
			"Bạn nhập sai nhiều lần quá. Thử lại sau 15 phút.",
		);
		await checkOrderingScreen(page);
	});

	test("C13: without offers, the empty state; C07 opens C13 by Xem tất cả ưu đãi", async ({
		page,
	}) => {
		await page.goto("./?offers=none");
		await page
			.getByRole("navigation")
			.getByText("Tích điểm", { exact: true })
			.click();
		await page.getByTestId("zalo-card-link").click();
		await page.getByTestId("offers-all").click();
		await expect(page.getByTestId("offers-empty")).toHaveText(
			"Bạn chưa có ưu đãi nào. Tích đủ dấu là có quà.",
		);
		await checkOrderingScreen(page);
	});

	test("C12: a promotion in the inbox opens C13", async ({ page }) => {
		await page.goto("./?member=1&marketing=1");
		await page.waitForFunction((name) => name in window, TILL);
		await page.evaluate((name) => {
			(
				window as unknown as Record<
					string,
					{ offer(title: string, line: string): boolean }
				>
			)[name]?.offer("Ưu đãi cuối tuần", "Cho khách ghé trước giờ trưa");
		}, TILL);
		// the demo world lives in the page: reach C12 in the app, not by loading another address
		await page
			.getByRole("navigation")
			.getByText("Tôi", { exact: true })
			.click();
		await page
			.getByRole("navigation")
			.getByText("Trang chủ", { exact: true })
			.click();
		await page
			.getByRole("button", { name: /^Thông báo, \d+ chưa đọc$/ })
			.click();
		await expect(page.getByTestId("inbox")).toBeVisible();
		await page.getByRole("button", { name: /Ưu đãi cuối tuần/ }).click();
		await expect(page.getByTestId("offers")).toBeVisible();
		await checkOrderingScreen(page);
	});
});

test.describe("after the morning window", () => {
	test.beforeEach(async ({ page }) => {
		await watchCustomerPage(page, MONDAY_LATE);
	});

	test("C04: an offer outside its window says so with the window in words, and the order waits for its removal", async ({
		page,
	}) => {
		await basket(page);
		await page.getByTestId("cart-offer-pick").click();
		await page
			.getByRole("button", { name: "Dùng cho đơn đang đặt: Cà phê sáng sớm" })
			.click();
		const refused = page.getByTestId("cart-offer-refused");
		await expect(refused).toHaveText(
			"Ưu đãi này chỉ dùng được khi: Ghé trước 10:00, thứ Hai – thứ Sáu.",
		);
		await expect(refused).toHaveAttribute("role", "alert");
		await expect(page.getByTestId("cart-continue")).toBeDisabled();
		await expect(page.getByTestId("cart-blocked")).toHaveText(
			"Ưu đãi chưa áp được vào đơn. Bỏ ưu đãi để đặt tiếp.",
		);
		await expect(page.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"54000",
		);
		await checkOrderingScreen(page);
		const remove = page.getByRole("button", {
			name: "Bỏ ưu đãi Cà phê sáng sớm",
		});
		await remove.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("cart-offer-pick")).toBeVisible();
		await expect(page.getByTestId("cart-continue")).toBeEnabled();
	});
});
