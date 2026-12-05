import { canCancel, isTerminal, orderStage, pageVisible } from "@fnb/ordering";
import {
	ORDER_STATUSES,
	type Order,
	type OrderStatus,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";

// The status page (#/don/<id>) as a web guest's delivery lives it: a state-transition table of the delivery's statuses
// (placed → preparing → ready → on its way → delivered, or cancelled or failed), with what the page offers in each:
// whether it still polls (open orders only, and only while the page is on show), and whether "Huỷ đơn" is offered
// (only before the shop starts: accepted and unpaid; a delivery is paid to the shipper, so it is unpaid until then).

function delivery(status: OrderStatus): Order {
	return {
		type: "delivery",
		status,
		paymentStatus: "unpaid",
		paymentMethod: "counter",
	} as unknown as Order;
}

const TRANSITIONS: readonly (readonly [
	OrderStatus,
	string,
	boolean,
	boolean,
])[] = [
	// status, stage shown, can cancel, terminal
	["accepted", "delivery_accepted", true, false],
	["preparing", "preparing", false, false],
	["ready", "delivery_ready", false, false],
	["out_for_delivery", "out_for_delivery", false, false],
	["completed", "delivered", false, true],
	["cancelled", "cancelled", false, true],
	["delivery_failed", "delivery_failed", false, true],
];

describe("a delivery's status page", () => {
	it.each(TRANSITIONS)(
		"%s shows %s (cancel %s, ended %s)",
		(status, stage, cancel, terminal) => {
			const order = delivery(status);
			expect(orderStage(order)).toBe(stage);
			expect(canCancel(order)).toBe(cancel);
			expect(isTerminal(order)).toBe(terminal);
		},
	);
	it("every status a delivery can take is in the table", () => {
		const listed = new Set(TRANSITIONS.map(([status]) => status));
		const forDelivery = ORDER_STATUSES.filter(
			(status) => status !== "serving" && status !== "awaiting_payment",
		);
		expect(forDelivery.every((status) => listed.has(status))).toBe(true);
	});
	it("the valid transitions move forward only; an ended order never opens again", () => {
		const order: readonly OrderStatus[] = [
			"accepted",
			"preparing",
			"ready",
			"out_for_delivery",
			"completed",
		];
		for (let index = 1; index < order.length; index += 1)
			expect(isTerminal(delivery(order[index - 1] as OrderStatus))).toBe(false);
		for (const ended of ["completed", "cancelled", "delivery_failed"] as const)
			expect(isTerminal(delivery(ended))).toBe(true);
	});
	it("a delivery paid already cannot be cancelled by the guest", () => {
		expect(
			canCancel({ ...delivery("accepted"), paymentStatus: "paid" } as Order),
		).toBe(false);
	});
	it("polls only while the page is on show", () => {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			value: "visible",
		});
		expect(pageVisible()).toBe(true);
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			value: "hidden",
		});
		expect(pageVisible()).toBe(false);
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			value: "visible",
		});
	});
});
