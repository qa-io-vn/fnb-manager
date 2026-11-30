import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import {
	nextRefund,
	refundMethod,
	refundOffer,
	refundOwed,
	refundPending,
	refundToSettle,
} from "./api";
import { CancelDialog, RefundDialog } from "./cancel-dialog";
import type { Money, Order } from "./types";

// counter:component/refund-words (ADR-068 and ADR-078 amended: a VietQR refund is the shop's own transfer back, recorded
// succeeded at once; a gateway's refund is pending until it answers):
// - equivalence partitions of how a refund goes back (the due refund's method, cash for one a provider failed, else the
//   last payment's): a VietQR payment tells staff to transfer the amount back from the shop's account before
//   confirming, and never reads as cash from the drawer; cash and card do not show the note;
// - decision table of the refund's answer in the cancel dialog and the refund dialog: succeeded → "hoàn" (refunded),
//   pending → the gateway's wording (refund.pending), refused → still owed (cancel) or the refusal (refund);
// - boundary values of what is settled: the due refund only, never what a gateway is still sending back (the dialog's
//   amount and its limit), the note's amount following the amount typed;
// - equivalence partitions of the owed refunds (none, one, two) and the state transition of settling them: one call
//   settles one, the next as counter_refund picks it (the first due, else the oldest a provider failed), for its exact
//   amount, never their sum (any other amount is a new refund by the way it was paid, leaving them open); what is left
//   is offered once the order is read again;
// - decision table of what "Hoàn tiền" offers (refundOffer: the payment's status x the order's status x the owed
//   refunds x manager or staff, the security angle of who may refund what): a manager refunds more of a completed order
//   beside a gateway's pending refund, up to what was paid less refunded less pending; staff never refund a completed
//   order (counter_refund's manager_required).

const state = vi.hoisted(() => {
	const shared = {
		manager: false,
		answers: [] as unknown[],
		calls: [] as { fn: string; args: Record<string, unknown> }[],
	};
	const client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			shared.calls.push({ fn, args });
			return { data: shared.answers.shift() ?? null, error: null };
		},
	};
	return Object.assign(shared, { client });
});

vi.mock("../lib/session", () => ({
	useSession: () => ({ client: state.client }),
	useMember: () => ({
		member: {
			display_name: "Thu ngân mẫu",
			role: "staff",
			stores: [],
			store_ids: null,
			tenant_id: "t",
		},
		userId: "u1",
	}),
	isManager: () => state.manager,
}));
vi.mock("../shift/shift-context", () => ({
	useShift: () => ({ current: null, refresh: async () => undefined }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => () => undefined }));

const ORDER_ID = "99999999-0000-4000-8000-000000000042";

function payment(method: string): Money["payments"][number] {
	return {
		id: `pppppppp-${method}`,
		method,
		amount: 45_000,
		status: "succeeded",
		settled_at: "2026-11-30T03:00:00Z",
	};
}

function refundRow(
	status: string,
	amount: number,
	method = "cash",
	minute = 30,
): Money["refunds"][number] {
	return {
		id: `rrrrrrrr-${status}-${method}-${amount}`,
		method,
		amount,
		status,
		requested_at: `2026-11-30T03:${String(minute).padStart(2, "0")}:00Z`,
		settled_at: null,
	};
}

function order(overrides: Partial<Order> = {}): Order {
	return {
		id: ORDER_ID,
		order_no: 42,
		display_no: "#042",
		business_date: "2026-11-30",
		source: "app",
		type: "delivery",
		table: null,
		pickup_at: null,
		status: "accepted",
		payment_status: "paid",
		payment_method: "counter",
		version: 6,
		subtotal: 30_000,
		delivery_fee: 15_000,
		discount_amount: 0,
		total: 45_000,
		note: null,
		placed_at: "2026-11-30T03:00:00Z",
		accepted_at: "2026-11-30T03:00:00Z",
		preparing_at: null,
		done_at: null,
		completed_at: null,
		paid_at: "2026-11-30T03:00:00Z",
		cancelled_at: null,
		cancel_reason: null,
		lines: [],
		money: {
			paid: 45_000,
			refunded: 0,
			refund_open: 0,
			payments: [payment("cash")],
			refunds: [],
		},
		...overrides,
	};
}

/** A failed delivery that owes its money back (refund_pending), paid by `method`, with the refunds given. */
function owing(method: string, refunds: Money["refunds"]): Order {
	return order({
		status: "delivery_failed",
		payment_status: "refund_pending",
		money: {
			paid: 45_000,
			refunded: 0,
			refund_open: refunds.reduce((sum, each) => sum + each.amount, 0),
			payments: [payment(method)],
			refunds,
		},
	});
}

function show(node: React.ReactNode) {
	render(
		<I18nProvider language="vi" catalogs={catalogs}>
			{node}
		</I18nProvider>,
	);
}

beforeEach(() => {
	state.manager = false;
	state.answers = [];
	state.calls = [];
});

afterEach(cleanup);

describe("how a refund goes back (equivalence partitions)", () => {
	it.each<[string, Money["refunds"], string, string | null]>([
		[
			"a due refund: its own method",
			[refundRow("due", 45_000, "vietqr")],
			"cash",
			"vietqr",
		],
		[
			"a refund a provider failed: cash",
			[refundRow("failed", 45_000, "zalo_checkout")],
			"vietqr",
			"cash",
		],
		["none owed: the last payment's", [], "vietqr", "vietqr"],
		["none owed, paid by card", [], "card", "card"],
	])("%s", (_case, refunds, paid, method) => {
		expect(refundMethod(owing(paid, refunds))).toBe(method);
	});

	it("is unknown without the order's money", () => {
		const { money: _none, ...board } = order();
		expect(refundMethod(board)).toBeNull();
		expect(refundToSettle(board)).toBe(0);
		expect(refundPending(board)).toBe(0);
	});

	it("settles the due and the failed refunds, never one a gateway is still sending (boundary)", () => {
		const mixed = owing("zalo_checkout", [
			refundRow("pending", 20_000, "zalo_checkout"),
			refundRow("due", 25_000),
			refundRow("succeeded", 1_000),
		]);
		expect(refundToSettle(mixed)).toBe(25_000);
		expect(refundPending(mixed)).toBe(20_000);
		expect(
			refundToSettle(
				owing("zalo_checkout", [refundRow("failed", 45_000, "zalo_checkout")]),
			),
		).toBe(45_000);
	});
});

/**
 * A completed order of 100,000 paid by `method` (the Zalo wallet unless said), with the refunds given; refund_pending
 * unless said, as the server words a completed order while a refund is owed or pending.
 */
function completed(
	refunds: Money["refunds"],
	method = "zalo_checkout",
	payment_status: Order["payment_status"] = "refund_pending",
): Order {
	const sum = (...statuses: string[]) =>
		refunds
			.filter((each) => statuses.includes(each.status))
			.reduce((total, each) => total + each.amount, 0);
	return order({
		type: "takeaway",
		status: "completed",
		payment_status,
		subtotal: 100_000,
		delivery_fee: 0,
		total: 100_000,
		completed_at: "2026-11-30T03:10:00Z",
		money: {
			paid: 100_000,
			refunded: sum("succeeded"),
			refund_open: sum("due", "pending", "failed"),
			payments: [{ ...payment(method), amount: 100_000 }],
			refunds,
		},
	});
}

const failed30 = refundRow("failed", 30_000, "zalo_checkout", 31);
const failed20 = refundRow("failed", 20_000, "zalo_checkout", 32);

describe("one owed refund at a time, as counter_refund settles them", () => {
	it.each<[string, Money["refunds"], number, number, string]>([
		[
			"two a provider failed: the oldest, never their sum",
			[failed30, failed20],
			30_000,
			50_000,
			"cash",
		],
		[
			"a due one after an older failed one: the due one first, by its own method",
			[failed30, refundRow("due", 20_000, "card", 32)],
			20_000,
			50_000,
			"card",
		],
		[
			"two due: the first asked",
			[
				refundRow("due", 30_000, "cash", 31),
				refundRow("due", 20_000, "card", 32),
			],
			30_000,
			50_000,
			"cash",
		],
		["one a provider failed", [failed30], 30_000, 30_000, "cash"],
		[
			"none owed, a gateway's refund pending: nothing to settle",
			[refundRow("pending", 30_000, "zalo_checkout")],
			0,
			0,
			"zalo_checkout",
		],
		["none at all", [], 0, 0, "zalo_checkout"],
	])("%s (equivalence partitions)", (_case, refunds, next, owed, method) => {
		const owingOrder = completed(refunds);
		expect(nextRefund(owingOrder)?.amount ?? 0).toBe(next);
		expect(refundToSettle(owingOrder)).toBe(next);
		expect(refundOwed(owingOrder)).toBe(owed);
		expect(refundMethod(owingOrder)).toBe(method);
	});

	it("offers what is left once the order is read again, until nothing is owed (state transition)", () => {
		const before = completed([failed30, failed20]);
		expect([refundToSettle(before), refundOwed(before)]).toEqual([
			30_000, 50_000,
		]);
		const settled = (row: Money["refunds"][number]) => ({
			...row,
			status: "succeeded",
			method: "cash",
			settled_at: "2026-11-30T04:00:00Z",
		});
		const one = completed([settled(failed30), failed20]);
		expect([refundToSettle(one), refundOwed(one)]).toEqual([20_000, 20_000]);
		expect(refundOffer(one, true)).toBe(20_000);
		const both = completed(
			[settled(failed30), settled(failed20)],
			"zalo_checkout",
			"partially_refunded",
		);
		expect([refundToSettle(both), refundOwed(both)]).toEqual([0, 0]);
		// nothing owed any more: a manager may refund what the order still holds, staff nothing
		expect(refundOffer(both, true)).toBe(50_000);
		expect(refundOffer(both, false)).toBe(0);
	});
});

describe("what 'Hoàn tiền' offers (decision table: who may refund what)", () => {
	it.each<[string, Order, boolean, number]>([
		[
			"two owed, a manager: the next one",
			completed([failed30, failed20]),
			true,
			30_000,
		],
		[
			"two owed, staff: the next one too (the server asks a manager for one a provider failed)",
			completed([failed30, failed20]),
			false,
			30_000,
		],
		[
			"a gateway's refund pending on a completed order, a manager: what is left beyond it",
			completed([refundRow("pending", 30_000, "zalo_checkout")]),
			true,
			70_000,
		],
		[
			"the same, staff: nothing (manager_required)",
			completed([refundRow("pending", 30_000, "zalo_checkout")]),
			false,
			0,
		],
		[
			"partly refunded with one pending, a manager: paid less refunded less pending",
			completed([
				refundRow("succeeded", 20_000, "zalo_checkout", 31),
				refundRow("pending", 30_000, "zalo_checkout", 32),
			]),
			true,
			50_000,
		],
		[
			"all that is left is pending: nothing (boundary 0)",
			completed([
				refundRow("succeeded", 40_000, "zalo_checkout", 31),
				refundRow("pending", 60_000, "zalo_checkout", 32),
			]),
			true,
			0,
		],
		[
			"one dong left beyond the pending refund (boundary 1)",
			completed([refundRow("pending", 99_999, "zalo_checkout")]),
			true,
			1,
		],
		[
			"paid and completed, a manager: all of it",
			completed([], "cash", "paid"),
			true,
			100_000,
		],
		[
			"paid and completed, staff: nothing, as before",
			completed([], "cash", "paid"),
			false,
			0,
		],
		["paid, not completed yet, a manager: nothing", order(), true, 0],
		[
			"a cancelled order's due refund, staff: the due one",
			owing("cash", [refundRow("due", 45_000)]),
			false,
			45_000,
		],
		[
			"refunded in full, a manager: nothing",
			completed(
				[refundRow("succeeded", 100_000, "zalo_checkout")],
				"zalo_checkout",
				"refunded",
			),
			true,
			0,
		],
	])("%s", (_case, offered, manager, amount) => {
		expect(refundOffer(offered, manager)).toBe(amount);
	});
});

describe("the refund dialog", () => {
	it("tells staff to transfer a VietQR payment back before confirming, for the amount typed, never as cash", () => {
		show(
			<RefundDialog
				order={owing("vietqr", [refundRow("due", 45_000, "vietqr")])}
				onClose={vi.fn()}
				onDone={vi.fn()}
			/>,
		);
		const note = screen.getByTestId("refund-vietqr");
		expect(note).toHaveTextContent(
			"Chuyển khoản trả lại 45.000đ cho khách từ tài khoản của quán rồi bấm xác nhận.",
		);
		fireEvent.change(screen.getByTestId("refund-amount"), {
			target: { value: "20.000" },
		});
		expect(note).toHaveTextContent("Chuyển khoản trả lại 20.000đ");
		expect(screen.getByTestId("refund-dialog")).not.toHaveTextContent(
			/két|tiền mặt|vào ca/i,
		);
	});

	it.each([["cash"], ["card"]])(
		"shows no transfer note for a %s payment",
		(method) => {
			show(
				<RefundDialog
					order={owing(method, [refundRow("due", 45_000, method)])}
					onClose={vi.fn()}
					onDone={vi.fn()}
				/>,
			);
			expect(screen.queryByTestId("refund-vietqr")).toBeNull();
		},
	);

	it("settles only what is due beside a gateway's pending refund: the amount and the limit", () => {
		show(
			<RefundDialog
				order={owing("zalo_checkout", [
					refundRow("pending", 20_000, "zalo_checkout"),
					refundRow("due", 25_000, "zalo_checkout"),
				])}
				onClose={vi.fn()}
				onDone={vi.fn()}
			/>,
		);
		expect(screen.getByTestId("refund-amount")).toHaveValue("25000");
		expect(screen.getByTestId("refund-dialog")).toHaveTextContent(
			"Hoàn được tối đa 25.000đ.",
		);
		fireEvent.change(screen.getByTestId("refund-reason"), {
			target: { value: "Giao không thành công" },
		});
		fireEvent.change(screen.getByTestId("refund-amount"), {
			target: { value: "25001" },
		});
		expect(screen.getByTestId("refund-submit")).toBeDisabled();
	});

	it("settles the next owed refund, never their sum: the amount, the limit and the call", async () => {
		state.manager = true;
		const done = vi.fn();
		state.answers = [
			{
				state: "succeeded",
				refusal: null,
				amount: 30_000,
				order: completed([failed20]),
			},
		];
		show(
			<RefundDialog
				order={completed([failed30, failed20])}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		const dialog = screen.getByTestId("refund-dialog");
		expect(screen.getByTestId("refund-amount")).toHaveValue("30000");
		expect(dialog).toHaveTextContent("Hoàn được tối đa 30.000đ.");
		expect(dialog).not.toHaveTextContent("50.000đ");
		fireEvent.change(screen.getByTestId("refund-reason"), {
			target: { value: "Ví hoàn lỗi, trả tiền mặt" },
		});
		fireEvent.change(screen.getByTestId("refund-amount"), {
			target: { value: "30001" },
		});
		expect(screen.getByTestId("refund-submit")).toBeDisabled();
		fireEvent.change(screen.getByTestId("refund-amount"), {
			target: { value: "30.000" },
		});
		fireEvent.click(screen.getByTestId("refund-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(state.calls).toHaveLength(1);
		expect(state.calls[0]?.args).toMatchObject({ p_amount: 30_000 });
		expect(done.mock.calls[0]?.[1]).toBe("Đã hoàn 30.000đ.");
	});

	it("tells staff to transfer back the next owed VietQR refund, not the sum of those owed", () => {
		show(
			<RefundDialog
				order={completed(
					[
						refundRow("due", 30_000, "vietqr", 31),
						refundRow("due", 20_000, "vietqr", 32),
					],
					"vietqr",
				)}
				onClose={vi.fn()}
				onDone={vi.fn()}
			/>,
		);
		expect(screen.getByTestId("refund-vietqr")).toHaveTextContent(
			"Chuyển khoản trả lại 30.000đ cho khách từ tài khoản của quán rồi bấm xác nhận.",
		);
		expect(screen.getByTestId("refund-dialog")).not.toHaveTextContent(
			"50.000đ",
		);
	});

	it("lets a manager refund more of a completed order beside a gateway's pending refund: what is left, not a dong more", () => {
		state.manager = true;
		show(
			<RefundDialog
				order={completed([refundRow("pending", 30_000, "zalo_checkout")])}
				onClose={vi.fn()}
				onDone={vi.fn()}
			/>,
		);
		expect(screen.getByTestId("refund-amount")).toHaveValue("70000");
		expect(screen.getByTestId("refund-dialog")).toHaveTextContent(
			"Hoàn được tối đa 70.000đ.",
		);
		fireEvent.change(screen.getByTestId("refund-reason"), {
			target: { value: "Thiếu món" },
		});
		expect(screen.getByTestId("refund-submit")).toBeEnabled();
		fireEvent.change(screen.getByTestId("refund-amount"), {
			target: { value: "70001" },
		});
		expect(screen.getByTestId("refund-submit")).toBeDisabled();
	});

	it("offers staff nothing of that completed order: the submit stays disabled whatever is typed", () => {
		show(
			<RefundDialog
				order={completed([refundRow("pending", 30_000, "zalo_checkout")])}
				onClose={vi.fn()}
				onDone={vi.fn()}
			/>,
		);
		fireEvent.change(screen.getByTestId("refund-reason"), {
			target: { value: "Thiếu món" },
		});
		for (const value of ["1", "70000"]) {
			fireEvent.change(screen.getByTestId("refund-amount"), {
				target: { value },
			});
			expect(screen.getByTestId("refund-submit")).toBeDisabled();
		}
		expect(state.calls).toEqual([]);
	});

	it.each([
		["succeeded", "Đã hoàn 45.000đ."],
		[
			"pending",
			"Đã gửi hoàn 45.000đ qua cổng thanh toán; chờ cổng trả kết quả.",
		],
	])("words a refund %s", async (answer, words) => {
		const done = vi.fn();
		state.answers = [
			{ state: answer, refusal: null, amount: 45_000, order: order() },
		];
		show(
			<RefundDialog
				order={owing("vietqr", [refundRow("due", 45_000, "vietqr")])}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		fireEvent.change(screen.getByTestId("refund-reason"), {
			target: { value: "Khách không nhận đơn" },
		});
		fireEvent.click(screen.getByTestId("refund-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(done.mock.calls[0]?.[1]).toBe(words);
		expect(state.calls[0]?.args).toEqual({
			p_order: ORDER_ID,
			p_amount: 45_000,
			p_reason: "Khách không nhận đơn",
		});
	});
});

describe("the cancel dialog's refund", () => {
	function cancel(paidBy: string) {
		const done = vi.fn();
		show(
			<CancelDialog
				order={order({
					money: {
						paid: 45_000,
						refunded: 0,
						refund_open: 0,
						payments: [payment(paidBy)],
						refunds: [],
					},
				})}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		fireEvent.click(screen.getByTestId("cancel-reason-customer_request"));
		return done;
	}

	it("tells staff to transfer a VietQR payment back, instead of 'trả lại tại quầy'", () => {
		cancel("vietqr");
		expect(screen.getByTestId("cancel-refund-vietqr")).toHaveTextContent(
			"Chuyển khoản trả lại 45.000đ cho khách từ tài khoản của quán rồi bấm xác nhận.",
		);
		expect(screen.getByTestId("cancel-dialog")).not.toHaveTextContent(
			"trả lại tại quầy",
		);
	});

	it("keeps 'trả lại tại quầy' for cash", () => {
		cancel("cash");
		expect(screen.queryByTestId("cancel-refund-vietqr")).toBeNull();
		expect(screen.getByTestId("cancel-dialog")).toHaveTextContent(
			"Toàn bộ 45.000đ, trả lại tại quầy",
		);
	});

	it.each<[string, Record<string, unknown>, string]>([
		[
			"succeeded",
			{ state: "succeeded", refusal: null },
			"Đã hủy và hoàn 45.000đ.",
		],
		[
			"pending",
			{ state: "pending", refusal: null },
			"Đã hủy đơn. Đã gửi hoàn 45.000đ qua cổng thanh toán; chờ cổng trả kết quả.",
		],
		[
			"refused",
			{ state: "refused", refusal: "shift_required" },
			"Đã hủy. Còn phải hoàn 45.000đ: mở đơn để hoàn.",
		],
	])("words the refund %s (decision table)", async (_case, refunded, words) => {
		const done = cancel("cash");
		const cancelled = order({
			status: "cancelled",
			payment_status: "refund_pending",
		});
		state.answers = [
			{ state: "ok", refusal: null, replayed: false, order: cancelled },
			{ ...refunded, order: cancelled },
		];
		fireEvent.click(screen.getByTestId("cancel-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(done.mock.calls[0]?.[1]).toBe(words);
		expect(state.calls.map((call) => call.fn)).toEqual([
			"counter_order_act",
			"counter_refund",
		]);
	});
});
