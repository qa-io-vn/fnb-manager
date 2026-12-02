import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { type Language, translate } from "../i18n";
import { namesLanguageNow } from "./names-language";
import { afterCompositeKey, fetchAllByKey, fetchAllPages } from "./paginate";
import { shownStoreName } from "./shown-names";

// The names the web app shows (ADR-081, extended to the owner's reports by the owner's decision of 2026-12-01):
// - a store: the owner's display name (stores.display_name) when set, else the name on iPOS (stores.name), the rule of
//   app.store_name;
// - an item of a report row or a bill line that carries its id: the item's current name in the catalogue of the row's
//   own POS account, so a name printed on old bills follows the renamed menu. The native menu comes first (the owner's
//   catalogue: a native sale's own item, size or topping, or the menu size or topping imported from that iPOS item of
//   the account), then the iPOS catalogue of that account (items). A row whose account is known never takes another
//   account's name (two accounts may use one item code for different items);
// - a cashier: never the iPOS login (shifts.cashier_name holds login e-mails) and no POS-user-to-person mapping exists,
//   so a neutral "Thu ngân 1, 2…". The number is the server's (report_cashier_numbers): given once per tenant and
//   login in the order of the login's first shift over every store of the tenant, then kept, so one login keeps one
//   number at every store, for every member whatever stores they read, from one visit to the next, and two logins
//   never share one. The answer holds only the logins of the member's stores, so the web never numbers a login the
//   server did not answer (the tenant may have given the next number to a login at another store): a login first seen
//   since the read (a new cashier's first shift synced since) is asked of the server again, which numbers it, and has
//   no number until that answer. Until that function exists the web numbers the logins itself over the shifts the
//   member reads (a member limited to some stores may then number them otherwise than the owner). The logins are read
//   in a response body only, never sent as a filter, so no request URL holds one.
// A read that fails fails the book (NamesUnavailableError): the callers fail too and are retried, and never fall back
// to the names printed on old bills, the iPOS names or the logins.
// Everything here reads through the caller's own RLS and writes nothing (the server function keeps its numbers itself).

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

/** Where an item was sold: its POS account, or its store (whose account the book knows). */
export interface ItemWhere {
	readonly posAccountId?: string | null | undefined;
	readonly storeId?: string | null | undefined;
}

export interface NameBook {
	/** the store's shown name, null for a store the caller does not see */
	storeName(storeId: string): string | null;
	/**
	 * The current catalogue name of an item key, null when no catalogue knows it. With an account (or a store, by its
	 * account) only that account's native menu and iPOS items are searched, then the native menu's own ids; without one,
	 * each account of the book's stores in turn.
	 */
	item(key: string, where?: ItemWhere): CatalogueName | null;
	/**
	 * the cashier's number in the store's tenant (1, 2…), null for a shift or bill without a cashier, and null for a
	 * login the server had not numbered when the book was read: the server is then asked again, and a book read after
	 * that answer has its number
	 */
	cashier(storeId: string, login: string | null | undefined): number | null;
}

/** A login a caller is about to name, at the store of its shift or bill. */
export interface LoginAt {
	readonly storeId: string;
	readonly login: string;
}

export interface NameNeeds {
	readonly stores?: boolean;
	readonly items?: boolean;
	readonly cashiers?: boolean;
	/**
	 * with cashiers, the logins the caller will name when it knows them already (a report's rows): one the cached
	 * numbers lack is asked of the server before the book answers, so it is named in the same call
	 */
	readonly logins?: readonly LoginAt[];
	/**
	 * with cashiers, read the numbers anew rather than from the five-minute cache: an export, which reads its bills
	 * and shifts after the book, then names every login whose shift was synced before it started
	 */
	readonly freshCashiers?: boolean;
}

export interface ReportNames {
	/** the names of the stores and what they sold; rejects with NamesUnavailableError when a read fails */
	book(storeIds: readonly string[], needs: NameNeeds): Promise<NameBook>;
	/** forgets what was read, after a store, the brand or an item was renamed */
	forget(): void;
}

/** A read of the names failed: the caller shows its load error and retries, never the old names. */
export class NamesUnavailableError extends Error {
	constructor(cause?: unknown) {
		super("the names could not be read", { cause });
		this.name = "NamesUnavailableError";
	}
}

/**
 * The function that answers the cashier numbers of a tenant's logins at the stores the member reads (migration
 * report_cashier_numbers): one number per tenant and login, given by the login's first shift over every store of the
 * tenant and kept. Called by POST (it is volatile: it numbers the logins it has not seen yet), so the tenant travels in
 * the body and the logins only in the answer.
 */
export const CASHIER_NUMBERS_FUNCTION = "report_cashier_numbers";

/** PostgREST's "no such function" (the migration is not applied yet) and Postgres's undefined_function. */
export const MISSING_FUNCTION_CODES: ReadonlySet<string> = new Set([
	"PGRST202",
	"42883",
]);

/** Where the web remembers, for the browser tab's session, that the server has no CASHIER_NUMBERS_FUNCTION yet. */
export const CASHIER_NUMBERS_MISSING_KEY = "fnb.names.cashier-numbers-missing";

/**
 * Whether the server lacks CASHIER_NUMBERS_FUNCTION. Remembered for the tab's session, so a page load after the first
 * neither asks again (its 404 in the console) nor waits for that answer before reading the shifts.
 */
export interface MissingFunctionMemo {
	isMissing(): boolean;
	rememberMissing(): void;
}

/** The memo in the tab's sessionStorage; without storage (a private window, a blocked site) for this client only. */
export function sessionMissingFunctionMemo(): MissingFunctionMemo {
	let missing = false;
	return {
		isMissing() {
			if (missing) return true;
			try {
				missing =
					window.sessionStorage.getItem(CASHIER_NUMBERS_MISSING_KEY) === "1";
			} catch {
				return false;
			}
			return missing;
		},
		rememberMissing() {
			missing = true;
			try {
				window.sessionStorage.setItem(CASHIER_NUMBERS_MISSING_KEY, "1");
			} catch {
				return;
			}
		},
	};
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

// menu_imports is read tenant-wide by owners, managers and viewers (menu_imports_select), whatever their store scope,
// so a member limited to other stores of the account still learns the account of the brand's import
const menuImportRow = z.object({
	brand_id: z.string(),
	pos_account_id: z.string(),
});

const cashierNumberRow = z.object({
	cashier_number: z.number().int().positive(),
	cashier_name: z.string(),
});

const tenantStoreRow = z.object({ id: z.string() });

const shiftLoginRow = z.object({
	id: z.string(),
	cashier_name: z.string(),
	opened_at: z.string(),
});

type StoreFacts = z.output<typeof storeRow>;

interface NativeMenu {
	/** a native sale's own item, size or topping by its id */
	readonly byId: ReadonlyMap<string, CatalogueName>;
	/** the menu's size or topping imported from an iPOS item, by account and the iPOS item's id */
	readonly bySource: ReadonlyMap<string, ReadonlyMap<string, CatalogueName>>;
}

export const NAMES_CACHE_MILLIS = 5 * 60_000;

interface Cached<T> {
	readonly at: number;
	readonly value: Promise<T>;
}

/** A tenant's cashier numbers as read in a five-minute window, read again within it for a login they lacked. */
interface CashierRead {
	readonly at: number;
	value: Promise<CashierOrder>;
	/** the folded logins asked of the server again in this window, each once */
	readonly asked: Set<string>;
}

function cachedRead<T>(
	cache: Map<string, Cached<T>>,
	key: string,
	read: () => Promise<T>,
	now: () => number,
): Promise<T> {
	const kept = cache.get(key);
	if (kept !== undefined && now() - kept.at < NAMES_CACHE_MILLIS) {
		return kept.value;
	}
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

/** One login however it is written: NFC, trimmed, lower case. */
export function loginKey(login: string): string {
	return login.normalize("NFC").trim().toLowerCase();
}

/** A login with the number the server gave it. */
export interface NumberedLogin {
	readonly number: number;
	readonly login: string;
}

/**
 * A tenant's cashiers with their numbers.
 * - The server's (numbered): the only numbers there are. A login the answer did not hold has none here, since the
 *   answer holds only the logins of the member's stores and the tenant may have given the next number to a login at
 *   another store; the book asks the server again for it (lacks).
 * - Until the server function exists, the logins in the order of their first shift (the constructor), then any login
 *   seen since, numbered here after the highest number known so it never takes one already given.
 */
export class CashierOrder {
	private readonly numbers = new Map<string, number>();
	private highest = 0;
	private numbersNewLogins = true;

	constructor(logins: readonly string[] = []) {
		for (const login of logins) this.numberOf(login);
	}

	/** The server's numbers; a login it numbered twice (two spellings that fold to one) keeps its first. */
	static numbered(logins: readonly NumberedLogin[]): CashierOrder {
		const order = new CashierOrder();
		order.numbersNewLogins = false;
		for (const { number, login } of logins) order.keep(login, number);
		return order;
	}

	private keep(login: string, number: number): void {
		// every number given counts, even one this browser folds away, so a later login never takes it
		this.highest = Math.max(this.highest, number);
		const key = loginKey(login);
		if (key === "" || this.numbers.has(key)) return;
		this.numbers.set(key, number);
	}

	/** Whether these are the server's numbers and they hold no number for the login (never for an empty login). */
	lacks(login: string): boolean {
		const key = loginKey(login);
		return key !== "" && !this.numbersNewLogins && !this.numbers.has(key);
	}

	/** The login's number; null for an empty login and for one the server's numbers lack. */
	numberOf(login: string): number | null {
		const key = loginKey(login);
		if (key === "") return null;
		const known = this.numbers.get(key);
		if (known !== undefined) return known;
		if (!this.numbersNewLogins) return null;
		const next = this.highest + 1;
		this.keep(login, next);
		return next;
	}
}

export function createReportNames(
	client: SupabaseClient,
	now: () => number = Date.now,
	numbersMissing: MissingFunctionMemo = sessionMissingFunctionMemo(),
): ReportNames {
	const storeCache = new Map<string, Cached<StoreFacts | null>>();
	const itemCache = new Map<
		string,
		Cached<ReadonlyMap<string, CatalogueName>>
	>();
	const menuCache = new Map<string, Cached<NativeMenu>>();
	const cashierCache = new Map<string, CashierRead>();

	const readStores = async (
		storeIds: readonly string[],
	): Promise<(StoreFacts | null)[]> => {
		const missing = [...new Set(storeIds)].filter((id) => {
			const kept = storeCache.get(id);
			return kept === undefined || now() - kept.at >= NAMES_CACHE_MILLIS;
		});
		if (missing.length > 0) {
			const read = fetchAllPages(storeRow, (from, to) =>
				client
					.from("stores")
					.select("id,tenant_id,pos_account_id,name,display_name")
					.in("id", missing)
					.order("id")
					.range(from, to),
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
							.select("brand_id,pos_account_id")
							.eq("tenant_id", tenantId)
							.order("brand_id")
							.range(from, to),
					),
				]);
				const accountOfBrand = new Map(
					imports.map((row) => [row.brand_id, row.pos_account_id]),
				);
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

	/** one store's logins from its shifts, oldest first, paged by (opened_at, id) along its index: no login in a filter */
	const scanStoreShifts = (storeId: string) =>
		fetchAllByKey(
			shiftLoginRow,
			(row) => row.id,
			(after, pageSize) => {
				const query = client
					.from("shifts")
					.select("id,cashier_name,opened_at")
					.eq("store_id", storeId)
					.not("cashier_name", "is", null);
				return (
					after === null
						? query
						: query.or(
								afterCompositeKey(
									{ column: "opened_at", value: after.opened_at },
									{ column: "id", value: after.id },
								),
							)
				)
					.order("opened_at")
					.order("id")
					.limit(pageSize);
			},
		);

	/**
	 * Until the server numbers them: the logins of the tenant's shifts the member reads, oldest first. Each store is read
	 * on its own and at once (shifts are indexed by store and opening time, not by tenant), then merged by (opened_at, id).
	 */
	const scanLogins = async (tenantId: string): Promise<string[]> => {
		const stores = await fetchAllPages(tenantStoreRow, (from, to) =>
			client
				.from("stores")
				.select("id")
				.eq("tenant_id", tenantId)
				.order("id")
				.range(from, to),
		);
		const shifts = (
			await Promise.all(stores.map((store) => scanStoreShifts(store.id)))
		).flat();
		const at = (row: z.output<typeof shiftLoginRow>) =>
			Date.parse(row.opened_at);
		shifts.sort(
			(left, right) =>
				at(left) - at(right) ||
				(left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
		);
		return shifts.map((row) => row.cashier_name);
	};

	const readCashierOrder = async (tenantId: string): Promise<CashierOrder> => {
		if (!numbersMissing.isMissing()) {
			const answer = await client.rpc(CASHIER_NUMBERS_FUNCTION, {
				p_tenant_id: tenantId,
			});
			if (answer.error === null) {
				return CashierOrder.numbered(
					z
						.array(cashierNumberRow)
						.parse(answer.data ?? [])
						.map((row) => ({
							number: row.cashier_number,
							login: row.cashier_name,
						})),
				);
			}
			if (!MISSING_FUNCTION_CODES.has(answer.error.code ?? "")) {
				throw new Error(answer.error.message);
			}
			numbersMissing.rememberMissing();
		}
		return new CashierOrder(await scanLogins(tenantId));
	};

	/** the window's numbers are this read; one that fails closes the window, so the next book reads again */
	const keepCashierRead = (
		tenantId: string,
		read: CashierRead,
		value: Promise<CashierOrder>,
	) => {
		read.value = value;
		value.catch(() => {
			if (cashierCache.get(tenantId) === read && read.value === value) {
				cashierCache.delete(tenantId);
			}
		});
		return value;
	};

	const liveCashierRead = (tenantId: string): CashierRead | null => {
		const read = cashierCache.get(tenantId);
		return read !== undefined && now() - read.at < NAMES_CACHE_MILLIS
			? read
			: null;
	};

	const readCashiers = (
		tenantId: string,
		fresh = false,
	): Promise<CashierOrder> => {
		const live = fresh ? null : liveCashierRead(tenantId);
		if (live !== null) return live.value;
		const value = readCashierOrder(tenantId);
		const read: CashierRead = { at: now(), value, asked: new Set() };
		cashierCache.set(tenantId, read);
		return keepCashierRead(tenantId, read, value);
	};

	/**
	 * The server's numbers lack these folded logins (each first seen since the read: a new cashier's first shift synced
	 * since). The function is asked again, which numbers them, once per login and window: a login it still does not
	 * answer is no login of the member's stores' shifts (a bill's employee, say), and asking again would not change
	 * that. Answers the numbers to use now (the new read, or the one already asked for), or null when no window is open
	 * (the next book reads anew anyway).
	 */
	const askAgain = (
		tenantId: string,
		keys: readonly string[],
	): Promise<CashierOrder> | null => {
		const read = liveCashierRead(tenantId);
		if (read === null) return null;
		const unasked = keys.filter((key) => !read.asked.has(key));
		if (unasked.length === 0) return read.value;
		for (const key of unasked) read.asked.add(key);
		return keepCashierRead(tenantId, read, readCashierOrder(tenantId));
	};

	/** the tenant's numbers, holding the given logins when the server numbers them */
	const readCashiersFor = async (
		tenantId: string,
		logins: readonly string[],
		fresh: boolean,
	): Promise<CashierOrder> => {
		const order = await readCashiers(tenantId, fresh);
		const lacked = [
			...new Set(
				logins
					.filter((login) => order.lacks(login))
					.map((login) => loginKey(login)),
			),
		];
		if (lacked.length === 0) return order;
		return askAgain(tenantId, lacked) ?? readCashiers(tenantId);
	};

	const readBook = async (
		storeIds: readonly string[],
		needs: NameNeeds,
	): Promise<NameBook> => {
		const stores = (await readStores(storeIds)).filter(
			(store): store is StoreFacts => store !== null,
		);
		const accounts = [...new Set(stores.map((store) => store.pos_account_id))];
		const tenants = [...new Set(stores.map((store) => store.tenant_id))];
		const tenantOfStore = new Map(
			stores.map((store) => [store.id, store.tenant_id]),
		);
		const loginsOf = (tenant: string) =>
			(needs.logins ?? [])
				.filter((at) => tenantOfStore.get(at.storeId) === tenant)
				.map((at) => at.login);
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
						tenants.map(
							async (tenant) =>
								[
									tenant,
									await readCashiersFor(
										tenant,
										loginsOf(tenant),
										needs.freshCashiers === true,
									),
								] as const,
						),
					)
				: Promise.resolve([]),
		]);
		const shown = new Map(
			stores.map((store) => [store.id, shownStoreName(store)]),
		);
		const accountOfStore = new Map(
			stores.map((store) => [store.id, store.pos_account_id]),
		);
		const iposOf = new Map(itemMaps);
		const cashierOf = new Map(cashiers);
		const accountsFor = (where: ItemWhere): readonly string[] => {
			if (typeof where.posAccountId === "string") return [where.posAccountId];
			if (typeof where.storeId === "string") {
				const account = accountOfStore.get(where.storeId);
				return account === undefined ? [] : [account];
			}
			return accounts;
		};
		return {
			storeName: (storeId) => shown.get(storeId) ?? null,
			item(key, where = {}) {
				const order = accountsFor(where);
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
				const tenant = tenantOfStore.get(storeId);
				const order = tenant === undefined ? undefined : cashierOf.get(tenant);
				if (tenant === undefined || order === undefined) return null;
				if (order.lacks(login)) {
					// never a number of its own: the server numbers it, and the next book shows that number
					askAgain(tenant, [loginKey(login)])?.catch(() => undefined);
					return null;
				}
				return order.numberOf(login);
			},
		};
	};

	return {
		async book(storeIds, needs) {
			try {
				return await readBook(storeIds, needs);
			} catch (error) {
				throw new NamesUnavailableError(error);
			}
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

/** One set of names per Supabase client, shared by the report rows, Hôm nay, the rewards and the data exports. */
export function reportNamesFor(client: SupabaseClient): ReportNames {
	const kept = namesOfClient.get(client);
	if (kept !== undefined) return kept;
	const created = createReportNames(client);
	namesOfClient.set(client, created);
	return created;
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
