import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { unzipSync } from "fflate";
import { isLocalStackConfigured } from "../support/local-stack";
import { expect, type Page, test } from "../support/policy-test";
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
	type SettingsRole,
} from "../support/settings-fixture";
import {
	themeCard,
	themeUrl,
	waitForSettledThemeCards,
} from "../support/themes";

// e2e:live/display-names (#349, #350, ADR-081): the names the web shows, against the real RLS and functions of the
// local stack, on two settings fixtures (A and B, two stores each), every person signed in with a real session.
// - #349, use case and decision table by role: a viewer of A who is also a viewer of B reads both tenants in the
//   tenant picker under their brands' display names, never tenants.name (the legal entity); through PostgREST the
//   viewer reads no row of the brands table (brands_select_for_managers) and tenant_brand_names answers the brands
//   of its own tenants only, never those of a third tenant it is not a member of (security: no cross-tenant read);
// - #350, state transitions of a store's name (POS name → display name saved by the owner on Cài đặt → Cửa hàng):
//   the store picker, the store comparison report and a JSON export then name the store by its display name;
// - #350, equivalence classes of the reader (owner over every store, a manager limited to store 1): one POS login
//   gets one "Thu ngân n" for both, numbered over the whole tenant (the login first seen at store 2 is 1, so the
//   login of store 1 is 2 for the store-limited manager too); no login e-mail is ever shown;
// - the fixtures write no row of any real tenant.

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

const PREFERENCES_KEY = "fnb.preferences.v1";
const BRAND_A = "Quán Thử Một";
const BRAND_B = "Quán Thử Hai";
const BRAND_C = "Quán Thử Ba";
const STORE_NAME = "Quầy Bờ Sông";
const FIRST_LOGIN = "first-cashier@example.com";
const SECOND_LOGIN = "second-cashier@example.com";
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

let before: RealTenantsSnapshot | undefined;
let a: SettingsFixture | undefined;
let b: SettingsFixture | undefined;
let c: SettingsFixture | undefined;
const clients: SupabaseClient[] = [];

function fixture(value: SettingsFixture | undefined): SettingsFixture {
	if (value === undefined) throw new Error("the fixture was not created");
	return value;
}

async function run(
	statement: (sql: ReturnType<typeof openFixtureDatabase>) => Promise<unknown>,
): Promise<void> {
	const sql = openFixtureDatabase();
	try {
		await statement(sql);
	} finally {
		await sql.end();
	}
}

async function addBrand(target: SettingsFixture, name: string): Promise<void> {
	await run(
		(sql) => sql`
			insert into public.brands (tenant_id, brand_key, display_name, store_ids)
			values (${target.tenantId}, 'brand-1', ${name}, ${[...target.storeIds]}::uuid[])
		`,
	);
}

test.beforeAll(async () => {
	before = await snapshotRealTenants();
	a = await createSettingsFixture();
	b = await createSettingsFixture();
	c = await createSettingsFixture();
	await addBrand(a, BRAND_A);
	await addBrand(b, BRAND_B);
	await addBrand(c, BRAND_C);
	const viewer = a.logins.viewer.userId;
	await run(
		(sql) => sql`
			insert into public.tenant_members (tenant_id, user_id, role, store_ids)
			values (${fixture(b).tenantId}, ${viewer}, 'viewer'::public.tenant_role, null)
		`,
	);
	// the login first seen over the tenant works at store 2; the second only at store 1
	const [storeOne, storeTwo] = a.storeIds;
	const { from } = a.sales;
	await run(
		(sql) => sql`
			insert into public.shifts (
				tenant_id, store_id, external_id, name, cashier_name, opened_at, closed_at,
				sales_amount, orders_count, opening_float_amount, expected_cash_amount, cash_drawer_amount
			)
			values
				(${fixture(a).tenantId}, ${storeTwo}, 'CA-FIRST', 'Ca 1', ${FIRST_LOGIN},
					(${from}::date + 1 + time '07:00') at time zone 'Asia/Ho_Chi_Minh',
					(${from}::date + 1 + time '15:00') at time zone 'Asia/Ho_Chi_Minh',
					300000, 8, 500000, 800000, 800000),
				(${fixture(a).tenantId}, ${storeOne}, 'CA-SECOND', 'Ca 1', ${SECOND_LOGIN},
					(${from}::date + 2 + time '07:00') at time zone 'Asia/Ho_Chi_Minh',
					(${from}::date + 2 + time '15:00') at time zone 'Asia/Ho_Chi_Minh',
					250000, 7, 500000, 750000, 750000)
		`,
	);
	await run(
		(sql) =>
			sql`select app.refresh_analytics(${fixture(a).tenantId}::uuid, ${from}::date, ${a?.sales.to ?? from}::date)`,
	);
});

test.afterAll(async () => {
	for (const client of clients.splice(0)) await client.auth.signOut();
	await a?.teardown();
	await b?.teardown();
	await c?.teardown();
	if (before !== undefined) {
		expect(await snapshotRealTenants(before)).toEqual(before);
	}
});

async function clientAs(
	target: SettingsFixture,
	role: SettingsRole,
): Promise<SupabaseClient> {
	const client = await target.clientAs(role);
	clients.push(client);
	return client;
}

async function signedIn(
	page: Page,
	target: SettingsFixture,
	role: SettingsRole,
	storeIds: readonly string[] | null = null,
): Promise<void> {
	watchConsoleErrors(page);
	await page.addInitScript(
		([key, tenantId, stores]) => {
			if (window.localStorage.getItem(key as string) === null) {
				window.localStorage.setItem(
					key as string,
					JSON.stringify({ tenantId, storeIds: stores }),
				);
			}
		},
		[PREFERENCES_KEY, target.tenantId, storeIds] as const,
	);
	await target.signIn(page, role);
}

test("#349: a viewer of two tenants reads each in the tenant picker by its brand's display name, never tenants.name", async ({
	page,
}) => {
	const first = fixture(a);
	const second = fixture(b);
	await signedIn(page, first, "viewer");
	const picker = page.getByRole("combobox", { name: "Chủ sở hữu" });
	await expect(picker).toBeVisible();
	await expect(picker.locator("option")).toHaveCount(2);
	expect((await picker.locator("option").allTextContents()).sort()).toEqual(
		[BRAND_A, BRAND_B].sort(),
	);
	await expect(picker).toHaveValue(first.tenantId);
	await picker.selectOption(second.tenantId);
	await expect(picker).toHaveValue(second.tenantId);
	for (const legal of [first.name, second.name]) {
		await expect(page.locator("body")).not.toContainText(legal);
	}
	expectNoConsoleErrors(page);
});

test("#349 security: the viewer reads no row of brands and tenant_brand_names answers its own tenants' brands only", async () => {
	const viewer = await clientAs(fixture(a), "viewer");
	const table = await viewer
		.from("brands")
		.select("display_name")
		.in("tenant_id", [fixture(a).tenantId, fixture(b).tenantId]);
	expect(table.error).toBeNull();
	expect(table.data).toEqual([]);
	const names = await viewer.rpc("tenant_brand_names");
	expect(names.error).toBeNull();
	const rows = names.data as { tenant_id: string; display_name: string }[];
	expect(rows.map((row) => row.display_name).sort()).toEqual(
		[BRAND_A, BRAND_B].sort(),
	);
	expect(rows.map((row) => row.tenant_id)).not.toContain(fixture(c).tenantId);
	const stranger = await clientAs(fixture(c), "viewer");
	const theirs = await stranger.rpc("tenant_brand_names");
	expect(theirs.error).toBeNull();
	expect(
		(theirs.data as { display_name: string }[]).map((row) => row.display_name),
	).toEqual([BRAND_C]);
});

test("#350: the owner saves a store's display name and the store picker and the store comparison report name it", async ({
	page,
}) => {
	const owner = fixture(a);
	const [storeOne] = owner.storeIds;
	await signedIn(page, owner, "owner");
	await openSettings(page, "cua-hang");
	const block = page.locator(
		`[data-testid="store-profile"][data-store="${storeOne}"]`,
	);
	const names = block.getByTestId("store-display-name");
	await names.getByTestId("store-display-name-input").fill(STORE_NAME);
	await names.getByTestId("store-display-name-save").click();
	await expect(names.getByTestId("store-display-name-status")).toContainText(
		"Đã lưu tên hiển thị.",
	);
	await expect(
		block.getByRole("heading", { level: 3, name: STORE_NAME }),
	).toBeVisible();

	const trigger = page.getByTestId("store-select");
	await trigger.click();
	const options = page.getByRole("group", { name: "Cửa hàng" });
	await expect(options).toContainText(STORE_NAME);
	await expect(options).toContainText("Cửa hàng thử 2");
	await expect(options).not.toContainText("Cửa hàng thử 1");
	await page.locator(`input[data-store-id="${owner.storeIds[1]}"]`).uncheck();
	await page.keyboard.press("Escape");
	await expect(trigger).toContainText(STORE_NAME);
	// the comparison needs both stores again
	await trigger.click();
	await page.locator(`input[data-store-id="all"]`).check();
	await page.keyboard.press("Escape");

	const { from, to } = owner.sales;
	await page.goto(themeUrl("stores", `from=${from}&to=${to}`));
	await waitForSettledThemeCards(page);
	const kpis = themeCard(page, "stores", "kpis");
	await expect(kpis).toContainText(STORE_NAME);
	await expect(kpis).not.toContainText("Cửa hàng thử 1");
	expectNoConsoleErrors(page);
});

test("#350: a JSON export names the store by its display name", async ({
	page,
}) => {
	const owner = fixture(a);
	const month = owner.sales.to.slice(0, 7);
	await signedIn(page, owner, "owner");
	await page.goto("/#/xuat-du-lieu?tab=xuat");
	const form = page.getByTestId("export-form");
	await expect(form.getByRole("button", { name: "Xuất dữ liệu" })).toBeEnabled({
		timeout: 30_000,
	});
	await expect(
		form.getByRole("checkbox", { name: STORE_NAME, exact: true }),
	).toBeVisible();
	await page.getByLabel("Từ tháng").selectOption(month);
	await page.getByLabel("Đến tháng").selectOption(month);
	await form.getByRole("radio", { name: /^JSON/ }).check();
	await form.getByRole("button", { name: "Xuất dữ liệu" }).click();
	const confirm = page.getByTestId("exports-confirm");
	const result = page.getByTestId("export-result");
	await expect(confirm.or(result)).toBeVisible({ timeout: 120_000 });
	if (await confirm.isVisible()) {
		await confirm.getByRole("button", { name: "Vẫn xuất" }).click();
	}
	await expect(result).toBeVisible({ timeout: 300_000 });
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		result.getByTestId("export-download").click(),
	]);
	const files = unzipSync(
		new Uint8Array(await readFile(await download.path())),
	);
	const manifest = JSON.parse(strictUtf8.decode(files["manifest.json"])) as {
		stores: { id: string; name: string }[];
	};
	expect(
		manifest.stores.find((store) => store.id === owner.storeIds[0])?.name,
	).toBe(STORE_NAME);
	expect(JSON.stringify(manifest)).not.toContain("Cửa hàng thử 1");
	expectNoConsoleErrors(page);
});

for (const [role, stores] of [
	["owner", "store 1 picked"],
	["store-manager", "limited to store 1"],
] as const) {
	test(`#350: one login is one "Thu ngân n" over the tenant, for the ${role} (${stores})`, async ({
		page,
	}) => {
		const owner = fixture(a);
		await signedIn(page, owner, role, [owner.storeIds[0]]);
		const { from, to } = owner.sales;
		await page.goto(themeUrl("shifts", `from=${from}&to=${to}`));
		await waitForSettledThemeCards(page);
		const cashiers = themeCard(page, "shifts", "cashiers");
		await expect(
			cashiers.getByRole("cell", { name: "Thu ngân 2", exact: true }),
		).toBeVisible();
		await expect(
			cashiers.getByRole("cell", { name: "Thu ngân 1", exact: true }),
		).toHaveCount(0);
		await expect(cashiers).not.toContainText("@");
		await expect(cashiers).not.toContainText(SECOND_LOGIN);
		expectNoConsoleErrors(page);
	});
}
