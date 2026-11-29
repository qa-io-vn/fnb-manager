import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { Sql } from "postgres";
import {
	type SeededTenant,
	seedCustomer,
	sendFeedback,
} from "../test/support/seed";
import {
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/store-info-feedback-phone (Quản lý → Cửa hàng and Quản lý → Góp ý on a manager's phone, C08; ADR-076),
// in Chromium and WebKit.
// - use case: the manager answers a customer's feedback from the phone (the dialog a sheet from the bottom, the
//   counter under the box) and saves the store's Wi-Fi with an open network (a name without a password);
// - accessibility: the fields and the answer box by their names, no horizontal scroll at phone width with the sheet
//   open, axe finds no WCAG A/AA violation, the words readable (4.5:1) in light and dark.

async function clean(db: Sql, seeded: SeededTenant) {
	await db`delete from public.store_customer_info where tenant_id = ${seeded.tenantId}`;
	await db`delete from public.customer_feedback where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId}
		and endpoint in ('manager_store_info', 'manager_feedback_answer', 'customer_feedback')`;
}

async function expectAccessible(page: Page, scope: string) {
	const results = await new AxeBuilder({ page })
		.include(scope)
		.withTags(["wcag2a", "wcag2aa"])
		.analyze();
	expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

test.beforeEach(async ({ db, seeded }) => {
	await clean(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await clean(db, seeded);
});

test("on a phone a manager answers a customer's feedback and saves an open Wi-Fi", async ({
	page,
	seeded,
	db,
}) => {
	const customer = await seedCustomer(db, seeded);
	expect(
		(await sendFeedback(db, seeded, customer, "Bàn số 2 hơi nóng")).state,
	).toBe("sent");

	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await expect(page.getByTestId("manager-feedback-new")).toHaveText(
		"1 góp ý mới",
	);
	await page.getByTestId("manager-feedback").click();
	await expectNoHorizontalScroll(page);
	await page.getByTestId("feedback-row").click();
	const dialog = page.getByTestId("feedback-dialog");
	await expect(dialog.getByTestId("feedback-dialog-status")).toHaveText(
		"Đã đọc",
	);
	await dialog.getByLabel("Trả lời khách").fill("Các em đã bật quạt.");
	await expect(dialog.getByTestId("feedback-answer-count")).toHaveText(
		"19/500",
	);
	await expectNoHorizontalScroll(page);
	await expectAccessible(page, '[data-testid="feedback-dialog"]');
	await dialog.getByTestId("feedback-answer-send").click();
	await expect(dialog.getByTestId("feedback-answer-text")).toHaveText(
		"Các em đã bật quạt.",
	);
	await dialog.getByRole("button", { name: "Đóng" }).last().click();
	await expect(page.getByTestId("feedback-empty")).toBeVisible();
	const [row] = await db<
		{ status: string }[]
	>`select status from public.customer_feedback where tenant_id = ${seeded.tenantId}`;
	expect(row?.status).toBe("answered");

	// the store's Wi-Fi: an open network
	await nav(page, "manager").click();
	await page.getByTestId("manager-storeInfo").click();
	const form = page.getByTestId("store-info-form");
	await form.getByLabel("Tên mạng Wi-Fi").fill("Mau-Khach");
	await expectNoHorizontalScroll(page);
	await page.getByTestId("store-info-save").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã lưu thông tin cửa hàng.",
	);
	const [info] = await db<
		{ wifi_name: string; wifi_password: string | null }[]
	>`select wifi_name, wifi_password from public.store_customer_info where store_id = ${seeded.storeA}`;
	expect(info).toEqual({ wifi_name: "Mau-Khach", wifi_password: null });
	await expectAccessible(page, '[data-testid="store-info"]');

	await page.emulateMedia({ colorScheme: "dark" });
	for (const testId of [
		"store-info-field-wifi_name",
		"store-info-field-seller_address",
	])
		expect(
			await contrastOf(page.getByTestId(testId).locator("p").first()),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	await expectNoHorizontalScroll(page);
});
