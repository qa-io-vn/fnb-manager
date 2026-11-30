import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
	COFFEE_M,
	placeCustomerOrder,
	seedCustomer,
} from "../test/support/seed";
import {
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/a11y-phone (axe in the design review found two defects on the counter's phone screens), on a staff
// member's phone in Chromium (Pixel 7) and WebKit (iPhone 14), against the real stack:
// - the account button showed only its initial (hidden from assistive technology) below the sm breakpoint and had no
//   accessible name: it is named by the person and their role, and axe finds no button without a name;
// - "Bắt đầu pha" (the kit's filled warning button) was ink on the light amber at about 2.8:1: its label reaches 4.5:1
//   in light and in dark, and axe finds no colour-contrast violation on the queue with a new order on it;
// - boundary values: the phone widths of the two devices (412 and 390, both under sm = 640) and 4.5:1;
// - equivalence partitions of the colour scheme: light and dark;
// - the Món tab's new words (the design of 2026-11-30, screen 27): "Hết hôm nay" and "Bán lại" are buttons named with
//   the item, 44 px or more, the hint and the "Hết hôm nay · sáng mai tự bán lại" line readable, axe clean, no
//   horizontal scroll, in light and dark; the item is put back on sale at the end.
// The screens for the review are taken on the 390 px phone (phone-webkit, iPhone 14) when A11Y_SHOTS_DIR is set.

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
});

async function axeViolations(page: Page): Promise<string[]> {
	const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
	return result.violations.map(
		(violation) =>
			`${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
	);
}

async function shot(page: Page, name: string): Promise<void> {
	const folder = process.env.A11Y_SHOTS_DIR;
	if (folder === undefined || folder === "") return;
	if (test.info().project.name !== "phone-webkit") return;
	await page.screenshot({ path: `${folder}/${name}.png`, fullPage: false });
}

test("the phone's account button has a name, and 'Bắt đầu pha' reads at 4.5:1 in light and dark, with no axe violation", async ({
	page,
	seeded,
	db,
}) => {
	const width = page.viewportSize()?.width ?? 0;
	expect(width).toBeLessThan(640);
	await signIn(page, seeded.people.staff);

	// the account button: only the initial shows on a phone, and the name says who and in which role
	const account = page.getByTestId("account");
	await expect(account).toBeVisible();
	await expect(account).toHaveAccessibleName(/^Tài khoản: .+, Nhân viên$/);
	await expect(
		page.getByRole("button", { name: /^Tài khoản: / }),
	).toBeVisible();

	// a new order from the customer app puts "Bắt đầu pha" on the queue
	const customer = await seedCustomer(db, seeded);
	const placed = await placeCustomerOrder(db, seeded, customer, {
		table: seeded.tables.t1,
		lines: [{ size: seeded.sizes.coffeeM, qty: 1 }],
		expectedTotal: COFFEE_M,
	});
	expect(placed.state).toBe("placed");
	const start = page
		.locator(`[data-order-id="${placed.order?.id ?? ""}"]`)
		.getByTestId("card-start");
	await expect(start).toHaveText("Bắt đầu pha", { timeout: 10_000 });

	for (const scheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		await expect(start).toBeVisible();
		expect(await contrastOf(start), scheme).toBeGreaterThanOrEqual(4.5);
		expect(await axeViolations(page), scheme).toEqual([]);
		await shot(page, `counter-queue-start-${scheme}-phone`);
	}
	await page.emulateMedia({ colorScheme: "light" });
});

test("the Món tab says 'Hết hôm nay' and 'Bán lại' on the phone: named buttons of 44 px, readable, axe clean, in light and dark", async ({
	page,
	seeded,
}) => {
	await signIn(page, seeded.people.staff);
	await nav(page, "menu").click();
	const row = page.locator('[data-testid="menu-row"][data-item="Trà đào"]');
	const off = row.getByRole("button", { name: "Hết hôm nay: Trà đào" });
	await expect(off).toHaveText("Hết hôm nay");
	await expect(page.getByTestId("sold-out-hint")).toContainText(
		"Bấm Hết hôm nay: ứng dụng ẩn món trong vài giây, sáng mai tự bán lại.",
	);
	await off.click();
	await expect(page.getByTestId("toast")).toContainText("Đã báo hết Trà đào");
	const back = row.getByRole("button", { name: "Bán lại: Trà đào" });
	await expect(back).toHaveText("Bán lại");
	const line = row.getByTestId("sold-out-today");
	await expect(line).toHaveText("Hết hôm nay · sáng mai tự bán lại");
	await row.scrollIntoViewIfNeeded();
	try {
		for (const scheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			for (const button of await page.getByTestId("sold-out-action").all()) {
				const box = await button.boundingBox();
				expect(box?.height ?? 0, scheme).toBeGreaterThanOrEqual(44);
			}
			expect(await contrastOf(line), scheme).toBeGreaterThanOrEqual(4.5);
			expect(await contrastOf(back), scheme).toBeGreaterThanOrEqual(4.5);
			expect(await axeViolations(page), scheme).toEqual([]);
			await expectNoHorizontalScroll(page);
			await page.evaluate(() => window.scrollTo(0, 0));
			await page.locator("main").evaluate((main) => main.scrollTo(0, 0));
			await shot(page, `counter-menu-sold-out-today-${scheme}-phone`);
		}
	} finally {
		await page.emulateMedia({ colorScheme: "light" });
		await back.click();
		await expect(row.getByTestId("sold-out-action")).toHaveText("Hết hôm nay");
	}
});
