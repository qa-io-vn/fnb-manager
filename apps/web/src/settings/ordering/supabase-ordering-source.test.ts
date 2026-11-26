/**
 * Test design (ISTQB): the contract of the Supabase ordering source with a fake client: which table or RPC each read
 * and write reaches with which columns and arguments (never a token hash, never `*` on store_tables), insert on the
 * first save and update afterwards (column grants), the answers' parsing (refresh refusals as an equivalence class,
 * unknown refusals as "other"), and the mapping of PostgREST errors to the page's refusals (42501, 23505, 23514,
 * network).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { SettingsWriteError, writeCodeOf } from "../source";
import { DEFAULT_STORE_SETTINGS } from "./rules";
import {
	createSupabaseOrderingSource,
	MENU_PHOTO_BUCKET,
	refreshResultOf,
	TABLE_SELECT,
} from "./supabase-ordering-source";

const TENANT = "11111111-1111-4111-8111-111111111111";
const BRAND = "22222222-2222-4222-8222-222222222222";
const STORE = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "44444444-4444-4444-8444-444444444444";
const ITEM_ROW = "55555555-5555-4555-8555-555555555555";
const SECTION = "66666666-6666-4666-8666-666666666666";
const TABLE = "77777777-7777-4777-8777-777777777777";

interface Recorded {
	target: string;
	calls: [string, unknown[]][];
}

type Result = { data: unknown; error: unknown };

function fakeClient(answer: (recorded: Recorded) => Result | Error) {
	const log: Recorded[] = [];
	const uploads: { bucket: string; path: string; type: string | undefined }[] =
		[];
	const builder = (target: string) => {
		const recorded: Recorded = { target, calls: [] };
		log.push(recorded);
		const chain = Object.assign(
			Promise.resolve().then(() => {
				const reply = answer(recorded);
				if (reply instanceof Error) throw reply;
				return reply;
			}),
			{},
		) as Promise<Result> & Record<string, unknown>;
		for (const method of [
			"select",
			"eq",
			"in",
			"order",
			"range",
			"insert",
			"update",
			"delete",
		]) {
			chain[method] = (...args: unknown[]) => {
				recorded.calls.push([method, args]);
				return chain;
			};
		}
		return chain;
	};
	const client = {
		from: builder,
		rpc: (name: string, args: unknown) => {
			const chain = builder(`rpc:${name}`);
			log.at(-1)?.calls.push(["rpc", [args]]);
			return chain;
		},
		storage: {
			from: (bucket: string) => ({
				upload: async (
					path: string,
					_blob: Blob,
					options: { contentType?: string },
				) => {
					uploads.push({ bucket, path, type: options.contentType });
					const reply = answer({ target: `storage:${path}`, calls: [] });
					return reply instanceof Error ? { error: reply } : reply;
				},
				getPublicUrl: (path: string) => ({
					data: { publicUrl: `https://storage.example.com/${bucket}/${path}` },
				}),
			}),
		},
	};
	return { client: client as unknown as SupabaseClient, log, uploads };
}

function calls(recorded: Recorded | undefined, method: string): unknown[][] {
	return (recorded?.calls ?? [])
		.filter(([name]) => name === method)
		.map(([, args]) => args);
}

const ok = (data: unknown): Result => ({ data, error: null });

describe("the Supabase ordering source", () => {
	it("reads the brand's menu with the POS names and prices, by account and item id", async () => {
		const { client, log } = fakeClient((recorded) => {
			if (recorded.target === "online_menu_sections")
				return ok([
					{
						id: SECTION,
						brand_id: BRAND,
						name: "Đồ uống",
						sort_order: 10,
						visible: true,
						source_item_type_external_id: "TYPE-DRINK",
					},
				]);
			if (recorded.target === "online_menu_items")
				return ok([
					{
						id: ITEM_ROW,
						brand_id: BRAND,
						pos_account_id: ACCOUNT,
						item_external_id: "ITEM-1",
						section_id: SECTION,
						visible: true,
						display_name: null,
						description: null,
						photo_path: null,
						sort_order: 10,
						variant_group: null,
						order_types: ["table", "takeaway"],
						restricted: false,
					},
				]);
			return ok([
				{
					pos_account_id: ACCOUNT,
					external_id: "ITEM-1",
					name: "Trà sữa",
					base_name: null,
					size_label: null,
					list_price: "35000.00",
					takeaway_price: null,
					active: true,
					is_modifier: false,
				},
			]);
		});
		const menu = await createSupabaseOrderingSource(client).menu(TENANT, BRAND);
		expect(menu.sections).toHaveLength(1);
		expect(menu.items[0]?.pos?.listPrice).toBe(35000);
		const items = log.find((recorded) => recorded.target === "items");
		expect(calls(items, "eq")).toEqual([
			["tenant_id", TENANT],
			["pos_account_id", ACCOUNT],
		]);
		expect(calls(items, "in")).toEqual([["external_id", ["ITEM-1"]]]);
	});

	it("never selects every column of store_tables, so the token hash cannot leave the database", async () => {
		expect(TABLE_SELECT).not.toContain("*");
		expect(TABLE_SELECT).not.toContain("sha256");
		const { client, log } = fakeClient(() => ok([]));
		await createSupabaseOrderingSource(client).tables(STORE);
		expect(calls(log[0], "select")).toEqual([[TABLE_SELECT]]);
	});

	it("inserts the settings row on the first save with the store and tenant, and later updates only the writable columns", async () => {
		const { client, log } = fakeClient(() => ok([{ store_id: STORE }]));
		const source = createSupabaseOrderingSource(client);
		await source.saveStoreSettings(
			TENANT,
			STORE,
			DEFAULT_STORE_SETTINGS,
			false,
		);
		await source.saveStoreSettings(TENANT, STORE, DEFAULT_STORE_SETTINGS, true);
		const [inserted, updated] = log;
		expect(calls(inserted, "insert")[0]?.[0]).toMatchObject({
			store_id: STORE,
			tenant_id: TENANT,
			enabled: false,
			max_order_amount: 2_000_000,
		});
		const columns = Object.keys(
			(calls(updated, "update")[0]?.[0] ?? {}) as Record<string, unknown>,
		).sort();
		expect(columns).toEqual([
			"accept_timeout_minutes",
			"enabled",
			"last_order_minutes",
			"max_order_amount",
			"max_waiting_orders",
			"order_types",
			"prep_minutes",
			"staff_presence_required",
		]);
		expect(columns.some((column) => column.startsWith("paused"))).toBe(false);
	});

	it("answers a store without settings with the defaults, not saved yet", async () => {
		const { client } = fakeClient(() => ok([]));
		const settings =
			await createSupabaseOrderingSource(client).storeSettings(STORE);
		expect(settings).toMatchObject({
			exists: false,
			enabled: false,
			pausedUntil: null,
		});
	});

	it("inserts the availability row on the first switch and updates only offered afterwards", async () => {
		const { client, log } = fakeClient(() => ok([{ id: ITEM_ROW }]));
		const source = createSupabaseOrderingSource(client);
		const change = {
			storeId: STORE,
			posAccountId: ACCOUNT,
			itemExternalId: "ITEM-1",
			offered: false,
		};
		await source.setOffered(TENANT, { ...change, existingId: null });
		await source.setOffered(TENANT, { ...change, existingId: ITEM_ROW });
		expect(calls(log[0], "insert")[0]?.[0]).toEqual({
			tenant_id: TENANT,
			store_id: STORE,
			pos_account_id: ACCOUNT,
			item_external_id: "ITEM-1",
			offered: false,
		});
		expect(calls(log[1], "update")[0]?.[0]).toEqual({ offered: false });
	});

	it("calls the RPCs with their documented arguments", async () => {
		const { client, log } = fakeClient((recorded) => {
			switch (recorded.target) {
				case "rpc:seed_online_menu":
					return ok({
						sections_created: 2,
						items_created: 5,
						items_restricted: 1,
						menu_version: 7,
					});
				case "rpc:staff_set_ordering_pause":
					return ok({ paused_until: "2026-11-26T05:00:00+00:00" });
				case "rpc:request_catalogue_refresh":
					return ok({
						state: "requested",
						refusal: null,
						requests_today: 1,
						retry_after: null,
					});
				case "rpc:table_qr_links":
					return ok({
						store_code: "sa-1",
						mini_app_id: "synthetic-app",
						missing: null,
						tables: [],
					});
				default:
					return ok({
						id: TABLE,
						qr_version: 2,
						token: "AAAAAAAAAAAAAAAAAAAAAA",
						link: null,
					});
			}
		});
		const source = createSupabaseOrderingSource(client);
		expect(await source.seedMenu(BRAND)).toEqual({
			sectionsCreated: 2,
			itemsCreated: 5,
			itemsRestricted: 1,
			menuVersion: 7,
		});
		expect(await source.setPause(STORE, 30, null)).toEqual({
			pausedUntil: "2026-11-26T05:00:00+00:00",
		});
		expect((await source.requestCatalogueRefresh(ACCOUNT)).state).toBe(
			"requested",
		);
		expect((await source.tableQrLinks(STORE)).storeCode).toBe("sa-1");
		expect((await source.rotateTableQr(TABLE)).qrVersion).toBe(2);
		expect(
			log.map((recorded) => [recorded.target, calls(recorded, "rpc")[0]?.[0]]),
		).toEqual([
			["rpc:seed_online_menu", { p_brand: BRAND }],
			[
				"rpc:staff_set_ordering_pause",
				{ p_store: STORE, p_minutes: 30, p_reason: null },
			],
			["rpc:request_catalogue_refresh", { p_pos_account: ACCOUNT }],
			["rpc:table_qr_links", { p_store: STORE }],
			["rpc:rotate_table_qr", { p_table: TABLE }],
		]);
	});

	it.each([
		[
			{ state: "refused", refusal: "daily_limit", requests_today: 3 },
			"daily_limit",
		],
		[{ state: "refused", refusal: "not_scheduled" }, "not_scheduled"],
		[{ state: "refused", refusal: "something_new" }, "other"],
		[{ state: "requested", refusal: null }, null],
	] as const)(
		"reads the refresh answer %j as refusal %s",
		(answer, refusal) => {
			expect(refreshResultOf(answer).refusal).toBe(refusal);
		},
	);

	it("uploads the thumbnail and the photo under the tenant and brand, then points the item at the photo", async () => {
		const { client, log, uploads } = fakeClient((recorded) =>
			recorded.target.startsWith("storage:")
				? { data: {}, error: null }
				: ok([{ id: ITEM_ROW }]),
		);
		const source = createSupabaseOrderingSource(client);
		const path = await source.uploadPhoto(TENANT, BRAND, ITEM_ROW, {
			extension: "webp",
			contentType: "image/webp",
			main: new Blob(["m"], { type: "image/webp" }),
			thumb: new Blob(["t"], { type: "image/webp" }),
		});
		expect(path).toMatch(
			new RegExp(`^${TENANT}/${BRAND}/[0-9a-f-]{36}\\.webp$`),
		);
		expect(uploads.map((upload) => upload.bucket)).toEqual([
			MENU_PHOTO_BUCKET,
			MENU_PHOTO_BUCKET,
		]);
		expect(uploads[0]?.path).toBe(path.replace(".webp", "-thumb.webp"));
		expect(uploads[1]?.path).toBe(path);
		expect(uploads.every((upload) => upload.type === "image/webp")).toBe(true);
		expect(calls(log.at(-1), "update")[0]?.[0]).toEqual({ photo_path: path });
		expect(source.photoUrl(path)).toContain(path);
	});

	it("refuses a photo the bucket's policy refuses, without touching the item", async () => {
		const { client, log } = fakeClient((recorded) =>
			recorded.target.startsWith("storage:")
				? {
						data: null,
						error: {
							message: "new row violates row-level security policy",
							statusCode: "403",
						},
					}
				: ok([{ id: ITEM_ROW }]),
		);
		await expect(
			createSupabaseOrderingSource(client).uploadPhoto(
				TENANT,
				BRAND,
				ITEM_ROW,
				{
					extension: "jpg",
					contentType: "image/jpeg",
					main: new Blob(["m"]),
					thumb: new Blob(["t"]),
				},
			),
		).rejects.toMatchObject({ code: "forbidden" });
		expect(
			log.some((recorded) => recorded.target === "online_menu_items"),
		).toBe(false);
	});

	it.each([
		[{ code: "42501", message: "permission denied" }, "forbidden"],
		[
			{
				code: "23505",
				message:
					'duplicate key value violates unique constraint "store_tables_label_key"',
			},
			"duplicate",
		],
		[
			{
				code: "23514",
				message:
					'new row violates check constraint "online_menu_items_visible_check"',
			},
			"invalid",
		],
		[{ code: "", message: "fetch failed" }, "network"],
	] as const)("maps the error %j to %s", async (error, code) => {
		const { client } = fakeClient(() => ({ data: null, error }));
		const failure = await createSupabaseOrderingSource(client)
			.updateTable(TABLE, {
				label: "Sofa 1",
				area: null,
				sortOrder: 0,
				active: true,
			})
			.catch((caught: unknown) => caught);
		expect(failure).toBeInstanceOf(SettingsWriteError);
		expect(writeCodeOf(failure)).toBe(code);
	});

	it("reads a write that row-level security hid (no row back) as forbidden", async () => {
		const { client } = fakeClient(() => ok([]));
		await expect(
			createSupabaseOrderingSource(client).deleteSection(SECTION),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("reads a client that cannot reach the server as a network failure", async () => {
		const { client } = fakeClient(() => new Error("offline"));
		await expect(
			createSupabaseOrderingSource(client).seedMenu(BRAND),
		).rejects.toMatchObject({ code: "network" });
	});
});
