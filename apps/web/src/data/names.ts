import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { type Language, translate } from "../i18n";
import { namesLanguageNow } from "./names-language";
import { fetchAllPages, fetchOnce, quotedFilterValue } from "./paginate";
import { shownStoreName } from "./shown-names";

// The names the web app shows (ADR-081, extended to the owner's reports by the owner's decision of 2026-12-01):
// - a store: the owner's display name (stores.display_name) when set, else the name on iPOS (stores.name), the rule of
//   app.store_name;
// - an item of a report row or a bill line that carries its id: the item's current name in the catalogue, so a name
//   printed on old bills follows the renamed menu. The native menu comes first (the owner's catalogue: a native sale's
//   own item, size or topping, or the menu size or topping imported from that iPOS item), then the iPOS catalogue of
//   the stores' POS account (items);
// - a cashier: never the iPOS login (shifts.cashier_name holds login e-mails) and no POS-user-to-person mapping exists,
//   so a neutral "Thu ngân 1, 2…", numbered per store by the cashier's first shift, which keeps a number stable.
// Everything here reads through the caller's own RLS and writes nothing.

/** "Thu ngân 3": a cashier's neutral label. */
export function cashierLabel(
	number: number,
	language: Language = namesLanguageNow(),
): string {
	return translate(language, "names.cashier", { number });
}

export interface CatalogueName {
	readonly name: string;
	readonly baseName: string | null;
}

export interface NameBook {
	/** the store's shown name, null for a store the caller does not see */
	storeName(storeId: string): string | null;
	/** the current catalogue name of an item key sold at the book's stores, null when no catalogue knows it */
	item(key: string, posAccountId?: string | null): CatalogueName | null;
	/** the cashier's number at the store (1, 2…), null for a shift or bill without a cashier */
	cashier(storeId: string, login: string | null | undefined): number | null;
}

export interface NameNeeds {
	readonly stores?: boolean;
	readonly items?: boolean;
	readonly cashiers?: boolean;
}

export interface ReportNames {
	book(storeIds: readonly string[], needs: NameNeeds): Promise<NameBook>;
	/** forgets what was read, after a store, the brand or an item was renamed */
	forget(): void;
}

const storeRow = z.object({
	id: z.string(),
	tenant_id: z.string(),
	pos_account_id: z.string(),
	name: z.string(),
	display_name: z.string().nullable(),
});

const itemRow = z.object({
	external_id: z.string(),
	name: z.string(),
	base_name: z.string().nullable(),
});

const menuItemRow = z.object({
	id: z.string(),
	brand_id: z.string(),
	name: z.string(),
});

const menuSizeRow = z.object({
	id: z.string(),
	brand_id: z.string(),
	item_id: z.string(),
	label: z.string().nullable(),
	source_item_external_id: z.string().nullable(),
});

const menuOptionRow = z.object({
	id: z.string(),
	brand_id: z.string(),
	name: z.string(),
	source_item_external_id: z.string().nullable(),
});

const menuImportRow = z.object({ brand_id: z.string(), store_id: z.string() });

const importStoreRow = z.object({
	id: z.string(),
	pos_account_id: z.string(),
});

const firstCashierRow = z.object({ cashier_name: z.string() });

type StoreFacts = z.output<typeof storeRow>;

interface NativeMenu {
	/** a native sale's own item, size or topping by its id */
	readonly byId: ReadonlyMap<string, CatalogueName>;
	/** the menu's size or topping imported from an iPOS item, by account and the iPOS item's id */
	readonly bySource: ReadonlyMap<string, ReadonlyMap<string, CatalogueName>>;
}

const CACHE_MILLIS = 5 * 60_000;
/** at most this many cashiers numbered from the database per store; later ones are numbered as they appear */
const MAX_CASHIERS_PER_STORE = 60;

interface Cached<T> {
	readonly at: number;
	readonly value: Promise<T>;
}

function cachedRead<T>(
	cache: Map<string, Cached<T>>,
	key: string,
	read: () => Promise<T>,
	now: () => number,
): Promise<T> {
	const kept = cache.get(key);
	if (kept !== undefined && now() - kept.at < CACHE_MILLIS) return kept.value;
	const value = read();
	cache.set(key, { at: now(), value });
	value.catch(() => {
		if (cache.get(key)?.value === value) cache.delete(key);
	});
	return value;
}

function sizedName(item: string, label: string | null): string {
	return label === null || label.trim() === "" ? item : `${item} ${label}`;
}

function loginKey(login: string): string {
	return login.normalize("NFC").trim().toLowerCase();
}

/** The cashiers of a store in the order of their first shift (the database's order), then any seen since. */
class CashierOrder {
	private readonly numbers = new Map<string, number>();

	constructor(logins: readonly string[]) {
		for (const login of logins) this.numberOf(login);
	}

	numberOf(login: string): number | null {
		const key = loginKey(login);
		if (key === "") return null;
		const known = this.numbers.get(key);
		if (known !== undefined) return known;
		const next = this.numbers.size + 1;
		this.numbers.set(key, next);
		return next;
	}
}

export function createReportNames(
	client: SupabaseClient,
	now: () => number = Date.now,
): ReportNames {
	const storeCache = new Map<string, Cached<StoreFacts | null>>();
	const itemCache = new Map<
		string,
		Cached<ReadonlyMap<string, CatalogueName>>
	>();
	const menuCache = new Map<string, Cached<NativeMenu>>();
	const cashierCache = new Map<string, Cached<CashierOrder>>();

	const readStores = async (
		storeIds: readonly string[],
	): Promise<(StoreFacts | null)[]> => {
		const missing = storeIds.filter((id) => {
			const kept = storeCache.get(id);
			return kept === undefined || now() - kept.at >= CACHE_MILLIS;
		});
		if (missing.length > 0) {
			const read = fetchOnce(
				storeRow,
				client
					.from("stores")
					.select("id,tenant_id,pos_account_id,name,display_name")
					.in("id", missing),
			);
			for (const id of missing) {
				const value = read.then(
					(rows) => rows.find((row) => row.id === id) ?? null,
				);
				storeCache.set(id, { at: now(), value });
				value.catch(() => {
					if (storeCache.get(id)?.value === value) storeCache.delete(id);
				});
			}
		}
		return Promise.all(
			storeIds.map((id) => storeCache.get(id)?.value ?? Promise.resolve(null)),
		);
	};

	const readItems = (account: string) =>
		cachedRead(
			itemCache,
			account,
			async () => {
				const rows = await fetchAllPages(itemRow, (from, to) =>
					client
						.from("items")
						.select("external_id,name,base_name")
						.eq("pos_account_id", account)
						.order("external_id")
						.range(from, to),
				);
				return new Map(
					rows.map((row) => [
						row.external_id,
						{ name: row.name, baseName: row.base_name },
					]),
				);
			},
			now,
		);

	const readMenu = (tenantId: string) =>
		cachedRead(
			menuCache,
			tenantId,
			async (): Promise<NativeMenu> => {
				const [items, sizes, options, imports] = await Promise.all([
					fetchAllPages(menuItemRow, (from, to) =>
						client
							.from("menu_items")
							.select("id,brand_id,name")
							.eq("tenant_id", tenantId)
							.order("id")
							.range(from, to),
					),
					fetchAllPages(menuSizeRow, (from, to) =>
						client
							.from("menu_item_sizes")
							.select("id,brand_id,item_id,label,source_item_external_id")
							.eq("tenant_id", tenantId)
							.order("id")
							.range(from, to),
					),
					fetchAllPages(menuOptionRow, (from, to) =>
						client
							.from("menu_options")
							.select("id,brand_id,name,source_item_external_id")
							.eq("tenant_id", tenantId)
							.order("id")
							.range(from, to),
					),
					fetchAllPages(menuImportRow, (from, to) =>
						client
							.from("menu_imports")
							.select("brand_id,store_id")
							.eq("tenant_id", tenantId)
							.order("brand_id")
							.range(from, to),
					),
				]);
				const importStores =
					imports.length === 0
						? []
						: await fetchOnce(
								importStoreRow,
								client
									.from("stores")
									.select("id,pos_account_id")
									.in(
										"id",
										imports.map((row) => row.store_id),
									),
							);
				const accountOfStore = new Map(
					importStores.map((row) => [row.id, row.pos_account_id]),
				);
				const accountOfBrand = new Map<string, string>();
				for (const row of imports) {
					const account = accountOfStore.get(row.store_id);
					if (account !== undefined) accountOfBrand.set(row.brand_id, account);
				}
				const itemName = new Map(items.map((row) => [row.id, row.name]));
				const byId = new Map<string, CatalogueName>();
				const bySource = new Map<string, Map<string, CatalogueName>>();
				const fromSource = (
					brandId: string,
					source: string | null,
					name: CatalogueName,
				) => {
					const account = accountOfBrand.get(brandId);
					if (source === null || account === undefined) return;
					const names = bySource.get(account) ?? new Map();
					if (!names.has(source)) names.set(source, name);
					bySource.set(account, names);
				};
				for (const row of items) {
					byId.set(row.id, { name: row.name, baseName: row.name });
				}
				for (const row of sizes) {
					const base = itemName.get(row.item_id);
					if (base === undefined) continue;
					const name = { name: sizedName(base, row.label), baseName: base };
					byId.set(row.id, name);
					fromSource(row.brand_id, row.source_item_external_id, name);
				}
				for (const row of options) {
					const name = { name: row.name, baseName: row.name };
					byId.set(row.id, name);
					fromSource(row.brand_id, row.source_item_external_id, name);
				}
				return { byId, bySource };
			},
			now,
		);

	const readCashiers = (storeId: string) =>
		cachedRead(
			cashierCache,
			storeId,
			async () => {
				const logins: string[] = [];
				for (let found = 0; found < MAX_CASHIERS_PER_STORE; found += 1) {
					// the first shift of a login not numbered yet (nor empty); a store has few cashiers, so few calls
					const seen = `(${["", ...logins].map(quotedFilterValue).join(",")})`;
					const [first] = await fetchOnce(
						firstCashierRow,
						client
							.from("shifts")
							.select("cashier_name")
							.eq("store_id", storeId)
							.not("cashier_name", "is", null)
							.not("cashier_name", "in", seen)
							.order("opened_at")
							.order("id")
							.limit(1),
					);
					if (first === undefined) break;
					logins.push(first.cashier_name);
				}
				return new CashierOrder(logins);
			},
			now,
		);

	return {
		async book(storeIds, needs) {
			const stores = (await readStores(storeIds)).filter(
				(store): store is StoreFacts => store !== null,
			);
			const accounts = [
				...new Set(stores.map((store) => store.pos_account_id)),
			];
			const tenants = [...new Set(stores.map((store) => store.tenant_id))];
			const [itemMaps, menus, cashiers] = await Promise.all([
				needs.items === true
					? Promise.all(
							accounts.map(
								async (account) => [account, await readItems(account)] as const,
							),
						)
					: Promise.resolve([]),
				needs.items === true
					? Promise.all(tenants.map(readMenu))
					: Promise.resolve([]),
				needs.cashiers === true
					? Promise.all(
							stores.map(
								async (store) =>
									[store.id, await readCashiers(store.id)] as const,
							),
						)
					: Promise.resolve([]),
			]);
			const shown = new Map(
				stores.map((store) => [store.id, shownStoreName(store)]),
			);
			const iposOf = new Map(itemMaps);
			const cashierOf = new Map(cashiers);
			return {
				storeName: (storeId) => shown.get(storeId) ?? null,
				item(key, posAccountId) {
					const order =
						posAccountId === undefined || posAccountId === null
							? accounts
							: [posAccountId, ...accounts];
					for (const account of order) {
						for (const menu of menus) {
							const found = menu.bySource.get(account)?.get(key);
							if (found !== undefined) return found;
						}
					}
					for (const account of order) {
						const found = iposOf.get(account)?.get(key);
						if (found !== undefined) return found;
					}
					for (const menu of menus) {
						const found = menu.byId.get(key);
						if (found !== undefined) return found;
					}
					return null;
				},
				cashier(storeId, login) {
					if (login === null || login === undefined) return null;
					return cashierOf.get(storeId)?.numberOf(login) ?? null;
				},
			};
		},
		forget() {
			storeCache.clear();
			itemCache.clear();
			menuCache.clear();
			cashierCache.clear();
		},
	};
}

const namesOfClient = new WeakMap<SupabaseClient, ReportNames>();

/** One set of names per Supabase client, shared by the report rows, Hôm nay and the data exports. */
export function reportNamesFor(client: SupabaseClient): ReportNames {
	const kept = namesOfClient.get(client);
	if (kept !== undefined) return kept;
	const created = createReportNames(client);
	namesOfClient.set(client, created);
	return created;
}

const noBook: NameBook = {
	storeName: () => null,
	item: () => null,
	cashier: () => null,
};

/** The book, or one that knows nothing when it cannot be read (the rows then keep their names, cashiers hidden). */
export async function bookOrNothing(
	names: ReportNames,
	storeIds: readonly string[],
	needs: NameNeeds,
): Promise<NameBook> {
	try {
		return await names.book(storeIds, needs);
	} catch {
		return noBook;
	}
}

/** A cashier as the app shows them: "Thu ngân 2", never the login; null for none or when no number is known. */
export function shownCashier(
	book: NameBook,
	storeId: string,
	login: string | null | undefined,
	language: Language = namesLanguageNow(),
): string | null {
	const number = book.cashier(storeId, login);
	return number === null ? null : cashierLabel(number, language);
}
