import type { SeededImportBrand } from "../test/support/seed";
import {
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";
import { startImportBrand, stopImportBrand } from "./support/import-brand";

// counter:e2e/menu-import on a phone (the owner at the counter's Món from a phone): the empty menu, the confirmation as
// a sheet, the counts and the items fit the width, every target is 44 px or more, a manager sees no button.

let brand: SeededImportBrand;

test.beforeEach(async ({ db, seeded }) => {
	brand = await startImportBrand(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await stopImportBrand(db, seeded, brand);
});

test("the owner imports the menu from a phone and nothing runs past the width", async ({
	page,
	seeded,
}) => {
	await signIn(page, seeded.people.owner);
	await nav(page, "menu").click();
	await expect(page.getByTestId("menu-empty")).toBeVisible();
	await expectNoHorizontalScroll(page);
	const action = page.getByTestId("menu-import");
	expect((await action.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
	await action.click();
	const dialog = page.getByRole("dialog", { name: "Nhập thực đơn từ POS?" });
	await expect(dialog).toBeVisible();
	await expectNoHorizontalScroll(page);
	for (const button of await dialog.getByRole("button").all()) {
		const size = await button.boundingBox();
		expect(size?.height ?? 0).toBeGreaterThanOrEqual(44);
	}
	await page.getByTestId("menu-import-confirm").click();
	await expect(page.getByTestId("menu-import-result")).toContainText(
		"Đã nhập thực đơn từ POS",
	);
	await expect(page.getByTestId("menu-row")).toHaveCount(4);
	await expectNoHorizontalScroll(page);
});

test("a manager sees the plain sentence and no button on a phone", async ({
	page,
	seeded,
}) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "menu").click();
	await expect(page.getByTestId("menu-empty")).toContainText(
		"Chủ quán có thể nhập thực đơn từ POS ở màn hình này.",
	);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
	await expectNoHorizontalScroll(page);
});
