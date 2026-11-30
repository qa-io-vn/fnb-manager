import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import {
	boardOf,
	orderOf,
	savedBillOf,
	tillBillOf,
	tillOrderOf,
} from "../test/board-fixture";
import type { BoardState } from "./board-model";
import { DeliveryActions, DeliveryFailedDialog } from "./delivery-ui";
import { QueuePage } from "./queue-page";
import type { Order, OrderDelivery } from "./types";

// counter:component/till-gate (ADR-079, Design 1 screens 07 to 09): the gate of the iPOS bill step on the board and on
// the delivery's steps.
// - decision table of the board's cards (lane × bill): Mới without a chip; Đang pha "Chưa nhập iPOS" or "HĐ #…"; Xong
//   with "Bắt đầu giao" (a delivery) or "Hoàn thành" (a takeaway) held and the line under it without a bill, open
//   with a saved or released one; a delivery of the step shows no "Thu tiền" until it is on its way; an order without
//   the step is unchanged (regression);
// - state transition: "Xong" is never held; the board's held button sends nothing;
// - the delivery's steps: "Bắt đầu giao" and "Người khác đi giao" held with the line (aria-describedby) until the bill;
//   the server's till_bill_required and till_payment_recorded in words.

const board = vi.hoisted(() => ({
	state: null as BoardState | null,
	updated: [] as Order[],
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	answer: null as unknown,
	role: "staff",
}));
vi.mock("./board-context", () => ({
	useBoard: () => ({
		state: board.state,
		update: (order: Order) => board.updated.push(order),
		dismissResynced: () => undefined,
	}),
	useBoardOffersVietQr: () => false,
}));
vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				board.calls.push({ fn, args });
				return { data: board.answer, error: null };
			},
		},
	}),
	useMember: () => ({
		member: {
			display_name: "Thu ngân mẫu",
			role: board.role,
			stores: [],
			store_ids: ["s"],
			tenant_id: "t",
		},
		userId: "u1",
	}),
	isManager: (member: { role: string }) =>
		member.role === "owner" || member.role === "manager",
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s", name: "Cửa hàng mẫu A" } }),
}));
vi.mock("./payment-dialog", () => ({
	PaymentDialog: ({ order }: { readonly order: Order }) => (
		<div data-testid="payment-dialog">{order.display_no}</div>
	),
}));

const DELIVERY: OrderDelivery = {
	zone_id: "zzzzzzzz-0000-4000-8000-000000000001",
	zone_name: "Phường Mẫu 1",
	fee: 0,
	eta_minutes: 30,
	eta_at: "2026-11-28T03:40:00Z",
	out_for_delivery_at: null,
	failed_at: null,
	failed_reason: null,
	shipper: null,
};

function ship(
	id: string,
	status: Order["status"],
	overrides: Partial<Order> = {},
) {
	return tillOrderOf(id, status, {
		display_no: `#${id.toUpperCase()}`,
		delivery: DELIVERY,
		...overrides,
	});
}

function queue(state: BoardState) {
	board.state = state;
	render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<MemoryRouter>
				<QueuePage />
			</MemoryRouter>
		</I18nProvider>,
	);
}

function card(id: string): HTMLElement {
	const found = screen
		.getAllByTestId("order-card")
		.find((each) => each.getAttribute("data-order-id") === id);
	if (found === undefined) throw new Error(`no card ${id}`);
	return found;
}

beforeEach(() => {
	board.updated = [];
	board.calls = [];
	board.answer = null;
	board.role = "staff";
});
afterEach(cleanup);

describe("the board's cards", () => {
	it("draws each card's bill by lane: no chip in Mới, the chip or the number from Đang pha, the held step in Xong", () => {
		queue(
			boardOf([
				ship("n1", "accepted"),
				ship("p1", "preparing"),
				ship("p2", "preparing", {
					type: "takeaway",
					delivery: null,
					till_bill: savedBillOf({ bill_no: "001235" }),
				}),
				ship("r1", "ready"),
				ship("r2", "ready", { till_bill: savedBillOf({ bill_no: "001233" }) }),
				ship("r3", "ready", { till_bill: tillBillOf({ state: "later" }) }),
				ship("t1", "ready", { type: "takeaway", delivery: null }),
				ship("o1", "out_for_delivery", {
					till_bill: savedBillOf({ bill_no: "001232" }),
				}),
				orderOf("x1", "ready", {
					type: "delivery",
					table: null,
					payment_status: "unpaid",
					delivery: DELIVERY,
				}),
			]),
		);
		expect(within(card("n1")).queryByTestId("till-chip")).toBeNull();
		expect(within(card("p1")).getByTestId("till-chip").textContent).toBe(
			"Chưa nhập iPOS",
		);
		expect(within(card("p2")).getByTestId("till-chip").textContent).toBe(
			"Đã nhập HĐ #001235",
		);
		// "Xong" is never held by the bill
		expect(
			(within(card("p1")).getByTestId("card-done") as HTMLButtonElement)
				.disabled,
		).toBe(false);

		const held = within(card("r1")).getByTestId("card-out_for_delivery");
		expect((held as HTMLButtonElement).disabled).toBe(true);
		const line = within(card("r1")).getByTestId("till-gate");
		expect(line.textContent).toBe("Nhập hóa đơn iPOS trước khi đi giao.");
		expect(held.getAttribute("aria-describedby")).toBe(line.id);
		expect(
			(
				within(card("r2")).getByTestId(
					"card-out_for_delivery",
				) as HTMLButtonElement
			).disabled,
		).toBe(false);
		expect(within(card("r2")).queryByTestId("till-gate")).toBeNull();
		// released with "Nhập sau": it may leave, and keeps its chip
		expect(
			(
				within(card("r3")).getByTestId(
					"card-out_for_delivery",
				) as HTMLButtonElement
			).disabled,
		).toBe(false);
		expect(within(card("r3")).getByTestId("till-chip").textContent).toBe(
			"Chưa nhập iPOS",
		);
		// a takeaway's "Hoàn thành" is held the same way
		expect(
			(within(card("t1")).getByTestId("card-complete") as HTMLButtonElement)
				.disabled,
		).toBe(true);
		expect(within(card("t1")).getByTestId("till-gate").textContent).toBe(
			"Nhập hóa đơn iPOS trước khi giao đơn cho khách.",
		);
		// a delivery of the step is paid at the door: "Thu tiền" only on its way
		for (const id of ["n1", "p1", "r1", "r2"])
			expect(within(card(id)).queryByTestId("card-pay")).toBeNull();
		expect(within(card("o1")).getByTestId("card-pay")).toBeTruthy();
		expect(within(card("t1")).getByTestId("card-pay")).toBeTruthy();
		// a native delivery is as before (regression): no chip, no gate, "Thu tiền" while unpaid
		expect(within(card("x1")).queryByTestId("till-chip")).toBeNull();
		expect(within(card("x1")).queryByTestId("till-gate")).toBeNull();
		expect(within(card("x1")).getByTestId("card-pay")).toBeTruthy();
	});

	it("sends nothing from a held button", () => {
		queue(boardOf([ship("r1", "ready")]));
		fireEvent.click(within(card("r1")).getByTestId("card-out_for_delivery"));
		expect(board.calls).toEqual([]);
	});
});

describe("the delivery's steps", () => {
	function actions(order: Order) {
		const changed: { order: Order; message?: string | undefined }[] = [];
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>
					<DeliveryActions
						order={order}
						onChanged={(next, message) =>
							changed.push({ order: next, message })
						}
					/>
				</MemoryRouter>
			</I18nProvider>,
		);
		return changed;
	}

	it("holds 'Bắt đầu giao' and 'Người khác đi giao' until the bill, the line naming why", () => {
		actions(ship("r1", "ready"));
		const start = screen.getByTestId(
			"act-out_for_delivery",
		) as HTMLButtonElement;
		const other = screen.getByTestId("pick-shipper") as HTMLButtonElement;
		expect(start.disabled).toBe(true);
		expect(other.disabled).toBe(true);
		const line = screen.getByTestId("till-gate");
		expect(line.textContent).toBe("Nhập hóa đơn iPOS trước khi đi giao.");
		expect(start.getAttribute("aria-describedby")).toBe(line.id);
		expect(other.getAttribute("aria-describedby")).toBe(line.id);
		expect(screen.queryByTestId("till-later-open")).toBeNull();
	});

	it("offers a manager 'Nhập sau' under the line", () => {
		board.role = "manager";
		actions(ship("r1", "ready"));
		expect(screen.getByTestId("till-later-open").textContent).toBe("Nhập sau");
	});

	it("lets a saved or released order go", () => {
		actions(ship("r1", "ready", { till_bill: savedBillOf() }));
		expect(
			(screen.getByTestId("act-out_for_delivery") as HTMLButtonElement)
				.disabled,
		).toBe(false);
		expect(screen.queryByTestId("till-gate")).toBeNull();
		cleanup();
		actions(ship("r1", "ready", { till_bill: tillBillOf({ state: "later" }) }));
		expect(
			(screen.getByTestId("act-out_for_delivery") as HTMLButtonElement)
				.disabled,
		).toBe(false);
	});

	it.each([
		[
			"till_bill_required",
			"Chưa nhập hóa đơn iPOS: nhập số bill trước khi đi giao.",
		],
		[
			"till_payment_recorded",
			"Đơn đã ghi thu tiền cho bill iPOS: bấm “Bỏ khoản đã thu” trên đơn trước (quá 10 phút thì nhờ quản lý), rồi hủy bill trên iPOS.",
		],
	])("words the server's %s", async (refusal, words) => {
		// the screen saw a saved bill; another device's answer says otherwise
		board.answer = {
			state: "refused",
			refusal,
			replayed: false,
			order: ship("r1", "ready"),
		};
		actions(ship("r1", "ready", { till_bill: savedBillOf() }));
		fireEvent.click(screen.getByTestId("act-out_for_delivery"));
		await waitFor(() =>
			expect(screen.getByTestId("delivery-message").textContent).toBe(words),
		);
	});
});

describe("a failed delivery of the step", () => {
	// review fix 3 and 6 (ADR-079): money recorded for the bill is undone first ("Bỏ khoản đã thu"), so the dialog holds
	// the failure while it stands; a saved bill is voided on iPOS, which the dialog reminds of
	it("offers no refund of the money taken for iPOS and holds the failure until the money is undone", () => {
		const paid = ship("o1", "out_for_delivery", {
			payment_status: "paid",
			till_bill: savedBillOf(),
			money: {
				paid: 29_000,
				refunded: 0,
				refund_open: 0,
				payments: [
					{
						id: "p",
						method: "cash",
						amount: 29_000,
						status: "succeeded",
						settled_at: "2026-11-28T08:00:00Z",
					},
				],
				refunds: [],
			},
		});
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>
					<DeliveryFailedDialog
						order={paid}
						onClose={() => undefined}
						onDone={() => undefined}
					/>
				</MemoryRouter>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("delivery-failed-refund")).toBeNull();
		const submit = screen.getByTestId("delivery-failed-submit");
		expect(submit.textContent).toBe("Báo giao không thành công");
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		expect(submit).toHaveProperty("disabled", true);
		const note = screen.getByTestId("delivery-failed-till-paid");
		expect(note.textContent).toBe(
			"Đơn đã ghi thu 29.000đ cho bill iPOS: bấm “Bỏ khoản đã thu” trên đơn trước rồi mới báo giao không thành công.",
		);
		expect(submit.getAttribute("aria-describedby")).toBe(note.id);
		expect(screen.getByTestId("delivery-failed-till-bill").textContent).toBe(
			"Đơn có bill iPOS #001234: báo giao không thành công xong, hủy bill này trên iPOS.",
		);
		fireEvent.click(submit);
		// nothing was sent, nothing refunded
		expect(board.calls).toEqual([]);
	});

	it("once the money is undone, reports the failure, reminds to void the bill and words the server's refusal", async () => {
		const undone = ship("o2", "out_for_delivery", {
			payment_status: "unpaid",
			till_bill: savedBillOf(),
			money: {
				paid: 0,
				refunded: 0,
				refund_open: 0,
				payments: [
					{
						id: "p",
						method: "cash",
						amount: 29_000,
						status: "voided",
						settled_at: "2026-11-28T08:00:00Z",
					},
				],
				refunds: [],
			},
		});
		// another device recorded money again meanwhile: the server's refusal in words
		board.answer = {
			state: "refused",
			refusal: "till_payment_recorded",
			replayed: false,
			order: undone,
		};
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>
					<DeliveryFailedDialog
						order={undone}
						onClose={() => undefined}
						onDone={() => undefined}
					/>
				</MemoryRouter>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("delivery-failed-till-paid")).toBeNull();
		expect(screen.getByTestId("delivery-failed-till-bill").textContent).toBe(
			"Đơn có bill iPOS #001234: báo giao không thành công xong, hủy bill này trên iPOS.",
		);
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		expect(
			(await screen.findByTestId("delivery-failed-message")).textContent,
		).toBe(
			"Đơn đã ghi thu tiền cho bill iPOS: bấm “Bỏ khoản đã thu” trên đơn trước (quá 10 phút thì nhờ quản lý), rồi hủy bill trên iPOS.",
		);
		expect(board.calls.map((call) => call.fn)).toEqual([
			"counter_delivery_act",
		]);
	});

	it("without a saved bill, says nothing of voiding one", () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>
					<DeliveryFailedDialog
						order={ship("o3", "out_for_delivery", {
							payment_status: "unpaid",
							till_bill: tillBillOf({ state: "later", version: 1 }),
						})}
						onClose={() => undefined}
						onDone={() => undefined}
					/>
				</MemoryRouter>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("delivery-failed-till-bill")).toBeNull();
		expect(screen.queryByTestId("delivery-failed-till-paid")).toBeNull();
	});
});
