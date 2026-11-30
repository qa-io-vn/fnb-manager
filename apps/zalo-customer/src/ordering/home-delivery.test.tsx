import { RestError } from "@fnb/zalo-mini";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of C01 for a store that delivers (C9) and of delivery's state between menu reads (C14), in the
// ordering build on the demo world:
// - decision table on the home: delivery (off, one free zone, three zones) x table orders (on, `tables` off) x a
//   table's link → which tiles show, in which order, the hero line; the delivery tile opens the menu with delivery
//   chosen; a pause shows on the delivery tile;
// - state transitions (C14): a store read closed (the customer opened the app before it opened) or paused takes
//   deliveries once the version poll says the store takes orders again, without reading the menu again;
// - state transitions of the first menu read: while it is on its way no tile and no hero line show (placeholders hold
//   their place), then the store's own tiles; a read that fails promises nothing (no table at a delivery-only store);
// - security: the home names no price and no table where the store has none.

const FREE: Partial<DemoSettings> = { delivery: "free", tables: false };
const TABLE = "?store=mau-1&src=table&t=demo-table-12";
/** the version poll runs every 3 seconds: a change shows within two */
const POLLED = { timeout: 8000 };
const NOW = new Date("2026-11-30T10:00:00+07:00");

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
});

async function tiles(): Promise<readonly string[]> {
	const grid = await screen.findByTestId("home-tiles");
	return within(grid)
		.getAllByRole("button")
		.map((tile) => tile.getAttribute("data-testid") ?? "");
}

describe("C01 for a store that delivers (C9)", () => {
	it("puts Giao tận nơi first with the zone and Miễn phí giao, shows no table tile and promises no table", async () => {
		renderOrderingApp({ settings: FREE });
		await screen.findByTestId("home-tile-delivery");
		expect(await tiles()).toEqual(["home-tile-delivery", "home-tile-menu"]);
		const tile = screen.getByTestId("home-tile-delivery");
		expect(tile).toHaveTextContent("Giao tận nơiTrong khu · Miễn phí giao");
		expect(tile).toHaveAttribute("data-wide", "true");
		expect(tile).toHaveAttribute("data-state", "open");
		expect(screen.getByTestId("home-tile-menu")).toHaveAttribute(
			"data-wide",
			"true",
		);
		expect(screen.getByTestId("hero-line")).toHaveTextContent(
			"Đặt món trong ứng dụng, quán giao tận nơi.",
		);
		const home = screen.getByTestId("home");
		expect(home).not.toHaveTextContent(/Quét mã|tại bàn/);
		expect(home.querySelector("[data-price]")).toBeNull();
	});

	it("opens the menu with delivery chosen", async () => {
		renderOrderingApp({ settings: FREE });
		fireEvent.click(await screen.findByTestId("home-tile-delivery"));
		expect(await screen.findByTestId("delivery-banner")).toHaveTextContent(
			"Giao hàng tận nơi",
		);
	});

	it("keeps the table tile beside delivery where the store takes table orders, and words several zones", async () => {
		renderOrderingApp({ settings: { delivery: "zones" } });
		await screen.findByTestId("home-tile-delivery");
		expect(await tiles()).toEqual([
			"home-tile-delivery",
			"home-tile-table",
			"home-tile-menu",
		]);
		expect(screen.getByTestId("home-tile-delivery")).toHaveTextContent(
			"3 khu vực · Có phí giao",
		);
		expect(screen.getByTestId("home-tile-table")).toHaveAttribute(
			"data-wide",
			"false",
		);
	});

	it("offers no delivery tile at a table (a table's order is served there)", async () => {
		renderOrderingApp({ search: TABLE, settings: { delivery: "free" } });
		await screen.findByTestId("ordering-menu");
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Trang chủ"),
		);
		await screen.findByTestId("home-tile-table");
		expect(screen.queryByTestId("home-tile-delivery")).toBeNull();
		expect(screen.getByTestId("hero-line")).toHaveAttribute(
			"data-line",
			"table",
		);
	});

	it("says on the tile that deliveries are paused", async () => {
		renderOrderingApp({ settings: { ...FREE, orderingReason: "paused" } });
		const tile = await screen.findByTestId("home-tile-delivery");
		await waitFor(() => expect(tile).toHaveAttribute("data-state", "paused"));
		expect(
			within(tile).getByTestId("home-tile-delivery-hold"),
		).toHaveTextContent("Tạm dừng nhận đơn giao");
	});

	it("shows no tile and no hero line while the menu is on its way, then the store's own (no reflow, no wrong promise)", async () => {
		const { world } = renderOrderingApp({ settings: FREE });
		// hold the menu's answer until the test lets it go
		const held: (() => void)[] = [];
		world.setGate((fn) =>
			fn === "customer_menu"
				? new Promise<void>((resolve) => held.push(resolve))
				: Promise.resolve(),
		);
		await waitFor(() => expect(held).toHaveLength(1));
		expect(screen.getByTestId("home-tiles-pending")).toHaveAttribute(
			"aria-hidden",
			"true",
		);
		expect(screen.queryByTestId("home-tiles")).toBeNull();
		for (const tile of ["delivery", "table", "takeaway", "menu"])
			expect(screen.queryByTestId(`home-tile-${tile}`)).toBeNull();
		const line = screen.getByTestId("hero-line");
		expect(line).toHaveAttribute("data-line", "pending");
		expect(line).toHaveTextContent("");
		expect(screen.getByTestId("home")).not.toHaveTextContent(
			/Xem thực đơn của quán|Quét mã|giao tận nơi/,
		);
		held[0]?.();
		expect(await tiles()).toEqual(["home-tile-delivery", "home-tile-menu"]);
		expect(screen.queryByTestId("home-tiles-pending")).toBeNull();
		expect(screen.getByTestId("hero-line")).toHaveAttribute(
			"data-line",
			"ordering.heroLineDelivery",
		);
	});

	it("promises no table at a delivery-only store whose menu could not be read", async () => {
		const { world } = renderOrderingApp({ settings: FREE });
		world.setGate((fn) =>
			fn === "customer_menu"
				? Promise.reject(new RestError(0))
				: Promise.resolve(),
		);
		expect(await tiles()).toEqual(["home-tile-menu"]);
		expect(screen.getByTestId("hero-line")).toHaveAttribute(
			"data-line",
			"ordering.heroLineMenu",
		);
		expect(screen.getByTestId("home")).not.toHaveTextContent(/bàn/i);
		// the menu tile still leads to the menu, whose read is tried again there
		fireEvent.click(screen.getByTestId("home-tile-menu"));
		expect(await screen.findByTestId("failed")).toBeInTheDocument();
	});

	it("shows only the menu tile and its own line where the store takes no order type in the app", async () => {
		renderOrderingApp({ settings: { tables: false } });
		await screen.findByTestId("home-tile-menu");
		await waitFor(() =>
			expect(screen.getByTestId("hero-line")).toHaveAttribute(
				"data-line",
				"ordering.heroLineMenu",
			),
		);
		expect(await tiles()).toEqual(["home-tile-menu"]);
	});
});

describe("delivery follows the store's polled state (C14)", () => {
	it("takes deliveries once the store opens, for a customer who opened the app before (no new menu read)", async () => {
		const { till } = renderOrderingApp({
			settings: { ...FREE, orderingReason: "closed_now" },
		});
		fireEvent.click(await screen.findByTestId("closed-menu"));
		expect(await screen.findByTestId("ordering-closed")).toBeInTheDocument();
		expect(screen.queryAllByTestId("menu-item-add")).toEqual([]);
		till.setOrdering(null);
		await waitFor(
			() => expect(screen.queryByTestId("ordering-closed")).toBeNull(),
			POLLED,
		);
		expect(screen.getByTestId("delivery-banner")).toBeInTheDocument();
		expect(screen.getAllByTestId("menu-item-add").length).toBeGreaterThan(0);
	}, 30_000);

	it("takes deliveries again when a pause ends, and holds them when the store pauses", async () => {
		const { till } = renderOrderingApp({
			settings: { ...FREE, orderingReason: "paused" },
		});
		fireEvent.click(await screen.findByTestId("home-tile-delivery"));
		const held = await screen.findByTestId("ordering-paused");
		expect(held).toHaveTextContent(
			"Chưa nhận giao hàng. Quán tạm dừng nhận đơn giao hàng",
		);
		till.setOrdering(null);
		await waitFor(
			() => expect(screen.queryByTestId("ordering-paused")).toBeNull(),
			POLLED,
		);
		expect(screen.getAllByTestId("menu-item-add").length).toBeGreaterThan(0);
		till.setOrdering("busy");
		await waitFor(
			() =>
				expect(screen.getByTestId("ordering-paused")).toHaveAttribute(
					"data-reason",
					"busy",
				),
			POLLED,
		);
		expect(screen.queryAllByTestId("menu-item-add")).toEqual([]);
	}, 30_000);
});
