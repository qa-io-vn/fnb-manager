import { expect, test } from "../support/policy-test";
import { expectNoConsoleErrors, watchConsoleErrors } from "../support/reports";

const lateEveningInHoChiMinhCity = new Date("2026-11-04T14:30:00.000Z");

test("the demo's sample data never shows the stale-data banner", async ({
	page,
}) => {
	watchConsoleErrors(page);
	await page.clock.setFixedTime(lateEveningInHoChiMinhCity);
	await page.goto("/");
	await expect(page.getByTestId("demo-banner")).toBeVisible();
	await expect(page.getByTestId("freshness-badge")).toBeVisible();
	await expect(page.getByTestId("stale-data-banner")).toHaveCount(0);
	expectNoConsoleErrors(page);
});
