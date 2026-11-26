import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { fetchAllPages, fetchOnce } from "../../data/paginate";
import { SettingsWriteError } from "../source";
import {
	nullableNumeric,
	numeric,
	onlyRow,
	type PostgrestFailure,
	writeErrorOf,
	writtenRows,
} from "../supabase-common";
import { photoPaths } from "./photo";
import { DEFAULT_STORE_SETTINGS } from "./rules";
import {
	type MenuItem,
	ORDER_TYPES,
	type OrderingSource,
	type PosItem,
	QR_LINK_MISSING,
	REFRESH_REFUSALS,
	type RefreshResult,
	type StoreSettings,
	type StoreSettingsChange,
	type TableChange,
} from "./source";

export const MENU_PHOTO_BUCKET = "menu-photos";

const orderTypes = z.array(z.enum(ORDER_TYPES));

const brandRow = z.object({
	id: z.string(),
	brand_key: z.string(),
	display_name: z.string(),
	store_ids: z.array(z.string()),
});
export const BRAND_SELECT = "id,brand_key,display_name,store_ids";

const sectionRow = z.object({
	id: z.string(),
	brand_id: z.string(),
	name: z.string(),
	sort_order: z.number(),
	visible: z.boolean(),
	source_item_type_external_id: z.string().nullable(),
});
export const SECTION_SELECT =
	"id,brand_id,name,sort_order,visible,source_item_type_external_id";

const itemRow = z.object({
	id: z.string(),
	brand_id: z.string(),
	pos_account_id: z.string(),
	item_external_id: z.string(),
	section_id: z.string().nullable(),
	visible: z.boolean(),
	display_name: z.string().nullable(),
	description: z.string().nullable(),
	photo_path: z.string().nullable(),
	sort_order: z.number(),
	variant_group: z.string().nullable(),
	order_types: orderTypes,
	restricted: z.boolean(),
});
export const ITEM_SELECT =
	"id,brand_id,pos_account_id,item_external_id,section_id,visible,display_name,description,photo_path,sort_order,variant_group,order_types,restricted";

const posItemRow = z.object({
	pos_account_id: z.string(),
	external_id: z.string(),
	name: z.string(),
	base_name: z.string().nullable(),
	size_label: z.string().nullable(),
	list_price: nullableNumeric,
	takeaway_price: nullableNumeric,
	active: z.boolean(),
	is_modifier: z.boolean(),
});
export const POS_ITEM_SELECT =
	"pos_account_id,external_id,name,base_name,size_label,list_price,takeaway_price,active,is_modifier";

const settingsRow = z.object({
	store_id: z.string(),
	enabled: z.boolean(),
	order_types: orderTypes,
	accept_timeout_minutes: z.number(),
	prep_minutes: z.number(),
	last_order_minutes: z.number(),
	max_order_amount: numeric,
	max_waiting_orders: z.number(),
	staff_presence_required: z.boolean(),
	paused_until: z.string().nullable(),
	paused_reason: z.string().nullable(),
});
export const SETTINGS_SELECT =
	"store_id,enabled,order_types,accept_timeout_minutes,prep_minutes,last_order_minutes,max_order_amount,max_waiting_orders,staff_presence_required,paused_until,paused_reason";

const closureRow = z.object({
	id: z.string(),
	store_id: z.string(),
	starts_on: z.string(),
	ends_on: z.string(),
	reason: z.string(),
});
export const CLOSURE_SELECT = "id,store_id,starts_on,ends_on,reason";

const storeItemRow = z.object({
	id: z.string(),
	store_id: z.string(),
	pos_account_id: z.string(),
	item_external_id: z.string(),
	offered: z.boolean(),
	sold_out_until: z.string().nullable(),
	price_check_since: z.string().nullable(),
});
export const STORE_ITEM_SELECT =
	"id,store_id,pos_account_id,item_external_id,offered,sold_out_until,price_check_since";

const tableRow = z.object({
	id: z.string(),
	store_id: z.string(),
	label: z.string(),
	area: z.string().nullable(),
	sort_order: z.number(),
	active: z.boolean(),
	qr_version: z.number(),
	qr_issued_at: z.string().nullable(),
});
/** never `*`: store_tables.qr_token_sha256 is selectable by no API role */
export const TABLE_SELECT =
	"id,store_id,label,area,sort_order,active,qr_version,qr_issued_at";

const idRow = z.object({ id: z.string() });
const storeIdRow = z.object({ store_id: z.string() });

const seedAnswer = z.object({
	sections_created: numeric,
	items_created: numeric,
	items_restricted: numeric,
	menu_version: numeric,
});

const pauseAnswer = z.object({ paused_until: z.string().nullable() });

const refreshAnswer = z.object({
	state: z.enum(["requested", "refused"]),
	refusal: z.string().nullable().optional(),
	requests_today: z.number().nullable().optional(),
	retry_after: z.string().nullable().optional(),
});

const qrLinkRow = z.object({
	id: z.string(),
	label: z.string(),
	area: z.string().nullable(),
	sort_order: z.number(),
	qr_version: z.number(),
	token: z.string(),
	link: z.string().nullable(),
});

const qrLinksAnswer = z.object({
	store_code: z.string().nullable(),
	mini_app_id: z.string().nullable(),
	missing: z.enum(QR_LINK_MISSING).nullable(),
	tables: z.array(qrLinkRow),
});

const rotatedAnswer = z.object({
	id: z.string(),
	qr_version: z.number(),
	token: z.string(),
	link: z.string().nullable(),
});

async function answered<Value>(
	schema: z.ZodType<Value>,
	request: PromiseLike<{ data: unknown; error: PostgrestFailure | null }>,
): Promise<Value> {
	let result: { data: unknown; error: PostgrestFailure | null };
	try {
		result = await request;
	} catch {
		throw new SettingsWriteError("network");
	}
	if (result.error !== null) throw writeErrorOf(result.error);
	return schema.parse(result.data);
}

function settingsColumns(change: StoreSettingsChange) {
	return {
		enabled: change.enabled,
		order_types: [...change.orderTypes],
		accept_timeout_minutes: change.acceptTimeoutMinutes,
		prep_minutes: change.prepMinutes,
		last_order_minutes: change.lastOrderMinutes,
		max_order_amount: change.maxOrderAmount,
		max_waiting_orders: change.maxWaitingOrders,
		staff_presence_required: change.staffPresenceRequired,
	};
}

function tableColumns(change: TableChange) {
	return {
		label: change.label,
		area: change.area,
		sort_order: change.sortOrder,
		active: change.active,
	};
}

export function refreshResultOf(
	answer: z.output<typeof refreshAnswer>,
): RefreshResult {
	const refusal = answer.refusal ?? null;
	return {
		state: answer.state,
		refusal:
			refusal === null
				? null
				: (REFRESH_REFUSALS as readonly string[]).includes(refusal)
					? (refusal as RefreshResult["refusal"])
					: "other",
		requestsToday: answer.requests_today ?? null,
		retryAfter: answer.retry_after ?? null,
	};
}

function posItemOf(row: z.output<typeof posItemRow>): PosItem {
	return {
		posAccountId: row.pos_account_id,
		externalId: row.external_id,
		name: row.name,
		baseName: row.base_name,
		sizeLabel: row.size_label,
		listPrice: row.list_price,
		takeawayPrice: row.takeaway_price,
		active: row.active,
		isModifier: row.is_modifier,
	};
}

const IN_LIST_CHUNK = 200;

export function createSupabaseOrderingSource(
	client: SupabaseClient,
): OrderingSource {
	const posItems = async (
		tenantId: string,
		keys: readonly { posAccountId: string; itemExternalId: string }[],
	): Promise<Map<string, PosItem>> => {
		const byAccount = new Map<string, string[]>();
		for (const key of keys) {
			byAccount.set(key.posAccountId, [
				...(byAccount.get(key.posAccountId) ?? []),
				key.itemExternalId,
			]);
		}
		const found = new Map<string, PosItem>();
		for (const [account, externalIds] of byAccount) {
			for (let start = 0; start < externalIds.length; start += IN_LIST_CHUNK) {
				const chunk = externalIds.slice(start, start + IN_LIST_CHUNK);
				const rows = await fetchOnce(
					posItemRow,
					client
						.from("items")
						.select(POS_ITEM_SELECT)
						.eq("tenant_id", tenantId)
						.eq("pos_account_id", account)
						.in("external_id", chunk),
				);
				for (const row of rows) {
					found.set(`${row.pos_account_id}|${row.external_id}`, posItemOf(row));
				}
			}
		}
		return found;
	};

	return {
		kind: "supabase",

		async brands(tenantId) {
			const rows = await fetchOnce(
				brandRow,
				client
					.from("brands")
					.select(BRAND_SELECT)
					.eq("tenant_id", tenantId)
					.order("brand_key"),
			);
			return rows.map((row) => ({
				id: row.id,
				brandKey: row.brand_key,
				name: row.display_name,
				storeIds: row.store_ids,
			}));
		},

		async menu(tenantId, brandId) {
			const [sections, items] = await Promise.all([
				fetchAllPages(sectionRow, (from, to) =>
					client
						.from("online_menu_sections")
						.select(SECTION_SELECT)
						.eq("brand_id", brandId)
						.order("sort_order")
						.order("id")
						.range(from, to),
				),
				fetchAllPages(itemRow, (from, to) =>
					client
						.from("online_menu_items")
						.select(ITEM_SELECT)
						.eq("brand_id", brandId)
						.order("sort_order")
						.order("id")
						.range(from, to),
				),
			]);
			const pos = await posItems(
				tenantId,
				items.map((item) => ({
					posAccountId: item.pos_account_id,
					itemExternalId: item.item_external_id,
				})),
			);
			return {
				sections: sections.map((row) => ({
					id: row.id,
					brandId: row.brand_id,
					name: row.name,
					sortOrder: row.sort_order,
					visible: row.visible,
					sourceItemTypeExternalId: row.source_item_type_external_id,
				})),
				items: items.map(
					(row): MenuItem => ({
						id: row.id,
						brandId: row.brand_id,
						posAccountId: row.pos_account_id,
						itemExternalId: row.item_external_id,
						sectionId: row.section_id,
						visible: row.visible,
						displayName: row.display_name,
						description: row.description,
						photoPath: row.photo_path,
						sortOrder: row.sort_order,
						variantGroup: row.variant_group,
						orderTypes: row.order_types,
						restricted: row.restricted,
						pos:
							pos.get(`${row.pos_account_id}|${row.item_external_id}`) ?? null,
					}),
				),
			};
		},

		async seedMenu(brandId) {
			const answer = await answered(
				seedAnswer,
				client.rpc("seed_online_menu", { p_brand: brandId }),
			);
			return {
				sectionsCreated: answer.sections_created,
				itemsCreated: answer.items_created,
				itemsRestricted: answer.items_restricted,
				menuVersion: answer.menu_version,
			};
		},

		async addSection(tenantId, brandId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_sections")
						.insert({
							tenant_id: tenantId,
							brand_id: brandId,
							name: change.name,
							sort_order: change.sortOrder,
							visible: change.visible,
						})
						.select("id"),
				),
			);
		},

		async updateSection(sectionId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_sections")
						.update({
							name: change.name,
							sort_order: change.sortOrder,
							visible: change.visible,
						})
						.eq("id", sectionId)
						.select("id"),
				),
			);
		},

		async deleteSection(sectionId) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_sections")
						.delete()
						.eq("id", sectionId)
						.select("id"),
				),
			);
		},

		async updateItem(itemId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_items")
						.update({
							section_id: change.sectionId,
							visible: change.visible,
							display_name: change.displayName,
							description: change.description,
							sort_order: change.sortOrder,
							variant_group: change.variantGroup,
							order_types: [...change.orderTypes],
							restricted: change.restricted,
						})
						.eq("id", itemId)
						.select("id"),
				),
			);
		},

		async uploadPhoto(tenantId, brandId, itemId, photo) {
			const paths = photoPaths(
				tenantId,
				brandId,
				crypto.randomUUID(),
				photo.extension,
			);
			const bucket = client.storage.from(MENU_PHOTO_BUCKET);
			for (const [path, blob] of [
				[paths.thumb, photo.thumb],
				[paths.main, photo.main],
			] as const) {
				let failure: { message?: string; statusCode?: string } | null;
				try {
					const result = await bucket.upload(path, blob, {
						contentType: photo.contentType,
						upsert: false,
						cacheControl: "31536000",
					});
					failure = result.error as typeof failure;
				} catch {
					throw new SettingsWriteError("network");
				}
				if (failure !== null) {
					const status = String(failure.statusCode ?? "");
					throw new SettingsWriteError(
						status === "403" ||
							/row-level security|unauthori[sz]ed/i.test(failure.message ?? "")
							? "forbidden"
							: "invalid",
						"menu_photo_upload",
					);
				}
			}
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_items")
						.update({ photo_path: paths.main })
						.eq("id", itemId)
						.select("id"),
				),
			);
			return paths.main;
		},

		async removePhoto(itemId) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("online_menu_items")
						.update({ photo_path: null })
						.eq("id", itemId)
						.select("id"),
				),
			);
		},

		photoUrl(path) {
			return client.storage.from(MENU_PHOTO_BUCKET).getPublicUrl(path).data
				.publicUrl;
		},

		async storeSettings(storeId): Promise<StoreSettings> {
			const rows = await fetchOnce(
				settingsRow,
				client
					.from("ordering_store_settings")
					.select(SETTINGS_SELECT)
					.eq("store_id", storeId),
			);
			const [row] = rows;
			if (row === undefined) {
				return {
					storeId,
					exists: false,
					pausedUntil: null,
					pausedReason: null,
					...DEFAULT_STORE_SETTINGS,
				};
			}
			return {
				storeId: row.store_id,
				exists: true,
				enabled: row.enabled,
				orderTypes: row.order_types,
				acceptTimeoutMinutes: row.accept_timeout_minutes,
				prepMinutes: row.prep_minutes,
				lastOrderMinutes: row.last_order_minutes,
				maxOrderAmount: row.max_order_amount,
				maxWaitingOrders: row.max_waiting_orders,
				staffPresenceRequired: row.staff_presence_required,
				pausedUntil: row.paused_until,
				pausedReason: row.paused_reason,
			};
		},

		async saveStoreSettings(tenantId, storeId, change, exists) {
			const columns = settingsColumns(change);
			onlyRow(
				await writtenRows(
					storeIdRow,
					exists
						? client
								.from("ordering_store_settings")
								.update(columns)
								.eq("store_id", storeId)
								.select("store_id")
						: client
								.from("ordering_store_settings")
								.insert({ store_id: storeId, tenant_id: tenantId, ...columns })
								.select("store_id"),
				),
			);
		},

		async setPause(storeId, minutes, reason) {
			const answer = await answered(
				pauseAnswer,
				client.rpc("staff_set_ordering_pause", {
					p_store: storeId,
					p_minutes: minutes,
					p_reason: reason,
				}),
			);
			return { pausedUntil: answer.paused_until };
		},

		async closures(storeId) {
			const rows = await fetchOnce(
				closureRow,
				client
					.from("ordering_closures")
					.select(CLOSURE_SELECT)
					.eq("store_id", storeId)
					.order("starts_on", { ascending: false })
					.order("id"),
			);
			return rows.map((row) => ({
				id: row.id,
				storeId: row.store_id,
				startsOn: row.starts_on,
				endsOn: row.ends_on,
				reason: row.reason,
			}));
		},

		async addClosure(tenantId, storeId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("ordering_closures")
						.insert({
							tenant_id: tenantId,
							store_id: storeId,
							starts_on: change.startsOn,
							ends_on: change.endsOn,
							reason: change.reason,
						})
						.select("id"),
				),
			);
		},

		async deleteClosure(closureId) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("ordering_closures")
						.delete()
						.eq("id", closureId)
						.select("id"),
				),
			);
		},

		async storeItems(storeId) {
			const rows = await fetchAllPages(storeItemRow, (from, to) =>
				client
					.from("online_menu_store_items")
					.select(STORE_ITEM_SELECT)
					.eq("store_id", storeId)
					.order("id")
					.range(from, to),
			);
			return rows.map((row) => ({
				id: row.id,
				storeId: row.store_id,
				posAccountId: row.pos_account_id,
				itemExternalId: row.item_external_id,
				offered: row.offered,
				soldOutUntil: row.sold_out_until,
				priceCheckSince: row.price_check_since,
			}));
		},

		async setOffered(tenantId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					change.existingId === null
						? client
								.from("online_menu_store_items")
								.insert({
									tenant_id: tenantId,
									store_id: change.storeId,
									pos_account_id: change.posAccountId,
									item_external_id: change.itemExternalId,
									offered: change.offered,
								})
								.select("id")
						: client
								.from("online_menu_store_items")
								.update({ offered: change.offered })
								.eq("id", change.existingId)
								.select("id"),
				),
			);
		},

		async requestCatalogueRefresh(posAccountId) {
			return refreshResultOf(
				await answered(
					refreshAnswer,
					client.rpc("request_catalogue_refresh", {
						p_pos_account: posAccountId,
					}),
				),
			);
		},

		async tables(storeId) {
			const rows = await fetchOnce(
				tableRow,
				client
					.from("store_tables")
					.select(TABLE_SELECT)
					.eq("store_id", storeId)
					.order("sort_order")
					.order("label"),
			);
			return rows.map((row) => ({
				id: row.id,
				storeId: row.store_id,
				label: row.label,
				area: row.area,
				sortOrder: row.sort_order,
				active: row.active,
				qrVersion: row.qr_version,
				qrIssuedAt: row.qr_issued_at,
			}));
		},

		async addTable(tenantId, storeId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("store_tables")
						.insert({
							tenant_id: tenantId,
							store_id: storeId,
							...tableColumns(change),
						})
						.select("id"),
				),
			);
		},

		async updateTable(tableId, change) {
			onlyRow(
				await writtenRows(
					idRow,
					client
						.from("store_tables")
						.update(tableColumns(change))
						.eq("id", tableId)
						.select("id"),
				),
			);
		},

		async tableQrLinks(storeId) {
			const answer = await answered(
				qrLinksAnswer,
				client.rpc("table_qr_links", { p_store: storeId }),
			);
			return {
				storeCode: answer.store_code,
				miniAppId: answer.mini_app_id,
				missing: answer.missing,
				tables: answer.tables.map((row) => ({
					id: row.id,
					label: row.label,
					area: row.area,
					sortOrder: row.sort_order,
					qrVersion: row.qr_version,
					token: row.token,
					link: row.link,
				})),
			};
		},

		async rotateTableQr(tableId) {
			const answer = await answered(
				rotatedAnswer,
				client.rpc("rotate_table_qr", { p_table: tableId }),
			);
			return {
				id: answer.id,
				qrVersion: answer.qr_version,
				token: answer.token,
				link: answer.link,
			};
		},
	};
}
