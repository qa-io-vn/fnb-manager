import {
	AnalyticsCallError,
	type AnalyticsRow,
	ThemeCallError,
	type ThemeRow,
} from "@fnb/reports";
import { beforeEach, describe, expect, it } from "vitest";
import { CASHIER_NUMBERS_FUNCTION } from "./names";
import { NAMES_UNAVAILABLE_CODE } from "./report-row-names";
import { createSupabaseAnalyticsSource } from "./supabase-analytics-source";
import { createFakeRest, type FakeRow } from "./testing/fake-rest";

// web:unit/supabase-analytics-source (the owner's display names in the web's reports, ADR-081's amendment, and the
// second review of 2026-12-01, #1): the live report source as the app builds it, a real supabase-js client over a
// PostgREST in memory, so the seam every live report goes through (the RPC client wrapped by namingRpcClient with the
// client's own names) is tested whole rather than in its two halves.
// Techniques:
// - equivalence partitions of the rows a report function answers: shift rows with logins at two stores (Ca & két tiền,
//   Theo thu ngân, Tháng), item rows whose names were printed on old bills (an iPOS item renamed in the catalogue, one
//   the native menu imported), the data pack's store_profiles (a renamed store and one that was not);
// - security / error guessing: no login ('@') and no old name leaves the source, whatever the function answered; a
//   read of the names that fails turns the call into names_unavailable (an AnalyticsCallError or a ThemeCallError),
//   never into rows with the old names;
// - regression: a source built without the names (createRpcReportSource(rpc, "supabase") alone) fails every case.

const TENANT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const S1 = "55555555-5555-4555-8555-000000000001";
const S2 = "55555555-5555-4555-8555-000000000002";
const MENU_ITEM = "66666666-6666-4666-8666-000000000001";
const MENU_SIZE = "66666666-6666-4666-8666-000000000002";

const OLD_ITEM_NAME = "Tên món in trên hóa đơn cũ";
const POS_NAME_S2 = "Tên trên POS 2";
const LOGINS = ["lan@example.com", "minh@example.com"] as const;

function tables(): Record<string, FakeRow[]> {
	return {
		stores: [
			{
				id: S1,
				tenant_id: TENANT,
				pos_account_id: ACCOUNT,
				name: "Cửa hàng mẫu 1",
				display_name: null,
			},
			{
				id: S2,
				tenant_id: TENANT,
				pos_account_id: ACCOUNT,
				name: POS_NAME_S2,
				display_name: "Tên mới 2",
			},
		],
		items: [
			{
				pos_account_id: ACCOUNT,
				external_id: "I001",
				name: "Trà mẫu",
				base_name: "Trà",
			},
			{
				pos_account_id: ACCOUNT,
				external_id: "I002",
				name: "Cà phê trên iPOS",
				base_name: null,
			},
		],
		menu_items: [
			{ id: MENU_ITEM, tenant_id: TENANT, brand_id: BRAND, name: "Món mới" },
		],
		menu_item_sizes: [
			{
				id: MENU_SIZE,
				tenant_id: TENANT,
				brand_id: BRAND,
				item_id: MENU_ITEM,
				label: "L",
				source_item_external_id: "I002",
			},
		],
		menu_options: [],
		menu_imports: [
			{
				brand_id: BRAND,
				tenant_id: TENANT,
				store_id: S1,
				pos_account_id: ACCOUNT,
			},
		],
		shifts: [],
	};
}

function shiftRow(
	id: string,
	storeId: string,
	login: string,
	day: number,
): AnalyticsRow<"shift_review"> {
	const date = `2026-10-${String(day).padStart(2, "0")}`;
	return {
		store_id: storeId,
		shift_id: id,
		shift_external_id: id.toUpperCase(),
		shift_name: "Ca sáng",
		business_date: date,
		cashier_name: login,
		opened_at: `${date}T01:00:00Z`,
		closed_at: `${date}T08:00:00Z`,
		orders: 100,
		sales_amount: 5_000_000,
		cash_sales_amount: 2_000_000,
		opening_float_amount: 500_000,
		expected_cash_amount: 2_500_000,
		drawer_amount: 2_400_000,
		variance_amount: -100_000,
		trailing_shifts: 10,
		z_score: 0,
		over_abs_threshold: true,
		over_rel_threshold: false,
		over_z_threshold: false,
		flagged: true,
		reasons: ["abs"],
	};
}

function itemRow(id: string): AnalyticsRow<"item_summary"> {
	return {
		item_external_id: id,
		item_name: OLD_ITEM_NAME,
		base_name: "Tên cũ",
		size_label: null,
		item_type_external_id: null,
		item_type_name: null,
		role: null,
		quantity: 12,
		net_amount: 600_000,
		invoices: 10,
		days_sold: 5,
		net_share: 0.5,
		compare_quantity: null,
		compare_net_amount: null,
		compare_net_share: null,
		first_sold_on: "2026-10-01",
		last_sold_on: "2026-10-28",
	};
}

function profileRow(
	storeId: string,
	label: string,
	name: string,
): ThemeRow<"store_profiles"> {
	return {
		store_id: storeId,
		tenant_id: TENANT,
		label,
		name,
		timezone: "Asia/Ho_Chi_Minh",
		business_day_start_minutes: 0,
		opened_on: "2025-10-07",
		opening_hours: null,
		seat_count: null,
		e_invoice_status: "unknown",
		currency_code: "VND",
		country_code: "VN",
	};
}

function liveSource() {
	const rest = createFakeRest(tables(), {
		// the tenant numbers lan 1 and minh 2 (by their first shifts, over both stores)
		[CASHIER_NUMBERS_FUNCTION]: () => ({
			data: LOGINS.map((login, index) => ({
				cashier_number: index + 1,
				cashier_name: login,
			})),
		}),
		shift_review: () => ({
			data: [
				shiftRow("s1", S1, "lan@example.com", 1),
				shiftRow("s2", S2, "Minh@Example.com", 2),
				shiftRow("s3", S2, "lan@example.com", 3),
			],
		}),
		item_summary: () => ({ data: [itemRow("I001"), itemRow("I002")] }),
		store_profiles: () => ({
			data: [
				profileRow(S1, "S1", "Cửa hàng mẫu 1"),
				profileRow(S2, "S2", POS_NAME_S2),
			],
		}),
	});
	return { rest, source: createSupabaseAnalyticsSource(rest.client) };
}

const RANGE = { from_date: "2026-10-01", to_date: "2026-10-31" } as const;

beforeEach(() => {
	window.sessionStorage.clear();
});

describe("createSupabaseAnalyticsSource names the rows of every live report", () => {
	it("shows a shift's cashier as Thu ngân n of the tenant, never the login (Ca & két tiền, Theo thu ngân, Tháng)", async () => {
		const { rest, source } = liveSource();
		const rows = await source.call("shift_review", {
			store_ids: [S1, S2],
			...RANGE,
		});
		expect(rows.map((row) => [row.store_id, row.cashier_name])).toEqual([
			[S1, "Thu ngân 1"],
			[S2, "Thu ngân 2"],
			[S2, "Thu ngân 1"],
		]);
		expect(JSON.stringify(rows)).not.toContain("@");
		// the numbers were asked by POST, and no request URL holds a login
		const asked = rest.requests.filter(
			(request) => request.path === `rpc/${CASHIER_NUMBERS_FUNCTION}`,
		);
		expect(asked.map((request) => request.method)).toEqual(["POST"]);
		for (const request of rest.requests) {
			expect(decodeURIComponent(request.url)).not.toContain("@");
		}
	});

	it("names an item row by the catalogue's current name, the native menu first, never the bills' old name", async () => {
		const { source } = liveSource();
		const rows = await source.call("item_summary", {
			store_ids: [S1, S2],
			...RANGE,
		});
		expect(
			rows.map((row) => [row.item_external_id, row.item_name, row.base_name]),
		).toEqual([
			["I001", "Trà mẫu", "Trà"],
			["I002", "Món mới L", "Món mới"],
		]);
		expect(JSON.stringify(rows)).not.toContain(OLD_ITEM_NAME);
	});

	it("names the data pack's stores by their shown names, never a renamed store's POS name", async () => {
		const { source } = liveSource();
		const rows = await source.callTheme("store_profiles", {
			store_ids: [S1, S2],
		});
		expect(rows.map((row) => [row.store_id, row.name])).toEqual([
			[S1, "Cửa hàng mẫu 1"],
			[S2, "Tên mới 2"],
		]);
		expect(JSON.stringify(rows)).not.toContain(POS_NAME_S2);
	});

	it("fails an item report with names_unavailable when the catalogue cannot be read, rather than show the old names", async () => {
		const { rest, source } = liveSource();
		rest.failWhen((request) => request.path === "items");
		const failure = await source
			.call("item_summary", { store_ids: [S1, S2], ...RANGE })
			.then(
				() => null,
				(error: unknown) => error,
			);
		expect(failure).toBeInstanceOf(AnalyticsCallError);
		expect((failure as AnalyticsCallError).code).toBe(NAMES_UNAVAILABLE_CODE);
		expect(String(failure)).not.toContain(OLD_ITEM_NAME);
	});

	it("fails a shift report and the data pack's stores the same way when the names cannot be read", async () => {
		const shifts = liveSource();
		shifts.rest.failWhen(
			(request) => request.path === `rpc/${CASHIER_NUMBERS_FUNCTION}`,
		);
		await expect(
			shifts.source.call("shift_review", { store_ids: [S1, S2], ...RANGE }),
		).rejects.toMatchObject({ code: NAMES_UNAVAILABLE_CODE });
		const profiles = liveSource();
		profiles.rest.failWhen((request) => request.path === "stores");
		const failure = await profiles.source
			.callTheme("store_profiles", { store_ids: [S1, S2] })
			.then(
				() => null,
				(error: unknown) => error,
			);
		expect(failure).toBeInstanceOf(ThemeCallError);
		expect((failure as ThemeCallError).code).toBe(NAMES_UNAVAILABLE_CODE);
	});
});
