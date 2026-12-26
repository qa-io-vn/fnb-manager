import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { type SeededTenant, tableToken } from "../../test/support/seed";

// What the journey adds to the counter's synthetic tenant so that a guest can order at a table from the web: the
// ordering site's origin (table only), a published privacy notice, and a snail dish whose cooking way the guest must
// choose (an option group of exactly one choice, no price of its own), beside a drink with nothing to choose. Every
// name is synthetic.

export const JOURNEY_PREFIX = "ct-journey";
export const SNAIL = "Ốc hương";
export const SNAIL_PRICE = 120_000;
export const WAYS = ["Xào bơ tỏi", "Hấp sả", "Rang muối"] as const;
export const WAY_GROUP = "Cách nấu";
export const ICED_TEA = "Trà đá";
export const ICED_TEA_PRICE = 5_000;

export interface JourneyTable {
	readonly id: string;
	readonly label: string;
	readonly token: string;
}

export interface JourneyShop {
	/** the address of the guests' ordering site */
	readonly site: string;
	readonly storeCode: string;
	readonly tables: {
		readonly t1: JourneyTable;
		readonly t2: JourneyTable;
		readonly t3: JourneyTable;
	};
}

/** Tenants a stopped run left behind, with their logins and the site's origin row. */
export async function dropStaleJourneys(
	sql: Sql,
	origin: string,
): Promise<void> {
	const stale = await sql<{ id: string }[]>`
		select id from public.tenants where slug like ${`${JOURNEY_PREFIX}-%`}`;
	for (const { id } of stale) {
		await sql`delete from auth.users where raw_app_meta_data ->> 'tenant_id' = ${id}`;
		await sql`delete from public.tenants where id = ${id}`;
	}
	await sql`delete from auth.users where email like ${`${JOURNEY_PREFIX}-%@example.com`}`;
	await sql`delete from app.web_order_origins where origin = ${origin}`;
}

export async function seedJourney(
	sql: Sql,
	seeded: SeededTenant,
	origin: string,
): Promise<JourneyShop> {
	const { tenantId, brandId } = seeded;
	const category = randomUUID();
	const snail = randomUUID();
	const tea = randomUUID();
	const group = randomUUID();
	await sql.begin(async (tx) => {
		await tx`insert into app.web_order_origins (tenant_id, brand_id, origin, modes)
			values (${tenantId}, ${brandId}, ${origin}, ${["table"]})`;
		await tx`insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
			values (${tenantId}, 'privacy_notice', 'vi', 'pn-journey', 'Chính sách bảo mật', 'Văn bản giữ chỗ cho kiểm thử.', 'published', now() - interval '1 day')`;
		await tx`insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
			values (${category}, ${tenantId}, ${brandId}, 'Ốc', 0)`;
		await tx`insert into public.menu_items (id, tenant_id, brand_id, category_id, name, sort_order, counts_for_stamps)
			values (${snail}, ${tenantId}, ${brandId}, ${category}, ${SNAIL}, 1, false),
				(${tea}, ${tenantId}, ${brandId}, ${category}, ${ICED_TEA}, 2, false)`;
		await tx`insert into public.menu_item_sizes (tenant_id, brand_id, item_id, label, price, sort_order, is_default)
			values (${tenantId}, ${brandId}, ${snail}, null, ${SNAIL_PRICE}, 1, true),
				(${tenantId}, ${brandId}, ${tea}, null, ${ICED_TEA_PRICE}, 1, true)`;
		await tx`insert into public.menu_option_groups (id, tenant_id, brand_id, name, min_select, max_select)
			values (${group}, ${tenantId}, ${brandId}, ${WAY_GROUP}, 1, 1)`;
		for (const [index, way] of WAYS.entries())
			await tx`insert into public.menu_options (tenant_id, brand_id, group_id, name, price_delta, sort_order)
				values (${tenantId}, ${brandId}, ${group}, ${way}, 0, ${index + 1})`;
		await tx`insert into public.menu_item_option_groups (tenant_id, brand_id, item_id, group_id)
			values (${tenantId}, ${brandId}, ${snail}, ${group})`;
	});
	const table = async (id: string, label: string): Promise<JourneyTable> => ({
		id,
		label,
		token: await tableToken(sql, seeded, id),
	});
	return {
		site: origin,
		storeCode: seeded.storeCodeA,
		tables: {
			t1: await table(seeded.tables.t1, "Bàn 1"),
			t2: await table(seeded.tables.t2, "Bàn 2"),
			t3: await table(seeded.tables.t3, "Bàn 3"),
		},
	};
}

export interface GuestLimits {
	readonly device_table: number;
	readonly network_new_table: number;
	readonly store_table: number;
	readonly tightened_network: number;
	readonly web_guest_daily_cap: number;
}

/** The project's limits on new web guests, raised for a suite that opens every guest from one address. */
export async function raiseGuestLimits(sql: Sql): Promise<GuestLimits> {
	const [before] = await sql<GuestLimits[]>`
		select device_table, network_new_table, store_table, tightened_network, web_guest_daily_cap from app.web_order_limits`;
	if (before === undefined) throw new Error("app.web_order_limits has no row");
	await sql`update app.web_order_limits set device_table = 100, network_new_table = 10000, store_table = 100000,
		tightened_network = 1000, web_guest_daily_cap = 100000, updated_at = now()`;
	return before;
}

export async function restoreGuestLimits(
	sql: Sql,
	limits: GuestLimits,
): Promise<void> {
	await sql`update app.web_order_limits set device_table = ${limits.device_table}, network_new_table = ${limits.network_new_table},
		store_table = ${limits.store_table}, tightened_network = ${limits.tightened_network},
		web_guest_daily_cap = ${limits.web_guest_daily_cap}, updated_at = now()`;
}
