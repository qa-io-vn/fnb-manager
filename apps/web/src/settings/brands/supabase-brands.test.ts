import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	SettingsWriteError,
	writeCodeOf,
} from "../source";
import { createSupabaseSettingsSource } from "../supabase-settings-source";
import { writeErrorKey } from "../use-settings-mutation";
import { MenuImportAnswerError } from "./menu-import";
import { byBrandKey } from "./supabase-brands";

// Test design (ISTQB) of the live source of Cài đặt → Thương hiệu against a fake PostgREST client:
// - equivalence partitions of a brand's menu state: imported (menu_imports has its row; menu_items is then not
//   read), holding items, empty; of the rename's answer: the saved row, no row (a manager or an owner without every
//   store: RLS matches nothing, so forbidden), the column check (23514, its own words), no network;
// - decision table of import_menu_from_pos's answer: imported, refused as data, 42501, 22023 (named), another SQLSTATE,
//   no network (the request throws), a malformed answer (an error, never numbers);
// - the preview reads only the store's POS account and counts what the import would take;
// - security (error guessing): the rename writes display_name and nothing else, scoped to the tenant and the brand;
//   the import call carries the brand and the store only; nothing is written to the console.

const TENANT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const BRAND_1 = "aaaaaaaa-0000-4000-8000-000000000001";
const BRAND_2 = "aaaaaaaa-0000-4000-8000-000000000002";
const BRAND_10 = "aaaaaaaa-0000-4000-8000-000000000010";
const STORE_A = "bbbbbbbb-0000-4000-8000-00000000000a";
const STORE_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ACCOUNT = "cccccccc-0000-4000-8000-000000000001";
const CHANGED_AT = "2026-11-30T03:00:00+00:00";

interface Recorded {
	table: string;
	calls: [string, unknown[]][];
}

type Result = { data: unknown; error: unknown } | Error;

function fakeClient(answer: (recorded: Recorded) => Result) {
	const log: Recorded[] = [];
	const builder = (table: string) => {
		const recorded: Recorded = { table, calls: [] };
		log.push(recorded);
		const result = Promise.resolve().then(() => {
			const value = answer(recorded);
			if (value instanceof Error) throw value;
			return value;
		});
		const methods: Record<string, unknown> = {};
		const chain = Object.assign(result, methods);
		for (const method of [
			"select",
			"eq",
			"order",
			"range",
			"limit",
			"update",
		]) {
			methods[method] = (...args: unknown[]) => {
				recorded.calls.push([method, args]);
				return chain;
			};
		}
		Object.assign(chain, methods);
		return chain;
	};
	const client = {
		auth: {
			getUser: async () => ({ data: { user: { id: USER } }, error: null }),
		},
		from: builder,
		rpc: (name: string, args: unknown) => {
			const recorded = builder(`rpc:${name}`);
			(log.at(-1) as Recorded).calls.push(["rpc", [args]]);
			return recorded;
		},
	};
	return {
		source: createSupabaseSettingsSource(client as unknown as SupabaseClient),
		log,
	};
}

function brandRow(id: string, key: string, name: string, stores: string[]) {
	return {
		id,
		brand_key: key,
		display_name: name,
		store_ids: stores,
		updated_at: CHANGED_AT,
		updated_by: USER,
	};
}

const empty = { data: [], error: null };

describe("the brands and their menu state (equivalence partitions)", () => {
	it("reads each brand with its stores, name and menu state, brand-2 before brand-10", async () => {
		const { source, log } = fakeClient((recorded) => {
			switch (recorded.table) {
				case "brands":
					return {
						data: [
							brandRow(BRAND_1, "brand-1", "Brand One", [STORE_A, STORE_B]),
							brandRow(BRAND_10, "brand-10", "Brand Ten", [STORE_B]),
							brandRow(BRAND_2, "brand-2", "Brand Two", [STORE_A]),
						],
						error: null,
					};
				case "menu_imports":
					return {
						data: [
							{
								brand_id: BRAND_2,
								store_id: STORE_A,
								imported_at: CHANGED_AT,
							},
						],
						error: null,
					};
				case "menu_items": {
					const brand = recorded.calls.find(
						([method, args]) => method === "eq" && args[0] === "brand_id",
					)?.[1][1];
					return brand === BRAND_10
						? { data: [{ brand_id: BRAND_10 }], error: null }
						: empty;
				}
				case "tenant_members":
					return { data: [{ user_id: USER, role: "owner" }], error: null };
				default:
					return empty;
			}
		});
		const brands = await source.brands(TENANT);
		expect(
			brands.map((brand) => [brand.brandKey, brand.displayName, brand.menu]),
		).toEqual([
			["brand-1", "Brand One", { kind: "empty" }],
			[
				"brand-2",
				"Brand Two",
				{ kind: "imported", storeId: STORE_A, importedAt: CHANGED_AT },
			],
			["brand-10", "Brand Ten", { kind: "hasItems" }],
		]);
		expect(brands[0]?.storeIds).toEqual([STORE_A, STORE_B]);
		expect(brands[0]?.audit).toEqual({
			changedAt: CHANGED_AT,
			author: { kind: "you" },
		});
		const brandsRead = log.find((entry) => entry.table === "brands");
		expect(brandsRead?.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
		const itemReads = log.filter((entry) => entry.table === "menu_items");
		expect(itemReads).toHaveLength(2);
		for (const read of itemReads) {
			expect(read.calls).toContainEqual(["limit", [1]]);
			expect(read.calls).not.toContainEqual(["eq", ["brand_id", BRAND_2]]);
		}
	});

	it("orders brand keys by their number", () => {
		expect(
			["brand-10", "brand-2", "brand-1"]
				.map((brandKey) => ({ brandKey }))
				.sort(byBrandKey)
				.map((brand) => brand.brandKey),
		).toEqual(["brand-1", "brand-2", "brand-10"]);
	});

	it("reads no brand for a login RLS shows none (a viewer, staff)", async () => {
		const { source } = fakeClient(() => empty);
		expect(await source.brands(TENANT)).toEqual([]);
	});
});

describe("the rename (equivalence partitions)", () => {
	it("updates display_name alone, of this brand of this tenant, and answers the saved name", async () => {
		const { source, log } = fakeClient((recorded) =>
			recorded.table === "brands"
				? {
						data: [
							{
								id: BRAND_1,
								display_name: "Brand Uno",
								updated_at: CHANGED_AT,
								updated_by: USER,
							},
						],
						error: null,
					}
				: empty,
		);
		expect(await source.updateBrandName(TENANT, BRAND_1, "Brand Uno")).toEqual({
			brandId: BRAND_1,
			displayName: "Brand Uno",
			audit: { changedAt: CHANGED_AT, author: { kind: "you" } },
		});
		const update = log.find((entry) => entry.table === "brands");
		expect(update?.calls).toEqual([
			["update", [{ display_name: "Brand Uno" }]],
			["eq", ["tenant_id", TENANT]],
			["eq", ["id", BRAND_1]],
			["select", ["id,display_name,updated_at,updated_by"]],
		]);
	});

	it("is refused as forbidden when RLS matches no row (a manager, an owner without every store)", async () => {
		const { source } = fakeClient(() => empty);
		const error = await source
			.updateBrandName(TENANT, BRAND_1, "Brand Uno")
			.catch((caught: unknown) => caught);
		expect(writeCodeOf(error)).toBe("forbidden");
	});

	it("names the column check of public.brands in its own words", async () => {
		const { source } = fakeClient(() => ({
			data: null,
			error: {
				code: "23514",
				message:
					'new row for relation "brands" violates check constraint "brands_display_name_check"',
			},
		}));
		const error = (await source
			.updateBrandName(TENANT, BRAND_1, "x")
			.catch((caught: unknown) => caught)) as SettingsWriteError;
		expect(error).toBeInstanceOf(SettingsWriteError);
		expect(writeErrorKey(error.code, error.constraint)).toBe(
			"settings.brands.name.refused",
		);
	});

	it("says a lost connection is a lost connection", async () => {
		const { source } = fakeClient(() => new TypeError("Failed to fetch"));
		const error = await source
			.updateBrandName(TENANT, BRAND_1, "Brand Uno")
			.catch((caught: unknown) => caught);
		expect(writeCodeOf(error)).toBe("network");
	});
});

describe("the import's call (decision table)", () => {
	const COUNTS = {
		categories: 2,
		items: 5,
		sizes: 7,
		restricted: 0,
		option_groups: 1,
		options: 3,
	};

	it("makes one call with the brand and the store only, and reads the counts", async () => {
		const { source, log } = fakeClient(() => ({
			data: { state: "imported", counts: COUNTS, menu_version: 2 },
			error: null,
		}));
		expect(await source.importBrandMenu(TENANT, BRAND_1, STORE_A)).toEqual({
			state: "imported",
			counts: {
				categories: 2,
				items: 5,
				sizes: 7,
				restricted: 0,
				optionGroups: 1,
				options: 3,
			},
		});
		expect(log).toHaveLength(1);
		expect(log[0]?.table).toBe("rpc:import_menu_from_pos");
		expect(log[0]?.calls).toEqual([
			["rpc", [{ p_brand: BRAND_1, p_store: STORE_A }]],
		]);
	});

	it.each([["already_imported"], ["menu_not_empty"]] as const)(
		"answers the refusal %s as data",
		async (refusal) => {
			const { source } = fakeClient(() => ({
				data: { state: "refused", refusal },
				error: null,
			}));
			expect(await source.importBrandMenu(TENANT, BRAND_1, STORE_A)).toEqual({
				state: "refused",
				refusal,
			});
		},
	);

	it.each([
		["42501", { code: "42501", message: "only an owner" }, "forbidden", null],
		[
			"22023",
			{ code: "22023", message: "the store is not a store of the brand" },
			"invalid",
			MENU_IMPORT_STORE_NOT_IN_BRAND,
		],
		["another SQLSTATE", { code: "XX000", message: "boom" }, "invalid", null],
		[
			"a duplicate (never the final refusal)",
			{ code: "23505", message: "duplicate key" },
			"invalid",
			null,
		],
		[
			"an expired session (PGRST301, never the final refusal)",
			{ code: "PGRST301", message: "JWT expired" },
			"invalid",
			null,
		],
		["no code", { message: "Failed to fetch" }, "network", null],
	])("reads %s", async (_name, error, code, constraint) => {
		const { source } = fakeClient(() => ({ data: null, error }));
		const thrown = (await source
			.importBrandMenu(TENANT, BRAND_1, STORE_A)
			.catch((caught: unknown) => caught)) as SettingsWriteError;
		expect(thrown).toBeInstanceOf(SettingsWriteError);
		expect([thrown.code, thrown.constraint]).toEqual([code, constraint]);
	});

	it("reads a request that never reached the server as no network", async () => {
		const { source } = fakeClient(() => new TypeError("Failed to fetch"));
		const thrown = await source
			.importBrandMenu(TENANT, BRAND_1, STORE_A)
			.catch((caught: unknown) => caught);
		expect(writeCodeOf(thrown)).toBe("network");
	});

	it("refuses a malformed answer instead of showing numbers", async () => {
		const { source } = fakeClient(() => ({
			data: { state: "imported", counts: { ...COUNTS, items: "5" } },
			error: null,
		}));
		await expect(
			source.importBrandMenu(TENANT, BRAND_1, STORE_A),
		).rejects.toBeInstanceOf(MenuImportAnswerError);
	});

	it("writes nothing to the console, whatever the answer", async () => {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map(
			(method) => vi.spyOn(console, method).mockImplementation(() => undefined),
		);
		for (const answer of [
			{ data: { state: "imported", counts: COUNTS }, error: null },
			{ data: null, error: { code: "42501", message: "token abc" } },
			{ data: "garbage", error: null },
		]) {
			const { source } = fakeClient(() => answer);
			await source
				.importBrandMenu(TENANT, BRAND_1, STORE_A)
				.catch(() => undefined);
		}
		for (const spy of spies) {
			expect(spy).not.toHaveBeenCalled();
			spy.mockRestore();
		}
	});
});

describe("the preview of the store's POS catalogue", () => {
	it("reads the store's POS account, then counts what the import would take", async () => {
		const { source, log } = fakeClient((recorded) => {
			switch (recorded.table) {
				case "stores":
					return { data: [{ pos_account_id: ACCOUNT }], error: null };
				case "items":
					return {
						data: [
							{
								external_id: "M",
								name: "Trà sữa M",
								base_name: "Trà sữa",
								size_label: "M",
								item_type_external_id: "T1",
								list_price: "35000.00",
								is_modifier: false,
								active: true,
							},
							{
								external_id: "L",
								name: "Trà sữa L",
								base_name: "Trà sữa",
								size_label: "L",
								item_type_external_id: "T1",
								list_price: "45000.00",
								is_modifier: false,
								active: true,
							},
							{
								external_id: "OPT",
								name: "Trân châu",
								base_name: null,
								size_label: null,
								item_type_external_id: "T2",
								list_price: "8000.00",
								is_modifier: false,
								active: true,
							},
							{
								external_id: "OFF",
								name: "Bánh flan",
								base_name: null,
								size_label: null,
								item_type_external_id: "T3",
								list_price: "20000.00",
								is_modifier: false,
								active: true,
							},
						],
						error: null,
					};
				case "store_items":
					return {
						data: [
							{ item_external_id: "OFF", list_price: null, active: false },
						],
						error: null,
					};
				case "item_option_groups":
					return { data: [{ external_id: "G1" }], error: null };
				case "item_option_group_options":
					return {
						data: [{ group_external_id: "G1", item_external_id: "OPT" }],
						error: null,
					};
				default:
					return empty;
			}
		});
		expect(await source.menuImportPreview(TENANT, STORE_A)).toEqual({
			categories: 1,
			items: 1,
			sizes: 2,
		});
		const items = log.find((entry) => entry.table === "items");
		expect(items?.calls).toContainEqual(["eq", ["pos_account_id", ACCOUNT]]);
		expect(items?.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
		const prices = log.find((entry) => entry.table === "store_items");
		expect(prices?.calls).toContainEqual(["eq", ["store_id", STORE_A]]);
	});

	it("fails for a store the login cannot see", async () => {
		const { source } = fakeClient(() => empty);
		await expect(source.menuImportPreview(TENANT, STORE_B)).rejects.toThrow();
	});
});
