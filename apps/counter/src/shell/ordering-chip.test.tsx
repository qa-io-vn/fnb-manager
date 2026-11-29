import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { BoardState } from "../orders/board-model";
import { boardOf } from "../test/board-fixture";
import { syntheticPack } from "../test/brand-pack";
import { OrderingChip } from "./ordering-chip";

// counter:component/ordering-chip (brand design v2: "the brand's line · taking orders" in the top bar):
// - state transitions of the store's ordering state as the board answers it: no answer yet (nothing), taking orders,
//   paused or closed (the plain words, whatever the reason);
// - decision table of the words: taking orders or not x a brand pack or none: only "taking orders" has the brand's
//   voice, a pause never does;
// - regression: the chip's test id and its words for a screen reader are there at every width.

const board = vi.hoisted(() => ({ state: null as BoardState | null }));
vi.mock("../orders/board-context", () => ({
	useBoard: () => ({ state: board.state }),
}));

afterEach(cleanup);

function chip(state: BoardState, copy = false) {
	board.state = state;
	render(
		<I18nProvider
			language="vi"
			catalogs={catalogs}
			copy={copy ? syntheticPack() : null}
		>
			<OrderingChip />
		</I18nProvider>,
	);
}

describe("the taking-orders chip", () => {
	it("shows nothing before the board has answered", () => {
		chip(boardOf([], { ordering: null }));
		expect(screen.queryByTestId("ordering-chip")).not.toBeInTheDocument();
	});

	it("says the neutral words while the store takes orders", () => {
		chip(boardOf([]));
		expect(screen.getByTestId("ordering-chip")).toHaveTextContent(
			"Đang nhận đơn",
		);
	});

	it("says the brand's line when the brand has one", () => {
		chip(boardOf([]), true);
		expect(screen.getByTestId("ordering-chip")).toHaveTextContent(
			"Mẫu ba đây! Đang nhận đơn",
		);
	});

	it.each([
		["paused", "paused"],
		["closed", "closed"],
		["a store with no staff online", "no_staff_online"],
	])(
		"keeps the plain words when orders are not taken (%s), whatever the brand's voice",
		(_name, reason) => {
			chip(boardOf([], { ordering: { accepting: false, reason } }), true);
			const element = screen.getByTestId("ordering-chip");
			expect(element).toHaveTextContent("Tạm ngừng nhận đơn");
			expect(element).not.toHaveTextContent("đây");
		},
	);

	it("is read aloud on every width: the words are in the page for a screen reader", () => {
		chip(boardOf([]));
		const element = screen.getByTestId("ordering-chip");
		expect(element.querySelector(".sr-only")?.textContent).toBe(
			"Đang nhận đơn",
		);
	});
});
