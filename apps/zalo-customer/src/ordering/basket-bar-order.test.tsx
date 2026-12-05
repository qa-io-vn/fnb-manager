import { openOrderLines } from "@fnb/ordering";
import type { OrderSummary } from "@fnb/zalo-mini/ordering";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import { renderOrderingApp } from "../test/render-ordering";
import { orderingCatalogs } from "./i18n/catalog";

// Deep dive C12 (design spec 6.1 item 1): with an order open, the strip above the tabs hides on the menu while the
// basket bar shows, and the basket bar carries the order on its left, opening C06. Adding the first item used to show
// three bars for a moment and log "at most 2 bars", because the strip said its new height only through a
// ResizeObserver. ISTQB: a state transition (order open → menu → first item → the order on the basket bar → C06),
// a decision table of the order's number and status against its lines, and error guessing for the console error.

const TABLE = "?store=mau-1&src=table&t=demo-table-12";

afterEach(() => {
	vi.restoreAllMocks();
});

async function addBlackCoffee() {
	const row = (await screen.findAllByTestId("menu-item")).find(
		(element) =>
			element.getAttribute("data-item-id") === DEMO_ITEMS.blackCoffee,
	);
	if (row === undefined) throw new Error("no black coffee");
	fireEvent.click(
		within(row).getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }),
	);
	return screen.findByTestId("cart-bar");
}

async function placeOrder() {
	fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
	fireEvent.click(await screen.findByTestId("cart-continue"));
	const submit = await screen.findByTestId("checkout-submit");
	await waitFor(() => expect(submit).toBeEnabled());
	fireEvent.click(submit);
	return screen.findByTestId("order");
}

describe("the basket bar with an order open (C12)", () => {
	it("swaps the strip for the order on the basket bar, with two bars and no error, and opens the order", async () => {
		const errors = vi.spyOn(console, "error");
		renderOrderingApp({ search: TABLE });
		await screen.findByTestId("ordering-menu");
		await addBlackCoffee();
		await placeOrder();
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Thực đơn"),
		);
		await screen.findByTestId("ordering-menu");
		// the basket is empty: the strip shows the order
		const strip = await screen.findByTestId("active-order-strip");
		expect(strip).toBeVisible();
		const orderId = strip.getAttribute("data-order-id");
		expect(orderId).not.toBeNull();
		const bar = await addBlackCoffee();
		// the first item: the strip is hidden and not counted, the basket bar carries the order
		const link = await within(bar).findByRole("link");
		expect(link).toHaveAttribute("data-testid", "cart-bar-order");
		expect(link).toHaveAttribute("data-order-id", orderId ?? "");
		expect(link.textContent).toMatch(/^Đơn #\d+, Mời thanh toán tại quầy$/);
		// the accessible name is the visible words (axe: label-content-name-mismatch)
		expect(link).toHaveAccessibleName(
			/^Đơn #\d+\s*,\s*Mời thanh toán tại quầy$/,
		);
		expect(link).not.toHaveAttribute("aria-label");
		expect(screen.getByTestId("above-tabs")).not.toBeVisible();
		expect(screen.getByTestId("shell")).toHaveAttribute(
			"data-bottom-bars",
			"2",
		);
		// the basket keeps one button of its own, its words stacked beside the order
		expect(within(bar).getAllByRole("button")).toHaveLength(1);
		expect(within(bar).getByRole("button")).toHaveAttribute(
			"data-layout",
			"stacked",
		);
		expect(
			errors.mock.calls.filter((call) =>
				String(call[0]).includes("bars at the bottom"),
			),
		).toEqual([]);
		fireEvent.click(link);
		expect(await screen.findByTestId("order")).toBeInTheDocument();
		expect(screen.queryByTestId("ordering-menu")).not.toBeInTheDocument();
	}, 30_000);

	it("shows the basket alone when no order is open", async () => {
		renderOrderingApp({ search: TABLE });
		await screen.findByTestId("ordering-menu");
		const bar = await addBlackCoffee();
		expect(within(bar).queryByRole("link")).not.toBeInTheDocument();
		expect(within(bar).getAllByRole("button")).toHaveLength(1);
		expect(within(bar).getByRole("button")).toHaveAttribute(
			"data-layout",
			"row",
		);
		expect(screen.queryByTestId("above-tabs")).not.toBeVisible();
	});
});

describe("the open order's lines on the basket bar", () => {
	const t = (key: string, params?: Readonly<Record<string, string | number>>) =>
		(orderingCatalogs.vi[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) =>
			String(params?.[name] ?? ""),
		);
	const order = (overrides: Partial<OrderSummary>): OrderSummary =>
		({
			id: "order-1",
			displayNo: "#012",
			type: "takeaway",
			status: "preparing",
			paymentStatus: "paid",
			...overrides,
		}) as OrderSummary;

	it.each([
		[{}, ["Đơn #012", "Đang pha"]],
		[
			{ type: "table", status: "accepted", paymentStatus: "unpaid" },
			["Đơn #012", "Mời thanh toán tại quầy"],
		],
		// a takeaway of the iPOS bill step: made at once, paid on pick-up (ADR-079)
		[
			{ status: "accepted", paymentStatus: "unpaid" },
			["Đơn #012", "Quán đã nhận"],
		],
		[
			{ type: "delivery", status: "accepted" },
			["Đơn #012", "Đã nhận đơn giao"],
		],
		[{ status: "ready" }, ["Đơn #012", "Mời lấy món"]],
		[
			{ displayNo: null, status: "awaiting_payment", paymentStatus: "unpaid" },
			["Đơn đang chờ thanh toán", null],
		],
		[{ displayNo: null, status: "preparing" }, ["Đơn của bạn", "Đang pha"]],
	] as const)("reads %o as %o", (overrides, lines) => {
		expect(openOrderLines(order(overrides), t)).toEqual(lines);
	});
});
