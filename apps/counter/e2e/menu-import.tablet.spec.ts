import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
	IMPORT_STORE_NAME,
	MARKUP_ITEM,
	type SeededImportBrand,
} from "../test/support/seed";
import {
	expect,
	expectNoHorizontalScroll,
	nav,
	refusalOf,
	signIn,
	test,
} from "./support/fixtures";
import { startImportBrand, stopImportBrand } from "./support/import-brand";

// counter:e2e/menu-import (Món, the owner's one-time import of the brand's empty menu from the POS catalogue,
// ADR-060): the staff app of a synthetic brand with an empty menu and a POS catalogue, on the tablets.
// - use case: the owner opens Món, sees the empty menu and one action, confirms once (a double tap sends one call),
//   reads the counts and sees the imported items, markup in a POS name shown as text, the record naming the owner, and
//   the menu still there after a reload without the action;
// - decision table (who x what the server says): a manager sees the plain sentence and no button, and the server
//   refuses their call and a staff member's (42501, nothing written); the owner told in plain words that the menu was
//   already imported and that the brand already has items, with no button left;
// - accessibility: axe finds no WCAG A/AA violation on the empty menu and the confirmation, the keyboard opens and
//   closes the confirmation with the focus where it belongs, every target is 44 px or more, no horizontal scroll.

let brand: SeededImportBrand;

test.beforeEach(async ({ db, seeded }) => {
	brand = await startImportBrand(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await stopImportBrand(db, seeded, brand);
});

async function expectAccessible(page: Page, scope: string) {
	const results = await new AxeBuilder({ page })
		.include(scope)
		.withTags(["wcag2a", "wcag2aa"])
		.analyze();
	expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

async function expectHitAreas(page: Page, selector: string) {
	const boxes = await page.locator(selector).all();
	expect(boxes.length).toBeGreaterThan(0);
	for (const box of boxes) {
		const size = await box.boundingBox();
		expect(size?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect(size?.width ?? 0).toBeGreaterThanOrEqual(44);
	}
}

test("the owner imports the empty menu from the POS once and sees the items", async ({
	page,
	seeded,
	db,
}) => {
	const dialogs: string[] = [];
	page.on("dialog", (dialog) => {
		dialogs.push(dialog.message());
		void dialog.dismiss();
	});
	const calls: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/rpc/import_menu_from_pos"))
			calls.push(request.postData() ?? "");
	});
	await signIn(page, seeded.people.owner);
	await nav(page, "menu").click();

	const empty = page.getByTestId("menu-empty");
	await expect(empty).toContainText("Thực đơn chưa có món nào");
	await expect(empty).toContainText(IMPORT_STORE_NAME);
	await expect(page.getByTestId("menu-search")).toHaveCount(0);
	await expectNoHorizontalScroll(page);
	await page.getByTestId("menu-import").click();

	const dialog = page.getByRole("dialog", { name: "Nhập thực đơn từ POS?" });
	await expect(dialog).toContainText(IMPORT_STORE_NAME);
	await expect(dialog).toContainText("Chỉ nhập được một lần");
	await expect(dialog).toContainText("chỉ vào thực đơn đang trống");
	expect(calls).toHaveLength(0);

	// a double tap is one call
	await page.getByTestId("menu-import-confirm").dblclick();
	const result = page.getByTestId("menu-import-result");
	await expect(result).toContainText("Đã nhập thực đơn từ POS");
	for (const [key, value] of Object.entries(brand.counts))
		await expect(page.getByTestId(`menu-import-count-${key}`)).toHaveText(
			String(value),
		);
	await expect(dialog).toHaveCount(0);
	expect(calls).toHaveLength(1);
	expect(JSON.parse(calls[0] ?? "{}")).toEqual({
		p_brand: brand.brandId,
		p_store: brand.storeId,
	});

	// the items are on the screen (the beer is kept hidden); markup is text
	await expect(page.getByTestId("menu-row")).toHaveCount(4);
	await expect(
		page.locator('[data-testid="menu-row"][data-item="Trà sữa"]'),
	).toContainText("35.000đ");
	await expect(
		page.getByTestId("menu-row").filter({ hasText: MARKUP_ITEM }),
	).toBeVisible();
	await expect(
		page.getByTestId("menu-row").filter({ hasText: "Bia lon" }),
	).toHaveCount(0);
	await expect(page.locator("img[src='x']")).toHaveCount(0);
	expect(dialogs).toEqual([]);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
	await expectNoHorizontalScroll(page);

	// recorded with who ran it, and still there after a reload, without the action
	const [record] = await db<{ imported_by: string }[]>`
		select imported_by::text from public.menu_imports where brand_id = ${brand.brandId}`;
	expect(record?.imported_by).toBe(seeded.people.owner.id);
	await page.reload();
	await expect(page.getByTestId("menu-row")).toHaveCount(4);
	await expect(page.getByTestId("menu-empty")).toHaveCount(0);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
});

test("the keyboard opens and closes the confirmation, every target is 44 px, and axe finds nothing", async ({
	page,
	seeded,
}) => {
	await signIn(page, seeded.people.owner);
	await nav(page, "menu").click();
	await expect(page.getByTestId("menu-empty")).toBeVisible();
	await expectAccessible(page, '[data-testid="menu-empty"]');
	await expectHitAreas(page, '[data-testid="menu-import"]');

	const action = page.getByTestId("menu-import");
	await action.focus();
	await page.keyboard.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Nhập thực đơn từ POS?" });
	await expect(dialog).toBeVisible();
	// the focus starts on Cancel, so one Enter does not import
	await expect(page.getByTestId("menu-import-cancel")).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("menu-import-confirm")).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(page.getByRole("button", { name: "Đóng" })).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("menu-import-cancel")).toBeFocused();
	await expectAccessible(page, '[data-testid="menu-import-dialog"]');
	await expectHitAreas(
		page,
		'[data-testid="menu-import-dialog"] button:not([aria-hidden="true"])',
	);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(action).toBeFocused();
	await expectNoHorizontalScroll(page);
});

test("the owner is told in plain words that the menu was already imported, and has no button left", async ({
	page,
	seeded,
	db,
}) => {
	await db`insert into public.menu_imports (brand_id, tenant_id, store_id, pos_account_id, counts)
		values (${brand.brandId}, ${seeded.tenantId}, ${brand.storeId}, ${brand.accountId}, ${db.json({ items: 0 } as never)})`;
	await signIn(page, seeded.people.owner);
	await nav(page, "menu").click();
	await page.getByTestId("menu-import").click();
	await page.getByTestId("menu-import-confirm").click();
	const refusal = page.getByTestId("menu-import-refusal");
	await expect(refusal).toContainText(
		"đã được nhập từ POS một lần rồi, không nhập lại được",
	);
	await expect(refusal).not.toContainText("đây");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
	expect(
		(
			await db<{ n: number }[]>`
				select count(*)::int as n from public.menu_items where brand_id = ${brand.brandId}`
		)[0]?.n,
	).toBe(0);
});

test("the owner is told in plain words that the brand already has items, and has no button left", async ({
	page,
	seeded,
	db,
}) => {
	// an item switched off: the counter's menu shows none, the brand has one
	const category = randomUUID();
	await db`insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
		values (${category}, ${seeded.tenantId}, ${brand.brandId}, 'Nhóm thử', 1)`;
	await db`insert into public.menu_items (tenant_id, brand_id, category_id, name, sort_order, visible)
		values (${seeded.tenantId}, ${brand.brandId}, ${category}, 'Món đang tắt', 1, false)`;
	await signIn(page, seeded.people.owner);
	await nav(page, "menu").click();
	await page.getByTestId("menu-import").click();
	await page.getByTestId("menu-import-confirm").click();
	await expect(page.getByTestId("menu-import-refusal")).toContainText(
		"đã có món trong thực đơn nên không nhập được từ POS",
	);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
	expect(
		(
			await db<{ n: number }[]>`
				select count(*)::int as n from public.menu_imports where brand_id = ${brand.brandId}`
		)[0]?.n,
	).toBe(0);
});

test("a manager is told the owner can import it and has no button; the server refuses a manager's and a staff member's call", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "menu").click();
	const empty = page.getByTestId("menu-empty");
	await expect(empty).toContainText(
		"Chủ quán có thể nhập thực đơn từ POS ở màn hình này.",
	);
	await expect(page.getByTestId("menu-import")).toHaveCount(0);
	await expect(empty.getByRole("button")).toHaveCount(0);

	// the hidden button is no protection: the server refuses the call itself
	for (const who of [seeded.people.manager, seeded.people.staff]) {
		expect(
			await refusalOf(
				db,
				who.id,
				(tx) =>
					tx`select public.import_menu_from_pos(${brand.brandId}::uuid, ${brand.storeId}::uuid)`,
			),
		).toBe("42501");
	}
	expect(
		(
			await db<{ n: number }[]>`
				select count(*)::int as n from public.menu_imports where brand_id = ${brand.brandId}`
		)[0]?.n,
	).toBe(0);
	// and the owner's call works through the same function (the control)
	expect(
		await refusalOf(
			db,
			seeded.people.owner.id,
			(tx) =>
				tx`select public.import_menu_from_pos(${brand.brandId}::uuid, ${brand.storeId}::uuid)`,
		),
	).toBe("ok");
});
