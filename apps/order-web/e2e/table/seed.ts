import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";

// The synthetic table shop (2D′; the shape of supabase/tests/381): a tenant with brand-3 and one native store taking
// table orders all day without staff presence, its web origin (the preview's loopback address, table only), three
// tables with their QR tokens (app.table_qr_token, as the printed cards carry them), a small menu of two categories
// and a published privacy notice. Every name is synthetic.

export const TABLE_SLUG = "order-web-table-e2e";
export const TABLE_STORE_CODE = "web-tbl-1";
export const TABLE_CAP = 15;

export interface SeededTable {
	readonly id: string;
	readonly label: string;
	readonly token: string;
}

export interface SeededTableShop {
	readonly tenantId: string;
	readonly brandId: string;
	readonly storeId: string;
	readonly storeCode: string;
	readonly tables: readonly SeededTable[];
	readonly items: readonly {
		readonly id: string;
		readonly name: string;
		readonly price: number;
	}[];
}

export async function dropTableShop(sql: Sql, origin: string): Promise<void> {
	const tenants = await sql<
		{ id: string }[]
	>`select id from public.tenants where slug = ${TABLE_SLUG}`;
	for (const { id } of tenants) {
		await sql`delete from auth.users where raw_app_meta_data ->> 'tenant_id' = ${id}`;
		await sql`delete from public.tenants where id = ${id}`;
	}
	await sql`delete from app.web_order_origins where origin = ${origin}`;
}

export async function seedTableShop(
	sql: Sql,
	origin: string,
): Promise<SeededTableShop> {
	await dropTableShop(sql, origin);
	const tenantId = randomUUID();
	const accountId = randomUUID();
	const storeId = randomUUID();
	const brandId = randomUUID();
	const snails = randomUUID();
	const drinks = randomUUID();
	const tables = [
		{ id: randomUUID(), label: "Bàn 5" },
		{ id: randomUUID(), label: "Bàn 6" },
		{ id: randomUUID(), label: "Bàn 7" },
	];
	const items = [
		{
			id: randomUUID(),
			size: randomUUID(),
			category: snails,
			name: "Ốc hương xào bơ",
			price: 95000,
		},
		{
			id: randomUUID(),
			size: randomUUID(),
			category: snails,
			name: "Sò điệp nướng",
			price: 80000,
		},
		{
			id: randomUUID(),
			size: randomUUID(),
			category: drinks,
			name: "Trà tắc",
			price: 15000,
		},
	];
	const allDay = Object.fromEntries(
		["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [
			day,
			[["00:00", "24:00"]],
		]),
	);
	await sql.begin(async (tx) => {
		await tx`insert into public.tenants (id, slug, name) values (${tenantId}, ${TABLE_SLUG}, 'Synthetic table shop')`;
		await tx`insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) values (${accountId}, ${tenantId}, 'mock', ${TABLE_SLUG}, 'Synthetic account')`;
		await tx`insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, address, opening_hours)
			values (${storeId}, ${tenantId}, ${accountId}, 'web-tbl-ext-1', ${TABLE_STORE_CODE}, 'Synthetic snail store', '2 Synthetic street', ${tx.json(allDay as never)})`;
		await tx`insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) values (${brandId}, ${tenantId}, 'brand-3', 'Synthetic brand three', ${[storeId]})`;
		await tx`insert into app.web_order_origins (tenant_id, brand_id, origin, modes) values (${tenantId}, ${brandId}, ${origin}, ${["table"]})`;
		await tx`insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders, table_open_orders_max)
			values (${storeId}, ${tenantId}, 'native', true, ${["table"]}, ${["counter"]}, false, 200, ${TABLE_CAP})`;
		for (const [index, table] of tables.entries())
			await tx`insert into public.store_tables (id, tenant_id, store_id, label, area, sort_order) values (${table.id}, ${tenantId}, ${storeId}, ${table.label}, null, ${index * 10})`;
		await tx`insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) values (${snails}, ${tenantId}, ${brandId}, 'Ốc', 10), (${drinks}, ${tenantId}, ${brandId}, 'Nước', 20)`;
		for (const [index, item] of items.entries()) {
			await tx`insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types, sort_order)
				values (${item.id}, ${tenantId}, ${brandId}, ${item.category}, ${item.name}, false, ${["table"]}, ${index * 10})`;
			await tx`insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
				values (${item.size}, ${tenantId}, ${brandId}, ${item.id}, null, ${item.price}, 10, true)`;
		}
		await tx`insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
			values (${tenantId}, 'privacy_notice', 'vi', 'pn-web-tbl', 'Chính sách bảo mật', 'Văn bản giữ chỗ cho kiểm thử.', 'published', now() - interval '1 day')`;
	});
	const tokens = await sql<{ id: string; token: string }[]>`
		select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.tenant_id = ${tenantId}`;
	return {
		tenantId,
		brandId,
		storeId,
		storeCode: TABLE_STORE_CODE,
		tables: tables.map((table) => ({
			...table,
			token: tokens.find((row) => row.id === table.id)?.token ?? "",
		})),
		items: items.map(({ id, name, price }) => ({ id, name, price })),
	};
}

export interface TableLimits {
	readonly device_table: number;
	readonly network_new_table: number;
	readonly store_table: number;
	readonly tightened_network: number;
	readonly web_guest_daily_cap: number;
}

/** The project's minting limits for tables, raised for a suite that opens many guests from one address. */
export async function raiseTableLimits(sql: Sql): Promise<TableLimits> {
	const [before] = await sql<TableLimits[]>`
		select device_table, network_new_table, store_table, tightened_network, web_guest_daily_cap from app.web_order_limits`;
	await sql`update app.web_order_limits set device_table = 100, network_new_table = 10000, store_table = 100000, tightened_network = 1000, web_guest_daily_cap = 100000, updated_at = now()`;
	if (before === undefined) throw new Error("app.web_order_limits has no row");
	return before;
}

export async function restoreTableLimits(
	sql: Sql,
	limits: TableLimits,
): Promise<void> {
	await sql`update app.web_order_limits set device_table = ${limits.device_table}, network_new_table = ${limits.network_new_table},
		store_table = ${limits.store_table}, tightened_network = ${limits.tightened_network}, web_guest_daily_cap = ${limits.web_guest_daily_cap}, updated_at = now()`;
}
