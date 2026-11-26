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

const RAW_KEY = /\b(settings|operations|report|theme)\.[a-z]+[A-Za-z_]*\./;

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(REPORT_CLOCK);
	watchConsoleErrors(page);
});

/**
 * ADR-058: the demo has no online menu and no tables, so both pages show a plain note and no control, are listed after
 * Bản tin, and read in both languages and colour schemes.
 */
for (const [slug, title, english] of [
	["thuc-don-truc-tuyen", "Thực đơn trực tuyến", "Online menu"],
	["ban-va-ma-qr", "Bàn & mã QR", "Tables & QR codes"],
] as const) {
	test(`${title} shows the demo's plain note and no form, listed after Bản tin, in both languages and colour schemes`, async ({
		page,
	}) => {
		await openSettings(page, slug);
		await expectCurrentSettingsPage(page, title);
		const names = await settingsNav(page).getByRole("link").allTextContents();
		expect(names.indexOf(title)).toBeGreaterThan(names.indexOf("Bản tin"));
		await expect(page.getByTestId("ordering-demo")).toHaveText(
			"Bản demo không có thực đơn trực tuyến hay bàn. Hãy đăng nhập để dùng trang này.",
		);
		await expect(
			page.locator("main input, main textarea, main select"),
		).toHaveCount(0);
		await checkPage(page);
		await page.getByRole("button", { name: "EN", exact: true }).click();
		await expectCurrentSettingsPage(page, english);
		await expect(page.getByTestId("ordering-demo")).toContainText(
			"The demo has no online menu or tables",
		);
		const text = (await page.locator("main").textContent()) ?? "";
		expect(RAW_KEY.test(text)).toBe(false);
		await page.getByRole("button", { name: "VI", exact: true }).click();
		expectNoConsoleErrors(page);
	});
}
