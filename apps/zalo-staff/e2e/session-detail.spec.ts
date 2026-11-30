import {
	checkMiniAppScreen,
	watchMiniAppPage,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, test } from "@playwright/test";

// Test design (ISTQB) for the technical line of a failed sign-in (deep dive S2), on the Development build of the
// synthetic brand-3 (the b3 projects: light, dark, WebKit). Decision table of the failure the stand-in answers (no
// network, a refused Zalo token, a disabled app, a Zalo relay that is out) against the title and the code shown, so a
// tester's screenshot says what failed. The Testing build's session.spec.ts checks that no code is printed there.

test.beforeEach(async ({ page }) => {
	await watchMiniAppPage(page);
});

for (const [scenario, title, detail] of [
	["failed", "Chưa kết nối được", "session fetch"],
	["refused", "Chưa đăng nhập được", "session 401 zalo_token_refused"],
	["forbidden", "Tài khoản chưa được phép", "session 403 app_disabled"],
	["outage", "Hệ thống đang tạm gián đoạn", "session 503 zalo_unavailable"],
] as const) {
	test(`a Development build prints the code of the ${scenario} sign-in`, async ({
		page,
	}) => {
		await page.goto(`./?session=${scenario}`);
		await expect(
			page.getByRole("heading", { level: 1, name: title }),
		).toBeVisible();
		await expect(page.getByTestId("failed-detail")).toHaveText(detail);
		await expect(page.getByRole("button", { name: "Thử lại" })).toHaveCount(1);
		await checkMiniAppScreen(page);
	});
}
