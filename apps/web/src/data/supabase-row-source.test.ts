import { describe, expect, it, vi } from "vitest";
import {
	createSupabaseRowSource,
	tenantShownName,
} from "./supabase-row-source";
import { createFakeRest, type FakeRow } from "./testing/fake-rest";

// web:unit/supabase-row-source names (ADR-081's amendment and the review of 2026-12-01): the tenant named by its
// brands, the stores by their shown names, every store's names for the rewrite of old text, and Hôm nay's bill lines
// by the catalogue of their own store's account.
// Techniques: equivalence partitions of the brands a member reads (none, as a viewer; one; several, by key number;
// blank and repeated names); error guessing of a failed read (the brands, the names of the lines' items): the read
// fails rather than show tenants.name or a bill's old name (#5, #11); a closed, renamed store among the store names
// (#13); a decision table of a line's store × the account whose catalogue names its item code (#12, #18).

const USER = "eeeeeeee-eeee-4eee-8eee-000000000001";
const TENANT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const ACCOUNT_B = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const S1 = "55555555-5555-4555-8555-000000000001";
const S2 = "55555555-5555-4555-8555-000000000002";
const S3 = "55555555-5555-4555-8555-000000000003";
const INVOICE_1 = "77777777-7777-4777-8777-000000000001";
const INVOICE_3 = "77777777-7777-4777-8777-000000000003";

function stores(): FakeRow[] {
	const store = (
		id: string,
		account: string,
		name: string,
		display: string | null,
		active: boolean,
	) => ({
		id,
		tenant_id: TENANT,
		pos_account_id: account,
		name,
		display_name: display,
		code: null,
		timezone: "Asia/Ho_Chi_Minh",
		business_day_start_minutes: 0,
		active,
	});
	return [
		store(S1, ACCOUNT_A, "Tên POS cũ 1", "Bờ Hồ", true),
		store(S2, ACCOUNT_A, "Tên POS cũ 2", null, false),
		store(S3, ACCOUNT_B, "An Phú", null, true),
	];
}

function signedIn(rest: ReturnType<typeof createFakeRest>) {
	vi.spyOn(rest.client.auth, "getSession").mockResolvedValue({
		data: { session: { user: { id: USER } } },
		error: null,
	} as never);
}

describe("tenantShownName", () => {
	it.each([
		["no brand", [], "Hộ kinh doanh mẫu"],
		[
			"one brand",
			[{ brand_key: "brand-1", display_name: "Thương hiệu A" }],
			"Thương hiệu A",
		],
		[
			"brands by key number, brand-2 before brand-10",
			[
				{ brand_key: "brand-10", display_name: "Mười" },
				{ brand_key: "brand-2", display_name: "Hai" },
				{ brand_key: "brand-1", display_name: "Một" },
			],
			"Một · Hai · Mười",
		],
		[
			"a blank name dropped and a repeated one once",
			[
				{ brand_key: "brand-1", display_name: " Một " },
				{ brand_key: "brand-2", display_name: "   " },
				{ brand_key: "brand-3", display_name: "Một" },
			],
			"Một",
		],
		[
			"only blank names",
			[{ brand_key: "brand-1", display_name: " " }],
			"Hộ kinh doanh mẫu",
		],
	])("names a tenant with %s", (_case, brands, shown) => {
		expect(tenantShownName("Hộ kinh doanh mẫu", brands)).toBe(shown);
	});
});

describe("the row source's names", () => {
	function tenantTables(): Record<string, FakeRow[]> {
		return {
			tenant_members: [
				{
					user_id: USER,
					tenant_id: TENANT,
					tenants: {
						id: TENANT,
						name: "Hộ kinh doanh mẫu",
						currency_code: "VND",
						timezone: "Asia/Ho_Chi_Minh",
						country_code: "VN",
					},
				},
			],
			brands: [
				{
					id: "b1",
					tenant_id: TENANT,
					brand_key: "brand-1",
					display_name: "Thương hiệu A",
				},
			],
		};
	}

	it("names the tenant by its brands", async () => {
		const rest = createFakeRest(tenantTables());
		signedIn(rest);
		const [tenant] = await createSupabaseRowSource(rest.client).tenants();
		expect(tenant?.name).toBe("Thương hiệu A");
	});

	it("fails the tenant list when the brands cannot be read, rather than show tenants.name", async () => {
		const rest = createFakeRest(tenantTables());
		signedIn(rest);
		rest.failWhen((request) => request.path === "brands");
		await expect(
			createSupabaseRowSource(rest.client).tenants(),
		).rejects.toThrow();
	});

	// E1 of the 2026-12-01 triage: a viewer reads no row of the table `brands` (brands_select_for_managers), so the
	// tenant was named by tenants.name, the legal entity, which in the cloud holds a retired brand name.
	describe("every member, a viewer too, reads the brands through tenant_brand_names", () => {
		const viewerTables = () => ({ ...tenantTables(), brands: [] });
		const answers = (rows: FakeRow[]) => ({
			tenant_brand_names: () => ({ data: rows }),
		});

		it("names a viewer's tenant by its brand though the table answers it none", async () => {
			const rest = createFakeRest(
				viewerTables(),
				answers([
					{
						tenant_id: TENANT,
						brand_key: "brand-1",
						display_name: "Thương hiệu A",
					},
				]),
			);
			signedIn(rest);
			const [tenant] = await createSupabaseRowSource(rest.client).tenants();
			expect(tenant?.name).toBe("Thương hiệu A");
			expect(rest.requests.map((request) => request.path)).not.toContain(
				"brands",
			);
		});

		it("names the brands by key number and never another tenant's brand", async () => {
			const rest = createFakeRest(
				viewerTables(),
				answers([
					{ tenant_id: TENANT, brand_key: "brand-10", display_name: "Mười" },
					{
						tenant_id: "99999999-9999-4999-8999-999999999999",
						brand_key: "brand-1",
						display_name: "Thương hiệu khác",
					},
					{ tenant_id: TENANT, brand_key: "brand-2", display_name: "Hai" },
				]),
			);
			signedIn(rest);
			const tenants = await createSupabaseRowSource(rest.client).tenants();
			expect(tenants.map((tenant) => tenant.name)).toEqual(["Hai · Mười"]);
		});

		it("shows tenants.name only for a tenant with no brand", async () => {
			const rest = createFakeRest(viewerTables(), answers([]));
			signedIn(rest);
			const [tenant] = await createSupabaseRowSource(rest.client).tenants();
			expect(tenant?.name).toBe("Hộ kinh doanh mẫu");
		});

		it("reads the table as before on a database without the function", async () => {
			const rest = createFakeRest(tenantTables());
			signedIn(rest);
			const [tenant] = await createSupabaseRowSource(rest.client).tenants();
			expect(tenant?.name).toBe("Thương hiệu A");
			expect(rest.requests.map((request) => request.path)).toEqual([
				"tenant_members",
				"rpc/tenant_brand_names",
				"brands",
			]);
		});

		it.each([
			["a server error", { status: 500, code: "XX000" }],
			["a refusal", { status: 403, code: "42501" }],
		])(
			"fails the tenant list on %s of the function, rather than show tenants.name",
			async (_case, error) => {
				const rest = createFakeRest(tenantTables(), {
					tenant_brand_names: () => ({ error }),
				});
				signedIn(rest);
				await expect(
					createSupabaseRowSource(rest.client).tenants(),
				).rejects.toThrow();
			},
		);

		it("fails the tenant list on an answer that is not a list of names", async () => {
			const rest = createFakeRest(
				tenantTables(),
				answers([{ tenant_id: TENANT, brand_key: "brand-1" }]),
			);
			signedIn(rest);
			await expect(
				createSupabaseRowSource(rest.client).tenants(),
			).rejects.toThrow();
		});
	});

	it("lists the active stores by their shown names, with the POS name kept", async () => {
		const rest = createFakeRest({ stores: stores() });
		const rows = await createSupabaseRowSource(rest.client).stores(TENANT);
		expect(rows.map((row) => [row.name, row.posName, row.displayName])).toEqual(
			[
				["An Phú", "An Phú", null],
				["Bờ Hồ", "Tên POS cũ 1", "Bờ Hồ"],
			],
		);
	});

	it("names every store, a closed one too, for the rewrite of old text (#13)", async () => {
		const rest = createFakeRest({ stores: stores() });
		const named = await createSupabaseRowSource(rest.client).storeNames?.(
			TENANT,
		);
		expect(named).toEqual([
			{ id: S1, name: "Bờ Hồ", posName: "Tên POS cũ 1" },
			{ id: S2, name: "Tên POS cũ 2", posName: "Tên POS cũ 2" },
			{ id: S3, name: "An Phú", posName: "An Phú" },
		]);
		const read = rest.requests.find((request) => request.path === "stores");
		expect(read?.params.get("active")).toBeNull();
	});
});

describe("Hôm nay's bill lines", () => {
	function lineTables(): Record<string, FakeRow[]> {
		const line = (
			invoice: string,
			external: string,
			store: string,
			item: string | null,
			name: string,
		) => ({
			invoice_id: invoice,
			external_id: external,
			store_id: store,
			line_kind: "item",
			item_external_id: item,
			item_name: name,
			quantity: "1",
			net_amount: "30000",
			invoices: { business_date: "2026-12-01" },
		});
		return {
			stores: stores(),
			invoice_lines: [
				line(INVOICE_1, "L1", S1, "I001", "Tên in trên bill A"),
				line(INVOICE_3, "L1", S3, "I001", "Tên in trên bill B"),
				line(INVOICE_3, "L2", S3, null, "Món không mã"),
				line(INVOICE_3, "L3", S3, "I404", "Món chưa có trong thực đơn"),
			],
			items: [
				{
					pos_account_id: ACCOUNT_A,
					external_id: "I001",
					name: "Món A mới",
					base_name: null,
				},
				{
					pos_account_id: ACCOUNT_B,
					external_id: "I001",
					name: "Món B mới",
					base_name: null,
				},
			],
			menu_items: [],
			menu_item_sizes: [],
			menu_options: [],
			menu_imports: [],
		};
	}

	const scope = { storeIds: [S1, S3], dates: ["2026-12-01" as const] };

	it("names each line's item in the catalogue of its own store's account (#12, #18)", async () => {
		const rest = createFakeRest(lineTables());
		const lines = await createSupabaseRowSource(rest.client).invoiceLines(
			scope,
		);
		expect(lines.map((line) => [line.storeId, line.itemName])).toEqual([
			[S1, "Món A mới"],
			[S3, "Món B mới"],
			[S3, "Món không mã"],
			[S3, "Món chưa có trong thực đơn"],
		]);
	});

	it("fails the lines when the names cannot be read, never showing the bills' names (#5, #11)", async () => {
		const rest = createFakeRest(lineTables());
		rest.failWhen((request) => request.path === "items");
		await expect(
			createSupabaseRowSource(rest.client).invoiceLines(scope),
		).rejects.toThrow();
	});
});
