import { describe, expect, it } from "vitest";
import {
	ORDER_STAMPS_STATES,
	readOrderingState,
	readOrderStamps,
	readTillBill,
} from "../../src/ordering";

// The iPOS bill step as the customer app reads it (ADR-079): the stamps line of an order on the phone programme and the
// store's step. Equivalence partitions of the states, the boundary of the stamps' count, and malformed answers refused.

describe("readOrderStamps", () => {
	it("is null for an order without the step", () => {
		expect(readOrderStamps(null)).toBeNull();
		expect(readOrderStamps(undefined)).toBeNull();
	});

	it.each(ORDER_STAMPS_STATES)("reads the state %s", (state) => {
		expect(
			readOrderStamps({
				card: "phone",
				member: state !== "not_member",
				state,
				stamps: 0,
			}),
		).toEqual({
			card: "phone",
			member: state !== "not_member",
			state,
			stamps: 0,
		});
	});

	it("reads the stamps credited, and anything not a whole count as none", () => {
		expect(
			readOrderStamps({
				card: "phone",
				member: true,
				state: "credited",
				stamps: 1,
			})?.stamps,
		).toBe(1);
		expect(
			readOrderStamps({
				card: "phone",
				member: true,
				state: "credited",
				stamps: -1,
			})?.stamps,
		).toBe(0);
		expect(
			readOrderStamps({
				card: "phone",
				member: true,
				state: "credited",
				stamps: 1.5,
			})?.stamps,
		).toBe(0);
		expect(
			readOrderStamps({ card: "phone", member: true, state: "credited" })
				?.stamps,
		).toBe(0);
	});

	it("refuses an unknown state or a malformed line", () => {
		expect(() =>
			readOrderStamps({
				card: "phone",
				member: true,
				state: "earned",
				stamps: 1,
			}),
		).toThrow();
		expect(() => readOrderStamps("credited")).toThrow();
		expect(() => readOrderStamps([])).toThrow();
	});
});

describe("the store's step", () => {
	it("is required only when the server says so", () => {
		expect(readTillBill("required")).toBe("required");
		expect(readTillBill("off")).toBe("off");
		expect(readTillBill(undefined)).toBe("off");
		expect(readTillBill("REQUIRED")).toBe("off");
	});

	it("is read with the ordering state, paid at the counter only", () => {
		const state = readOrderingState({
			accepting: true,
			reason: null,
			till_mode: "ipos",
			till_bill: "required",
			order_types: ["takeaway", "delivery"],
			payment_methods: ["counter"],
			opens_at: null,
			closes_at: "2026-12-01T15:00:00Z",
			last_order_at: "2026-12-01T15:00:00Z",
			paused_until: null,
			closure_reason: null,
			closure_ends_on: null,
		});
		expect(state.tillMode).toBe("ipos");
		expect(state.tillBill).toBe("required");
		expect(state.paymentMethods).toEqual(["counter"]);
	});

	it("an answer from before the step reads off", () => {
		const state = readOrderingState({
			accepting: true,
			reason: null,
			till_mode: "native",
			order_types: ["takeaway"],
			payment_methods: ["counter", "vietqr"],
		});
		expect(state.tillBill).toBe("off");
	});
});
