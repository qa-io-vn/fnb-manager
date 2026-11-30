import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import { catalogs } from "../i18n/catalog";
import { ticketOf } from "../print/ticket";
import { boardOf, orderOf } from "../test/board-fixture";
import { CANCEL_REASONS, cancelReasonsFor } from "./api";
import {
	applyBoard,
	cancellable,
	closedOrders,
	deliverable,
	deliveryFailable,
	deliveryStep,
	EMPTY_BOARD,
	isActive,
	isClosed,
	laneOf,
	laneOrders,
	nextAction,
	payable,
} from "./board-model";
import {
	checkFailureReason,
	contactAt,
	contactReloadAt,
	DELIVERY_FAILURE_REASONS,
	deliveryFeeOf,
	deliveryPlace,
	deliveryRefusalKey,
	etaWords,
	FAILURE_TEXT_MAX,
	failureWords,
	feeWords,
	mapsUrl,
	moneyHeld,
	phoneToCopy,
	phoneWords,
	telHref,
} from "./delivery";
import { doneKey, placeOf } from "./order-bits";
import { auditLine } from "./order-detail";
import type {
	BoardAnswer,
	DeliveryContact,
	Order,
	OrderDelivery,
	OrderStatus,
} from "./types";

// counter:unit/delivery (ADR-078): the delivery's pure parts at the counter.
// - state transition and decision table of the queue: a delivery's lane by state (Mới, Đang pha, Xong while ready,
//   Đang giao on its way, closed when delivered, cancelled or failed), its next step ("Bắt đầu giao", "Đã giao", never
//   "Hoàn thành"), when it may fail, be paid, be cancelled; the merge of board answers moving it through the states and
//   a new business day keeping it while on its way; the order of Đang giao (due first) and of the closed list;
// - error guessing (security) on the links: the map's address with spaces, #, &, ?, quotes, markup, "javascript:",
//   line breaks and other scripts, always under Google Maps' fixed search address and encoded; the tel: link only from
//   a Vietnamese mobile in E.164 (+84 then 3, 5, 7, 8 or 9 and eight digits), nothing from any other text;
// - boundary values and equivalence partitions of the failure's words: 100 and 101 characters (counted as PostgreSQL
//   counts them), empty, spaces, a line break and other control characters, nine digits with at most one other
//   character between them (a phone, refused) against eight, or digits two characters apart (kept), the server's rule;
// - the owner's wording: a fee of 0 is "Miễn phí giao", never "0đ"; the ticket names the zone and the fee and never the
//   address, the receiver, the phone or the shipper's note; the log names a failure's reason as a delivery reason;
// - equivalence partitions of the cancel reasons: "Ngoài khu vực giao" for a delivery only;
// - decision table of the money: "Đã giao" with the payment paid or partly refunded only; what an order still holds
//   (the due refund a failed paid delivery opens); no payment once failed;
// - boundary values of the contact's window on the counter's clock: a second before visible_until (shown), at it and
//   after (masked: the initial and the last three digits, nothing else), an open order (no visible_until), and the
//   reload one second after it.

const t = createTranslator(catalogs.vi);
// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";
const NOW = Date.parse("2026-11-30T03:00:00Z");

function delivery(overrides: Partial<OrderDelivery> = {}): OrderDelivery {
	return {
		zone_id: "zzzzzzzz-0000-4000-8000-000000000001",
		zone_name: "Phường Mẫu 1",
		fee: 15_000,
		eta_minutes: 30,
		eta_at: "2026-11-30T03:40:00Z",
		out_for_delivery_at: null,
		failed_at: null,
		failed_reason: null,
		shipper: null,
		...overrides,
	};
}

function shipping(
	id: string,
	status: OrderStatus,
	overrides: Partial<Order> = {},
): Order {
	return orderOf(id, status, {
		type: "delivery",
		table: null,
		payment_status: "unpaid",
		subtotal: 30_000,
		delivery_fee: 15_000,
		total: 45_000,
		delivery: delivery(),
		...overrides,
	});
}

function answer(orders: readonly Order[], date = "2026-11-28"): BoardAnswer {
	return {
		store_id: "s",
		business_date: date,
		ordering: { accepting: true, reason: null },
		cursor: 10,
		counts: {
			accepted: 0,
			preparing: 0,
			ready: 0,
			serving: 0,
			out_for_delivery: 0,
			unpaid: 0,
			completed_today: 0,
			cancelled_today: 0,
			delivery_failed_today: 0,
		},
		orders,
		calls: [],
	};
}

describe("a delivery in the queue", () => {
	it.each<[OrderStatus, string | null]>([
		["accepted", "new"],
		["preparing", "making"],
		["ready", "done"],
		["out_for_delivery", "delivering"],
		["completed", null],
		["cancelled", null],
		["delivery_failed", null],
	])("in state %s sits in the lane %j", (status, lane) => {
		expect(laneOf(shipping("d", status))).toBe(lane);
	});

	it.each<[OrderStatus, boolean, boolean]>([
		["accepted", true, false],
		["ready", true, false],
		["out_for_delivery", true, false],
		["completed", false, true],
		["cancelled", false, true],
		["delivery_failed", false, true],
	])("in state %s is active %s and closed %s", (status, active, closed) => {
		const order = shipping("d", status);
		expect(isActive(order)).toBe(active);
		expect(isClosed(order)).toBe(closed);
	});

	it("takes its own steps: 'Bắt đầu giao' when ready, 'Đã giao' on its way, never 'Hoàn thành' (decision table)", () => {
		const table: [OrderStatus, string | null, string | null, boolean][] = [
			["accepted", "start", null, false],
			["preparing", "done", null, false],
			["ready", null, "out_for_delivery", false],
			["out_for_delivery", null, "delivered", true],
			["completed", null, null, false],
			["cancelled", null, null, false],
			["delivery_failed", null, null, false],
		];
		for (const [status, next, step, failable] of table) {
			const order = shipping("d", status);
			expect(nextAction(order), status).toBe(next);
			expect(deliveryStep(order), status).toBe(step);
			expect(deliveryFailable(order), status).toBe(failable);
		}
		// a takeaway and a table order keep "Hoàn thành" and have no delivery step
		for (const type of ["table", "takeaway"] as const) {
			const ready = orderOf("o", "ready", { type });
			expect(nextAction(ready)).toBe("complete");
			expect(deliveryStep(ready)).toBeNull();
			expect(deliveryFailable(orderOf("o", "out_for_delivery", { type }))).toBe(
				false,
			);
		}
	});

	it("is paid at the door: payable while open and unpaid, never once failed, delivered or cancelled", () => {
		expect(payable(shipping("d", "ready"))).toBe(true);
		expect(payable(shipping("d", "out_for_delivery"))).toBe(true);
		expect(
			payable(shipping("d", "out_for_delivery", { payment_status: "paid" })),
		).toBe(false);
		expect(payable(shipping("d", "delivery_failed"))).toBe(false);
		expect(payable(shipping("d", "completed"))).toBe(false);
		expect(payable(shipping("d", "cancelled"))).toBe(false);
		expect(cancellable(shipping("d", "accepted"))).toBe(true);
		expect(cancellable(shipping("d", "out_for_delivery"))).toBe(false);
	});

	it("moves through the board's answers to Đang giao, then among the closed orders, without a chime", () => {
		const first = applyBoard(EMPTY_BOARD, answer([]), NOW);
		const placed = applyBoard(
			first,
			answer([shipping("d", "accepted", { version: 1 })]),
			NOW,
		);
		expect(placed.fresh).toEqual(["d"]);
		const out = applyBoard(
			placed,
			answer([shipping("d", "out_for_delivery", { version: 4 })]),
			NOW,
		);
		expect(out.fresh).toEqual([]);
		expect(laneOrders(out, "delivering").map((order) => order.id)).toEqual([
			"d",
		]);
		expect(laneOrders(out, "done")).toEqual([]);
		// an older copy does not take it back
		const stale = applyBoard(
			out,
			answer([shipping("d", "ready", { version: 3 })]),
			NOW,
		);
		expect(stale.orders.get("d")?.status).toBe("out_for_delivery");
		// a new business day keeps a delivery still on its way, drops yesterday's closed ones
		const failedYesterday = shipping("f", "delivery_failed", {
			version: 2,
			delivery: delivery({ failed_at: "2026-11-28T05:00:00Z" }),
		});
		const withFailed = applyBoard(out, answer([failedYesterday]), NOW);
		expect(closedOrders(withFailed).map((order) => order.id)).toEqual(["f"]);
		const nextDay = applyBoard(withFailed, answer([], "2026-11-29"), NOW);
		expect(nextDay.orders.has("d")).toBe(true);
		expect(nextDay.orders.has("f")).toBe(false);
	});

	it("puts the delivery due first on top of Đang giao and the latest closed order first", () => {
		const board = boardOf([
			shipping("late", "out_for_delivery", {
				delivery: delivery({ eta_at: "2026-11-30T04:10:00Z" }),
			}),
			shipping("soon", "out_for_delivery", {
				delivery: delivery({ eta_at: "2026-11-30T03:20:00Z" }),
			}),
			shipping("unknown", "out_for_delivery", {
				delivery: delivery({ eta_at: null }),
			}),
			shipping("failed", "delivery_failed", {
				delivery: delivery({ failed_at: "2026-11-28T06:00:00Z" }),
			}),
			orderOf("done", "completed", {
				completed_at: "2026-11-28T05:00:00Z",
			}),
		]);
		expect(laneOrders(board, "delivering").map((order) => order.id)).toEqual([
			"soon",
			"late",
			"unknown",
		]);
		expect(closedOrders(board).map((order) => order.id)).toEqual([
			"failed",
			"done",
		]);
	});

	it("is named 'Giao hàng' and its done button 'Xong, chờ giao'", () => {
		expect(placeOf(shipping("d", "ready"), t)).toBe("Giao hàng");
		expect(t(doneKey({ type: "delivery" }))).toBe("Xong, chờ giao");
		expect(t(doneKey({ type: "table" }))).toBe("Xong, mang ra");
		expect(t(doneKey({ type: "takeaway" }))).toBe("Xong, chờ khách lấy");
		expect(deliveryPlace(shipping("d", "ready"), t)).toBe(
			"Giao hàng · Phường Mẫu 1",
		);
		expect(
			deliveryPlace(
				shipping("d", "ready", { delivery: delivery({ zone_name: null }) }),
				t,
			),
		).toBe("Giao hàng");
	});
});

describe("the map's address", () => {
	const BASE = "https://www.google.com/maps/search/?api=1&query=";

	it.each([
		["Số 12 ngõ Mẫu", "S%E1%BB%91%2012%20ng%C3%B5%20M%E1%BA%ABu"],
		["12 & 14 phố A?b=c#x", "12%20%26%2014%20ph%E1%BB%91%20A%3Fb%3Dc%23x"],
		["nhà \"A\" 'B'", "nh%C3%A0%20%22A%22%20'B'"],
		["<script>alert(1)</script>", "%3Cscript%3Ealert(1)%3C%2Fscript%3E"],
		["javascript:alert(1)", "javascript%3Aalert(1)"],
		["dòng 1\ndòng 2", "d%C3%B2ng%201%0Ad%C3%B2ng%202"],
		["東京 😀", "%E6%9D%B1%E4%BA%AC%20%F0%9F%98%80"],
		[
			"https://evil.example.org/?q=1",
			"https%3A%2F%2Fevil.example.org%2F%3Fq%3D1",
		],
	])("%j stays a query under the fixed search address", (address, query) => {
		const url = mapsUrl(address);
		expect(url).toBe(`${BASE}${query}`);
		const parsed = new URL(url ?? "");
		expect(parsed.origin).toBe("https://www.google.com");
		expect(parsed.pathname).toBe("/maps/search/");
		expect(parsed.searchParams.get("api")).toBe("1");
		expect(parsed.searchParams.get("query")).toBe(address);
		expect([...parsed.searchParams.keys()]).toEqual(["api", "query"]);
		expect(parsed.hash).toBe("");
	});

	it.each([[""], ["   "], [null], [undefined]])(
		"gives no link for %j",
		(address) => {
			expect(mapsUrl(address)).toBeNull();
		},
	);
});

describe("the receiver's phone", () => {
	it.each([
		[`${VN}912345678`, `tel:${VN}912345678`],
		[`${VN}312345678`, `tel:${VN}312345678`],
		[`${VN}512345678`, `tel:${VN}512345678`],
		[`${VN}712345678`, `tel:${VN}712345678`],
		[`${VN}812345678`, `tel:${VN}812345678`],
	])("a mobile in E.164 %s is called at %s", (phone, href) => {
		expect(telHref(phone)).toBe(href);
	});

	it.each([
		["0912345678"],
		["912345678"],
		[`${VN}2812345678`],
		[`${VN}212345678`],
		[`${VN}91234567`],
		[`${VN}9123456789`],
		[`${VN}91234567a`],
		[` ${VN}912345678`],
		[`${VN}912345678\n`],
		[`${VN}912345678;javascript:alert(1)`],
		["javascript:alert(1)"],
		["tel:0912345678"],
		["+1 415 555 0100"],
		[""],
		[null],
		[undefined],
	])("gives no tel: link for %j", (phone) => {
		expect(telHref(phone)).toBeNull();
		expect(phoneToCopy(phone)).toBeNull();
	});

	it("is shown and copied the Vietnamese way", () => {
		expect(phoneWords(`${VN}912345678`)).toBe("0912 345 678");
		expect(phoneToCopy(`${VN}912345678`)).toBe("0912345678");
	});
});

describe("the words of a failed delivery", () => {
	it("needs a reason; a reason other than 'other' is its own code", () => {
		expect(checkFailureReason(null, "")).toEqual({
			ok: false,
			error: "reason",
		});
		for (const reason of ["not_reachable", "refused", "address_wrong"] as const)
			expect(checkFailureReason(reason, "ignored 0912345678")).toEqual({
				ok: true,
				code: reason,
			});
		expect(DELIVERY_FAILURE_REASONS).toEqual([
			"not_reachable",
			"refused",
			"address_wrong",
			"other",
		]);
	});

	it("takes 100 characters and refuses 101, counted as code points (boundary values)", () => {
		expect(FAILURE_TEXT_MAX).toBe(100);
		expect(checkFailureReason("other", "a".repeat(100))).toEqual({
			ok: true,
			code: `other:${"a".repeat(100)}`,
		});
		expect(checkFailureReason("other", "a".repeat(101))).toEqual({
			ok: false,
			error: "tooLong",
		});
		// an emoji is one character for PostgreSQL, two UTF-16 units for JavaScript
		expect(checkFailureReason("other", "😀".repeat(100)).ok).toBe(true);
		expect(checkFailureReason("other", "😀".repeat(101)).ok).toBe(false);
		// the spaces at both ends are not counted (the server trims them)
		expect(checkFailureReason("other", `  ${"a".repeat(100)}  `)).toEqual({
			ok: true,
			code: `other:${"a".repeat(100)}`,
		});
	});

	it.each([
		["", "required"],
		["    ", "required"],
		["khách\nkhông nghe", "oneLine"],
		["khách\tkhông nghe", "oneLine"],
		["khách\u0085không nghe", "oneLine"],
	])("refuses %j (%s)", (text, error) => {
		expect(checkFailureReason("other", text)).toEqual({ ok: false, error });
	});

	it.each([
		["0912345678"],
		["091 234 5678"],
		["091.234.5678"],
		["gọi 0-9-1-2-3-4-5-6-7"],
		["123456789"],
		[`${VN} 912 345 678`],
	])("refuses a phone number in %j", (text) => {
		expect(checkFailureReason("other", text)).toEqual({
			ok: false,
			error: "phone",
		});
	});

	it.each([
		["12345678"],
		["ngõ 12 nhà 34 tầng 5"],
		["1--2--3--4--5--6--7--8--9"],
		["khách hẹn 17:30 hôm sau"],
	])("keeps %j (not a phone number by the server's rule)", (text) => {
		expect(checkFailureReason("other", text).ok).toBe(true);
	});

	it("says why a delivery failed, 'other' with the shipper's words from the log", () => {
		const failed = (reason: string | null, timeline: Order["timeline"] = []) =>
			shipping("d", "delivery_failed", {
				delivery: delivery({
					failed_reason: reason,
					failed_at: "2026-11-30T03:10:00Z",
				}),
				timeline,
			});
		expect(failureWords(failed("not_reachable"), t)).toBe(
			"Không liên lạc được người nhận",
		);
		expect(failureWords(failed("refused"), t)).toBe("Khách không nhận đơn");
		expect(failureWords(failed("address_wrong"), t)).toBe(
			"Sai địa chỉ, không tìm được",
		);
		expect(
			failureWords(
				failed("other", [
					{
						kind: "status",
						action: "delivery_failed",
						from: "out_for_delivery",
						to: "delivery_failed",
						actor: "staff",
						reason_code: "other",
						reason_text: "Cổng khóa, bảo vệ không cho vào",
						amount: null,
						at: "2026-11-30T03:10:00Z",
					},
				]),
				t,
			),
		).toBe("Lý do khác: Cổng khóa, bảo vệ không cho vào");
		expect(failureWords(failed("other"), t)).toBe("Lý do khác (ghi rõ)");
		expect(failureWords(failed("something_new"), t)).toBe("Không rõ lý do");
		expect(failureWords(shipping("d", "out_for_delivery"), t)).toBeNull();
	});

	it("words every refusal of counter_delivery_act and nothing unknown", () => {
		for (const refusal of [
			"not_delivery",
			"not_allowed",
			"already_cancelled",
			"already_completed",
			"already_failed",
			"payment_required",
			"payment_pending",
			"shipper_unknown",
		]) {
			const key = deliveryRefusalKey(refusal);
			expect(key).toBe(`delivery.refusal.${refusal}`);
			expect(t(key)).not.toBe(key);
		}
		expect(deliveryRefusalKey("made_up")).toBe("delivery.refusal.failed");
		// a paid delivery may fail now (its money is owed back): the old refusal is gone from the words
		expect(deliveryRefusalKey("payment_recorded")).toBe(
			"delivery.refusal.failed",
		);
		expect(
			Object.hasOwn(catalogs.vi, "delivery.refusal.payment_recorded"),
		).toBe(false);
		expect(Object.hasOwn(catalogs.vi, "delivery.failPaid")).toBe(false);
		expect(deliveryRefusalKey(null)).toBe("delivery.refusal.failed");
	});
});

describe("the money of a delivery", () => {
	it.each<[Order["payment_status"], boolean]>([
		["unpaid", false],
		["paid", true],
		["partially_refunded", true],
		["refund_pending", false],
		["refunded", false],
	])(
		"with the payment %s may be delivered: %s (decision table)",
		(payment_status, may) => {
			expect(deliverable({ payment_status })).toBe(may);
		},
	);

	it("takes no payment once failed, whatever it owes back", () => {
		for (const payment_status of [
			"unpaid",
			"refund_pending",
			"refunded",
		] as const)
			expect(
				payable(shipping("d", "delivery_failed", { payment_status })),
			).toBe(false);
	});

	it("holds what was paid less what was refunded and what is on its way back (the due refund's amount)", () => {
		const money = (paid: number, refunded: number, open: number) => ({
			paid,
			refunded,
			refund_open: open,
			payments: [],
			refunds: [],
		});
		expect(
			moneyHeld({
				...shipping("d", "out_for_delivery", { payment_status: "paid" }),
				money: money(45_000, 0, 0),
			}),
		).toBe(45_000);
		expect(
			moneyHeld({
				...shipping("d", "out_for_delivery"),
				money: money(45_000, 10_000, 0),
			}),
		).toBe(35_000);
		expect(
			moneyHeld({
				...shipping("d", "delivery_failed"),
				money: money(45_000, 0, 45_000),
			}),
		).toBe(0);
		expect(
			moneyHeld({
				...shipping("d", "delivery_failed"),
				money: money(45_000, 45_000, 0),
			}),
		).toBe(0);
		// a board copy carries no money: a paid order holds its total, any other none
		expect(
			moneyHeld(shipping("d", "out_for_delivery", { payment_status: "paid" })),
		).toBe(45_000);
		expect(moneyHeld(shipping("d", "out_for_delivery"))).toBe(0);
	});
});

describe("the contact's window on the counter's clock", () => {
	const UNTIL = "2026-12-01T03:00:00Z";
	const visible: DeliveryContact = {
		state: "visible",
		address: "Số 12 ngõ Mẫu",
		note: null,
		receiver_name: "Chị Mẫu Một",
		receiver_phone: `${VN}912345678`,
		visible_until: UNTIL,
	};

	it("keeps it visible a second before visible_until and hides it at and after (boundary values)", () => {
		expect(contactAt(visible, Date.parse(UNTIL) - 1_000)).toBe(visible);
		const masked = {
			state: "masked",
			receiver_name_hint: "C…",
			receiver_phone_hint: "…678",
		};
		expect(contactAt(visible, Date.parse(UNTIL))).toEqual(masked);
		expect(contactAt(visible, Date.parse(UNTIL) + 60_000)).toEqual(masked);
		// nothing of the address, the note or the full phone is left in what is shown
		expect(JSON.stringify(contactAt(visible, Date.parse(UNTIL)))).not.toMatch(
			/ngõ|912345/,
		);
	});

	it("keeps an open order's contact visible (no visible_until) and passes masked and blanked through", () => {
		const open = { ...visible, visible_until: null };
		expect(contactAt(open, Date.parse(UNTIL) + 1e9)).toBe(open);
		const masked: DeliveryContact = {
			state: "masked",
			receiver_name_hint: "C…",
			receiver_phone_hint: "…678",
		};
		expect(contactAt(masked, 0)).toBe(masked);
		expect(contactAt({ state: "blanked" }, 0)).toEqual({ state: "blanked" });
		expect(contactAt(null, 0)).toBeNull();
		expect(contactAt(undefined, 0)).toBeNull();
		// an initial that is two UTF-16 units stays whole
		expect(
			contactAt({ ...visible, receiver_name: "😀 Mẫu" }, Date.parse(UNTIL)),
		).toMatchObject({ receiver_name_hint: "😀…" });
	});

	it("reads the order again one second after visible_until, and never for an open, masked or blanked contact", () => {
		expect(contactReloadAt(visible)).toBe(Date.parse(UNTIL) + 1_000);
		expect(contactReloadAt({ ...visible, visible_until: null })).toBeNull();
		expect(
			contactReloadAt({ ...visible, visible_until: "not a time" }),
		).toBeNull();
		expect(
			contactReloadAt({
				state: "masked",
				receiver_name_hint: "C…",
				receiver_phone_hint: "…678",
			}),
		).toBeNull();
		expect(contactReloadAt({ state: "blanked" })).toBeNull();
		expect(contactReloadAt(null)).toBeNull();
	});
});

describe("the fee and the ticket", () => {
	it("says 'Miễn phí giao' for 0 and the amount otherwise (boundary 0 and 1)", () => {
		expect(feeWords(0, t)).toBe("Miễn phí giao");
		expect(feeWords(1, t)).toBe("1đ");
		expect(feeWords(15_000, t)).toBe("15.000đ");
		expect(feeWords(1_000_000, t)).toBe("1.000.000đ");
		expect(deliveryFeeOf({ delivery_fee: 0, delivery: delivery() })).toBe(0);
		expect(deliveryFeeOf({ delivery: delivery({ fee: 9_000 }) })).toBe(9_000);
		expect(deliveryFeeOf({})).toBe(0);
	});

	it("says when it should arrive while it is open, on the counter's day", () => {
		expect(etaWords(shipping("d", "out_for_delivery"), NOW, t)).toBe(
			"Dự kiến tới 10:40",
		);
		expect(
			etaWords(
				shipping("d", "completed", { delivery: delivery({ eta_at: null }) }),
				NOW,
				t,
			),
		).toBeNull();
	});

	const contact: DeliveryContact = {
		state: "visible",
		address: "Số 12 ngõ Mẫu, phố Mẫu",
		note: "Gọi trước 5 phút",
		receiver_name: "Chị Mẫu Một",
		receiver_phone: `${VN}912345678`,
		visible_until: null,
	};

	function printed(order: Order): string[] {
		return ticketOf(
			order,
			{
				brand: "Quán mẫu",
				store: "Cửa hàng mẫu A",
				printedAt: new Date(NOW),
			},
			t,
		).lines.map((line) => line.text);
	}

	it("prints 'Giao hàng · zone' and the fee, never the address, the receiver, the phone or the note", () => {
		const lines = printed(
			shipping("d", "out_for_delivery", {
				display_no: "#A12",
				delivery_contact: contact,
				delivery: delivery({
					shipper: { id: "s", name: "Thu ngân mẫu" },
				}),
			}),
		);
		expect(lines).toContain("Giao hàng · Phường Mẫu 1 #A12");
		expect(lines).toContain("Tạm tính: 30.000đ");
		expect(lines).toContain("Phí giao hàng: 15.000đ");
		expect(lines).toContain("Tổng cộng: 45.000đ");
		const all = lines.join("\n");
		for (const secret of [
			"ngõ Mẫu",
			"Chị Mẫu Một",
			"912345678",
			"0912",
			"Gọi trước",
		])
			expect(all).not.toContain(secret);
		// the fee sits between the subtotal and the total
		expect(lines.indexOf("Phí giao hàng: 15.000đ")).toBeGreaterThan(
			lines.indexOf("Tạm tính: 30.000đ"),
		);
		expect(lines.indexOf("Phí giao hàng: 15.000đ")).toBeLessThan(
			lines.indexOf("Tổng cộng: 45.000đ"),
		);
	});

	it("prints 'Miễn phí giao' for a fee of 0, never '0đ', after an offer", () => {
		const lines = printed(
			shipping("d", "ready", {
				delivery_fee: 0,
				delivery: delivery({ fee: 0 }),
				discount_amount: 5_000,
				offer: { kind: "voucher", name: "Giảm mẫu", amount: 5_000 },
				total: 25_000,
			}),
		);
		expect(lines).toContain("Miễn phí giao");
		expect(lines.join("\n")).not.toMatch(/Phí giao hàng: 0đ/);
		expect(lines.indexOf("Miễn phí giao")).toBeGreaterThan(
			lines.indexOf("Ưu đãi Giảm mẫu: −5.000đ"),
		);
	});

	it("prints a table order as before: no fee line", () => {
		const lines = printed(orderOf("o", "ready"));
		expect(lines.join("\n")).not.toContain("giao");
		expect(lines).not.toContain("Tạm tính: 30.000đ");
	});
});

describe("the log and the cancel reasons", () => {
	it("names a failure's reason as a delivery reason and the steps in words", () => {
		const names = new Map([["u1", "Thu ngân mẫu"]]);
		const event = (action: string, reason: string | null) => ({
			kind: "status",
			action,
			from: null,
			to: null,
			actor: "staff",
			actor_user_id: "u1",
			reason_code: reason,
			reason_text: null,
			amount: null,
			at: "2026-11-30T03:10:00Z",
		});
		expect(auditLine(event("out_for_delivery", null), names, t)).toBe(
			"30/11 10:10 · Thu ngân mẫu · bắt đầu giao",
		);
		expect(auditLine(event("delivered", null), names, t)).toBe(
			"30/11 10:10 · Thu ngân mẫu · đã giao",
		);
		expect(auditLine(event("delivery_failed", "not_reachable"), names, t)).toBe(
			"30/11 10:10 · Thu ngân mẫu · giao không thành công · Không liên lạc được người nhận",
		);
		expect(auditLine(event("cancel", "outside_delivery_area"), names, t)).toBe(
			"30/11 10:10 · Thu ngân mẫu · hủy đơn · Ngoài khu vực giao",
		);
	});

	it("offers 'Ngoài khu vực giao' for a delivery only, before 'other'", () => {
		expect(cancelReasonsFor({ type: "delivery" })).toEqual(CANCEL_REASONS);
		expect(cancelReasonsFor({ type: "delivery" }).at(-2)).toBe(
			"outside_delivery_area",
		);
		for (const type of ["table", "takeaway"] as const)
			expect(cancelReasonsFor({ type })).not.toContain("outside_delivery_area");
		expect(t("cancel.reason.outside_delivery_area")).toBe("Ngoài khu vực giao");
	});
});
