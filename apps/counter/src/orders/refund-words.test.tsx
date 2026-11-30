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
import { refundMethod, refundPending, refundToSettle } from "./api";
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
//   amount and its limit), the note's amount following the amount typed.

const state = vi.hoisted(() => {
	const shared = {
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
	isManager: () => false,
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
): Money["refunds"][number] {
	return {
		id: `rrrrrrrr-${status}-${method}`,
		method,
		amount,
		status,
		requested_at: "2026-11-30T03:30:00Z",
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
