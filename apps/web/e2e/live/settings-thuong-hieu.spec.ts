import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { brandImportAccess, settingsAccess } from "../../src/settings/access";
import { parseMenuImportAnswer } from "../../src/settings/brands/menu-import";
import type { Membership } from "../../src/settings/source";
import { checkPage } from "../support/checks";
import { isLocalStackConfigured } from "../support/local-stack";
import { expect, type Page, test } from "../support/policy-test";
import {
	type RealTenantsSnapshot,
	snapshotRealTenants,
} from "../support/real-tenants";
import { expectNoConsoleErrors, watchConsoleErrors } from "../support/reports";
import { expectCurrentSettingsPage, openSettings } from "../support/settings";
import {
	createSettingsFixture,
	openFixtureDatabase,
	type SettingsFixture,
	type SettingsRole,
} from "../support/settings-fixture";

// e2e:live/settings-thuong-hieu: Cài đặt → Thương hiệu against the real RLS and functions of the local stack, on the
// settings fixture's tenant (two stores, six POS items) with a synthetic brand-1 ("Brand One") over both stores and an
// empty menu, every person signed in with a real session:
// - decision table of the rename through PostgREST, by role: an owner with every store renames; a manager, a
//   store-limited manager, staff and a viewer match no row (brands_update_for_owners) and nothing changes; the
//   column check refuses an empty name, 81 characters and a line break (23514); the page's access rules agree;
// - use case: the owner renames the brand on the page, and counter_brand (what the counter's top bar asks) answers the
//   new name; a manager reads the page with the reason and no control;
// - decision table of the import through PostgREST: a manager and a store-limited manager are refused (42501), a store
//   that is not the brand's gives 22023, and none of them writes a row;
// - use case and state: the owner sees what the store's POS catalogue would bring, confirms, and sees the counts;
//   the second call is refused with already_imported; the page then says when and from which store it was imported;
// - the fixture writes no row of any real tenant.

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

const BRAND_NAME = "Brand One";

let fixture: SettingsFixture | undefined;
let before: RealTenantsSnapshot | undefined;
let brandId = "";
const clients: SupabaseClient[] = [];

function settings(): SettingsFixture {
	if (fixture === undefined) throw new Error("the fixture was not created");
	return fixture;
}

async function query<Row>(
	run: (sql: ReturnType<typeof openFixtureDatabase>) => Promise<readonly Row[]>,
): Promise<readonly Row[]> {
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
	const [row] = await query<{ id: string }>(
		(sql) => sql`
			insert into public.brands (tenant_id, brand_key, display_name, store_ids)
			values (${settings().tenantId}, 'brand-1', ${BRAND_NAME}, ${[...settings().storeIds]}::uuid[])
			returning id
		`,
	);
	if (row === undefined) throw new Error("the brand was not created");
	brandId = row.id;
});

async function signOutAll(): Promise<void> {
	for (const client of clients.splice(0)) await client.auth.signOut();
}

test.afterAll(async () => {
	await signOutAll();
	await fixture?.teardown();
});

async function clientAs(role: SettingsRole): Promise<SupabaseClient> {
	const client = await settings().clientAs(role);
	clients.push(client);
	return client;
}

async function storedName(): Promise<string | null> {
	const [row] = await query<{ name: string }>(
		(sql) =>
			sql`select display_name as name from public.brands where id = ${brandId}`,
	);
	return row?.name ?? null;
}

async function menuRows(): Promise<{ items: number; imports: number }> {
	const [row] = await query<{ items: number; imports: number }>(
		(sql) => sql`
			select
				(select count(*)::int from public.menu_items where brand_id = ${brandId}) as items,
				(select count(*)::int from public.menu_imports where brand_id = ${brandId}) as imports
		`,
	);
	return row ?? { items: -1, imports: -1 };
}

async function signedIn(page: Page, role: SettingsRole): Promise<void> {
	watchConsoleErrors(page);
	await settings().signIn(page, role);
}

test("through PostgREST only an owner with every store renames the brand, every other role matches no row, and the column check refuses a bad name", async () => {
	const [storeOne] = settings().storeIds;
	const members: Readonly<Record<SettingsRole, Membership>> = {
		owner: { role: "owner", storeIds: null },
		manager: { role: "manager", storeIds: null },
		"store-manager": { role: "manager", storeIds: [storeOne] },
		staff: { role: "staff", storeIds: null },
		viewer: { role: "viewer", storeIds: null },
	};
	const renamed: Record<string, number> = {};
	for (const role of [
		"manager",
		"store-manager",
		"staff",
		"viewer",
		"owner",
	] as const) {
		const client = await clientAs(role);
		const { data, error } = await client
			.from("brands")
			.update({ display_name: `Brand of ${role}` })
			.eq("id", brandId)
			.select("id");
		expect(error, role).toBeNull();
		renamed[role] = (data ?? []).length;
		expect(renamed[role] === 1, role).toBe(
			settingsAccess("brandName", members[role]).canWrite,
		);
		if (role !== "owner") expect(await storedName(), role).toBe(BRAND_NAME);
	}
	expect(renamed).toEqual({
		manager: 0,
		"store-manager": 0,
		staff: 0,
		viewer: 0,
		owner: 1,
	});
	expect(await storedName()).toBe("Brand of owner");
	const owner = await clientAs("owner");
	for (const bad of ["", "a".repeat(81), "Brand\nOne"]) {
		const { error } = await owner
			.from("brands")
			.update({ display_name: bad })
			.eq("id", brandId)
			.select("id");
		expect(error?.code, JSON.stringify(bad)).toBe("23514");
		expect(error?.message).toContain("brands_display_name_check");
	}
	const { error } = await owner
		.from("brands")
		.update({ display_name: BRAND_NAME })
		.eq("id", brandId);
	expect(error).toBeNull();
	expect(await storedName()).toBe(BRAND_NAME);
});

test("the owner renames the brand on Thương hiệu and the counter's call answers the new name; a manager reads it with the reason and no control", async ({
	page,
	browser,
}) => {
	await signedIn(page, "owner");
	await openSettings(page, "thuong-hieu");
	await expectCurrentSettingsPage(page, "Thương hiệu");
	const brand = page.getByTestId("brand-card");
	await expect(brand.getByTestId("brand-name")).toHaveText(BRAND_NAME);
	await expect(brand.getByTestId("brand-stores")).toHaveText(
		"Cửa hàng: Cửa hàng thử 1, Cửa hàng thử 2",
	);
	const field = brand.getByLabel("Tên hiển thị", { exact: true });
	await expect(field).toHaveValue(BRAND_NAME);
	await field.fill("a".repeat(81));
	await expect(brand.getByTestId("settings-field-error")).toHaveText(
		"Tối đa 80 ký tự.",
	);
	await field.fill("  Brand One Renamed  ");
	await brand.getByRole("button", { name: "Lưu" }).click();
	await expect(brand.getByTestId("settings-save-bar-status")).toHaveText(
		"Đã lưu.",
	);
	await expect(brand.getByTestId("brand-name")).toHaveText("Brand One Renamed");
	expect(await storedName()).toBe("Brand One Renamed");
	const owner = await clientAs("owner");
	const { data: counter, error } = await owner.rpc("counter_brand", {
		p_store: settings().storeIds[0],
	});
	expect(error).toBeNull();
	expect(counter).toEqual({ display_name: "Brand One Renamed" });
	await checkPage(page);
	expectNoConsoleErrors(page);

	const context = await browser.newContext();
	try {
		const manager = await context.newPage();
		await signedIn(manager, "manager");
		await openSettings(manager, "thuong-hieu");
		const read = manager.getByTestId("brand-card");
		await expect(read.getByTestId("brand-name")).toHaveText(
			"Brand One Renamed",
		);
		await expect(read.getByTestId("brand-name-read-only")).toHaveText(
			"Chỉ chủ quán có quyền với mọi cửa hàng mới đổi được tên thương hiệu.",
		);
		await expect(read.getByTestId("brand-menu-owner-imports")).toBeVisible();
		await expect(read.getByRole("textbox")).toHaveCount(0);
		await expect(read.getByRole("button")).toHaveCount(0);
		await expect(read.getByRole("combobox")).toHaveCount(0);
		await checkPage(manager);
		expectNoConsoleErrors(manager);
	} finally {
		await context.close();
	}
});

test("through PostgREST a manager's import is refused with 42501, a store not of the brand gives 22023, and neither writes a row", async () => {
	const [storeOne] = settings().storeIds;
	for (const role of ["manager", "store-manager"] as const) {
		const client = await clientAs(role);
		const membership: Membership =
			role === "manager"
				? { role: "manager", storeIds: null }
				: { role: "manager", storeIds: [storeOne] };
		expect(brandImportAccess(membership, settings().storeIds).canWrite).toBe(
			false,
		);
		const { error } = await client.rpc("import_menu_from_pos", {
			p_brand: brandId,
			p_store: storeOne,
		});
		expect(error?.code, role).toBe("42501");
	}
	const owner = await clientAs("owner");
	const { error } = await owner.rpc("import_menu_from_pos", {
		p_brand: brandId,
		p_store: randomUUID(),
	});
	expect(error?.code).toBe("22023");
	expect(await menuRows()).toEqual({ items: 0, imports: 0 });
});

test("the owner imports the menu once on Thương hiệu from the count of the store's POS catalogue; a second call is refused with already_imported", async ({
	page,
}) => {
	await signedIn(page, "owner");
	await openSettings(page, "thuong-hieu");
	const brand = page.getByTestId("brand-card");
	await expect(brand.getByTestId("brand-menu")).toHaveAttribute(
		"data-menu",
		"empty",
	);
	await brand
		.getByLabel("Lấy từ danh mục POS của cửa hàng", { exact: true })
		.selectOption({ label: "Cửa hàng thử 1" });
	await expect(brand.getByTestId("brand-import-preview")).toHaveText(
		"Danh mục POS của Cửa hàng thử 1 có 6 món với 6 cỡ và giá, trong 3 nhóm món.",
	);
	await brand.getByTestId("brand-import-action").click();
	await expect(brand.getByTestId("brand-import-confirm")).toContainText(
		"Nhập thực đơn từ POS của Cửa hàng thử 1?",
	);
	expect(await menuRows()).toEqual({ items: 0, imports: 0 });
	await brand.getByTestId("brand-import-confirm-yes").click();
	const result = brand.getByTestId("brand-import-result");
	await expect(result).toContainText(
		"Đã nhập thực đơn từ POS của Cửa hàng thử 1",
	);
	await expect(result.getByTestId("brand-import-count-categories")).toHaveText(
		"3",
	);
	await expect(result.getByTestId("brand-import-count-items")).toHaveText("6");
	await expect(result.getByTestId("brand-import-count-sizes")).toHaveText("6");
	expect(await menuRows()).toEqual({ items: 6, imports: 1 });
	const [record] = await query<{ store_id: string; imported_by: string }>(
		(sql) =>
			sql`select store_id, imported_by from public.menu_imports where brand_id = ${brandId}`,
	);
	expect(record).toEqual({
		store_id: settings().storeIds[0],
		imported_by: settings().logins.owner.userId,
	});
	await checkPage(page);

	const owner = await clientAs("owner");
	const { data, error } = await owner.rpc("import_menu_from_pos", {
		p_brand: brandId,
		p_store: settings().storeIds[1],
	});
	expect(error).toBeNull();
	expect(parseMenuImportAnswer(data)).toEqual({
		state: "refused",
		refusal: "already_imported",
	});
	expect(await menuRows()).toEqual({ items: 6, imports: 1 });

	await page.reload();
	await expect(page.getByTestId("brand-menu-imported")).toContainText(
		"Thực đơn đã được nhập từ danh mục POS của Cửa hàng thử 1 ngày",
	);
	await expect(page.getByTestId("brand-import")).toHaveCount(0);
	expectNoConsoleErrors(page);
});

test("teardown leaves no fixture tenant or login and every real tenant's rows and logins are as they were", async () => {
	if (before === undefined) throw new Error("no snapshot was taken");
	await signOutAll();
	await settings().teardown();
	expect(await snapshotRealTenants(before)).toEqual(before);
});
