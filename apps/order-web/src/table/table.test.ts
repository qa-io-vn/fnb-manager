import type { TableTab, TabRound } from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import {
	calledText,
	reasonKey,
	roundHeadline,
	roundState,
	stepTimes,
	tabDishes,
	tableEntryFrom,
	tabTotals,
} from "./table";

// Table mode's logic: the card's link (equivalence partitions and the token's length bounds), the round's steps (each
// status), the table's tab added up (two phones and the counter) and the words of a call (each reason, none).

const TOKEN = "a".repeat(22);

describe("tableEntryFrom", () => {
	it.each([
		["a card's link", "s1", `?t=${TOKEN}`, { store: "s1", token: TOKEN }],
		[
			"a token of 16",
			"s1",
			`?t=${"b".repeat(16)}`,
			{ store: "s1", token: "b".repeat(16) },
		],
		[
			"a token of 64",
			"s1",
			`?t=${"c".repeat(64)}`,
			{ store: "s1", token: "c".repeat(64) },
		],
		[
			"a token of 15",
			"s1",
			`?t=${"d".repeat(15)}`,
			{ store: "s1", token: null },
		],
		[
			"a token of 65",
			"s1",
			`?t=${"e".repeat(65)}`,
			{ store: "s1", token: null },
		],
		[
			"a token with a dot",
			"s1",
			`?t=${"f".repeat(20)}.x`,
			{ store: "s1", token: null },
		],
		["no token (a reload)", "s1", "", { store: "s1", token: null }],
		["a bad store", "a/b", `?t=${TOKEN}`, null],
		["no store", undefined, `?t=${TOKEN}`, null],
	] as const)("%s", (_name, store, search, entry) => {
		expect(tableEntryFrom(store, search)).toEqual(entry);
	});
});

describe("roundState", () => {
	it.each([
		["accepted", "placed"],
		["awaiting_payment", "placed"],
		["preparing", "preparing"],
		["ready", "serving"],
		["serving", "serving"],
		["completed", "completed"],
	] as const)("%s → %s", (status, step) => {
		expect(roundState(status)).toMatchObject({ kind: "step", step });
	});
	it.each(["cancelled", "delivery_failed"] as const)(
		"%s is cancelled",
		(status) => {
			expect(roundState(status)).toEqual({ kind: "cancelled" });
		},
	);
});

// the headline of a round's page (regression: it said the kitchen had the order while nobody at the shop had taken it
// on). Equivalence partitions of the order's state: not yet taken on (sent), taken on up to done (the shop has it),
// ended without being served (cancelled); every state the server knows is in one of them.
describe("roundHeadline", () => {
	it.each([
		["awaiting_payment", "table.round.sent"],
		["accepted", "table.round.sent"],
		["preparing", "table.round.received"],
		["ready", "table.round.received"],
		["serving", "table.round.received"],
		["out_for_delivery", "table.round.received"],
		["completed", "table.round.received"],
		["cancelled", "table.round.cancelledTitle"],
		["delivery_failed", "table.round.cancelledTitle"],
	] as const)("%s → %s", (status, key) => {
		expect(roundHeadline(status)).toBe(key);
	});

	it("says sent exactly while the first step is the one reached", () => {
		for (const status of [
			"awaiting_payment",
			"accepted",
			"preparing",
			"ready",
			"serving",
			"completed",
		] as const) {
			const state = roundState(status);
			const first = state.kind === "step" && state.index === 0;
			expect(roundHeadline(status) === "table.round.sent").toBe(first);
		}
	});
});

const line = (name: string, quantity: number, options: string[] = []) => ({
	itemName: name,
	itemNameEn: null,
	sizeLabel: null,
	sizeLabelEn: null,
	quantity,
	options: options.map((option) => ({ name: option, nameEn: null })),
});
const round = (overrides: Partial<TabRound>): TabRound => ({
	orderNo: 1,
	status: "preparing",
	paid: false,
	placedAt: "2026-12-06T12:00:00Z",
	total: 100000,
	mine: false,
	lines: [],
	...overrides,
});

describe("the table's tab", () => {
	const tab: TableTab = {
		label: "Bàn 5",
		area: null,
		rounds: [
			// the server answers the latest first: the tab adds up in the order ordered
			round({
				orderNo: 3,
				placedAt: "2026-12-06T12:20:00Z",
				total: 50000,
				paid: true,
				lines: [line("Ốc hương", 1, ["Xào bơ"])],
			}),
			round({
				orderNo: 2,
				placedAt: "2026-12-06T12:10:00Z",
				total: 120000,
				mine: true,
				lines: [line("Ốc hương", 2, ["Xào bơ"]), line("Ốc hương", 1)],
			}),
			round({
				orderNo: 1,
				placedAt: "2026-12-06T12:00:00Z",
				total: 90000,
				lines: [line("Sò điệp", 3)],
			}),
		],
		total: 260000,
		unpaid: 210000,
		call: null,
	};
	it("adds the same dish with the same choices across rounds and phones", () => {
		expect(
			tabDishes(tab).map((dish) => [
				dish.line.itemName,
				dish.line.options.length,
				dish.quantity,
				dish.rounds,
			]),
		).toEqual([
			["Sò điệp", 0, 3, [1]],
			["Ốc hương", 1, 3, [2, 3]],
			["Ốc hương", 0, 1, [2]],
		]);
	});
	it("keeps a running total and what is left to pay", () => {
		expect(tabTotals(tab)).toEqual({
			total: 260000,
			unpaid: 210000,
			rounds: 3,
			mine: 1,
		});
	});
	it("an empty table has nothing", () => {
		expect(tabDishes({ ...tab, rounds: [] })).toEqual([]);
		expect(tabTotals({ ...tab, rounds: [] })).toEqual({
			total: 0,
			unpaid: 0,
			rounds: 0,
			mine: 0,
		});
	});
});

describe("call words", () => {
	const t = (
		key: string,
		values?: Readonly<Record<string, string | number>>,
	) =>
		values === undefined ? key : `${key}(${Object.values(values).join("|")})`;
	it("names each reason by its key", () => {
		expect(reasonKey("bill")).toBe("table.call.reason.bill");
		expect(reasonKey(null)).toBe("table.call.reason.none");
	});
	it("says the reasons with the bill first", () => {
		expect(calledText(["ice", "bill"], t)).toBe(
			"table.call.called(table.call.reason.bill, table.call.reason.ice)",
		);
	});
	it("says a call without a reason plainly", () => {
		expect(calledText([], t)).toBe("table.call.calledPlain");
	});
});

describe("stepTimes", () => {
	const order = {
		placedAt: "2026-12-06T12:00:00Z",
		acceptedAt: "2026-12-06T12:00:01Z",
		preparingAt: "2026-12-06T12:03:00Z",
		doneAt: null,
		completedAt: null,
	};
	it("gives the times of the steps passed only", () => {
		expect(stepTimes({ ...order, status: "preparing" })).toEqual({
			placed: "2026-12-06T12:00:01Z",
			preparing: "2026-12-06T12:03:00Z",
			serving: null,
			completed: null,
		});
	});
	it("a cancelled round has no step", () => {
		expect(stepTimes({ ...order, status: "cancelled" }).placed).toBeNull();
	});
});
