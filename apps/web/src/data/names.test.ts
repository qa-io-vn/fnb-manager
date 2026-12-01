import { describe, expect, it } from "vitest";
import {
	CASHIER_LOGINS_FUNCTION,
	CashierOrder,
	cashierLabel,
	createReportNames,
	loginKey,
	NAMES_CACHE_MILLIS,
	NamesUnavailableError,
	shownCashier,
} from "./names";
import { PAGE_SIZE } from "./paginate";
import {
	createFakeRest,
	type FakeRequest,
	type FakeRow,
	type RpcHandler,
} from "./testing/fake-rest";

// web:unit/names (the owner's display names in the web app, ADR-081's amendment, and the review of 2026-12-01): the
// book of names the report rows, Hôm nay, the rewards and the exports are named from, read through a real supabase-js
// client over a PostgREST in memory, so the requests checked are the ones the app sends.
// Techniques:
// - equivalence partitions of an item key: an iPOS item the brand's native menu imported (native name), one it did
//   not (iPOS name), a native id (item, size with and without a label, topping), an unknown key;
// - a decision table of where an item was sold (its account, its store, neither, an unknown store) × which catalogue
//   knows the key (the account's native menu, its iPOS items, another account's), for two accounts that use one code
//   for different items (#12, #18);
// - a member limited to a store that is not the brand's import store (#2, #8): the native names still win;
// - cashier numbering per tenant (#9, #15): one login at two stores keeps one number, two logins at two stores never
//   share one; case, spaces and Unicode forms of one login fold; empty, blank and missing logins have no number; a
//   login first seen after the read is numbered next and kept;
// - the server function and its fallback (#14): the logins are read by POST, never in a URL; while the function is
//   missing the shifts are paged by (opened_at, id) across a page boundary, with no login in any filter, and the
//   function is not asked again; another error of the function fails the book rather than falling back;
// - error guessing of a failed read (#5, #11, #17): any failed part rejects with NamesUnavailableError, a failure is
//   not cached, and the next call reads again;
// - boundary values of the five-minute cache (just before and at expiry) and forget().

const TENANT = "33333333-3333-4333-8333-333333333333";
const OTHER_TENANT = "33333333-3333-4333-8333-333333333334";
const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const ACCOUNT_B = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const S1 = "55555555-5555-4555-8555-000000000001";
const S2 = "55555555-5555-4555-8555-000000000002";
const S3 = "55555555-5555-4555-8555-000000000003";
const S_OTHER = "55555555-5555-4555-8555-000000000009";
const BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const MENU_ITEM = "66666666-6666-4666-8666-000000000001";
const MENU_SIZE = "66666666-6666-4666-8666-000000000002";
const MENU_SIZE_PLAIN = "66666666-6666-4666-8666-000000000003";
const MENU_OPTION = "66666666-6666-4666-8666-000000000004";

function storeRows(): FakeRow[] {
	return [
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
			pos_account_id: ACCOUNT_A,
			name: "Cửa hàng mẫu 2",
			display_name: "Tên mới 2",
		},
		{
			id: S3,
			tenant_id: TENANT,
			pos_account_id: ACCOUNT_B,
			name: "Cửa hàng mẫu 3",
			display_name: null,
		},
		{
			id: S_OTHER,
			tenant_id: OTHER_TENANT,
			pos_account_id: ACCOUNT_B,
			name: "Cửa hàng khác",
			display_name: null,
		},
	];
}

function tables(stores: FakeRow[] = storeRows()): Record<string, FakeRow[]> {
	return {
		stores,
		items: [
			{
				pos_account_id: ACCOUNT_A,
				external_id: "I001",
				name: "Món cũ trên iPOS",
				base_name: "Món cũ",
			},
			{
				pos_account_id: ACCOUNT_A,
				external_id: "I002",
				name: "Trà mẫu A",
				base_name: null,
			},
			{
				pos_account_id: ACCOUNT_B,
				external_id: "I001",
				name: "Món mẫu B",
				base_name: "Món B",
			},
		],
		menu_items: [
			{ id: MENU_ITEM, tenant_id: TENANT, brand_id: BRAND, name: "Món mới" },
		],
		menu_item_sizes: [
			{
				id: MENU_SIZE,
				tenant_id: TENANT,
				brand_id: BRAND,
				item_id: MENU_ITEM,
				label: "L",
				source_item_external_id: "I001",
			},
			{
				id: MENU_SIZE_PLAIN,
				tenant_id: TENANT,
				brand_id: BRAND,
				item_id: MENU_ITEM,
				label: " ",
				source_item_external_id: null,
			},
		],
		menu_options: [
			{
				id: MENU_OPTION,
				tenant_id: TENANT,
				brand_id: BRAND,
				name: "Thêm kem",
				source_item_external_id: "I003",
			},
		],
		// the brand imported its menu from S1, on account A
		menu_imports: [
			{
				brand_id: BRAND,
				tenant_id: TENANT,
				store_id: S1,
				pos_account_id: ACCOUNT_A,
			},
		],
		shifts: [],
	};
}

function loginsAnswer(logins: readonly string[]): RpcHandler {
	return () => ({
		data: logins.map((login, index) => ({
			cashier_name: login,
			first_opened_at: `2026-10-0${index + 1}T01:00:00+00:00`,
			first_shift_id: `00000000-0000-4000-8000-00000000000${index}`,
		})),
	});
}

function readsOf(requests: readonly FakeRequest[], path: string): number {
	return requests.filter((request) => request.path === path).length;
}

describe("cashierLabel and loginKey", () => {
	it("labels a number in each language", () => {
		expect(cashierLabel(1, "vi")).toBe("Thu ngân 1");
		expect(cashierLabel(12, "en")).toBe("Cashier 12");
	});

	it.each([
		["lan@example.com", "lan@example.com"],
		["  Lan@Example.COM ", "lan@example.com"],
		["Nguyễn", "nguyễn"],
	])("folds %j to %j", (login, key) => {
		expect(loginKey(login)).toBe(key);
	});
});

describe("CashierOrder", () => {
	it("numbers logins in the order given, one number per folded login", () => {
		const order = new CashierOrder([
			"lan@example.com",
			"minh@example.com",
			"LAN@example.com",
		]);
		expect(order.numberOf("lan@example.com")).toBe(1);
		expect(order.numberOf(" Lan@Example.com")).toBe(1);
		expect(order.numberOf("minh@example.com")).toBe(2);
	});

	it("numbers a login seen later next, and keeps that number", () => {
		const order = new CashierOrder(["lan@example.com"]);
		expect(order.numberOf("an@example.com")).toBe(2);
		expect(order.numberOf("hoa@example.com")).toBe(3);
		expect(order.numberOf("an@example.com")).toBe(2);
	});

	it.each([[""], ["   "], ["　"]])(
		"gives no number to the empty login %j, nor uses one up",
		(login) => {
			const order = new CashierOrder([login, "lan@example.com"]);
			expect(order.numberOf(login)).toBeNull();
			expect(order.numberOf("lan@example.com")).toBe(1);
		},
	);
});

describe("the book's store names", () => {
	it("names a store by its display name, else its POS name, and an unseen store not at all", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S1, S2, "nope"], {
			stores: true,
		});
		expect(book.storeName(S1)).toBe("Cửa hàng mẫu 1");
		expect(book.storeName(S2)).toBe("Tên mới 2");
		expect(book.storeName("nope")).toBeNull();
		expect(readsOf(rest.requests, "items")).toBe(0);
		expect(readsOf(rest.requests, `rpc/${CASHIER_LOGINS_FUNCTION}`)).toBe(0);
	});
});

describe("the book's item names", () => {
	it("prefers the native menu's name of an imported iPOS item to the iPOS name, on that account", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S1, S3], {
			items: true,
		});
		expect(book.item("I001", { posAccountId: ACCOUNT_A })).toEqual({
			name: "Món mới L",
			baseName: "Món mới",
		});
		expect(book.item("I001", { storeId: S1 })).toEqual({
			name: "Món mới L",
			baseName: "Món mới",
		});
	});

	it("names an iPOS item the menu did not import by the account's iPOS name", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S1], {
			items: true,
		});
		expect(book.item("I002", { storeId: S1 })).toEqual({
			name: "Trà mẫu A",
			baseName: null,
		});
	});

	it.each([
		["an account", { posAccountId: ACCOUNT_B }],
		["a store", { storeId: S3 }],
	])(
		"never names another account's item that shares the code, given %s (#12, #18)",
		async (_where, where) => {
			const rest = createFakeRest(tables());
			// S1 first, so account A comes first in the book's order
			const book = await createReportNames(rest.client).book([S1, S3], {
				items: true,
			});
			expect(book.item("I001", where)).toEqual({
				name: "Món mẫu B",
				baseName: "Món B",
			});
		},
	);

	it("searches each account in turn when the row names none (a row over several accounts)", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S3, S1], {
			items: true,
		});
		// account A's native menu wins over account B's iPOS name: the native menu first, then each account's items
		expect(book.item("I001")?.name).toBe("Món mới L");
		expect(book.item("I002")?.name).toBe("Trà mẫu A");
	});

	it("names a native sale by the menu's own ids, a size with its label and one without", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S1], {
			items: true,
		});
		expect(book.item(MENU_ITEM)).toEqual({
			name: "Món mới",
			baseName: "Món mới",
		});
		expect(book.item(MENU_SIZE)).toEqual({
			name: "Món mới L",
			baseName: "Món mới",
		});
		expect(book.item(MENU_SIZE_PLAIN)?.name).toBe("Món mới");
		expect(book.item(MENU_OPTION, { storeId: S1 })?.name).toBe("Thêm kem");
	});

	it("knows nothing of an unknown key, and only the native ids at a store it does not hold", async () => {
		const rest = createFakeRest(tables());
		const book = await createReportNames(rest.client).book([S1], {
			items: true,
		});
		expect(book.item("I999", { storeId: S1 })).toBeNull();
		expect(book.item("I001", { storeId: "unknown" })).toBeNull();
		expect(book.item(MENU_SIZE, { storeId: "unknown" })?.name).toBe(
			"Món mới L",
		);
	});

	it("names the imported items for a member limited to a store that is not the import store (#2, #8)", async () => {
		// RLS shows the member S2 only; menu_imports is readable tenant-wide and names the account itself
		const scoped = storeRows().filter((row) => row.id === S2);
		const rest = createFakeRest(tables(scoped));
		const book = await createReportNames(rest.client).book([S2], {
			items: true,
		});
		expect(book.item("I001", { storeId: S2 })?.name).toBe("Món mới L");
		const storeReads = rest.requests.filter(
			(request) => request.path === "stores",
		);
		expect(storeReads.every((request) => !request.url.includes(S1))).toBe(true);
		const imports = rest.requests.find(
			(request) => request.path === "menu_imports",
		);
		expect(imports?.params.get("select")).toBe("brand_id,pos_account_id");
	});

	it("reads no item, menu or cashier when the call needs store names only", async () => {
		const rest = createFakeRest(tables());
		await createReportNames(rest.client).book([S1], { stores: true });
		for (const path of ["items", "menu_items", "menu_imports", "shifts"]) {
			expect(readsOf(rest.requests, path)).toBe(0);
		}
	});
});

describe("the book's cashiers", () => {
	it("numbers the tenant's logins by first shift, one number per login at every store (#9, #15)", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: loginsAnswer([
				"lan@example.com",
				"minh@example.com",
				"an@example.com",
			]),
		});
		const book = await createReportNames(rest.client).book([S1, S2, S3], {
			cashiers: true,
		});
		// two stores' first logins are two people with two numbers
		expect(shownCashier(book, S1, "lan@example.com", "vi")).toBe("Thu ngân 1");
		expect(shownCashier(book, S3, "an@example.com", "vi")).toBe("Thu ngân 3");
		// one login at two stores keeps one number
		expect(book.cashier(S1, "minh@example.com")).toBe(2);
		expect(book.cashier(S2, "MINH@example.com ")).toBe(2);
		expect(book.cashier(S3, "minh@example.com")).toBe(2);
	});

	it("has no cashier for a missing or empty login, nor at a store it does not hold", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: loginsAnswer(["lan@example.com"]),
		});
		const book = await createReportNames(rest.client).book([S1], {
			cashiers: true,
		});
		expect(book.cashier(S1, null)).toBeNull();
		expect(book.cashier(S1, undefined)).toBeNull();
		expect(book.cashier(S1, "  ")).toBeNull();
		expect(book.cashier("unknown", "lan@example.com")).toBeNull();
		expect(shownCashier(book, S1, null, "vi")).toBeNull();
	});

	it("asks the function by POST with the tenant in the body, so no login is in any URL (#14)", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: loginsAnswer([
				"lan@example.com",
				"minh@example.com",
			]),
		});
		await createReportNames(rest.client).book([S1, S3], {
			items: true,
			cashiers: true,
		});
		const calls = rest.requests.filter(
			(request) => request.path === `rpc/${CASHIER_LOGINS_FUNCTION}`,
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.method).toBe("POST");
		expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
			p_tenant_id: TENANT,
		});
		expect(rest.requests.length).toBeGreaterThan(1);
		for (const request of rest.requests) {
			expect(decodeURIComponent(request.url)).not.toContain("@");
		}
		expect(readsOf(rest.requests, "shifts")).toBe(0);
	});

	it("reads the shifts by (opened_at, id) pages while the function is missing, with no login in any URL (#14)", async () => {
		const shifts: FakeRow[] = [];
		// a full first page of one login, then a new login on the second page, then one at the same instant as the
		// last of the first page but with a larger id
		for (let index = 0; index < PAGE_SIZE; index += 1) {
			const minute = String(index % 60).padStart(2, "0");
			const hour = String(Math.floor(index / 60)).padStart(2, "0");
			shifts.push({
				id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
				tenant_id: TENANT,
				store_id: S1,
				cashier_name: index === 0 ? "lan@example.com" : "Lan@Example.com",
				opened_at: `2026-10-01T${hour}:${minute}:00+00:00`,
			});
		}
		const last = shifts.at(-1) as FakeRow;
		shifts.push(
			{
				id: "ffffffff-0000-4000-8000-000000000001",
				tenant_id: TENANT,
				store_id: S3,
				cashier_name: "an@example.com",
				opened_at: last.opened_at,
			},
			{
				id: "ffffffff-0000-4000-8000-000000000002",
				tenant_id: TENANT,
				store_id: S3,
				cashier_name: null,
				opened_at: "2026-09-01T00:00:00+00:00",
			},
			{
				id: "ffffffff-0000-4000-8000-000000000003",
				tenant_id: OTHER_TENANT,
				store_id: S_OTHER,
				cashier_name: "other@example.com",
				opened_at: "2026-08-01T00:00:00+00:00",
			},
			{
				id: "ffffffff-0000-4000-8000-000000000004",
				tenant_id: TENANT,
				store_id: S3,
				cashier_name: "minh@example.com",
				opened_at: "2026-10-30T00:00:00+00:00",
			},
		);
		const rest = createFakeRest({ ...tables(), shifts });
		const names = createReportNames(rest.client);
		const book = await names.book([S1, S3], { cashiers: true });
		expect(book.cashier(S1, "LAN@example.com")).toBe(1);
		expect(book.cashier(S3, "an@example.com")).toBe(2);
		expect(book.cashier(S3, "minh@example.com")).toBe(3);
		// another tenant's login was never read into this one's numbers
		expect(book.cashier(S3, "other@example.com")).toBe(4);
		const shiftReads = rest.requests.filter(
			(request) => request.path === "shifts",
		);
		expect(shiftReads.length).toBe(2);
		expect(shiftReads[1]?.params.get("or")).toContain("opened_at.gt.");
		for (const request of rest.requests) {
			expect(decodeURIComponent(request.url)).not.toContain("@");
		}
		// the function is not asked again once it is known missing
		names.forget();
		await names.book([S1], { cashiers: true });
		expect(readsOf(rest.requests, `rpc/${CASHIER_LOGINS_FUNCTION}`)).toBe(1);
	});

	it("fails the book when the function fails for another reason, without reading the shifts", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: () => ({
				error: { status: 500, code: "XX000", message: "boom" },
			}),
		});
		await expect(
			createReportNames(rest.client).book([S1], { cashiers: true }),
		).rejects.toBeInstanceOf(NamesUnavailableError);
		expect(readsOf(rest.requests, "shifts")).toBe(0);
	});
});

describe("a failed read of the names (#5, #11, #17)", () => {
	it.each([
		["the stores", "stores"],
		["the iPOS items", "items"],
		["the native menu", "menu_item_sizes"],
		["the menu imports", "menu_imports"],
		["the cashiers", `rpc/${CASHIER_LOGINS_FUNCTION}`],
	])(
		"rejects with NamesUnavailableError when %s cannot be read",
		async (_part, path) => {
			const rest = createFakeRest(tables(), {
				[CASHIER_LOGINS_FUNCTION]: loginsAnswer(["lan@example.com"]),
			});
			rest.failWhen((request) => request.path === path);
			await expect(
				createReportNames(rest.client).book([S1], {
					stores: true,
					items: true,
					cashiers: true,
				}),
			).rejects.toBeInstanceOf(NamesUnavailableError);
		},
	);

	it("does not keep a failure: the next call reads again and succeeds", async () => {
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: loginsAnswer(["lan@example.com"]),
		});
		const names = createReportNames(rest.client);
		const undo = rest.failWhen((request) => request.path === "items");
		await expect(names.book([S1], { items: true })).rejects.toBeInstanceOf(
			NamesUnavailableError,
		);
		undo();
		const book = await names.book([S1], { items: true, cashiers: true });
		expect(book.item("I002", { storeId: S1 })?.name).toBe("Trà mẫu A");
		expect(book.cashier(S1, "lan@example.com")).toBe(1);
	});
});

describe("the names' five-minute cache", () => {
	it("reads once within five minutes, again at five minutes, and again after forget()", async () => {
		let clock = 1_000_000;
		const rest = createFakeRest(tables(), {
			[CASHIER_LOGINS_FUNCTION]: loginsAnswer(["lan@example.com"]),
		});
		const names = createReportNames(rest.client, () => clock);
		const needs = { stores: true, items: true, cashiers: true };
		await names.book([S1], needs);
		const once = rest.requests.length;
		clock += NAMES_CACHE_MILLIS - 1;
		await names.book([S1], needs);
		expect(rest.requests.length).toBe(once);
		clock += 1;
		await names.book([S1], needs);
		expect(rest.requests.length).toBe(once * 2);
		names.forget();
		await names.book([S1], needs);
		expect(rest.requests.length).toBe(once * 3);
	});

	it("shows a renamed store's new name after forget()", async () => {
		const stores = storeRows();
		const rest = createFakeRest(tables(stores));
		const names = createReportNames(rest.client);
		expect((await names.book([S1], { stores: true })).storeName(S1)).toBe(
			"Cửa hàng mẫu 1",
		);
		(stores[0] as FakeRow).display_name = "Tên mới 1";
		names.forget();
		expect((await names.book([S1], { stores: true })).storeName(S1)).toBe(
			"Tên mới 1",
		);
	});
});
