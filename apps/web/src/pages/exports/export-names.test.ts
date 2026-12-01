import { describe, expect, it } from "vitest";
import {
	CASHIER_NUMBERS_FUNCTION,
	NamesUnavailableError,
} from "../../data/names";
import { createFakeRest, type FakeRow } from "../../data/testing/fake-rest";
import type { ExportPlan } from "../../exports/plan";
import { exportNameNeeds, exportNamesLoader } from "./export-tab";

// web:unit/export-names (ADR-081's amendment, the review of 2026-12-01: #11, #12, #14, #18): the names a data export
// writes, read through a real supabase-js client over a PostgREST in memory.
// Techniques: a decision table of the plan (lines or not × personal columns or not × invoices or shifts or not) → the
// names read; two accounts that use one item code (each line named by its own store's account); a cashier login never
// in a request URL; error guessing of a failed read (the loader rejects, so the export stops).

const TENANT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const ACCOUNT_B = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const S1 = "55555555-5555-4555-8555-000000000001";
const S2 = "55555555-5555-4555-8555-000000000002";

function plan(tables: readonly string[], personal: boolean): ExportPlan {
	return {
		storeTables: tables,
		request: { personal },
	} as unknown as ExportPlan;
}

describe("exportNameNeeds", () => {
	it.each([
		[["invoice_lines"], false, { items: true, cashiers: false }],
		[["invoice_lines"], true, { items: true, cashiers: false }],
		[["invoices"], false, { items: false, cashiers: false }],
		[["invoices"], true, { items: false, cashiers: true }],
		[["shifts"], true, { items: false, cashiers: true }],
		[["invoice_payments"], true, { items: false, cashiers: false }],
		[
			["invoices", "invoice_lines", "invoice_payments", "shifts"],
			true,
			{ items: true, cashiers: true },
		],
		[[], true, { items: false, cashiers: false }],
	])("%j with personal %s reads %j", (tables, personal, needs) => {
		expect(exportNameNeeds(plan(tables, personal))).toEqual(needs);
	});
});

function tables(): Record<string, FakeRow[]> {
	return {
		stores: [
			{
				id: S1,
				tenant_id: TENANT,
				pos_account_id: ACCOUNT_A,
				name: "Cửa hàng mẫu 1",
				display_name: null,
			},
			{
				id: S2,
				tenant_id: TENANT,
				pos_account_id: ACCOUNT_B,
				name: "Cửa hàng mẫu 2",
				display_name: null,
			},
		],
		items: [
			{
				pos_account_id: ACCOUNT_A,
				external_id: "I001",
				name: "Món A",
				base_name: "A",
			},
			{
				pos_account_id: ACCOUNT_B,
				external_id: "I001",
				name: "Món B",
				base_name: "B",
			},
		],
		menu_items: [],
		menu_item_sizes: [],
		menu_options: [],
		menu_imports: [],
	};
}

describe("exportNamesLoader", () => {
	it("names each line by its own store's account and labels the tenant's cashiers in Vietnamese", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_NUMBERS_FUNCTION]: () => ({
				data: [
					{ cashier_number: 1, cashier_name: "lan@example.com" },
					{ cashier_number: 2, cashier_name: "minh@example.com" },
				],
			}),
		});
		const names = await exportNamesLoader(rest.client)([S1, S2], {
			items: true,
			cashiers: true,
		});
		expect(names.item(S1, "I001")).toEqual({ name: "Món A", baseName: "A" });
		expect(names.item(S2, "I001")).toEqual({ name: "Món B", baseName: "B" });
		expect(names.item(S2, "I404")).toBeNull();
		expect(names.cashier(S2, "minh@example.com")).toBe("Thu ngân 2");
		expect(names.cashier(S1, "LAN@example.com")).toBe("Thu ngân 1");
		expect(names.cashier(S1, null)).toBeNull();
		for (const request of rest.requests) {
			expect(decodeURIComponent(request.url)).not.toContain("@");
		}
	});

	it("reads no cashier without the personal columns", async () => {
		const rest = createFakeRest(tables());
		const names = await exportNamesLoader(rest.client)([S1], {
			items: true,
			cashiers: false,
		});
		expect(names.cashier(S1, "lan@example.com")).toBeNull();
		expect(
			rest.requests.some(
				(request) =>
					request.path === "shifts" ||
					request.path === `rpc/${CASHIER_NUMBERS_FUNCTION}`,
			),
		).toBe(false);
	});

	it("rejects when a read fails, so the export stops rather than write old names", async () => {
		const rest = createFakeRest(tables());
		rest.failWhen((request) => request.path === "items");
		await expect(
			exportNamesLoader(rest.client)([S1], { items: true, cashiers: false }),
		).rejects.toBeInstanceOf(NamesUnavailableError);
	});
});
