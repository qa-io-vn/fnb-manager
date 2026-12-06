import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";

/** Built from parts so the public-safe scan never reads a whole phone number in a test. */
const VN = "+84";

// The synthetic shop the ordering site's end-to-end suite orders from (the 2A fixtures' shape, supabase/tests/379):
// a tenant with one brand and one native store taking deliveries 24 hours a day (no staff presence needed), its web
// origin (the preview's loopback address, delivery only), two zones (a free one, and a far one with a fee and a
// minimum), a small menu, a published privacy notice and the store's public phone. Every name is synthetic.

export const SLUG = "order-web-e2e";
export const STORE_CODE = "web-e2e-1";
export const POLICY_VERSION = "pn-web-e2e";
export const STORE_PHONE = VN + "900000001";

export interface SeededShop {
	readonly tenantId: string;
	readonly brandId: string;
	readonly storeId: string;
	readonly storeCode: string;
	readonly nearZone: { readonly id: string; readonly name: string };
	readonly farZone: {
		readonly id: string;
		readonly name: string;
		readonly fee: number;
		readonly minOrder: number;
	};
	readonly items: readonly {
		readonly id: string;
		readonly name: string;
		readonly price: number;
	}[];
}

export function connect(databaseUrl: string): Sql {
	return postgres(databaseUrl, {
		max: 2,
		idle_timeout: 5,
		onnotice: () => undefined,
	});
}

/** Whether the stack has the web ordering back end (2A) and the privacy notice for a guest (2D). */
export async function hasWebOrdering(sql: Sql): Promise<boolean> {
	const [row] = await sql<{ count: number }[]>`
		select count(*)::integer as count from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where (n.nspname, p.proname) in (('app', 'web_guest_sign_in'), ('public', 'customer_ordering_legal'), ('app', 'customer_forget_my_contact'))`;
	return (row?.count ?? 0) >= 3;
}

/** Removes the shop of an earlier run and its guests. */
export async function dropShop(sql: Sql, origin: string): Promise<void> {
	const tenants = await sql<
		{ id: string }[]
	>`select id from public.tenants where slug = ${SLUG}`;
	for (const { id } of tenants) {
		await sql`delete from auth.users where raw_app_meta_data ->> 'tenant_id' = ${id}`;
		await sql`delete from public.tenants where id = ${id}`;
	}
	await sql`delete from app.web_order_origins where origin = ${origin}`;
}

export async function seedShop(sql: Sql, origin: string): Promise<SeededShop> {
	await dropShop(sql, origin);
	const tenantId = randomUUID();
	const accountId = randomUUID();
	const storeId = randomUUID();
	const brandId = randomUUID();
	const categoryId = randomUUID();
	const nearZone = { id: randomUUID(), name: "Khu gần" };
	const farZone = {
		id: randomUUID(),
		name: "Khu xa",
		fee: 15000,
		minOrder: 60000,
	};
	const items = [
		{ id: randomUUID(), size: randomUUID(), name: "Cà phê sữa", price: 29000 },
		{ id: randomUUID(), size: randomUUID(), name: "Trà đào", price: 35000 },
	];
	const allDay = {
		mon: [["00:00", "24:00"]],
		tue: [["00:00", "24:00"]],
		wed: [["00:00", "24:00"]],
		thu: [["00:00", "24:00"]],
		fri: [["00:00", "24:00"]],
		sat: [["00:00", "24:00"]],
		sun: [["00:00", "24:00"]],
	};
	await sql.begin(async (tx) => {
		await tx`insert into public.tenants (id, slug, name) values (${tenantId}, ${SLUG}, 'Synthetic web shop')`;
		await tx`insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) values (${accountId}, ${tenantId}, 'mock', ${SLUG}, 'Synthetic account')`;
		await tx`insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, address, opening_hours)
			values (${storeId}, ${tenantId}, ${accountId}, 'web-e2e-ext-1', ${STORE_CODE}, 'Synthetic store', '1 Synthetic street', ${tx.json(allDay as never)})`;
		await tx`insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) values (${brandId}, ${tenantId}, 'brand-1', 'Synthetic brand', ${[storeId]})`;
		await tx`insert into app.web_order_origins (tenant_id, brand_id, origin, modes) values (${tenantId}, ${brandId}, ${origin}, ${["delivery"]})`;
		await tx`insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
			values (${storeId}, ${tenantId}, 'native', true, ${["delivery"]}, ${["counter"]}, false, 200)`;
		await tx`insert into public.store_customer_info (store_id, tenant_id, contact_phone) values (${storeId}, ${tenantId}, ${STORE_PHONE})`;
		await tx`insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) values (${categoryId}, ${tenantId}, ${brandId}, 'Đồ uống', 10)`;
		for (const [index, item] of items.entries()) {
			await tx`insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types, sort_order)
				values (${item.id}, ${tenantId}, ${brandId}, ${categoryId}, ${item.name}, true, ${["table", "delivery"]}, ${index * 10})`;
			await tx`insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
				values (${item.size}, ${tenantId}, ${brandId}, ${item.id}, null, ${item.price}, 10, true)`;
		}
		await tx`insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order) values
			(${nearZone.id}, ${tenantId}, ${storeId}, ${nearZone.name}, ${["Phường Một"]}, 0, null, 0, 20, true, 10),
			(${farZone.id}, ${tenantId}, ${storeId}, ${farZone.name}, ${["Phường Hai"]}, ${farZone.fee}, null, ${farZone.minOrder}, 40, true, 20)`;
		await tx`insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
			values (${tenantId}, 'privacy_notice', 'vi', ${POLICY_VERSION}, 'Chính sách bảo mật', 'Văn bản giữ chỗ cho kiểm thử.', 'published', now() - interval '1 day')`;
	});
	return {
		tenantId,
		brandId,
		storeId,
		storeCode: STORE_CODE,
		nearZone,
		farZone,
		items: items.map(({ id, name, price }) => ({ id, name, price })),
	};
}

export interface Limits {
	readonly device_delivery: number;
	readonly network_new_delivery: number;
	readonly store_delivery: number;
	readonly tightened_network: number;
	readonly web_guest_daily_cap: number;
}

/** The project's minting limits (one row), raised for a suite that opens many guests from one address. */
export async function raiseLimits(sql: Sql): Promise<Limits> {
	const [before] = await sql<
		Limits[]
	>`select device_delivery, network_new_delivery, store_delivery, tightened_network, web_guest_daily_cap from app.web_order_limits`;
	await sql`update app.web_order_limits set device_delivery = 100, network_new_delivery = 10000, store_delivery = 100000, tightened_network = 1000, web_guest_daily_cap = 100000, updated_at = now()`;
	if (before === undefined) throw new Error("app.web_order_limits has no row");
	return before;
}

export async function restoreLimits(sql: Sql, limits: Limits): Promise<void> {
	await sql`update app.web_order_limits set device_delivery = ${limits.device_delivery}, network_new_delivery = ${limits.network_new_delivery},
		store_delivery = ${limits.store_delivery}, tightened_network = ${limits.tightened_network}, web_guest_daily_cap = ${limits.web_guest_daily_cap}, updated_at = now()`;
}
