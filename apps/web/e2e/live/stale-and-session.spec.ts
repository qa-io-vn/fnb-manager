import { checkPage } from "../support/checks";
import { isLocalStackConfigured, seededLogin } from "../support/local-stack";
import { expect, type Page, test } from "../support/policy-test";
import {
	expectNoConsoleErrors,
	watchConsoleErrors,
} from "../support/reports";

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

const tenMorningHoChiMinh = new Date("2026-12-02T03:00:00.000Z");

async function signIn(page: Page) {
	await page.goto("/#/dang-nhap");
	await page.getByLabel("E-mail").fill(seededLogin.email);
	await page.getByLabel("Mật khẩu").fill(seededLogin.password);
	await page.getByRole("button", { name: "Đăng nhập" }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
}

async function serveNewestSync(page: Page, finishedAt: Date | null) {
	await page.route("**/rest/v1/sync_runs?*", async (route) => {
		const url = route.request().url();
		if (!url.includes("select=finished_at")) return route.fallback();
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(
				finishedAt ? [{ finished_at: finishedAt.toISOString() }] : [],
			),
		});
	});
}

test("a stale store shows the banner, and a fresh sync clears it", async ({
	page,
}) => {
	watchConsoleErrors(page);
	await page.clock.setFixedTime(tenMorningHoChiMinh);
	await serveNewestSync(
		page,
		new Date(tenMorningHoChiMinh.getTime() - 3 * 60 * 60_000),
	);
	await signIn(page);
	const banner = page.getByTestId("stale-data-banner");
	await expect(banner).toHaveText("Dữ liệu chưa được cập nhật từ 07:00.");
	await checkPage(page);

	await page.unroute("**/rest/v1/sync_runs?*");
	await serveNewestSync(
		page,
		new Date(tenMorningHoChiMinh.getTime() - 5 * 60_000),
	);
	await page.reload();
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
	await expect(page.getByTestId("freshness-badge")).toContainText("09:55");
	await expect(banner).toHaveCount(0);
	expectNoConsoleErrors(page);
});

test("a session ended elsewhere returns to the same route after sign-in", async ({
	page,
	context,
}) => {
	watchConsoleErrors(page);
	await signIn(page);
	await page.goto("/#/cai-dat/cua-hang");
	await expect(page).toHaveURL(/#\/cai-dat\/cua-hang$/);

	const other = await context.newPage();
	await other.goto("/");
	await other.getByRole("button", { name: "Đăng xuất" }).click();
	await expect(other).toHaveURL(/#\/dang-nhap$/);
	await expect(other.getByTestId("session-expired")).toHaveCount(0);
	await other.close();

	await expect(page).toHaveURL(/#\/dang-nhap$/);
	await expect(page.getByTestId("session-expired")).toBeVisible();
	await checkPage(page);
	await page.getByLabel("E-mail").fill(seededLogin.email);
	await page.getByLabel("Mật khẩu").fill(seededLogin.password);
	await page.getByRole("button", { name: "Đăng nhập" }).click();
	await expect(page).toHaveURL(/#\/cai-dat\/cua-hang$/);
});
