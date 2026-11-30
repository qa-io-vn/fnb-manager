import { describe, expect, it } from "vitest";
import { orderingCatalogs } from "./i18n/catalog";
import { bodyKey } from "./payment-screen";

// Unit tests of C11's sentence (the result of an online payment that did not complete): a decision table of the
// result's state x the order's type and payment status. An expired order paid late owes the money back while the
// refund is open (refund_pending) and says it is back once refunded: a VietQR refund settles at once, the shop
// transferring the amount back itself (migration delivery_review_fixes_2), so no sentence waits on a pending one.

const order = (
	paymentStatus: string,
	type: "table" | "takeaway" = "table",
	paymentDueAt: string | null = null,
) => ({
	type,
	paymentStatus: paymentStatus as "unpaid",
	paymentDueAt,
});

describe("C11's sentence", () => {
	it.each([
		["expired", order("unpaid"), "pay.body.expired"],
		["expired", order("refund_pending"), "pay.body.expiredRefund"],
		["expired", order("paid"), "pay.body.expiredRefund"],
		["expired", order("refunded"), "pay.body.expiredRefunded"],
		["failed", order("unpaid"), "pay.body.failedNoTime"],
		[
			"failed",
			order("unpaid", "table", "2026-11-30T03:15:00Z"),
			"pay.body.failed",
		],
		["failed", order("unpaid", "takeaway"), "pay.body.failedTakeawayNoTime"],
		["left", order("unpaid"), "pay.body.leftNoTime"],
		["cancelled", order("unpaid"), "pay.failed.body"],
	] as const)("%s with %o reads %s", (state, shown, key) => {
		expect(bodyKey(state, shown)).toBe(key);
		expect(orderingCatalogs.vi, key).toHaveProperty([key]);
		expect(orderingCatalogs.en, key).toHaveProperty([key]);
	});

	it("says the money is back once refunded, and on its way only while the refund is open", () => {
		expect(orderingCatalogs.vi["pay.body.expiredRefunded"]).toBe(
			"Hết thời gian thanh toán nên đơn đã được hủy. Quán đã hoàn tiền cho bạn.",
		);
		expect(orderingCatalogs.vi["pay.body.expiredRefund"]).toContain(
			"Tiền đang được hoàn",
		);
	});
});
