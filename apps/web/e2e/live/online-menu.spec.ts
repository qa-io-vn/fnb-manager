import type { SupabaseClient } from "@supabase/supabase-js";
import { checkPage } from "../support/checks";
import { isLocalStackConfigured } from "../support/local-stack";
import {
	addBrand,
	appliedOrderingMigrations,
	ORDERING_MIGRATIONS,
	syntheticPng,
	watchDataResponses,
} from "../support/ordering-fixture";
import { expect, type Locator, type Page, test } from "../support/policy-test";
import {
	type RealTenantsSnapshot,
	snapshotRealTenants,
} from "../support/real-tenants";
import { expectNoConsoleErrors, watchConsoleErrors } from "../support/reports";
import { openSettings } from "../support/settings";
import {
	createSettingsFixture,
	openFixtureDatabase,
	type SettingsFixture,
} from "../support/settings-fixture";

/**
 * e2e:live/online-menu (ADR-058, phases 1 to 3 on the web): the owner seeds and curates a brand's online menu on the
 * local stack, then sets a store up for ordering.
 *
 * Test design (ISTQB):
 * - State transition testing: a menu goes from empty -> seeded (one section per POS type, items visible) -> curated
 *   (an item hidden, a description written); a store's settings go from none -> inserted -> updated; an item goes from
 *   offered -> not offered at one store and stays offered at the other.
 * - Boundary values: a description of 61 characters is refused on the page and never reaches the database.
 * - Decision table of the roles: the owner with every store seeds and curates; a store-limited manager sees the
 *   brand's menu read-only and edits only its own store.
 * - Security: no full phone number in any data response; the database rows change only as the page says.
 * Parts whose migration is not applied on this stack are skipped with the reason.
 */

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

type Sql = ReturnType<typeof openFixtureDatabase>;

let fixture: SettingsFixture | undefined;
let before: RealTenantsSnapshot | undefined;
let brandId = "";
let applied = new Set<string>();
const uploadedPaths: string[] = [];
let owner: SupabaseClient | null = null;

function settings(): SettingsFixture {
	if (fixture === undefined) throw new Error("the fixture was not created");
	return fixture;
}

async function withSql<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
	const sql = openFixtureDatabase();
	try {
		return await run(sql);
	} finally {
		await sql.end();
	}
}

test.beforeAll(async () => {
	before = await snapshotRealTenants();
	fixture = await createSettingsFixture();
	const made = settings();
	brandId = await withSql((sql) => addBrand(sql, made.tenantId, made.storeIds));
	applied = await withSql(appliedOrderingMigrations);
});

test.afterAll(async () => {
	if (owner !== null && uploadedPaths.length > 0) {
		await owner.storage.from("menu-photos").remove(uploadedPaths);
	}
	await owner?.auth.signOut();
	await fixture?.teardown();
	if (before !== undefined) {
		expect(await snapshotRealTenants(before)).toEqual(before);
	}
});

async function openMenu(page: Page, role: "owner" | "store-manager") {
	watchConsoleErrors(page);
	await settings().signIn(page, role);
	await openSettings(page, "thuc-don-truc-tuyen");
	await expect(page.getByTestId("online-menu-page")).toBeVisible();
}

function itemRow(page: Page, external: string): Locator {
	return page.locator(
		`[data-testid="online-menu-item"][data-item="${external}"]`,
	);
}

interface ItemState {
	readonly item_external_id: string;
	readonly visible: boolean;
	readonly description: string | null;
	readonly restricted: boolean;
}

async function itemStates(): Promise<ItemState[]> {
	return withSql(
		(sql) => sql<ItemState[]>`
			select item_external_id, visible, description, restricted
			from public.online_menu_items
			where brand_id = ${brandId}
			order by item_external_id
		`,
	);
}

test("the owner seeds the brand's menu from the POS, hides an item and writes a description; a description of 61 characters is refused", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.menu),
		"migration online_menu not applied",
	);
	const responses = watchDataResponses(page);
	await openMenu(page, "owner");
	await page.getByTestId("online-menu-seed-button").click();
	await expect(page.getByTestId("online-menu-seed-status")).toHaveText(
		"Đã thêm 3 nhóm và 6 món (0 món hạn chế đang ẩn).",
	);
	await expect(page.getByTestId("online-menu-section")).toHaveCount(3);
	await expect(page.getByTestId("online-menu-item")).toHaveCount(6);
	await expect(itemRow(page, "ITEM-1")).toContainText("35.000 ₫");
	expect((await itemStates()).every((row) => row.visible)).toBe(true);

	await itemRow(page, "ITEM-6")
		.getByTestId("online-menu-item-visible-toggle")
		.click();
	await expect(itemRow(page, "ITEM-6")).toHaveAttribute(
		"data-visible",
		"false",
	);

	await itemRow(page, "ITEM-1").getByTestId("online-menu-item-edit").click();
	const form = itemRow(page, "ITEM-1").getByTestId("online-menu-item-form");
	await form.getByTestId("online-menu-item-description").fill("a".repeat(61));
	await form.getByTestId("online-menu-item-save").click();
	await expect(form.getByTestId("settings-field-error")).toHaveText(
		"Tối đa 60 ký tự.",
	);
	expect(
		(await itemStates()).find((row) => row.item_external_id === "ITEM-1")
			?.description,
	).toBeNull();
	await form
		.getByTestId("online-menu-item-description")
		.fill("Trà sữa trân châu đường đen");
	await form.getByTestId("online-menu-item-save").click();
	await expect(
		itemRow(page, "ITEM-1").getByTestId("online-menu-item-description-text"),
	).toHaveText("Trà sữa trân châu đường đen");
	const states = await itemStates();
	expect(
		states.find((row) => row.item_external_id === "ITEM-1")?.description,
	).toBe("Trà sữa trân châu đường đen");
	expect(states.find((row) => row.item_external_id === "ITEM-6")?.visible).toBe(
		false,
	);
	await checkPage(page);
	expect(await responses.count()).toBeGreaterThan(0);
	expect(await responses.phoneLeaks()).toEqual([]);
	expectNoConsoleErrors(page);
});

test("a store-limited manager sees the brand's menu read-only and no seed", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.menu),
		"migration online_menu not applied",
	);
	await openMenu(page, "store-manager");
	await expect(page.getByTestId("online-menu-seed-owner-only")).toBeVisible();
	await expect(page.getByTestId("online-menu-brand-read-only")).toBeVisible();
	await expect(page.getByTestId("online-menu-item").first()).toBeVisible();
	await expect(page.getByTestId("online-menu-item-edit")).toHaveCount(0);
	await expect(
		page.getByTestId("ordering-store-picker").locator("option"),
	).toHaveText(["Cửa hàng thử 1"]);
	expectNoConsoleErrors(page);
});

interface SettingsState {
	readonly enabled: boolean;
	readonly accept_timeout_minutes: number;
}

test("the owner turns ordering on at a store, then changes it; adds a closure; switches an item off at that store only", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.availability),
		"migration ordering_availability not applied",
	);
	const responses = watchDataResponses(page);
	await openMenu(page, "owner");
	const form = page.getByTestId("ordering-settings-form");
	await form.getByTestId("ordering-settings-enabled").check();
	await form.getByTestId("ordering-settings-save").click();
	await expect(form.getByTestId("ordering-settings-status")).toHaveText(
		"Đã lưu.",
	);
	await form.getByTestId("ordering-settings-acceptTimeoutMinutes").fill("12");
	await form.getByTestId("ordering-settings-save").click();
	await expect(form.getByTestId("ordering-settings-status")).toHaveText(
		"Đã lưu.",
	);
	const [firstStore, secondStore] = settings().storeIds;
	const saved = await withSql(
		(sql) => sql<SettingsState[]>`
			select enabled, accept_timeout_minutes from public.ordering_store_settings where store_id = ${firstStore}
		`,
	);
	expect(saved).toEqual([{ enabled: true, accept_timeout_minutes: 12 }]);

	const closure = page.getByTestId("ordering-closure-form");
	await closure.getByTestId("ordering-closure-from").fill("2026-12-24");
	await closure.getByTestId("ordering-closure-to").fill("2026-12-26");
	await closure.getByTestId("ordering-closure-reason").fill("Nghỉ lễ");
	await closure.getByTestId("ordering-closure-add").click();
	await expect(page.getByTestId("ordering-closure")).toContainText("Nghỉ lễ");

	const row = page.locator(
		'[data-testid="ordering-availability-item"][data-item="ITEM-2"]',
	);
	await row.getByTestId("ordering-offered-toggle").uncheck();
	await expect(row.getByTestId("ordering-offered-toggle")).not.toBeChecked();
	const offered = await withSql(
		(sql) => sql<{ store_id: string; offered: boolean }[]>`
			select store_id, offered from public.online_menu_store_items
			where pos_account_id = ${settings().accountId} and item_external_id = 'ITEM-2'
		`,
	);
	expect(offered).toEqual([{ store_id: firstStore, offered: false }]);
	expect(offered.some((entry) => entry.store_id === secondStore)).toBe(false);
	expect(await responses.phoneLeaks()).toEqual([]);
	expectNoConsoleErrors(page);
});

test("the owner uploads an item photo: resized in the browser, stored under the tenant and brand, shown from its thumbnail", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.availability),
		"migration ordering_availability not applied",
	);
	await openMenu(page, "owner");
	owner = await settings().clientAs("owner");
	const png = await syntheticPng(page);
	await itemRow(page, "ITEM-2").getByTestId("online-menu-item-edit").click();
	await itemRow(page, "ITEM-2")
		.getByTestId("online-menu-photo-input")
		.setInputFiles({ name: "mon.png", mimeType: "image/png", buffer: png });
	await expect(
		itemRow(page, "ITEM-2").getByTestId("online-menu-photo-image"),
	).toBeVisible();
	const [row] = await withSql(
		(sql) => sql<{ photo_path: string | null }[]>`
			select photo_path from public.online_menu_items where brand_id = ${brandId} and item_external_id = 'ITEM-2'
		`,
	);
	const path = row?.photo_path ?? "";
	expect(path).toMatch(
		new RegExp(
			`^${settings().tenantId}/${brandId}/[0-9a-f-]{36}\\.(webp|jpg)$`,
		),
	);
	uploadedPaths.push(path, path.replace(/\.(webp|jpg)$/, "-thumb.$1"));
	const objects = await withSql(
		(sql) => sql<{ name: string; size: number; mimetype: string }[]>`
			select name, (metadata ->> 'size')::integer as size, metadata ->> 'mimetype' as mimetype
			from storage.objects
			where bucket_id = 'menu-photos' and name like ${`${settings().tenantId}/%`}
			order by name
		`,
	);
	expect(objects).toHaveLength(2);
	for (const object of objects) {
		expect(["image/webp", "image/jpeg"]).toContain(object.mimetype);
		expect(object.size).toBeLessThanOrEqual(
			object.name.includes("-thumb.") ? 40 * 1024 : 120 * 1024,
		);
	}
	expectNoConsoleErrors(page);
});

test("the owner asks for a catalogue refresh and reads the answer in words", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.options),
		"migration online_menu_options not applied",
	);
	await openMenu(page, "owner");
	await page.getByTestId("online-menu-refresh-button").click();
	await expect(page.getByTestId("online-menu-refresh-status")).toHaveText(
		/Đã gửi yêu cầu cập nhật|Chưa cập nhật được|đủ 3 lần/,
	);
	expectNoConsoleErrors(page);
});
