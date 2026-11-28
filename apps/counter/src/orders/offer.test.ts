import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import vi from "../i18n/vi.json";
import { ticketOf } from "../print/ticket";
import { offerWords } from "./order-bits";
import type { Order } from "./types";

// counter:unit/offer (C13 at the counter, ADR-074): staff see the voucher and its discount on the order and the ticket.
// - decision table of the words: a voucher with its name, a voucher without one (its login deleted), the stamp card's
//   gift with and without a name, no discount;
// - the ticket: the subtotal, the offer with its amount (a true minus) and the total paid, in that order; an order
//   without a discount prints as before (regression); markup in an offer's name prints as text.

const vt = createTranslator(vi);
const et = createTranslator(en);

function order(overrides: Partial<Order> = {}): Order {
	return {
		id: "99999999-0000-4000-8000-000000000071",
		order_no: 7,
		display_no: "#007",
		business_date: "2026-11-30",
		source: "app",
		type: "table",
		table: { id: null, label: "Bàn 12" },
		pickup_at: null,
		status: "accepted",
		payment_status: "unpaid",
		payment_method: "counter",
		version: 1,
		subtotal: 60000,
		discount_amount: 12000,
		offer: { kind: "voucher", name: "Giảm cuối tuần", amount: 12000 },
		total: 48000,
		note: null,
		placed_at: "2026-11-30T01:00:00Z",
		accepted_at: "2026-11-30T01:00:00Z",
		preparing_at: null,
		done_at: null,
		completed_at: null,
		paid_at: null,
		cancelled_at: null,
		cancel_reason: null,
		lines: [
			{
				line_no: 1,
				item_id: "dddddddd-0000-4000-8000-000000000001",
				size_id: "eeeeeeee-0000-4000-8000-000000000001",
				item_name: "Cà phê sữa",
				size_label: "L",
				quantity: 1,
				unit_price: 40000,
				options: [],
				options_amount: 0,
				line_total: 40000,
				counts_for_stamps: true,
				note: null,
			},
			{
				line_no: 2,
				item_id: "dddddddd-0000-4000-8000-000000000002",
				size_id: "eeeeeeee-0000-4000-8000-000000000002",
				item_name: "Bánh chuối",
				size_label: null,
				quantity: 1,
				unit_price: 20000,
				options: [],
				options_amount: 0,
				line_total: 20000,
				counts_for_stamps: false,
				note: null,
			},
		],
		...overrides,
	} as Order;
}

const context = {
	brand: "Synthetic",
	store: "Cửa hàng mẫu A",
	printedAt: new Date("2026-11-30T01:05:00Z"),
};

describe("the words of an order's discount", () => {
	it("name a voucher's offer, or say Ưu đãi without its name", () => {
		expect(offerWords(order(), vt)).toBe("Ưu đãi Giảm cuối tuần");
		expect(
			offerWords(
				order({ offer: { kind: "voucher", name: null, amount: 12000 } }),
				vt,
			),
		).toBe("Ưu đãi");
		expect(offerWords(order(), et)).toBe("Offer Giảm cuối tuần");
	});

	it("name the stamp card's gift, with or without its name", () => {
		expect(
			offerWords(
				order({
					offer: { kind: "reward", name: "Ly miễn phí", amount: 29000 },
				}),
				vt,
			),
		).toBe("Quà thẻ tích dấu: Ly miễn phí");
		expect(offerWords(order({ offer: null, discount_amount: 29000 }), vt)).toBe(
			"Quà thẻ tích dấu",
		);
	});

	it("say nothing without a discount", () => {
		expect(
			offerWords(order({ discount_amount: 0, offer: null, total: 60000 }), vt),
		).toBeNull();
	});
});

describe("the ticket of an order with a voucher", () => {
	it("prints the subtotal, the offer with a true minus, then the total, in that order", () => {
		const texts = ticketOf(order(), context, vt).lines.map((line) => line.text);
		const subtotal = texts.indexOf("Tạm tính: 60.000đ");
		const offer = texts.indexOf("Ưu đãi Giảm cuối tuần: −12.000đ");
		const total = texts.indexOf("Tổng cộng: 48.000đ");
		expect([subtotal >= 0, offer > subtotal, total > offer]).toEqual([
			true,
			true,
			true,
		]);
	});

	it("prints an order without a discount as before", () => {
		const texts = ticketOf(
			order({ discount_amount: 0, offer: null, subtotal: 60000, total: 60000 }),
			context,
			vt,
		).lines.map((line) => line.text);
		expect(texts.some((text) => text.startsWith("Tạm tính"))).toBe(false);
		expect(texts.some((text) => text.startsWith("Ưu đãi"))).toBe(false);
		expect(texts).toContain("Tổng cộng: 60.000đ");
	});

	it("prints markup in an offer's name as text", () => {
		const texts = ticketOf(
			order({ offer: { kind: "voucher", name: "<b>Giảm</b>", amount: 12000 } }),
			context,
			vt,
		).lines.map((line) => line.text);
		expect(texts).toContain("Ưu đãi <b>Giảm</b>: −12.000đ");
	});
});
