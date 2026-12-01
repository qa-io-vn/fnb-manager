import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import type { Sql } from "postgres";
import {
	asCustomer,
	type SeededTenant,
	seedCustomer,
} from "../../test/support/seed";
import {
	asMember,
	expect,
	expectNoHorizontalScroll,
	refusalOf,
	signIn,
} from "./fixtures";

// The flows of Quản lý → "Thực đơn và giá" (ADR-080, Design 2 screens 16 to 26) and of the owner's display names
// (ADR-081, Quản lý → Cửa hàng → "Tên hiển thị"), shared by menu-editor.tablet.spec.ts and menu-editor.phone.spec.ts,
// so each flow runs on every counter project: the tablets at 1280 and 1024 in Chromium and 1280 in WebKit (the editor
// beside the list) and the phones in Chromium and WebKit (the editor as a page). Each test works on a group of its own
// ("Nhóm thử", three items) seeded before it and taken away after it with every topping group it made, and puts the
// seeded groups' order and the store's and the brand's names back, so the rest of the suite finds the menu as seeded.
// axe (WCAG 2.2 A and AA) runs on each new screen in light and in dark.

export const MENU = "/#/quan-ly/thuc-don";
export const GROUP = "Nhóm thử";
export const ONE = "Món thử một";
export const TWO = "Món thử hai";
export const THREE = "Món thử ba";
export const TOPPINGS = "Topping thử";
const SEEDED_BRAND_NAME = "Synthetic brand";

export interface Trial {
	readonly group: string;
	readonly one: string;
	readonly two: string;
	readonly three: string;
	readonly oneSize: string;
	readonly twoSizes: readonly [string, string];
}

/** The test's own group: "Món thử một" (one size, 29.000đ), "Món thử hai" (Vừa 30.000đ, Lớn 36.000đ), "Món thử ba". */
export async function seedTrial(db: Sql, seeded: SeededTenant): Promise<Trial> {
	await dropTrial(db, seeded);
	const group = randomUUID();
	const one = randomUUID();
	const two = randomUUID();
	const three = randomUUID();
	const oneSize = randomUUID();
	const twoSizes = [randomUUID(), randomUUID()] as const;
	const t = seeded.tenantId;
	const b = seeded.brandId;
	await db`insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) values (${group}, ${t}, ${b}, ${GROUP}, 10)`;
	await db`insert into public.menu_items (id, tenant_id, brand_id, category_id, name, sort_order)
		values (${one}, ${t}, ${b}, ${group}, ${ONE}, 1), (${two}, ${t}, ${b}, ${group}, ${TWO}, 2), (${three}, ${t}, ${b}, ${group}, ${THREE}, 3)`;
	await db`insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
		values (${oneSize}, ${t}, ${b}, ${one}, null, 29000, 1, true),
			(${twoSizes[0]}, ${t}, ${b}, ${two}, 'Vừa', 30000, 1, true),
			(${twoSizes[1]}, ${t}, ${b}, ${two}, 'Lớn', 36000, 2, false),
			(${randomUUID()}, ${t}, ${b}, ${three}, null, 25000, 1, true)`;
	return { group, one, two, three, oneSize, twoSizes };
}

/** Takes the test's group, its items (archived ones too) and its topping groups away; the names and the order back. */
export async function dropTrial(db: Sql, seeded: SeededTenant): Promise<void> {
	const b = seeded.brandId;
	await db`delete from public.menu_option_groups where brand_id = ${b} and name like ${`${TOPPINGS}%`}`;
	await db`delete from public.menu_items where brand_id = ${b} and category_id in (
		select id from public.menu_categories where brand_id = ${b} and name not in ('Cà phê', 'Trà', 'Bánh'))`;
	await db`delete from public.menu_categories where brand_id = ${b} and name not in ('Cà phê', 'Trà', 'Bánh')`;
	await db`update public.menu_categories set sort_order = case name when 'Cà phê' then 1 when 'Trà' then 2 else 3 end
		where brand_id = ${b}`;
	await db`update public.stores set display_name = null where tenant_id = ${seeded.tenantId} and display_name is not null`;
	await db`update public.brands set display_name = ${SEEDED_BRAND_NAME} where id = ${b} and display_name <> ${SEEDED_BRAND_NAME}`;
}

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe on the page (or a part of it) in light and in dark, and no horizontal scroll. */
export async function expectAccessible(
	page: Page,
	what: string,
	scope?: string,
): Promise<void> {
	try {
		for (const scheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			let builder = new AxeBuilder({ page }).withTags(WCAG);
			if (scope !== undefined) builder = builder.include(scope);
			const result = await builder.analyze();
			expect(
				result.violations.map(
					(violation) =>
						`${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
				),
				`${what} in ${scheme}`,
			).toEqual([]);
			await expectNoHorizontalScroll(page);
		}
	} finally {
		await page.emulateMedia({ colorScheme: "light" });
	}
}

/** Whether the editor sits beside the list (a tablet of 1024 px or more) or is a page of its own (a phone). */
export async function isWide(page: Page): Promise<boolean> {
	return (page.viewportSize()?.width ?? 0) >= 1024;
}

export async function openMenu(
	page: Page,
	seeded: SeededTenant,
): Promise<void> {
	await signIn(page, seeded.people.owner);
	await page.goto(MENU);
	await expect(page.getByTestId("menu-list")).toBeVisible();
	await expect(row(page, ONE)).toBeVisible();
}

export function row(page: Page, name: string): Locator {
	return page.locator(`[data-testid="menu-item-row"][data-item="${name}"]`);
}

export function trialGroup(page: Page): Locator {
	return page.locator(`[data-testid="menu-group"][data-group="${GROUP}"]`);
}

export async function namesInTrial(page: Page): Promise<string[]> {
	return await trialGroup(page)
		.getByTestId("menu-item-row")
		.evaluateAll((rows) =>
			rows.map((each) => each.getAttribute("data-item") ?? ""),
		);
}

/** Opens an item: beside the list on a tablet, as a page on a phone. */
export async function openItem(page: Page, name: string): Promise<Locator> {
	await row(page, name).getByTestId("menu-item-open").click();
	const editor = page.getByTestId("menu-item-editor");
	await expect(editor).toHaveAttribute("data-item", name);
	if (await isWide(page))
		await expect(page.getByTestId("menu-list")).toBeVisible();
	else await expect(page.getByTestId("menu-list")).toHaveCount(0);
	return editor;
}

/** Back to the list from an item (a phone's page); a tablet keeps both. */
export async function backToList(page: Page): Promise<void> {
	if (!(await isWide(page))) await page.getByTestId("menu-item-back").click();
	await expect(page.getByTestId("menu-list")).toBeVisible();
}

export async function saveItem(page: Page): Promise<void> {
	await page.getByTestId("menu-item-save").click();
}

export async function toast(page: Page, text: string): Promise<void> {
	await expect(page.getByTestId("toast")).toContainText(text);
}

export interface ItemRow {
	readonly name: string;
	readonly name_en: string | null;
	readonly description: string | null;
	readonly description_en: string | null;
	readonly labels: string[];
	readonly in_app: boolean;
	readonly visible: boolean;
	readonly archived: boolean;
	readonly sort_order: number;
	readonly version: number;
}

export async function itemRow(
	db: Sql,
	id: string,
): Promise<ItemRow | undefined> {
	const [found] = await db<ItemRow[]>`
		select name, name_en, description, description_en, labels, in_app, visible, archived_at is not null as archived,
			sort_order, version
		from public.menu_items where id = ${id}`;
	return found;
}

/** The names of the test group's items in the order saved (archived ones left out). */
export async function savedOrder(db: Sql, trial: Trial): Promise<string[]> {
	const rows = await db<{ name: string }[]>`
		select name from public.menu_items where category_id = ${trial.group} and archived_at is null order by sort_order, name`;
	return rows.map((each) => each.name);
}

export async function sizesOf(
	db: Sql,
	item: string,
): Promise<{ label: string | null; label_en: string | null; price: number }[]> {
	return await db<
		{ label: string | null; label_en: string | null; price: number }[]
	>`
		select label, label_en, price::int as price from public.menu_item_sizes where item_id = ${item} order by sort_order, label`;
}

/** Whether the customer app's menu of store A offers the item, and whether the counter's does. */
export async function offeredTo(
	db: Sql,
	seeded: SeededTenant,
	item: string,
): Promise<{ customer: boolean; counter: boolean }> {
	const customer = await seedCustomer(db, seeded);
	const app = await asCustomer(db, seeded, customer, async (tx) => {
		const [found] = await tx<
			{ r: unknown }[]
		>`select app.customer_menu(${seeded.storeCodeA}) as r`;
		return JSON.stringify(found?.r ?? null);
	});
	const counter = await asMember(db, seeded.people.staff.id, async (tx) => {
		const [found] = await tx<
			{ r: unknown }[]
		>`select app.counter_menu(${seeded.storeA}::uuid) as r`;
		return JSON.stringify(found?.r ?? null);
	});
	return { customer: app.includes(item), counter: counter.includes(item) };
}

/** The SQLSTATE each editor function answers a member (security: roles and the brand rule). */
export async function editorRefusals(
	db: Sql,
	seeded: SeededTenant,
	userId: string,
	trial: Trial,
): Promise<Record<string, string>> {
	const item = await itemRow(db, trial.one);
	const save = {
		id: trial.one,
		brand_id: seeded.brandId,
		category_id: trial.group,
		name: "Đổi trộm",
		name_en: null,
		description: null,
		description_en: null,
		labels: [],
		photo_path: null,
		visible: true,
		in_app: true,
		counts_for_stamps: true,
		order_types: ["table", "takeaway"],
		sizes: [
			{
				id: trial.oneSize,
				label: null,
				label_en: null,
				price: 1,
				is_default: true,
			},
		],
		option_group_ids: [],
	};
	return {
		save: await refusalOf(
			db,
			userId,
			(tx) =>
				tx`select public.manager_save_menu_item(${tx.json(save as never)}::jsonb, ${item?.version ?? 1})`,
		),
		archive: await refusalOf(
			db,
			userId,
			(tx) =>
				tx`select public.manager_archive_menu_item(${trial.one}::uuid, ${item?.version ?? 1})`,
		),
		reorder: await refusalOf(
			db,
			userId,
			(tx) =>
				tx`select public.manager_reorder_menu(${seeded.brandId}::uuid, 'items', ${trial.group}::uuid,
					array[${trial.one}, ${trial.two}, ${trial.three}]::uuid[], array[${trial.three}, ${trial.two}, ${trial.one}]::uuid[])`,
		),
		write: await directWrite(db, userId, trial),
	};
}

/** The SQLSTATE of a direct write of a menu table by a member, as PostgREST would run it (the tables are closed). */
export async function directWrite(
	db: Sql,
	userId: string,
	trial: Trial,
): Promise<string> {
	return await refusalOf(db, userId, async (tx) => {
		await tx`set local role authenticated`;
		await tx`update public.menu_items set name = 'Đổi trộm' where id = ${trial.one}`;
	});
}

export { expect };
