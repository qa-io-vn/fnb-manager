import { describe, expect, it } from "vitest";
import { cardCodes } from "../manager/qr-page";
import type { Order } from "../orders/types";
import { tableBillTicketOf } from "../print/ticket";
import {
	type BillOrder,
	notPayableReason,
	payableIds,
	reasonsOf,
	settleKey,
	settlePayments,
	sortCalls,
	splitParts,
	type TableBill,
	toggleRound,
	totalOf,
} from "./table-bill";

// counter:unit/table-bill (phase 2E, design proposal 2.4): the table bill's maths (equivalence classes of payable
// rounds, boundaries of whole đồng), the pick-rounds split (decision table: nothing chosen, one payment, two payments
// with an empty side), the request key a retry keeps, the order of calls (the bill first, then the oldest), the
// printed bill and the codes a table card prints for each QR target.

function round(id: string, overrides: Partial<BillOrder> = {}): BillOrder {
	return {
		id,
		order_no: Number(id.replace(/\D/g, "")) || 1,
		display_no: `#${id}`,
		business_date: "2026-12-06",
		source: "customer_app",
		type: "table",
		table: { id: "t5", label: "Bàn 5" },
		pickup_at: null,
		status: "serving",
		payment_status: "unpaid",
		payment_method: null,
		version: 1,
		subtotal: 60_000,
		discount_amount: 0,
		total: 60_000,
		note: null,
		placed_at: "2026-12-06T03:00:00Z",
		accepted_at: null,
		preparing_at: null,
		done_at: null,
		completed_at: null,
		paid_at: null,
		cancelled_at: null,
		cancel_reason: null,
		channel: "web",
		lines: [
			{
				line_no: 1,
				item_id: "i",
				size_id: "s",
				item_name: "Cà phê sữa",
				size_label: null,
				quantity: 2,
				unit_price: 30_000,
				options: [],
				options_amount: 0,
				line_total: 60_000,
				counts_for_stamps: true,
				note: null,
			},
		],
		payable: true,
		...overrides,
	} as BillOrder;
}

function bill(orders: BillOrder[]): TableBill {
	return {
		table: { id: "t5", label: "Bàn 5", area: null },
		orders,
		total: orders.reduce((sum, order) => sum + order.total, 0),
		unpaid: orders
			.filter((order) => order.payable)
			.reduce((sum, order) => sum + order.total, 0),
		paid: orders
			.filter((order) => order.payment_status === "paid")
			.reduce((sum, order) => sum + order.total, 0),
		call: null,
		shift_open: true,
	};
}

const three = bill([
	round("r1", { total: 60_000 }),
	round("r2", { total: 45_000, channel: "zalo" }),
	round("r3", { total: 15_000, channel: null }),
]);

describe("the table bill's maths", () => {
	it("ticks every payable round and adds them to the đồng", () => {
		expect(payableIds(three)).toEqual(["r1", "r2", "r3"]);
		expect(totalOf(three, payableIds(three))).toBe(120_000);
	});

	it.each([
		[["r1"], 60_000],
		[["r2", "r3"], 60_000],
		[[], 0],
		[["unknown"], 0],
	])("rounds %o come to %i", (ids, amount) => {
		expect(totalOf(three, ids)).toBe(amount);
	});

	it("never counts a round that cannot be paid here, even when chosen", () => {
		const mixed = bill([
			round("r1", { total: 50_000 }),
			round("r2", { payable: false, payment_status: "paid", total: 70_000 }),
		]);
		expect(totalOf(mixed, ["r1", "r2"])).toBe(50_000);
		expect(payableIds(mixed)).toEqual(["r1"]);
	});

	it.each([
		[{ payable: true }, null],
		[{ payable: false, payment_status: "paid" as const }, "paid"],
		[{ payable: false, till_bill_required: true }, "till"],
		[{ payable: false, total: 0 }, "zero"],
		[{ payable: false }, "other"],
	])("a round %o is not payable because %s", (overrides, reason) => {
		expect(notPayableReason(round("r", overrides))).toBe(reason);
	});

	it("keeps 1 đồng and 100 000 000 đồng exact (the server's bounds)", () => {
		const edges = bill([
			round("a", { total: 1 }),
			round("b", { total: 99_999_999 }),
		]);
		expect(totalOf(edges, ["a", "b"])).toBe(100_000_000);
	});
});

describe("picking rounds", () => {
	it("ticks and unticks a payable round, never a round that cannot be paid", () => {
		const mixed = bill([
			round("r1"),
			round("r2", { payable: false, payment_status: "paid" }),
		]);
		const none = new Set<string>();
		expect([...toggleRound(mixed, none, "r1")]).toEqual(["r1"]);
		expect([...toggleRound(mixed, new Set(["r1"]), "r1")]).toEqual([]);
		expect([...toggleRound(mixed, none, "r2")]).toEqual([]);
		expect([...toggleRound(mixed, none, "ghost")]).toEqual([]);
	});

	it("keeps the bill's order in each side of a split", () => {
		expect(
			splitParts(three, new Set(["r3", "r1", "r2"]), new Set(["r2"])),
		).toEqual({ first: ["r1", "r3"], second: ["r2"] });
	});
});

describe("the payments sent (decision table)", () => {
	const all = new Set(["r1", "r2", "r3"]);
	it("nothing chosen: nothing to send", () => {
		expect(settlePayments(three, new Set(), null, "cash")).toBeNull();
	});

	it("one payment: the chosen rounds' total, without naming rounds", () => {
		expect(settlePayments(three, all, null, "card")).toEqual({
			orders: ["r1", "r2", "r3"],
			payments: [{ method: "card", amount: 120_000 }],
		});
	});

	it("a subset in one payment: only those rounds", () => {
		expect(settlePayments(three, new Set(["r2"]), null, "cash")).toEqual({
			orders: ["r2"],
			payments: [{ method: "cash", amount: 45_000 }],
		});
	});

	it("two payments: each names its rounds and their exact total", () => {
		expect(
			settlePayments(
				three,
				all,
				{ second: new Set(["r2"]), methods: ["cash", "card"] },
				"cash",
			),
		).toEqual({
			orders: ["r1", "r3", "r2"],
			payments: [
				{ method: "cash", amount: 75_000, orders: ["r1", "r3"] },
				{ method: "card", amount: 45_000, orders: ["r2"] },
			],
		});
	});

	it.each([
		["the second side empty", new Set<string>()],
		["the first side empty", new Set(["r1", "r2", "r3"])],
	])("a split with %s cannot be sent", (_, second) => {
		expect(
			settlePayments(three, all, { second, methods: ["cash", "cash"] }, "cash"),
		).toBeNull();
	});

	it("the two payments always add up to the chosen total", () => {
		const request = settlePayments(
			three,
			all,
			{ second: new Set(["r1"]), methods: ["card", "cash"] },
			"cash",
		);
		expect(
			request?.payments.reduce((sum, payment) => sum + payment.amount, 0),
		).toBe(totalOf(three, all));
	});
});

describe("the request key a retry keeps", () => {
	it("is the same for the same request in any order, and differs when anything changes", () => {
		const a = settleKey("t5", {
			orders: ["r1", "r2"],
			payments: [{ method: "cash", amount: 105_000 }],
		});
		expect(
			settleKey("t5", {
				orders: ["r2", "r1"],
				payments: [{ method: "cash", amount: 105_000 }],
			}),
		).toBe(a);
		expect(
			settleKey("t5", {
				orders: ["r1", "r2"],
				payments: [{ method: "card", amount: 105_000 }],
			}),
		).not.toBe(a);
		expect(
			settleKey("t6", {
				orders: ["r1", "r2"],
				payments: [{ method: "cash", amount: 105_000 }],
			}),
		).not.toBe(a);
	});
});

describe("the order of calls", () => {
	const call = (
		label: string,
		at: string,
		reasons: ("bill" | "ice" | "clear" | "tableware" | "other")[] = [],
	) => ({ label, called_at: at, reasons });
	it("lists the calls asking for the bill first, then the oldest, then by label", () => {
		const sorted = sortCalls([
			call("Bàn 1", "2026-12-06T03:00:00Z", ["ice"]),
			call("Bàn 2", "2026-12-06T03:05:00Z", ["ice", "bill"]),
			call("Bàn 3", "2026-12-06T02:59:00Z"),
			call("Bàn 4", "2026-12-06T03:01:00Z", ["bill"]),
			call("Bàn 0", "2026-12-06T02:59:00Z"),
		]);
		expect(sorted.map((one) => one.label)).toEqual([
			"Bàn 4",
			"Bàn 2",
			"Bàn 0",
			"Bàn 3",
			"Bàn 1",
		]);
	});

	it("shows a call's reasons with Tính tiền first, each once, unknown words dropped", () => {
		expect(
			reasonsOf({
				reasons: ["ice", "bill", "ice", "nonsense" as "other", "other"],
			}),
		).toEqual(["bill", "ice", "other"]);
		expect(reasonsOf({})).toEqual([]);
		expect(reasonsOf(null)).toEqual([]);
	});
});

describe("the printed table bill", () => {
	const t = (key: string, params?: Record<string, string | number>) =>
		params === undefined ? key : `${key} ${JSON.stringify(params)}`;
	it("prints the chosen payable rounds with their numbers, the Web tag and one total", () => {
		const mixed = bill([
			round("r1", { total: 60_000 }),
			round("r2", { total: 45_000, channel: "zalo" }),
			round("r3", { payable: false, payment_status: "paid", total: 15_000 }),
		]);
		const ticket = tableBillTicketOf(
			mixed,
			["r1", "r2", "r3"],
			{
				brand: "",
				store: "Quán thử",
				printedAt: new Date("2026-12-06T04:00:00Z"),
			},
			t,
		);
		const text = ticket.lines.map((line) => line.text);
		expect(text[0]).toBe("Quán thử");
		expect(text).toContain("Bàn 5");
		expect(text.some((line) => line.startsWith("#r1 · order.webTag"))).toBe(
			true,
		);
		expect(
			text.some((line) => line.startsWith("#r2 ·") && !line.includes("webTag")),
		).toBe(true);
		expect(text.some((line) => line.startsWith("#r3"))).toBe(false);
		expect(text).toContain("order.total: 105.000đ");
	});
	it("says the shop's name once when the store carries the brand's own name", () => {
		const ticket = tableBillTicketOf(
			bill([round("r1", { total: 60_000 })]),
			["r1"],
			{
				brand: "Quán thử",
				store: "Quán thử",
				printedAt: new Date("2026-12-06T04:00:00Z"),
			},
			t,
		);
		const text = ticket.lines.map((line) => line.text);
		expect(text.filter((line) => line === "Quán thử")).toEqual(["Quán thử"]);
		expect(text[1]).toBe("Bàn 5");
	});
});

describe("the codes a table card prints (O-2)", () => {
	const links = {
		link: "https://zalo.example/t",
		web_link: "https://order.example/#/s/x?t=1",
	};
	it.each([
		["zalo", ["zalo"]],
		["web", ["web"]],
		["both", ["zalo", "web"]],
	] as const)("for %s: %o", (target, kinds) => {
		expect(cardCodes(links, target).map((code) => code.kind)).toEqual(kinds);
	});

	it("leaves out a link that is missing", () => {
		expect(cardCodes({ link: null, web_link: links.web_link }, "both")).toEqual(
			[{ kind: "web", link: links.web_link }],
		);
		expect(cardCodes({ link: links.link, web_link: null }, "web")).toEqual([]);
	});
});

// a type check that the bill's rounds are orders the rest of the counter reads
const _asOrder: Order = round("x");
void _asOrder;
