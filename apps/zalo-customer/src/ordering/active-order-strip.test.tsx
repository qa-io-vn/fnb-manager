import type { OrderingValue } from "@fnb/ordering";
import type { OrderSummary } from "@fnb/zalo-mini/ordering";
import { I18nProvider } from "@fnb/zalo-mini/react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActiveOrderStrip } from "./active-order-strip";
import { orderingCatalogs } from "./i18n/catalog";

// Deep dive C12: the strip above the tabs reads the open order in the basket bar's words. Decision table of the
// order's number (present, none) and status (awaiting payment, preparing, accepted unpaid, a delivery accepted) against
// the strip's line: two parts joined by " · " only when both are there, so an unpaid order without a number reads
// "Đơn đang chờ thanh toán" (as the basket bar does), never " · Chờ thanh toán" with an empty number.

const ordering = vi.hoisted(() => ({ orders: [] as OrderSummary[] }));

vi.mock("@fnb/ordering", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fnb/ordering")>();
	return {
		...actual,
		useOrdering: (): Partial<OrderingValue> => ({
			orders: {
				status: "ready",
				data: { orders: ordering.orders, nextBefore: null },
			},
			reloadOrders: () => undefined,
			cart: actual.EMPTY_CART,
			store: "mau-1",
		}),
	};
});

afterEach(() => {
	ordering.orders = [];
});

function order(overrides: Partial<OrderSummary>): OrderSummary {
	return {
		id: "order-1",
		displayNo: "#012",
		type: "takeaway",
		status: "preparing",
		paymentStatus: "paid",
		...overrides,
	} as OrderSummary;
}

function showStrip(summary: OrderSummary, path = "/") {
	ordering.orders = [summary];
	render(
		<I18nProvider language="vi" catalogs={orderingCatalogs}>
			<MemoryRouter initialEntries={[path]}>
				<ActiveOrderStrip />
			</MemoryRouter>
		</I18nProvider>,
	);
	return screen.findByTestId("active-order-line");
}

describe("the strip above the tabs (C12)", () => {
	it.each([
		[
			{ displayNo: null, status: "awaiting_payment", paymentStatus: "unpaid" },
			"Đơn đang chờ thanh toán",
		],
		[{}, "Đơn #012 · Đang pha"],
		[
			{ type: "table", status: "accepted", paymentStatus: "unpaid" },
			"Đơn #012 · Mời thanh toán tại quầy",
		],
		// an unpaid takeaway accepted is one of a store of the iPOS bill step: made at once, paid on pick-up (ADR-079)
		[
			{ status: "accepted", paymentStatus: "unpaid" },
			"Đơn #012 · Quán đã nhận",
		],
		[
			{ type: "delivery", status: "accepted", paymentStatus: "unpaid" },
			"Đơn #012 · Đã nhận đơn giao",
		],
		[
			{
				displayNo: "#013",
				status: "awaiting_payment",
				paymentStatus: "unpaid",
			},
			"Đơn #013 · Chờ thanh toán",
		],
		[{ displayNo: null, status: "preparing" }, "Đơn của bạn · Đang pha"],
	] as const)("reads %o as %s", async (overrides, line) => {
		const shown = await showStrip(order(overrides));
		expect(shown.textContent).toBe(line);
		expect(shown.textContent).not.toMatch(/^\s*·/);
		expect(screen.getByTestId("active-order-strip")).toHaveTextContent(
			`${line}Xem ›`,
		);
	});

	it("hides on the order's own screen", async () => {
		ordering.orders = [order({})];
		render(
			<I18nProvider language="vi" catalogs={orderingCatalogs}>
				<MemoryRouter initialEntries={["/don/order-1"]}>
					<ActiveOrderStrip />
				</MemoryRouter>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("active-order-strip")).not.toBeInTheDocument();
	});
});
