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
import { boardOf, orderOf } from "../test/board-fixture";
import type { BoardState } from "./board-model";
import { QueuePage } from "./queue-page";
import type { Order, OrderDelivery, OrderStatus } from "./types";

// counter:component/delivery-queue (ADR-078): deliveries in the queue (S02 with Đang giao).
// - state transitions on the board: a delivery's card in Mới, Xong (with "Bắt đầu giao", never "Hoàn thành"), Đang
//   giao (with "Đã giao") and among the day's closed orders when it failed ("Giao không thành công");
// - decision table of the phone's tabs: a store with a delivery on the board has a fourth tab "Đang giao", one without
//   keeps its three (regression); the tablet's row of Đang giao is drawn only with a delivery on its way;
// - use case: "Bắt đầu giao" on a card sends no shipper (the person who taps it goes); "Đã giao" on an unpaid card opens
//   "Thu tiền" first; an unpaid delivery keeps "Chưa thu tiền" and its zone chip; the card never shows an address.

const board = vi.hoisted(() => ({
	state: null as BoardState | null,
	updated: [] as Order[],
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	answer: null as unknown,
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
}));
vi.mock("./payment-dialog", () => ({
	PaymentDialog: ({ order }: { readonly order: Order }) => (
		<div data-testid="payment-dialog">{order.display_no}</div>
	),
}));

function delivery(overrides: Partial<OrderDelivery> = {}): OrderDelivery {
	return {
		zone_id: "zzzzzzzz-0000-4000-8000-000000000001",
		zone_name: "Phường Mẫu 1",
		fee: 15_000,
		eta_minutes: 30,
		eta_at: "2026-11-28T03:40:00Z",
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
		display_no: `#${id.toUpperCase()}`,
		type: "delivery",
		table: null,
		payment_status: "unpaid",
		total: 45_000,
		delivery_fee: 15_000,
		delivery: delivery(),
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
});

afterEach(cleanup);

describe("deliveries in the queue", () => {
	it("puts each delivery in its lane with its zone chip and its step, never 'Hoàn thành'", () => {
		queue(
			boardOf([
				shipping("a1", "accepted"),
				shipping("r1", "ready"),
				shipping("o1", "out_for_delivery", {
					delivery: delivery({ out_for_delivery_at: "2026-11-28T03:10:00Z" }),
				}),
			]),
		);
		expect(
			within(screen.getByTestId("lane-new")).getByText("#A1", { exact: false }),
		).toBeInTheDocument();
		const ready = card("r1");
		expect(screen.getByTestId("lane-done")).toContainElement(ready);
		expect(within(ready).getByTestId("delivery-chip")).toHaveTextContent(
			"Giao hàng · Phường Mẫu 1",
		);
		expect(within(ready).getByTestId("open-order")).toHaveTextContent(
			"Giao hàng",
		);
		expect(
			within(ready).getByTestId("card-out_for_delivery"),
		).toHaveTextContent("Bắt đầu giao");
		expect(within(ready).queryByTestId("card-complete")).toBeNull();
		expect(within(ready).getByTestId("payment-status")).toHaveTextContent(
			"Chưa thu tiền",
		);
		const out = card("o1");
		expect(screen.getByTestId("lane-delivering")).toContainElement(out);
		expect(within(out).getByTestId("order-status")).toHaveTextContent(
			"Đang giao",
		);
		expect(within(out).getByTestId("card-delivered")).toHaveTextContent(
			"Đã giao",
		);
		// the counter writes the day too when the time is not on today (the test runs on another day)
		expect(within(out).getByTestId("card-eta")).toHaveTextContent(
			/^Dự kiến tới (28\/11 )?10:40$/,
		);
		expect(
			within(screen.getByTestId("lane-delivering")).getByRole("heading"),
		).toHaveTextContent("Đang giao · 1");
	});

	it("gives the phone a fourth tab 'Đang giao' with a delivery on the board, and keeps three without (regression)", () => {
		queue(boardOf([shipping("r1", "ready")]));
		const tabs = within(screen.getByTestId("lane-tabs")).getAllByRole("button");
		expect(tabs.map((tab) => tab.textContent)).toEqual([
			"Mới · 0",
			"Đang pha · 0",
			"Xong · 1",
			"Đang giao · 0",
		]);
		// on a tablet the empty row of Đang giao is not drawn
		expect(screen.getByTestId("lane-delivering").className).toContain(
			"md:hidden",
		);
		fireEvent.click(tabs[3] as HTMLElement);
		expect(screen.getByTestId("lane-delivering").className).toMatch(
			/(^| )flex( |$)/,
		);
		expect(screen.getByTestId("lane-new").className).toMatch(
			/(^| )hidden( |$)/,
		);
		cleanup();

		queue(boardOf([orderOf("t1", "ready")]));
		expect(
			within(screen.getByTestId("lane-tabs"))
				.getAllByRole("button")
				.map((tab) => tab.textContent),
		).toEqual(["Mới · 0", "Đang pha · 0", "Xong · 1"]);
		expect(screen.queryByTestId("lane-delivering")).toBeNull();
	});

	it("starts a delivery from its card with no shipper sent", async () => {
		const ready = shipping("r1", "ready", { version: 3 });
		board.answer = {
			state: "ok",
			refusal: null,
			replayed: false,
			order: shipping("r1", "out_for_delivery", { version: 4 }),
		};
		queue(boardOf([ready]));
		fireEvent.click(within(card("r1")).getByTestId("card-out_for_delivery"));
		await waitFor(() => expect(board.updated).toHaveLength(1));
		expect(board.calls).toEqual([
			{
				fn: "counter_delivery_act",
				args: {
					p_order: "r1",
					p_action: "out_for_delivery",
					p_expected_version: 3,
					p_reason: null,
					p_shipper: null,
				},
			},
		]);
	});

	it("opens 'Thu tiền' when 'Đã giao' is tapped on an unpaid delivery, and delivers a paid one", async () => {
		queue(boardOf([shipping("o1", "out_for_delivery")]));
		fireEvent.click(within(card("o1")).getByTestId("card-delivered"));
		expect(screen.getByTestId("payment-dialog")).toHaveTextContent("#O1");
		expect(board.calls).toEqual([]);
		cleanup();

		board.answer = {
			state: "ok",
			refusal: null,
			replayed: false,
			order: shipping("o2", "completed", { payment_status: "paid" }),
		};
		queue(
			boardOf([shipping("o2", "out_for_delivery", { payment_status: "paid" })]),
		);
		fireEvent.click(within(card("o2")).getByTestId("card-delivered"));
		await waitFor(() => expect(board.calls).toHaveLength(1));
		expect(board.calls[0]?.args.p_action).toBe("delivered");
	});

	it("keeps 'Đã giao' on a card closed while a refund of the order is open, and open when it was partly refunded", () => {
		queue(
			boardOf([
				shipping("p1", "out_for_delivery", {
					payment_status: "refund_pending",
				}),
				shipping("p2", "out_for_delivery", {
					payment_status: "partially_refunded",
				}),
			]),
		);
		expect(within(card("p1")).getByTestId("card-delivered")).toBeDisabled();
		expect(within(card("p2")).getByTestId("card-delivered")).toBeEnabled();
	});

	it("lists a failed delivery among the day's closed orders, in words", () => {
		queue(
			boardOf([
				shipping("f1", "delivery_failed", {
					delivery: delivery({
						eta_at: null,
						failed_at: "2026-11-28T04:00:00Z",
						failed_reason: "not_reachable",
					}),
				}),
				orderOf("c1", "completed", { completed_at: "2026-11-28T03:30:00Z" }),
			]),
		);
		const closed = screen.getByTestId("closed-today");
		expect(closed).toHaveTextContent(
			"Đã xong, đã hủy và giao không thành công hôm nay · 2",
		);
		const rows = within(closed).getAllByTestId("closed-order");
		expect(rows[0]).toHaveTextContent("Giao hàng #F1");
		expect(within(closed).getAllByTestId("order-status")[0]).toHaveTextContent(
			"Giao không thành công",
		);
		// nothing on its way: the tablet draws no row of Đang giao
		expect(screen.getByTestId("lane-delivering").className).toContain(
			"md:hidden",
		);
		// a failed delivery takes no payment: no "Thu tiền" anywhere
		expect(screen.queryByTestId("card-pay")).toBeNull();
	});
});
