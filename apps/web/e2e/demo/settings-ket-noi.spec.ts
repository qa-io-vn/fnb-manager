import { checkPage } from "../support/checks";
import { expect, test } from "../support/policy-test";
import {
	expectNoConsoleErrors,
	REPORT_CLOCK,
	watchConsoleErrors,
} from "../support/reports";
import { expectCurrentSettingsPage, openSettings } from "../support/settings";

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(REPORT_CLOCK);
	watchConsoleErrors(page);
});

test("the demo shows its two stores' connections read-only", async ({
	page,
}) => {
	await openSettings(page, "ket-noi");
	await expectCurrentSettingsPage(page, "Cửa hàng & kết nối");
	await expect(page.getByTestId("connections-demo")).toBeVisible();
	const cards = page.getByTestId("connection-card");
	await expect(cards).toHaveCount(2);
	await expect(cards.first().getByTestId("connection-health")).toHaveText(
		"Đang đồng bộ",
	);
	await expect(cards.first()).toContainText("Tài khoản 1");
	await expect(
		page.getByRole("button", { name: "Tạm dừng đồng bộ trong ngày" }),
	).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Yêu cầu đồng bộ lại" }),
	).toHaveCount(0);
	await checkPage(page);
	expectNoConsoleErrors(page);
});
