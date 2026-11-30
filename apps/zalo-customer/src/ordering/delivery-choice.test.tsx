import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS, DEMO_ZONE_IDS } from "../demo/ordering-fixtures";
import type { DemoTill } from "../demo/ordering-world";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of C05 "Nhận món" when the store offers takeaway as well (the build that pays online,
// VITE_ONLINE_PAYMENT=on, mocked here), on the demo world. A decision table of the options away from a table:
// takeaway offered x delivery offered (and taken now) → which options show, which can be chosen and the way to pay:
// - takeaway and no delivery: "Mang đi" chosen, "Giao hàng" shown disabled with "Chưa nhận giao hàng";
// - takeaway and zones, but no counter method (a delivery is paid at the door): the same, never the default;
// - takeaway and delivery: the customer chooses "Giao hàng" over "Mang đi", the delivery block replaces the pick-up
//   time and the online ways, and the order is paid at the door (counter), never online;
// - regression: a table's QR shows the table and takeaway only (delivery is not a table's order).

vi.mock("./flag", async (importOriginal) => ({
	...(await importOriginal<typeof import("./flag")>()),
	ONLINE_PAYMENT_ENABLED: true,
}));

const NOW = new Date("2026-11-30T10:00:00+07:00");

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
});

async function toCheckout(
	settings: Partial<DemoSettings>,
	search = "?payments=online&takeaway=on",
	prepare: (till: DemoTill) => void = () => undefined,
) {
	const rendered = renderOrderingApp({
		search,
		settings: { onlinePayments: true, takeaway: true, ...settings },
	});
	// before the first menu is read
	prepare(rendered.till);
	await screen.findByTestId("home");
	fireEvent.click(await screen.findByTestId("home-tile-takeaway"));
	await screen.findByTestId("ordering-menu");
	const row = (await screen.findAllByTestId("menu-item")).find(
		(element) => element.getAttribute("data-item-id") === DEMO_ITEMS.bananaCake,
	);
	if (row === undefined) throw new Error("no cake");
	fireEvent.click(within(row).getAllByRole("button").at(-1) as HTMLElement);
	fireEvent.click(
		within(await screen.findByTestId("cart-bar")).getByRole("button"),
	);
	fireEvent.click(await screen.findByTestId("cart-continue"));
	await screen.findByTestId("checkout");
	return rendered;
}

describe("C05 away from a table, with takeaway", () => {
	it("shows Giao hàng disabled with Chưa nhận giao hàng where the store does not deliver", async () => {
		await toCheckout({ delivery: "off" });
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"takeaway",
		);
		const delivery = screen.getByTestId("fulfilment-delivery");
		expect(delivery).toHaveTextContent("Giao hàng");
		expect(delivery).toHaveAttribute("data-disabled", "true");
		expect(within(delivery).getByRole("radio")).toBeDisabled();
		expect(within(delivery).getByRole("radio")).toHaveAccessibleDescription(
			"Chưa nhận giao hàng",
		);
		expect(screen.getByTestId("fulfilment-delivery-off")).toHaveTextContent(
			/^Chưa nhận giao hàng$/,
		);
		expect(screen.queryByTestId("checkout-delivery")).toBeNull();
	});

	it("shows Giao hàng disabled, never chosen, where the store has zones but does not take the counter method", async () => {
		await toCheckout(
			{ delivery: "zones" },
			"?payments=online&takeaway=on",
			(till) => till.setCounterPayment(false),
		);
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"takeaway",
		);
		const delivery = screen.getByTestId("fulfilment-delivery");
		expect(delivery).toHaveAttribute("data-disabled", "true");
		expect(within(delivery).getByRole("radio")).toBeDisabled();
		expect(screen.getByTestId("fulfilment-delivery-off")).toHaveTextContent(
			/^Chưa nhận giao hàng$/,
		);
	});

	it("lets the customer choose Giao hàng over Mang đi, paid at the door and never online", async () => {
		const { till } = await toCheckout({ delivery: "zones" });
		expect(screen.getByTestId("fulfilment-delivery")).toHaveAttribute(
			"data-disabled",
			"false",
		);
		expect(screen.queryByTestId("fulfilment-delivery-off")).toBeNull();
		fireEvent.click(
			within(screen.getByTestId("fulfilment-delivery")).getByRole("radio"),
		);
		await screen.findByTestId("checkout-delivery");
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"delivery",
		);
		expect(screen.queryByTestId("checkout-pickup")).toBeNull();
		expect(screen.queryAllByTestId("payment-method")).toHaveLength(0);
		expect(screen.getByTestId("checkout-delivery-pay")).toHaveAttribute(
			"data-method",
			"counter",
		);
		fireEvent.click(
			within(
				screen
					.getAllByTestId("delivery-zone")
					.find(
						(zone) => zone.getAttribute("data-zone-id") === DEMO_ZONE_IDS.near,
					) as HTMLElement,
			).getByRole("radio"),
		);
		fireEvent.change(screen.getByTestId("delivery-address"), {
			target: { value: "Tòa Mẫu A, căn 12.05" },
		});
		fireEvent.change(screen.getByTestId("delivery-phone"), {
			target: { value: "0912345678" },
		});
		const submit = screen.getByTestId("checkout-submit");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-total")).toHaveAttribute(
				"data-price",
				"40000",
			),
		);
		await waitFor(() => expect(submit).toBeEnabled());
		expect(submit).toHaveTextContent("Đặt món");
		fireEvent.click(submit);
		const order = await screen.findByTestId("order");
		expect(order).toHaveAttribute("data-status", "accepted");
		expect(order).toHaveAttribute("data-payment", "unpaid");
		expect(screen.queryByTestId("pay-step")).toBeNull();
		expect(till.attempts()).toBe(0);
		expect(till.deliveryOf()?.zone).toBe(DEMO_ZONE_IDS.near);
	});

	it("offers a table and takeaway at a table, never delivery (regression)", async () => {
		renderOrderingApp({
			search: "?store=mau-1&src=table&t=demo-table-12&payments=online",
			settings: { onlinePayments: true, takeaway: true, delivery: "zones" },
		});
		await screen.findByTestId("ordering-menu");
		const row = (await screen.findAllByTestId("menu-item")).find(
			(element) =>
				element.getAttribute("data-item-id") === DEMO_ITEMS.bananaCake,
		);
		if (row === undefined) throw new Error("no cake");
		fireEvent.click(within(row).getAllByRole("button").at(-1) as HTMLElement);
		fireEvent.click(
			within(await screen.findByTestId("cart-bar")).getByRole("button"),
		);
		fireEvent.click(await screen.findByTestId("cart-continue"));
		await screen.findByTestId("checkout");
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"table",
		);
		expect(screen.getByTestId("fulfilment-table")).toBeInTheDocument();
		expect(screen.getByTestId("fulfilment-takeaway")).toBeInTheDocument();
		expect(screen.queryByTestId("fulfilment-delivery")).toBeNull();
		expect(screen.queryByTestId("fulfilment-delivery-off")).toBeNull();
	});
});
