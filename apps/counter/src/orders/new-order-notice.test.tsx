import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { boardOf, line, orderOf } from "../test/board-fixture";
import { syntheticPack } from "../test/brand-pack";
import type { BoardState } from "./board-model";
import { itemCount, NewOrderNotice, NOTICE_MS } from "./new-order-notice";

// counter:component/new-order-notice (brand design v2: the new-order notice with the number, the place, the count and
// "Mở đơn"):
// - state transitions: nothing, a fresh order (shown), the next answer without a fresh one (still shown), a newer
//   fresh order (replaces it), the time out (gone), "Mở đơn" (gone, the order opened), the order taken on by anybody
//   (gone at once), the order already open on this screen (never drawn over it);
// - equivalence partitions of the order: a table, a takeaway, no number, one line of several, several lines;
// - boundary values of the time: just before NOTICE_MS (still there) and at it (gone);
// - decision table of the words: a brand pack or none (the title only; the number, place and count are facts);
// - regression: it is a polite status, never a dialog, and does not print.

const board = vi.hoisted(() => ({ state: null as BoardState | null }));
vi.mock("./board-context", () => ({
	useBoard: () => ({ state: board.state }),
}));

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

function Opened() {
	return <p data-testid="opened">opened</p>;
}

function notice(state: BoardState, copy = false) {
	board.state = state;
	const view = () => (
		<I18nProvider
			language="vi"
			catalogs={catalogs}
			copy={copy ? syntheticPack() : null}
		>
			<MemoryRouter initialEntries={["/don"]}>
				<Routes>
					<Route path="/don" element={<NewOrderNotice />} />
					<Route path="/don/:id" element={<Opened />} />
				</Routes>
			</MemoryRouter>
		</I18nProvider>
	);
	const rendered = render(view());
	return {
		answer(next: BoardState) {
			board.state = next;
			rendered.rerender(view());
		},
	};
}

describe("what the notice says", () => {
	it("is not there while no order is fresh", () => {
		notice(boardOf([orderOf("a", "accepted")]));
		expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
	});

	it("names the order's number, its place and its count, with the neutral title", () => {
		const o = orderOf("a", "accepted", {
			display_no: "#A30",
			type: "takeaway",
			table: null,
			lines: [line("Mẫu một", 2)],
		});
		notice(boardOf([o], { fresh: ["a"] }));
		const element = screen.getByTestId("new-order-notice");
		expect(element).toHaveTextContent("Có đơn mới");
		expect(screen.getByTestId("new-order-notice-detail").textContent).toBe(
			"#A30 · Mang đi · 2 món",
		);
		expect(element.getAttribute("role")).toBe("status");
	});

	it("says a table order's table, and adds the quantities of its lines", () => {
		const o = orderOf("a", "accepted", {
			display_no: "#A31",
			table: { id: "t", label: "Bàn 12" },
			lines: [line("Mẫu một", 2), line("Mẫu hai", 3)],
		});
		expect(itemCount(o)).toBe(5);
		notice(boardOf([o], { fresh: ["a"] }));
		expect(screen.getByTestId("new-order-notice-detail").textContent).toBe(
			"#A31 · Bàn 12 · 5 món",
		);
	});

	it("starts at the place when the order has no number", () => {
		notice(
			boardOf([orderOf("a", "accepted", { display_no: null })], {
				fresh: ["a"],
			}),
		);
		expect(screen.getByTestId("new-order-notice-detail").textContent).toBe(
			"Bàn 7 · 1 món",
		);
	});

	it("takes the brand's title when the brand has a pack, and keeps the facts and the button plain", () => {
		notice(boardOf([orderOf("a", "accepted")], { fresh: ["a"] }), true);
		const element = screen.getByTestId("new-order-notice");
		expect(element).toHaveTextContent("Đơn mới đây!");
		expect(screen.getByTestId("new-order-notice-detail").textContent).toBe(
			"#A01 · Bàn 7 · 1 món",
		);
		expect(screen.getByTestId("new-order-notice-open")).toHaveTextContent(
			"Mở đơn",
		);
	});

	it("shows the newest of several fresh orders", () => {
		notice(
			boardOf(
				[
					orderOf("a", "accepted", { display_no: "#A01" }),
					orderOf("b", "accepted", { display_no: "#A02" }),
				],
				{ fresh: ["a", "b"] },
			),
		);
		expect(screen.getByTestId("new-order-notice-detail").textContent).toContain(
			"#A02",
		);
	});
});

describe("how long it stays and what it does", () => {
	const a = orderOf("a", "accepted", { display_no: "#A01" });
	const b = orderOf("b", "accepted", { display_no: "#A02" });

	it("is still there just before the time and gone at it (boundary)", () => {
		notice(boardOf([a], { fresh: ["a"] }));
		act(() => {
			vi.advanceTimersByTime(NOTICE_MS - 1);
		});
		expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
	});

	it("stays through an answer that brings nothing new, and a newer order replaces it and restarts the time", () => {
		const view = notice(boardOf([a], { fresh: ["a"], cursor: 1 }));
		act(() => {
			vi.advanceTimersByTime(NOTICE_MS - 1000);
		});
		view.answer(boardOf([a], { fresh: [], cursor: 2 }));
		expect(screen.getByTestId("new-order-notice-detail").textContent).toContain(
			"#A01",
		);
		view.answer(boardOf([a, b], { fresh: ["b"], cursor: 3 }));
		expect(screen.getByTestId("new-order-notice-detail").textContent).toContain(
			"#A02",
		);
		act(() => {
			vi.advanceTimersByTime(NOTICE_MS - 1);
		});
		expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
	});

	it("opens the order from the button and goes", () => {
		notice(boardOf([a], { fresh: ["a"] }));
		fireEvent.click(screen.getByTestId("new-order-notice-open"));
		expect(screen.getByTestId("opened")).toBeInTheDocument();
		expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
	});

	// state transitions (regression: on a phone the notice lay over the next order's buttons for the rest of its
	// time after "Bắt đầu" was tapped) and a decision table: arrived as accepted or preparing x its state kept or moved
	it.each([
		["accepted", "preparing"],
		["accepted", "cancelled"],
		["accepted", "serving"],
		["preparing", "ready"],
	] as const)(
		"goes as soon as an order that arrived %s is %s, before its time",
		(arrived, next) => {
			const first = orderOf("a", arrived, { display_no: "#A01" });
			const view = notice(boardOf([first], { fresh: ["a"], cursor: 1 }));
			expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
			view.answer(
				boardOf([{ ...first, status: next, version: 2 }], {
					fresh: [],
					cursor: 2,
				}),
			);
			expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
		},
	);

	it.each(["accepted", "preparing"] as const)(
		"stays while an order that arrived %s is as it arrived, whatever else about it changes",
		(arrived) => {
			const first = orderOf("a", arrived, { display_no: "#A01" });
			const view = notice(boardOf([first], { fresh: ["a"], cursor: 1 }));
			view.answer(
				boardOf([{ ...first, payment_status: "unpaid", version: 2 }], {
					fresh: [],
					cursor: 2,
				}),
			);
			expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
		},
	);

	it("shows the next new order after one was taken on", () => {
		const view = notice(boardOf([a], { fresh: ["a"], cursor: 1 }));
		view.answer(
			boardOf([{ ...a, status: "preparing", version: 2 }], {
				fresh: [],
				cursor: 2,
			}),
		);
		expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
		view.answer(
			boardOf([{ ...a, status: "preparing", version: 2 }, b], {
				fresh: ["b"],
				cursor: 3,
			}),
		);
		expect(screen.getByTestId("new-order-notice-detail").textContent).toContain(
			"#A02",
		);
	});

	it("is not drawn over the order it announces when that order is the one open, and is over any other page", () => {
		board.state = boardOf([a, b], { fresh: ["a"] });
		const at = (path: string) =>
			render(
				<I18nProvider language="vi" catalogs={catalogs} copy={null}>
					<MemoryRouter initialEntries={[path]}>
						<NewOrderNotice />
					</MemoryRouter>
				</I18nProvider>,
			);
		at("/don/a");
		expect(screen.queryByTestId("new-order-notice")).not.toBeInTheDocument();
		cleanup();
		at("/don/b");
		expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
		cleanup();
		at("/ban");
		expect(screen.getByTestId("new-order-notice")).toBeInTheDocument();
	});

	it("does not print, so a printed page never holds it", () => {
		notice(boardOf([a], { fresh: ["a"] }));
		expect(screen.getByTestId("new-order-notice").className).toContain(
			"print:hidden",
		);
	});
});
