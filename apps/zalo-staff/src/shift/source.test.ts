import type { RestClient } from "@fnb/zalo-mini";
import { describe, expect, it } from "vitest";
import { loadShiftContext, type ShiftQuery } from "./source";

// Test design (ISTQB) for the shift screens' context from the Data API (ADR-081, the owner's display names):
// - the stores are read by their shown name (stores.shown_name: the owner's display name, else the name on iPOS),
//   aliased to name and sorted by it, so the shift screens name a store as the sign-in and every other app do; the
//   sync's iPOS name is never asked for;
// - equivalence partitions of the session: store ids known (picked by id, the names the session kept aside) or an
//   older session with names only (the sign-in's, shown names as well, matched against the shown names);
// - error guessing: a renamed store whose new name carries markup is drawn as the text the server gave.

const TENANT = "00000000-0000-4000-8000-000000000a11";
const STORE_1 = "00000000-0000-4000-8000-000000000b11";
const STORE_2 = "00000000-0000-4000-8000-000000000b12";
const NOW = new Date("2026-12-01T03:00:00Z");

/**
 * A small stand-in for PostgREST: a stores row holds the sync's iPOS name (name) and the computed shown name
 * (shown_name), and an answer carries only the columns the select names, under their aliases ("name:shown_name").
 */
function project(
	row: Record<string, unknown>,
	select: string,
): Record<string, unknown> {
	return Object.fromEntries(
		select.split(",").map((column) => {
			const [alias, source] = column.includes(":")
				? column.split(":")
				: [column, column];
			return [alias, row[source as string]];
		}),
	);
}

function fakeRest(stores: readonly Record<string, unknown>[]) {
	const calls: {
		readonly table: string;
		readonly query: Record<string, string>;
	}[] = [];
	const rest: RestClient = {
		async select(table, query) {
			calls.push({ table, query: { ...query } });
			if (table === "tenants")
				return [
					{
						id: TENANT,
						currency_code: "VND",
						timezone: "Asia/Ho_Chi_Minh",
						staff_revenue_visibility: "all",
					},
				];
			return stores.map((row) => project(row, query?.select ?? ""));
		},
		async rpc() {
			throw new Error("no function is called for the shift context");
		},
	};
	return { rest, calls };
}

// each store as the database holds it: the iPOS name the sync keeps and the name the owner set
const STORES = [
	{
		id: STORE_1,
		name: "CN1 - IPOS",
		shown_name: "Quán Mẫu · Bờ sông",
		timezone: "Asia/Ho_Chi_Minh",
		business_day_start_minutes: 0,
		opening_hours: null,
	},
	{
		id: STORE_2,
		name: "CN2 - IPOS",
		// a display name never holds < or > (app.display_name_valid); were one to come, it is drawn as text
		shown_name: "<b>Quán Hai</b>",
		timezone: "Asia/Ho_Chi_Minh",
		business_day_start_minutes: 240,
		opening_hours: null,
	},
];

function query(overrides: Partial<ShiftQuery> = {}): ShiftQuery {
	return {
		role: "staff",
		tenantId: TENANT,
		storeIds: [STORE_1, STORE_2],
		storeNames: ["Tên cũ trên iPOS"],
		...overrides,
	};
}

describe("the shift context's stores", () => {
	it("asks for each store's shown name under name, sorted by it, and never the iPOS name", async () => {
		const { rest, calls } = fakeRest(STORES);
		await loadShiftContext(rest, query(), NOW);
		const stores = calls.find((call) => call.table === "stores");
		expect(stores?.query).toMatchObject({
			select:
				"id,name:shown_name,timezone,business_day_start_minutes,opening_hours",
			tenant_id: `eq.${TENANT}`,
			active: "eq.true",
			order: "shown_name.asc,id.asc",
		});
		expect(stores?.query.select?.split(",")).not.toContain("name");
	});

	it("names the stores by their shown names, never the iPOS ones, picked by id whatever the names the session kept", async () => {
		const { rest } = fakeRest(STORES);
		const context = await loadShiftContext(rest, query(), NOW);
		expect(context.stores.map((store) => [store.id, store.name])).toEqual([
			[STORE_1, "Quán Mẫu · Bờ sông"],
			[STORE_2, "<b>Quán Hai</b>"],
		]);
		expect(context).toMatchObject({ tenantId: TENANT, currencyCode: "VND" });
	});

	it("matches an older session's store names (the sign-in's, shown names too) against the shown names", async () => {
		const { rest } = fakeRest(STORES);
		const context = await loadShiftContext(
			rest,
			query({ storeIds: null, storeNames: ["Quán Mẫu · Bờ sông"] }),
			NOW,
		);
		expect(context.stores.map((store) => store.id)).toEqual([STORE_1]);
	});
});
