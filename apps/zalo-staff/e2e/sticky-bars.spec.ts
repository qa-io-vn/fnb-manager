import {
	checkMiniAppScreen,
	MINI_APP_VIEWPORT,
	watchMiniAppPage,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, test } from "@playwright/test";
import { expectActionBarOnTabs, tabThrough } from "./bar-checks";

// Test design (ISTQB) for the action bars of the checklist and of Đóng ca (deep dive S8), at 360 px in every phone
// project (light, dark, WebKit): the bars were hand-made, stuck 56 px and 48 px up and unmarked, so the shell neither
// counted them nor scrolled a focused control clear of them. Use case: a keyboard user tabs through the screen and no
// control they reach is hidden behind a bar (WCAG 2.4.11); the bar is the kit's, sitting on the tab bar.

test.use({ viewport: MINI_APP_VIEWPORT });

test.beforeEach(async ({ page }) => {
	await watchMiniAppPage(page);
});

test("the checklist's Hoàn tất bar sits on the tab bar and never hides a control from the keyboard", async ({
	page,
}) => {
	await page.clock.setFixedTime(new Date("2026-11-18T08:30:00+07:00"));
	await page.goto("./?role=staff");
	await page
		.getByTestId("home-card-checklist")
		.getByRole("button", { name: "Mở danh sách" })
		.click();
	await expect(page.getByTestId("checklist-run-state")).toHaveAttribute(
		"data-access",
		"edit",
	);
	await expectActionBarOnTabs(page, "finish-bar");
	const reached = await tabThrough(page, 60);
	expect(reached.filter((step) => !step.inBar).length).toBeGreaterThan(4);
	expect(reached.some((step) => step.inBar)).toBe(true);
	expect(
		reached.filter((step) => step.obscuredBy !== null),
		"controls hidden behind a bar",
	).toEqual([]);
	await checkMiniAppScreen(page);
});

test("Đóng ca's count bar sits on the tab bar and never hides a control from the keyboard", async ({
	page,
}) => {
	await page.clock.setFixedTime(new Date("2026-11-18T21:30:00+07:00"));
	await page.goto("./?role=staff&revenue=store_totals");
	await page
		.getByRole("navigation", { name: "Điều hướng chính" })
		.getByRole("button", { name: "Ca làm" })
		.click();
	await page.getByTestId("open-close").click();
	await expect(page.getByTestId("close-count")).toBeVisible();
	await expectActionBarOnTabs(page, "count-bar");
	await expect(
		page.getByTestId("count-bar").getByTestId("running-total"),
	).toBeVisible();
	const reached = await tabThrough(page, 80);
	expect(reached.filter((step) => !step.inBar).length).toBeGreaterThan(10);
	expect(
		reached.filter((step) => step.obscuredBy !== null),
		"controls hidden behind a bar",
	).toEqual([]);
	await checkMiniAppScreen(page);
});
