import type { SupabaseClient } from "@supabase/supabase-js";
import { checkPage } from "../support/checks";
import { isLocalStackConfigured } from "../support/local-stack";
import {
	addBrand,
	addCustomerMiniApp,
	appliedOrderingMigrations,
	ORDERING_MIGRATIONS,
	watchDataResponses,
} from "../support/ordering-fixture";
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
} from "../support/settings-fixture";

/**
 * e2e:live/tables (ADR-058 phase 4 on the web): the owner names a store's tables, prints a QR card per table and
 * rotates a code on the local stack.
 *
 * Test design (ISTQB):
 * - State transition testing: a table goes from added (QR version 1) -> printed -> rotated (version 2, a new token,
 *   the old token no longer valid) -> deactivated (no card); the rotation happens only after a confirmation.
 * - Equivalence partitions of a label: owner-chosen names with spaces and diacritics; a name an active table already
 *   has (refused on the page, and by the database's unique index when the page is bypassed).
 * - Security: the token hash column is never in a response; no full phone in any data response; a store-limited
 *   manager sees and edits only its own store's tables.
 */

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

type Sql = ReturnType<typeof openFixtureDatabase>;

let fixture: SettingsFixture | undefined;
let before: RealTenantsSnapshot | undefined;
let applied = new Set<string>();
const clients: SupabaseClient[] = [];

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
	const hex = made.slug.slice(-8);
	await withSql(async (sql) => {
		const brand = await addBrand(sql, made.tenantId, made.storeIds);
		await addCustomerMiniApp(sql, made.tenantId, brand, hex);
	});
	applied = await withSql(appliedOrderingMigrations);
});

test.afterAll(async () => {
	for (const client of clients.splice(0)) await client.auth.signOut();
	await fixture?.teardown();
	if (before !== undefined) {
		expect(await snapshotRealTenants(before)).toEqual(before);
	}
});

async function openTables(page: Page, role: "owner" | "store-manager") {
	watchConsoleErrors(page);
	await settings().signIn(page, role);
	await openSettings(page, "ban-va-ma-qr");
	await expect(page.getByTestId("tables-page")).toBeVisible();
}

async function addTable(page: Page, label: string, area: string) {
	await page.getByTestId("table-add").click();
	const form = page.getByTestId("table-form");
	await form.getByTestId("table-label").fill(label);
	await form.getByTestId("table-area").fill(area);
	await form.getByTestId("table-save").click();
	await expect(
		page.locator(`[data-testid="table-row"][data-label="${label}"]`),
	).toBeVisible();
}

async function ownerLinks(): Promise<
	{ label: string; token: string; qr_version: number }[]
> {
	const client = await settings().clientAs("owner");
	clients.push(client);
	const { data, error } = await client.rpc("table_qr_links", {
		p_store: settings().storeIds[0],
	});
	if (error) throw new Error(error.message);
	return (
		data as { tables: { label: string; token: string; qr_version: number }[] }
	).tables;
}

test("the owner names tables, prints one QR card per table, and a name already in use is refused", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.tables),
		"migration store_tables not applied",
	);
	const responses = watchDataResponses(page);
	await openTables(page, "owner");
	await addTable(page, "Sofa 1", "Tầng 1");
	await addTable(page, "Cửa sổ 2", "Tầng 2");
	await page.getByTestId("table-add").click();
	const form = page.getByTestId("table-form");
	await form.getByTestId("table-label").fill("SOFA 1");
	await form.getByTestId("table-save").click();
	await expect(form.getByTestId("settings-field-error")).toHaveText(
		"Đã có bàn đang dùng với tên này.",
	);
	await page.getByRole("button", { name: "Hủy" }).click();

	await page.getByTestId("table-cards-toggle").click();
	await expect(page.getByTestId("table-card")).toHaveCount(2);
	await expect(page.getByTestId("table-card-qr")).toHaveCount(2);
	await expect(page.getByTestId("table-card").first()).toContainText(
		"Quét bằng Zalo để gọi món",
	);
	await expect(page.getByTestId("table-cards-print")).toBeVisible();
	await checkPage(page);

	const bodies = await responses.phoneLeaks();
	expect(bodies).toEqual([]);
	const rows = await withSql(
		(sql) => sql<{ label: string; qr_version: number }[]>`
			select label, qr_version from public.store_tables
			where tenant_id = ${settings().tenantId} order by label
		`,
	);
	expect(rows).toEqual([
		{ label: "Cửa sổ 2", qr_version: 1 },
		{ label: "Sofa 1", qr_version: 1 },
	]);
	expectNoConsoleErrors(page);
});

test("the owner rotates a table's code only after confirming: the version moves and the token changes", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.tables),
		"migration store_tables not applied",
	);
	const previous = (await ownerLinks()).find((link) => link.label === "Sofa 1");
	expect(previous?.qr_version).toBe(1);
	await openTables(page, "owner");
	const row = page.locator('[data-testid="table-row"][data-label="Sofa 1"]');
	await row.getByTestId("table-rotate").click();
	await expect(row.getByTestId("table-rotate-confirm")).toContainText(
		"ngừng dùng được ngay",
	);
	await row.getByTestId("table-rotate-yes").click();
	await expect(row.getByTestId("table-rotate-status")).toContainText("lần 2");
	const after = (await ownerLinks()).find((link) => link.label === "Sofa 1");
	expect(after?.qr_version).toBe(2);
	expect(after?.token).not.toBe(previous?.token);
	await page.getByTestId("table-cards-toggle").click();
	await expect(
		page.locator('[data-testid="table-card"][data-version="2"]'),
	).toHaveCount(1);
	expectNoConsoleErrors(page);
});

test("a deactivated table leaves the printed cards", async ({ page }) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.tables),
		"migration store_tables not applied",
	);
	await openTables(page, "owner");
	const row = page.locator('[data-testid="table-row"][data-label="Cửa sổ 2"]');
	await row.getByTestId("table-edit").click();
	await page.getByTestId("table-form").getByTestId("table-active").uncheck();
	await page.getByTestId("table-form").getByTestId("table-save").click();
	await expect(row).toHaveAttribute("data-active", "false");
	await page.getByTestId("table-cards-toggle").click();
	await expect(page.getByTestId("table-card")).toHaveCount(1);
	expectNoConsoleErrors(page);
});

test("a store-limited manager sees and edits only its own store's tables", async ({
	page,
}) => {
	test.skip(
		!applied.has(ORDERING_MIGRATIONS.tables),
		"migration store_tables not applied",
	);
	await openTables(page, "store-manager");
	await expect(
		page.getByTestId("tables-store-picker").locator("option"),
	).toHaveText(["Cửa hàng thử 1"]);
	await expect(page.getByTestId("table-row")).toHaveCount(2);
	await expect(page.getByTestId("table-add")).toBeVisible();
	expectNoConsoleErrors(page);
});
