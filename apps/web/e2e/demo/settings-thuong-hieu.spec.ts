import { checkPage } from "../support/checks";
import { expect, test } from "../support/policy-test";
import {
	expectNoConsoleErrors,
	REPORT_CLOCK,
	watchConsoleErrors,
} from "../support/reports";
import {
	expectCurrentSettingsPage,
	openSettings,
	settingsNav,
} from "../support/settings";

// e2e:demo/settings-thuong-hieu: Cài đặt → Thương hiệu in the demo, with synthetic data and no network: the demo's
// brand-1 renamed for the session, its empty menu imported once from a demo store's catalogue, the page at 360 px in
// both themes without a serious axe violation, and in English without a raw key.

const RAW_KEY = /\b(settings|report|theme)\.[a-z]+[A-Za-z_]*\./;

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(REPORT_CLOCK);
	watchConsoleErrors(page);
});

test("the owner renames the demo brand for the session and imports its menu once", async ({
	page,
}) => {
	await openSettings(page, "thuong-hieu");
	await expectCurrentSettingsPage(page, "Thương hiệu");
	await expect(
		settingsNav(page).getByRole("link", { name: "Thương hiệu" }),
	).toHaveAttribute("aria-current", "page");
	const brand = page.getByTestId("brand-card");
	await expect(brand.getByTestId("brand-name")).toHaveText("Thương hiệu mẫu");
	const field = brand.getByLabel("Tên hiển thị", { exact: true });
	await field.fill("   ");
	await expect(brand.getByTestId("settings-field-error")).toHaveText(
		"Nhập tên thương hiệu.",
	);
	await field.fill("Brand One");
	await brand.getByRole("button", { name: "Lưu" }).click();
	await expect(brand.getByTestId("settings-save-bar-status")).toHaveText(
		"Đã lưu.",
	);
	await expect(brand.getByTestId("brand-name")).toHaveText("Brand One");
	await checkPage(page);

	const action = brand.getByTestId("brand-import-action");
	await expect(action).toHaveAttribute("aria-disabled", "true");
	await brand
		.getByLabel("Lấy từ danh mục POS của cửa hàng", { exact: true })
		.selectOption({ label: "Cửa hàng mẫu 1" });
	await expect(brand.getByTestId("brand-import-preview")).toContainText(
		"Danh mục POS của Cửa hàng mẫu 1 có",
	);
	await action.click();
	const confirm = brand.getByTestId("brand-import-confirm");
	await expect(confirm).toContainText("Chỉ nhập được một lần");
	await expect(brand.getByTestId("brand-import-cancel")).toBeFocused();
	await checkPage(page);
	await brand.getByTestId("brand-import-confirm-yes").click();
	const result = brand.getByTestId("brand-import-result");
	await expect(result).toContainText(
		"Đã nhập thực đơn từ POS của Cửa hàng mẫu 1",
	);
	await expect(result.getByTestId("brand-import-count-items")).not.toHaveText(
		"0",
	);
	await checkPage(page);

	await page.getByRole("button", { name: "EN", exact: true }).click();
	await expectCurrentSettingsPage(page, "Brands");
	const text = (await page.locator("main").textContent()) ?? "";
	expect(RAW_KEY.test(text)).toBe(false);
	await page.getByRole("button", { name: "VI", exact: true }).click();
	await settingsNav(page)
		.getByRole("link", { name: "Cửa hàng", exact: true })
		.click();
	await expectCurrentSettingsPage(page, "Cửa hàng");
	await settingsNav(page).getByRole("link", { name: "Thương hiệu" }).click();
	await expectCurrentSettingsPage(page, "Thương hiệu");
	await expect(page.getByTestId("brand-name")).toHaveText("Brand One");
	await expect(page.getByTestId("brand-menu-imported")).toContainText(
		"Thực đơn đã được nhập từ danh mục POS của Cửa hàng mẫu 1",
	);
	await expect(page.getByTestId("brand-import")).toHaveCount(0);
	expectNoConsoleErrors(page);
});
