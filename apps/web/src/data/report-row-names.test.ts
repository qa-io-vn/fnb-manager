import {
	type AnalyticsRow,
	type CardModel,
	cashiersCard,
	coverageModel,
	monthCards,
	monthKeys,
	periodContaining,
	type ReportContext,
	type RpcClient,
	rangeOfPreset,
	shiftsCalls,
	shiftsKeys,
	type ThemeContext,
	themeResultsOf,
} from "@fnb/reports";
import { describe, expect, it } from "vitest";
import {
	CASHIER_NUMBERS_FUNCTION,
	type CatalogueName,
	createReportNames,
	type ItemWhere,
	type NameBook,
	NamesUnavailableError,
	type ReportNames,
} from "./names";
import {
	loginsOf,
	NAMES_UNAVAILABLE_CODE,
	namesNeededBy,
	namingRpcClient,
	renameReportRow,
	renameReportRows,
} from "./report-row-names";
import { createFakeRest, type FakeRow } from "./testing/fake-rest";

// web:unit/report-row-names (the owner's display names in the web's reports, ADR-081's amendment, and the review of
// 2026-12-01): the rows of the report functions as @fnb/reports reads them.
// Techniques:
// - equivalence partitions of a row: an item row with its id and name (and base name or not), with an id but no name
//   column, with a null id, a basket pair (item_a_/item_b_), a shift row with a login, a null and an empty login, a row
//   without store_id, store_profiles' row; and of an answer: a function's error, a non-list, rows that need no name;
// - a decision table of where an item row says it was sold (pos_account_id, store_id, neither) → the account searched;
// - error guessing of a book that cannot be read (#5, #11, #17): the call answers NAMES_UNAVAILABLE_CODE and no row, so
//   no old name, iPOS store name or login is handed on, and a store_profiles row of a store the book does not name is
//   refused the same way;
// - security: a login never comes out of a renamed row, whatever the book knows;
// - regression of the review's multi-store cashier cases (#9, #15) through @fnb/reports' own cards on rows named by a
//   real book: one login per store at two stores reads "one login per store", not "every shift under one login"; two
//   logins at each of two stores count four cashiers; and Tháng's most flagged cashier is one person at one store;
// - state transition of a cashier first seen after the numbers were read (the third review, #1): the call tells the book
//   its rows' logins, so a store-limited member's new cashier is labelled with the server's number in the same call,
//   never the visible highest + 1 (another login's number at a store the member does not read).

const S1 = "55555555-5555-4555-8555-000000000001";
const S2 = "55555555-5555-4555-8555-000000000002";
const TENANT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";

interface Asked {
	readonly key: string;
	readonly where: ItemWhere | undefined;
}

function stubBook(overrides: Partial<NameBook> = {}): {
	book: NameBook;
	asked: Asked[];
} {
	const asked: Asked[] = [];
	const names: Record<string, CatalogueName> = {
		I001: { name: "Món mới L", baseName: "Món mới" },
		I002: { name: "Trà mới", baseName: null },
	};
	const book: NameBook = {
		storeName: (storeId) => (storeId === S1 ? "Tên mới 1" : null),
		item(key, where) {
			asked.push({ key, where });
			return names[key] ?? null;
		},
		cashier: (_storeId, login) =>
			login === "lan@example.com" ? 1 : login === "minh@example.com" ? 2 : null,
		...overrides,
	};
	return { book, asked };
}

function stubNames(book: NameBook | Error): ReportNames & { calls: number } {
	const names = {
		calls: 0,
		async book() {
			names.calls += 1;
			if (book instanceof Error) throw book;
			return book;
		},
		forget: () => undefined,
	};
	return names;
}

function answering(data: unknown, error: { message: string } | null = null) {
	const calls: [string, Record<string, unknown>][] = [];
	const inner: RpcClient = {
		rpc: async (fn, args) => {
			calls.push([fn, args]);
			return { data, error };
		},
	};
	return { inner, calls };
}

describe("namesNeededBy", () => {
	it.each([
		[
			"an item row with its id and name",
			"item_summary",
			[{ item_external_id: "I001", item_name: "x" }],
			{ items: true, cashiers: false, stores: false },
		],
		[
			"an item id without a name column",
			"item_summary",
			[{ item_external_id: "I001" }],
			{ items: false, cashiers: false, stores: false },
		],
		[
			"a null item id",
			"item_attach",
			[{ item_external_id: null, item_name: "x" }],
			{ items: false, cashiers: false, stores: false },
		],
		[
			"a basket pair",
			"basket_pairs",
			[{ item_b_external_id: "I002", item_b_name: "x" }],
			{ items: true, cashiers: false, stores: false },
		],
		[
			"a shift with a login",
			"shift_review",
			[{ store_id: S1, cashier_name: "lan@example.com" }],
			{ items: false, cashiers: true, stores: false },
		],
		[
			"a shift without a cashier",
			"shift_review",
			[{ store_id: S1, cashier_name: null }],
			{ items: false, cashiers: false, stores: false },
		],
		[
			"store_profiles",
			"store_profiles",
			[{ store_id: S1, name: "x" }],
			{ items: false, cashiers: false, stores: true },
		],
		[
			"no rows",
			"item_summary",
			[],
			{ items: false, cashiers: false, stores: false },
		],
		[
			"values that are not rows",
			"item_summary",
			[null, 3, ["a"]],
			{
				items: false,
				cashiers: false,
				stores: false,
			},
		],
	])("for %s", (_case, fn, rows, needs) => {
		expect(namesNeededBy(fn, rows)).toEqual(needs);
	});
});

describe("renameReportRow", () => {
	it("names an item by the catalogue, base name too, and leaves the row's other values", () => {
		const { book } = stubBook();
		const row = {
			item_external_id: "I001",
			item_name: "Món cũ",
			base_name: "Cũ",
			quantity: 3,
		};
		expect(renameReportRow("item_summary", row, book, "vi")).toEqual({
			item_external_id: "I001",
			item_name: "Món mới L",
			base_name: "Món mới",
			quantity: 3,
		});
		expect(row.item_name).toBe("Món cũ");
	});

	it("keeps the base name when the catalogue has none, and a row whose key no catalogue knows", () => {
		const { book } = stubBook();
		expect(
			renameReportRow(
				"item_summary",
				{ item_external_id: "I002", item_name: "Trà", base_name: "Trà" },
				book,
				"vi",
			),
		).toEqual({
			item_external_id: "I002",
			item_name: "Trà mới",
			base_name: "Trà",
		});
		const unknown = { item_external_id: "I999", item_name: "Lạ" };
		expect(renameReportRow("item_summary", unknown, book, "vi")).toBe(unknown);
	});

	it("names both items of a basket pair", () => {
		const { book } = stubBook();
		expect(
			renameReportRow(
				"basket_pairs",
				{
					item_a_external_id: "I001",
					item_a_name: "a",
					item_b_external_id: "I002",
					item_b_name: "b",
				},
				book,
				"vi",
			),
		).toMatchObject({ item_a_name: "Món mới L", item_b_name: "Trà mới" });
	});

	it.each([
		[
			"its account",
			{ pos_account_id: ACCOUNT, store_id: S1 },
			{ posAccountId: ACCOUNT },
		],
		["its store", { store_id: S1 }, { storeId: S1 }],
		["neither", {}, {}],
	])(
		"asks the catalogue of the row's own account, given %s (#12)",
		(_case, extra, where) => {
			const { book, asked } = stubBook();
			renameReportRow(
				"data_quality_items",
				{ item_external_id: "I001", item_name: "x", ...extra },
				book,
				"vi",
			);
			expect(asked).toEqual([{ key: "I001", where }]);
		},
	);

	it.each([
		["a login", "lan@example.com", "Thu ngân 1"],
		["another login", "minh@example.com", "Thu ngân 2"],
		["a login the book has no number for", "who@example.com", null],
		["no cashier", null, null],
		["an empty cashier", "", null],
	])("labels %s and never keeps the login", (_case, login, label) => {
		const { book } = stubBook();
		const renamed = renameReportRow(
			"shift_review",
			{ store_id: S1, cashier_name: login },
			book,
			"vi",
		);
		expect(renamed.cashier_name).toBe(label);
		expect(JSON.stringify(renamed)).not.toContain("@");
	});

	it("labels in English, and drops a login on a row without a store", () => {
		const { book } = stubBook();
		expect(
			renameReportRow(
				"shift_adjustments",
				{ store_id: S1, cashier_name: "lan@example.com" },
				book,
				"en",
			).cashier_name,
		).toBe("Cashier 1");
		expect(
			renameReportRow(
				"shift_review",
				{ cashier_name: "lan@example.com" },
				book,
				"vi",
			).cashier_name,
		).toBeNull();
	});

	it("names store_profiles' store by its shown name, and refuses a store the book does not name (#5)", () => {
		const { book } = stubBook();
		expect(
			renameReportRow(
				"store_profiles",
				{ store_id: S1, name: "Tên trên POS", label: "S1" },
				book,
				"vi",
			),
		).toEqual({ store_id: S1, name: "Tên mới 1", label: "S1" });
		expect(() =>
			renameReportRow(
				"store_profiles",
				{ store_id: S2, name: "Tên trên POS" },
				book,
				"vi",
			),
		).toThrow(NamesUnavailableError);
		// another function's name column is not a store's
		const other = { store_id: S2, name: "x" };
		expect(
			renameReportRow("promotion_catalogue", other, stubBook().book, "vi"),
		).toBe(other);
	});

	it("renames lists and leaves what is not a row", () => {
		const { book } = stubBook();
		expect(
			renameReportRows(
				"item_summary",
				[null, { item_external_id: "I002", item_name: "x" }],
				book,
				"vi",
			),
		).toEqual([null, { item_external_id: "I002", item_name: "Trà mới" }]);
	});
});

describe("namingRpcClient", () => {
	it("passes a function's error and an answer that is not a list through untouched, reading no name", async () => {
		const names = stubNames(stubBook().book);
		const failed = answering(null, { message: "boom" });
		expect(
			await namingRpcClient(failed.inner, names).rpc("item_summary", {}),
		).toEqual({ data: null, error: { message: "boom" } });
		const single = answering({ total: 3 });
		expect(
			await namingRpcClient(single.inner, names).rpc("range_totals", {}),
		).toEqual({ data: { total: 3 }, error: null });
		expect(names.calls).toBe(0);
	});

	it("passes rows that need no name through as the same answer", async () => {
		const names = stubNames(stubBook().book);
		const rows = [{ store_id: S1, net_amount: 10 }];
		const plain = answering(rows);
		const answer = await namingRpcClient(plain.inner, names).rpc(
			"range_totals",
			{ store_ids: [S1] },
		);
		expect(answer.data).toBe(rows);
		expect(names.calls).toBe(0);
	});

	it("renames rows with the book of the call's stores, in the language asked", async () => {
		let asked: readonly string[] = [];
		const { book } = stubBook();
		const names: ReportNames = {
			book: async (storeIds) => {
				asked = storeIds;
				return book;
			},
			forget: () => undefined,
		};
		const shifts = answering([
			{ store_id: S1, cashier_name: "lan@example.com" },
		]);
		const answer = await namingRpcClient(shifts.inner, names, () => "en").rpc(
			"shift_review",
			{ store_ids: [S1, S2, 7] },
		);
		expect(asked).toEqual([S1, S2]);
		expect(answer).toEqual({
			data: [{ store_id: S1, cashier_name: "Cashier 1" }],
			error: null,
		});
	});

	it.each([
		[
			"an item row",
			"item_summary",
			[{ item_external_id: "I001", item_name: "Món cũ" }],
		],
		[
			"a shift row",
			"shift_review",
			[{ store_id: S1, cashier_name: "lan@example.com" }],
		],
		[
			"store_profiles",
			"store_profiles",
			[{ store_id: S1, name: "Tên trên POS" }],
		],
	])(
		"answers an error and no row for %s when the names cannot be read (#5, #11, #17)",
		async (_case, fn, rows) => {
			const names = stubNames(new NamesUnavailableError(new Error("timeout")));
			const answer = await namingRpcClient(answering(rows).inner, names).rpc(
				fn,
				{
					store_ids: [S1],
				},
			);
			expect(answer.data).toBeNull();
			expect(answer.error?.code).toBe(NAMES_UNAVAILABLE_CODE);
			expect(JSON.stringify(answer)).not.toContain("Món cũ");
			expect(JSON.stringify(answer)).not.toContain("@");
			expect(JSON.stringify(answer)).not.toContain("Tên trên POS");
		},
	);

	it("answers an error for store_profiles naming a store the book does not name", async () => {
		const names = stubNames(stubBook().book);
		const answer = await namingRpcClient(
			answering([{ store_id: S2, name: "Tên trên POS" }]).inner,
			names,
		).rpc("store_profiles", { store_ids: [S2] });
		expect(answer.error?.code).toBe(NAMES_UNAVAILABLE_CODE);
		expect(answer.data).toBeNull();
	});
});

// The review's multi-store cases, with a real book over a PostgREST in memory and @fnb/reports' own cards.

const LOGIN = {
	a1: "a1@example.com",
	a2: "a2@example.com",
	b1: "b1@example.com",
	b2: "b2@example.com",
};

function bookOver(logins: readonly string[]): ReportNames {
	const stores: FakeRow[] = [S1, S2].map((id, index) => ({
		id,
		tenant_id: TENANT,
		pos_account_id: ACCOUNT,
		name: `Cửa hàng mẫu ${index + 1}`,
		display_name: null,
	}));
	const rest = createFakeRest(
		{ stores },
		{
			[CASHIER_NUMBERS_FUNCTION]: () => ({
				data: logins.map((login, index) => ({
					cashier_number: index + 1,
					cashier_name: login,
				})),
			}),
		},
	);
	return createReportNames(rest.client);
}

function shiftRow(
	id: string,
	storeId: string,
	login: string,
	flagged: boolean,
): AnalyticsRow<"shift_review"> {
	const day = String(10 + Number(id.replace(/\D/g, "") || "0")).padStart(
		2,
		"0",
	);
	return {
		store_id: storeId,
		shift_id: id,
		shift_external_id: id.toUpperCase(),
		shift_name: "Ca sáng",
		business_date: `2026-10-${day}`,
		cashier_name: login,
		opened_at: `2026-10-${day}T01:00:00Z`,
		closed_at: `2026-10-${day}T08:00:00Z`,
		orders: 100,
		sales_amount: 5_000_000,
		cash_sales_amount: 2_000_000,
		opening_float_amount: 500_000,
		expected_cash_amount: 2_500_000,
		drawer_amount: flagged ? 2_400_000 : 2_500_000,
		variance_amount: flagged ? -100_000 : 0,
		trailing_shifts: 10,
		z_score: 0,
		over_abs_threshold: flagged,
		over_rel_threshold: false,
		over_z_threshold: false,
		flagged,
		reasons: flagged ? ["abs"] : [],
	};
}

async function named(
	rows: readonly AnalyticsRow<"shift_review">[],
	names: ReportNames,
): Promise<AnalyticsRow<"shift_review">[]> {
	const answer = await namingRpcClient(
		answering(rows).inner,
		names,
		() => "vi",
	).rpc("shift_review", { store_ids: [S1, S2] });
	expect(answer.error).toBeNull();
	return answer.data as AnalyticsRow<"shift_review">[];
}

const STORES = [S1, S2].map((id, index) => ({
	id,
	name: `Cửa hàng mẫu ${index + 1}`,
	timeZone: "Asia/Ho_Chi_Minh",
	businessDayStartMinutes: 0,
}));

function cashiersCardOf(rows: readonly unknown[]): CardModel {
	const context: ThemeContext = {
		tenantId: TENANT,
		stores: STORES,
		allStoresSelected: true,
		range: rangeOfPreset("28d", "2026-10-31"),
		sample: false,
		params: {},
		catchUpPending: null,
	};
	return cashiersCard.build({
		context,
		coverage: coverageModel([], context),
		results: themeResultsOf(
			new Map<string, readonly unknown[]>([
				[shiftsCalls.shifts, rows],
				[shiftsCalls.adjustments, []],
			]),
		),
	});
}

function shiftStatsOf(rows: readonly unknown[]): CardModel {
	const context: ReportContext = {
		tenantId: TENANT,
		stores: STORES,
		allStoresSelected: true,
		period: periodContaining("month", "2026-10-15", "2026-10-31"),
		sample: false,
	};
	const card = monthCards.find((candidate) => candidate.id === "shift_stats");
	if (card === undefined) throw new Error("no shift_stats card");
	return card.build({
		context,
		coverage: coverageModel([], context),
		results: {
			rows: (key) =>
				(key === "shifts"
					? rows
					: key === "shiftsPrevious"
						? []
						: undefined) as never,
		},
	});
}

describe("cashier labels across stores in @fnb/reports (#9, #15)", () => {
	it("says each store keeps to its own login, not that every shift shares one", async () => {
		const names = bookOver([LOGIN.a1, LOGIN.b1]);
		const rows = await named(
			[
				shiftRow("s1", S1, LOGIN.a1, false),
				shiftRow("s2", S1, LOGIN.a1, true),
				shiftRow("s3", S2, LOGIN.b1, false),
				shiftRow("s4", S2, LOGIN.b1, false),
			],
			names,
		);
		expect(new Set(rows.map((row) => row.cashier_name))).toEqual(
			new Set(["Thu ngân 1", "Thu ngân 2"]),
		);
		const card = cashiersCardOf(rows);
		expect(card.narrative[0]?.key).toBe(shiftsKeys.cashiers.singlePerStore);
	});

	it("counts two logins at each of two stores as four cashiers", async () => {
		const names = bookOver([LOGIN.a1, LOGIN.b1, LOGIN.a2, LOGIN.b2]);
		const rows = await named(
			[
				shiftRow("s1", S1, LOGIN.a1, true),
				shiftRow("s2", S1, LOGIN.a2, true),
				shiftRow("s3", S1, LOGIN.a2, true),
				shiftRow("s4", S2, LOGIN.b1, false),
				shiftRow("s5", S2, LOGIN.b2, true),
			],
			names,
		);
		const card = cashiersCardOf(rows);
		expect(card.headline.caption?.values.count).toEqual({
			kind: "count",
			value: 4,
		});
	});

	it("names Tháng's most flagged cashier as one person, not two stores' first logins added up", async () => {
		// A's first login 2 flags, B's first login 2 flags, A's second login 3 flags
		const names = bookOver([LOGIN.a1, LOGIN.b1, LOGIN.a2]);
		const rows = await named(
			[
				shiftRow("s1", S1, LOGIN.a1, true),
				shiftRow("s2", S1, LOGIN.a1, true),
				shiftRow("s3", S2, LOGIN.b1, true),
				shiftRow("s4", S2, LOGIN.b1, true),
				shiftRow("s5", S1, LOGIN.a2, true),
				shiftRow("s6", S1, LOGIN.a2, true),
				shiftRow("s7", S1, LOGIN.a2, true),
			],
			names,
		);
		const card = shiftStatsOf(rows);
		expect(card.narrative[0]).toMatchObject({
			key: monthKeys.shifts.main,
			values: {
				cashier: { kind: "text", value: "Thu ngân 3" },
				cashierFlags: { kind: "count", value: 3 },
			},
		});
	});

	it("keeps one label for one login at two stores", async () => {
		const names = bookOver([LOGIN.a1]);
		const rows = await named(
			[
				shiftRow("s1", S1, LOGIN.a1, false),
				shiftRow("s2", S2, LOGIN.a1, false),
			],
			names,
		);
		expect(rows.map((row) => row.cashier_name)).toEqual([
			"Thu ngân 1",
			"Thu ngân 1",
		]);
	});
});

describe("a login first seen after the numbers were read (third review #1)", () => {
	it("lists the rows' logins at their stores, and nothing for a row without both", () => {
		expect(
			loginsOf([
				{ store_id: S1, cashier_name: LOGIN.a1 },
				{ store_id: S2, cashier_name: LOGIN.b1 },
				{ store_id: S1, cashier_name: null },
				{ cashier_name: LOGIN.a2 },
				{ store_id: S2 },
				"not a row",
			]),
		).toEqual([
			{ storeId: S1, login: LOGIN.a1 },
			{ storeId: S2, login: LOGIN.b1 },
		]);
	});

	it("labels a new cashier with the server's number in the same call, never the visible highest + 1", async () => {
		// a manager limited to S1: told a1 1 and a2 2; the tenant gave 3 at a store this member does not read
		let numbered = [
			{ cashier_number: 1, cashier_name: LOGIN.a1 },
			{ cashier_number: 2, cashier_name: LOGIN.a2 },
		];
		let calls = 0;
		const rest = createFakeRest(
			{
				stores: [S1, S2].map((id, index) => ({
					id,
					tenant_id: TENANT,
					pos_account_id: ACCOUNT,
					name: `Cửa hàng mẫu ${index + 1}`,
					display_name: null,
				})),
			},
			{
				[CASHIER_NUMBERS_FUNCTION]: () => {
					calls += 1;
					return { data: numbered };
				},
			},
		);
		const names = createReportNames(rest.client);
		const first = await named([shiftRow("s1", S1, LOGIN.a1, false)], names);
		expect(first.map((row) => row.cashier_name)).toEqual(["Thu ngân 1"]);
		// a new cashier's first shift at S1 is synced; the server numbers it 4 at the next call
		numbered = [...numbered, { cashier_number: 4, cashier_name: LOGIN.b2 }];
		const rows = await named(
			[shiftRow("s2", S1, LOGIN.a2, false), shiftRow("s3", S1, LOGIN.b2, true)],
			names,
		);
		expect(rows.map((row) => row.cashier_name)).toEqual([
			"Thu ngân 2",
			"Thu ngân 4",
		]);
		expect(calls).toBe(2);
	});
});
