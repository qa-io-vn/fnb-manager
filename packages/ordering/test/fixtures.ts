import type { Order } from "@fnb/zalo-mini/ordering";
import type { NewLine } from "../src/cart";

export const T0 = "2026-11-27T03:00:00.000Z";
export const at = (minutes: number): string =>
	new Date(Date.parse(T0) + minutes * 60_000).toISOString();

export function order(overrides: Partial<Order> = {}): Order {
	return {
		id: "66666666-6666-4666-8666-666666666601",
		orderNo: 7,
		displayNo: "#007",
		businessDate: "2026-11-27",
		source: "app",
		type: "table",
		tableLabel: "Bàn 12",
		pickupAt: null,
		startAt: null,
		scheduled: false,
		status: "accepted",
		paymentStatus: "unpaid",
		paymentMethod: "counter",
		version: 1,
		subtotal: 35000,
		discountAmount: 0,
		offer: null,
		total: 35000,
		note: null,
		placedAt: T0,
		paymentDueAt: null,
		acceptedAt: T0,
		preparingAt: null,
		doneAt: null,
		completedAt: null,
		paidAt: null,
		cancelledAt: null,
		cancelReason: null,
		lines: [],
		timeline: [],
		money: null,
		readyEstimateAt: null,
		deliveryFee: 0,
		delivery: null,
		deliveryContact: null,
		...overrides,
	};
}

export function line(overrides: Partial<NewLine> = {}): NewLine {
	return {
		itemId: "item-1",
		itemName: "Cà phê sữa",
		sizeId: "size-1",
		sizeLabel: null,
		unitPrice: 25000,
		options: [],
		quantity: 1,
		note: null,
		countsForStamps: true,
		...overrides,
	};
}
