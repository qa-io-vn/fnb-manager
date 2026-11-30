import { describe, expect, it } from "vitest";
import {
	orderOf,
	savedBillOf,
	tillBillOf,
	tillOrderOf,
} from "../test/board-fixture";
import {
	boardChip,
	cardMode,
	deliveryCardFirst,
	doorPayment,
	editDay,
	editOffered,
	gateOf,
	hasTillBill,
	parseTotal,
	payableNow,
	signedVnd,
	tillPayMethods,
	totalText,
	typedBillNo,
} from "./till-bill-view";
import type { Money, OrderStatus } from "./types";

// counter:unit/till-bill-view (ADR-079, Design 1): what the counter's screens of the iPOS bill step decide.
// - decision table of the board's chip: state (Mới, Đang pha, Sẵn sàng, Đang giao, closed) × bill (none, missing,
//   later, saved) → none, "Chưa nhập iPOS" or "HĐ #…";
// - decision table of the gate: type × state × bill → "Bắt đầu giao" for a ready delivery, "Hoàn thành" for a ready
//   or serving takeaway, nothing once saved or released, nothing for an order without the step;
// - state transitions of the card: the form until saved (also released), the saved bill, the form again while editing,
//   nothing for an order that ended unsold without a number;
// - boundary values of the edit window: a millisecond before editable_until (staff edit), at it and after (managers
//   only), never on an order that ended unsold; the day it names;
// - equivalence partitions of a typed total: grouped with dots, spaces, commas, "đ", plain digits (valid); letters, a
//   sign, a decimal part, a misplaced group, nothing, beyond a safe integer (invalid); the sign of a difference;
// - Design 1's layout and the door: the delivery card first only once a delivery of the step left; "Thu tiền" on a
//   delivery of the step only once it is on its way; the methods by type; the money taken read from the payments.

describe("the board's chip", () => {
	const cases: readonly [
		OrderStatus,
		"none" | "missing" | "later" | "saved",
		string | null,
	][] = [
		["accepted", "missing", null],
		["accepted", "saved", null],
		["preparing", "missing", "missing"],
		["preparing", "later", "missing"],
		["preparing", "saved", "saved:001234"],
		["ready", "missing", "missing"],
		["out_for_delivery", "later", "missing"],
		["out_for_delivery", "saved", "saved:001234"],
		["completed", "saved", null],
		["cancelled", "missing", null],
		["delivery_failed", "saved", null],
		["preparing", "none", null],
	];
	it.each(cases)("%s with a bill %s shows %s", (status, bill, expected) => {
		const order =
			bill === "none"
				? orderOf("o", status)
				: tillOrderOf("o", status, {
						till_bill:
							bill === "saved"
								? savedBillOf()
								: tillBillOf({
										state: bill,
										later:
											bill === "later"
												? {
														by: "m",
														by_name: "Quản lý mẫu",
														at: "2026-11-28T07:00:00Z",
														reason: "iPOS lỗi",
													}
												: null,
									}),
					});
		const chip = boardChip(order);
		expect(
			chip === null
				? null
				: chip.kind === "saved"
					? `saved:${chip.billNo}`
					: chip.kind,
		).toBe(expected);
	});
});

describe("the gate", () => {
	it.each([
		["delivery", "ready", "missing", "delivery"],
		["delivery", "ready", "later", null],
		["delivery", "ready", "saved", null],
		["delivery", "preparing", "missing", null],
		["delivery", "out_for_delivery", "missing", null],
		["takeaway", "ready", "missing", "takeaway"],
		["takeaway", "serving", "missing", "takeaway"],
		["takeaway", "ready", "saved", null],
		["takeaway", "preparing", "missing", null],
	] as const)("%s %s with a bill %s: %s", (type, status, bill, expected) => {
		const order = tillOrderOf("o", status, {
			type,
			till_bill: bill === "saved" ? savedBillOf() : tillBillOf({ state: bill }),
		});
		expect(gateOf(order)).toBe(expected);
	});

	it("never holds an order without the step (regression)", () => {
		expect(gateOf(orderOf("o", "ready", { type: "delivery" }))).toBeNull();
		expect(gateOf(orderOf("o", "ready", { type: "takeaway" }))).toBeNull();
		expect(hasTillBill(orderOf("o", "ready"))).toBe(false);
	});
});

describe("the card's mode", () => {
	it("is the form until a number is saved, released or not", () => {
		expect(cardMode(tillOrderOf("o", "preparing"), false)).toBe("form");
		expect(
			cardMode(
				tillOrderOf("o", "out_for_delivery", {
					till_bill: tillBillOf({ state: "later" }),
				}),
				false,
			),
		).toBe("form");
	});
	it("is the saved bill once saved, and the form again while editing", () => {
		const order = tillOrderOf("o", "ready", { till_bill: savedBillOf() });
		expect(cardMode(order, false)).toBe("saved");
		expect(cardMode(order, true)).toBe("form");
	});
	it("shows a cancelled or failed order's saved bill read-only, and nothing without a number", () => {
		for (const status of ["cancelled", "delivery_failed"] as const) {
			expect(
				cardMode(tillOrderOf("o", status, { till_bill: savedBillOf() }), true),
			).toBe("saved");
			expect(cardMode(tillOrderOf("o", status), false)).toBe("none");
		}
	});
	it("is nothing for an order without the step", () => {
		expect(cardMode(orderOf("o", "ready"), false)).toBe("none");
		expect(
			cardMode(tillOrderOf("o", "ready", { till_bill: null }), false),
		).toBe("none");
	});
});

describe("the edit window", () => {
	const bill = savedBillOf();
	const end = Date.parse(bill.editable_until);
	it("lets staff edit until the instant before its end, then managers only", () => {
		const order = tillOrderOf("o", "ready", { till_bill: bill });
		expect(editOffered(order, bill, false, end - 1)).toBe(true);
		expect(editOffered(order, bill, false, end)).toBe(false);
		expect(editOffered(order, bill, false, end + 1)).toBe(false);
		expect(editOffered(order, bill, true, end)).toBe(true);
		expect(editOffered(order, bill, true, end + 86_400_000)).toBe(true);
	});
	it("never offers an edit on an order that ended unsold", () => {
		for (const status of ["cancelled", "delivery_failed"] as const)
			expect(editOffered(tillOrderOf("o", status), bill, true, end - 1)).toBe(
				false,
			);
	});
	it("names the business day in Vietnam time", () => {
		expect(editDay("2026-11-28T17:00:00Z")).toBe("28/11");
		expect(editDay("2026-12-31T17:00:00Z")).toBe("31/12");
	});
});

describe("a typed total", () => {
	it.each([
		["75.000", 75_000],
		["75 000", 75_000],
		["75,000", 75_000],
		["75000", 75_000],
		["75.000đ", 75_000],
		["75.000 ₫", 75_000],
		["1.000.000", 1_000_000],
		["0", 0],
		[" 29.000 ", 29_000],
	])("reads %j as %d", (text, value) => {
		expect(parseTotal(text)).toBe(value);
	});
	it.each([
		"",
		" ",
		"abc",
		"-1000",
		"+1000",
		"75.5",
		"7.50.00",
		"75..000",
		"1e5",
		"99999999999999999999",
	])("refuses %j", (text) => {
		expect(parseTotal(text)).toBeNull();
	});
	it("writes a total grouped with dots and a difference with its sign", () => {
		expect(totalText(75_000)).toBe("75.000");
		expect(totalText(999)).toBe("999");
		expect(totalText(100_000_000)).toBe("100.000.000");
		expect(signedVnd(-5_000)).toBe("−5.000đ");
		expect(signedVnd(1_001)).toBe("+1.001đ");
		expect(signedVnd(0)).toBe("0đ");
	});
	it("keeps a bill number as printed, only the spaces at either end dropped", () => {
		expect(typedBillNo(" 001234 ")).toBe("001234");
		expect(typedBillNo("00 12")).toBe("00 12");
	});
});

describe("Design 1's layout and the door", () => {
	it("puts the delivery card first only once a delivery of the step left; any other delivery keeps it first", () => {
		for (const status of ["accepted", "preparing", "ready"] as const)
			expect(deliveryCardFirst(tillOrderOf("o", status))).toBe(false);
		for (const status of [
			"out_for_delivery",
			"completed",
			"delivery_failed",
		] as const)
			expect(deliveryCardFirst(tillOrderOf("o", status))).toBe(true);
		expect(deliveryCardFirst(orderOf("o", "ready", { type: "delivery" }))).toBe(
			true,
		);
		expect(
			deliveryCardFirst(tillOrderOf("o", "ready", { type: "takeaway" })),
		).toBe(false);
	});
	it("offers 'Thu tiền' on a delivery of the step only at the door", () => {
		expect(payableNow(tillOrderOf("o", "ready"))).toBe(false);
		expect(payableNow(tillOrderOf("o", "preparing"))).toBe(false);
		expect(payableNow(tillOrderOf("o", "out_for_delivery"))).toBe(true);
		expect(payableNow(tillOrderOf("o", "ready", { type: "takeaway" }))).toBe(
			true,
		);
		expect(payableNow(orderOf("o", "ready", { type: "delivery" }))).toBe(true);
	});
	it("takes cash or a transfer at the door, a card too at the counter", () => {
		expect(tillPayMethods({ type: "delivery" })).toEqual(["cash", "transfer"]);
		expect(tillPayMethods({ type: "takeaway" })).toEqual([
			"cash",
			"card",
			"transfer",
		]);
	});
	it("reads the money taken from the last payment that went through", () => {
		const money = (payments: Money["payments"]): Money => ({
			paid: 0,
			refunded: 0,
			refund_open: 0,
			payments,
			refunds: [],
		});
		const pay = (method: string, status: string) => ({
			id: method + status,
			method,
			amount: 29_000,
			status,
			settled_at: null,
		});
		expect(doorPayment({})).toBeNull();
		expect(doorPayment({ money: money([pay("cash", "voided")]) })).toBeNull();
		expect(
			doorPayment({
				money: money([pay("cash", "voided"), pay("transfer", "succeeded")]),
			}),
		).toEqual({ method: "transfer", amount: 29_000 });
		expect(doorPayment({ money: money([pay("card", "succeeded")]) })).toEqual({
			method: "card",
			amount: 29_000,
		});
		// an unknown method is said as cash, never dropped
		expect(doorPayment({ money: money([pay("other", "succeeded")]) })).toEqual({
			method: "cash",
			amount: 29_000,
		});
	});
});
