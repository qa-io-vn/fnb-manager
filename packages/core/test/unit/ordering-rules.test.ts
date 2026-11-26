// core:unit/ordering-rules (ADR-058, deep dive 12.2 and 12.3): the price decision table (16 rules), chargeable-price
// partitions and boundaries, the accepting decision table (all-true row, one rule per reason, priorities), staff
// presence at 179/180 s, the last-order cut-off, order-number formatting and line totals at their boundaries.
import { describe, expect, it } from "vitest";
import {
	ACCEPTING_REASONS,
	type AcceptingInput,
	acceptingDecision,
	formatOrderNumber,
	isChargeablePrice,
	lastOrderAt,
	MAX_ONLINE_PRICE,
	type OrderType,
	onlineItemPrice,
	orderLineTotal,
	type PosPrices,
	staffPresent,
} from "../../src/index.js";

// The 16 rules: order type x store takeaway x item takeaway x store list (item list 30,000 throughout). The same
// rows are P1..P8 of pgtap:260_online_menu, so the SQL rule is checked against this oracle.
const PRICE_RULES: readonly [
	string,
	PosPrices,
	{ table: number; takeaway: number },
][] = [
	[
		"P1",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: 32000,
			storeListPrice: 35000,
			storeTakeawayPrice: 41000,
		},
		{ table: 35000, takeaway: 41000 },
	],
	[
		"P2",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: 32000,
			storeListPrice: null,
			storeTakeawayPrice: 41000,
		},
		{ table: 30000, takeaway: 41000 },
	],
	[
		"P3",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: null,
			storeListPrice: 35000,
			storeTakeawayPrice: 41000,
		},
		{ table: 35000, takeaway: 41000 },
	],
	[
		"P4",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: null,
			storeListPrice: null,
			storeTakeawayPrice: 41000,
		},
		{ table: 30000, takeaway: 41000 },
	],
	[
		"P5",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: 32000,
			storeListPrice: 35000,
			storeTakeawayPrice: null,
		},
		{ table: 35000, takeaway: 32000 },
	],
	[
		"P6",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: 32000,
			storeListPrice: null,
			storeTakeawayPrice: null,
		},
		{ table: 30000, takeaway: 32000 },
	],
	[
		"P7",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: null,
			storeListPrice: 35000,
			storeTakeawayPrice: null,
		},
		{ table: 35000, takeaway: 35000 },
	],
	[
		"P8",
		{
			itemListPrice: 30000,
			itemTakeawayPrice: null,
			storeListPrice: null,
			storeTakeawayPrice: null,
		},
		{ table: 30000, takeaway: 30000 },
	],
];

describe("onlineItemPrice: the price decision table", () => {
	for (const [label, prices, expected] of PRICE_RULES) {
		for (const type of ["table", "takeaway"] as const) {
			it(`${label} ${type} -> ${expected[type]}`, () => {
				expect(onlineItemPrice(prices, type)).toBe(expected[type]);
			});
		}
	}

	it("delivery takes the takeaway price", () => {
		const [, prices, expected] = PRICE_RULES[0] ?? [];
		expect(prices && onlineItemPrice(prices, "delivery")).toBe(
			expected?.takeaway,
		);
	});

	it("no POS price at all gives null for every type", () => {
		const none: PosPrices = {
			itemListPrice: null,
			itemTakeawayPrice: null,
			storeListPrice: null,
			storeTakeawayPrice: null,
		};
		for (const type of ["table", "takeaway", "delivery"] as OrderType[]) {
			expect(onlineItemPrice(none, type)).toBeNull();
		}
	});

	it("a store list price of 0 is a price (and not chargeable)", () => {
		const prices: PosPrices = {
			itemListPrice: 30000,
			itemTakeawayPrice: null,
			storeListPrice: 0,
			storeTakeawayPrice: null,
		};
		expect(onlineItemPrice(prices, "table")).toBe(0);
		expect(isChargeablePrice(onlineItemPrice(prices, "table"))).toBe(false);
	});
});

describe("isChargeablePrice: partitions and boundaries", () => {
	it.each([
		[null, false],
		[undefined, false],
		[-1, false],
		[0, false],
		[1, true],
		[45000, true],
		[45000.5, false],
		[MAX_ONLINE_PRICE, true],
		[MAX_ONLINE_PRICE + 1, false],
		[Number.NaN, false],
		[Number.POSITIVE_INFINITY, false],
	])("%s -> %s", (price, expected) => {
		expect(isChargeablePrice(price)).toBe(expected);
	});
});

const ALL_TRUE: AcceptingInput = {
	enabled: true,
	hoursKnown: true,
	closedToday: false,
	paused: false,
	openNow: true,
	beforeLastOrder: true,
	staffPresent: true,
	underWaitingLimit: true,
};

describe("acceptingDecision: the accepting decision table", () => {
	it("the all-true row accepts", () => {
		expect(acceptingDecision(ALL_TRUE)).toEqual({
			accepting: true,
			reason: null,
		});
	});

	const ONE_FAILING: readonly [string, Partial<AcceptingInput>][] = [
		["ordering_off", { enabled: false }],
		["hours_unknown", { hoursKnown: false }],
		["closed_today", { closedToday: true }],
		["paused", { paused: true }],
		["closed_now", { openNow: false }],
		["last_orders_passed", { beforeLastOrder: false }],
		["no_staff_online", { staffPresent: false }],
		["busy", { underWaitingLimit: false }],
	];

	for (const [reason, change] of ONE_FAILING) {
		it(`one failing condition: ${reason}`, () => {
			expect(acceptingDecision({ ...ALL_TRUE, ...change })).toEqual({
				accepting: false,
				reason,
			});
		});
	}

	it("lists every reason once, in the order of the table", () => {
		expect(ONE_FAILING.map(([reason]) => reason)).toEqual([
			...ACCEPTING_REASONS,
		]);
	});

	it("names the earliest reason when every condition fails", () => {
		const allFailing: AcceptingInput = {
			enabled: false,
			hoursKnown: false,
			closedToday: true,
			paused: true,
			openNow: false,
			beforeLastOrder: false,
			staffPresent: false,
			underWaitingLimit: false,
		};
		expect(acceptingDecision(allFailing).reason).toBe("ordering_off");
	});

	it.each([
		[{ closedToday: true, paused: true }, "closed_today"],
		[{ paused: true, openNow: false }, "paused"],
		[{ beforeLastOrder: false, staffPresent: false }, "last_orders_passed"],
		[{ staffPresent: false, underWaitingLimit: false }, "no_staff_online"],
	] as const)("priority %j -> %s", (change, reason) => {
		expect(acceptingDecision({ ...ALL_TRUE, ...change }).reason).toBe(reason);
	});
});

describe("staffPresent: 179 s fresh, 180 s stale", () => {
	const now = new Date("2026-11-25T03:00:00Z");
	it.each([
		[0, true],
		[179_000, true],
		[179_999, true],
		[180_000, false],
		[-1, false],
	])("a poll %i ms ago -> %s", (age, expected) => {
		expect(staffPresent(new Date(now.getTime() - age), now)).toBe(expected);
	});
});

describe("lastOrderAt", () => {
	const closes = new Date("2026-11-25T15:00:00Z");
	it("30 minutes before closing", () => {
		expect(lastOrderAt(closes, 30).toISOString()).toBe(
			"2026-11-25T14:30:00.000Z",
		);
	});
	it.each([0, 120])("accepts %i minutes", (minutes) => {
		expect(() => lastOrderAt(closes, minutes)).not.toThrow();
	});
	it.each([-1, 121, 1.5])("refuses %s minutes", (minutes) => {
		expect(() => lastOrderAt(closes, minutes)).toThrow(RangeError);
	});
});

describe("formatOrderNumber", () => {
	it.each([
		[1, "#001"],
		[7, "#007"],
		[99, "#099"],
		[999, "#999"],
		[1000, "#1000"],
		[12345, "#12345"],
	])("%i -> %s", (orderNo, expected) => {
		expect(formatOrderNumber(orderNo)).toBe(expected);
	});
	it.each([0, -1, 1.5])("refuses %s", (orderNo) => {
		expect(() => formatOrderNumber(orderNo)).toThrow(RangeError);
	});
});

describe("orderLineTotal: quantity boundaries", () => {
	it.each([
		[1, 30000, 0, 30000],
		[2, 30000, 5000, 70000],
		[20, 30000, 0, 600000],
	])("%i x (%i + %i) = %i", (quantity, unit, options, expected) => {
		expect(orderLineTotal(quantity, unit, options)).toBe(expected);
	});
	it.each([0, 21, 1.5, -1])("refuses quantity %s", (quantity) => {
		expect(() => orderLineTotal(quantity, 30000, 0)).toThrow(RangeError);
	});
	it("refuses a price with a fraction", () => {
		expect(() => orderLineTotal(1, 30000.5, 0)).toThrow(RangeError);
	});
});
