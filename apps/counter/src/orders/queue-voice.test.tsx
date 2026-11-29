import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { boardOf, line, orderOf } from "../test/board-fixture";
import { syntheticPack } from "../test/brand-pack";
import type { BoardState } from "./board-model";
import { pinProps, pinText } from "./order-bits";
import { QueuePage } from "./queue-page";

// counter:component/queue-voice (brand design v2, the queue): the table number on a pin badge, the third column named by
// what the customer hears, and the queue's behaviour unchanged.
// - equivalence partitions of a table label for the pin: a number ("Bàn 7"), a short code ("A12"), a label of three
//   characters, a long label with a short last word, a long label with none (a plain pin), an empty label;
// - boundary values of the pin's text: 3 characters (kept) and 4 (the last word, or a plain pin);
// - decision table of the lane names: the catalogue's or the brand's pack x the desktop column heading and the phone's
//   chip: both follow the pack, the other two columns keep their names;
// - state transitions kept (regression): the orders fall into the lanes by status, a takeaway has no pin, an empty
//   lane says so, the booked orders keep their own section;
// - contrast: the pin's text is bold and at least 24 px (light text on the brand's primary colour only from there).

const board = vi.hoisted(() => ({ state: null as BoardState | null }));
vi.mock("./board-context", () => ({
	useBoard: () => ({
		state: board.state,
		update: () => undefined,
		dismissResynced: () => undefined,
	}),
	useBoardOffersVietQr: () => false,
}));
vi.mock("../lib/session", () => ({ useSession: () => ({ client: {} }) }));

afterEach(cleanup);

function queue(state: BoardState, copy = false) {
	board.state = state;
	render(
		<I18nProvider
			language="vi"
			catalogs={catalogs}
			copy={copy ? syntheticPack() : null}
		>
			<MemoryRouter>
				<QueuePage />
			</MemoryRouter>
		</I18nProvider>,
	);
}

const ORDERS = [
	orderOf("a", "accepted", {
		display_no: "#A29",
		table: { id: "t7", label: "Bàn 7" },
	}),
	orderOf("b", "preparing", {
		display_no: "#A27",
		table: { id: "t12", label: "Bàn 12" },
		lines: [line("Mẫu một"), line("Mẫu hai")],
	}),
	orderOf("c", "ready", {
		display_no: "#A25",
		type: "takeaway",
		table: null,
		lines: [line("Mẫu ba")],
	}),
];

function heading(lane: string): string {
	return within(screen.getByTestId(`lane-${lane}`)).getByRole("heading")
		.textContent as string;
}

describe("what a pin badge holds for a table", () => {
	it.each([
		["Bàn 7", "7"],
		["Bàn 12", "12"],
		["A12", "A12"],
		["T3", "T3"],
		["VIP", "VIP"],
		["  Bàn 5  ", "5"],
		["Tầng 2 bàn 12", "12"],
		["Khu vườn", undefined],
		["Quầy bar dài", undefined],
		["", undefined],
	])("%j gives %j", (label, text) => {
		expect(pinText(label)).toBe(text);
		expect(pinProps(label)).toEqual(text === undefined ? {} : { text });
	});

	it("keeps a label of three characters whole and falls back to the last word at four (boundary)", () => {
		expect(pinText("Ab1")).toBe("Ab1");
		expect(pinText("Ab12")).toBeUndefined();
		expect(pinText("Ab 12")).toBe("12");
	});

	it("counts characters, not UTF-16 units", () => {
		expect(pinText("Ầ😀Ễ")).toBe("Ầ😀Ễ");
	});
});

describe("the queue's cards", () => {
	it("put a pin with the table number on a table order and none on a takeaway", () => {
		queue(boardOf(ORDERS));
		const cards = screen.getAllByTestId("order-card");
		expect(cards).toHaveLength(3);
		const pins = cards.map((card) => card.querySelector('[data-art="pin"]'));
		expect(pins[0]?.textContent).toBe("7");
		expect(pins[1]?.textContent).toBe("12");
		expect(pins[2]).toBeNull();
	});

	it("say the table in words beside the pin: the pin is only a picture for the eye", () => {
		queue(boardOf(ORDERS));
		const card = screen.getAllByTestId("order-card")[0] as HTMLElement;
		expect(
			card.querySelector('[data-art="pin"]')?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(within(card).getByTestId("open-order")).toHaveTextContent("Bàn 7");
		expect(within(card).getByTestId("open-order")).toHaveTextContent("#A29");
	});

	it("draw the pin's number in bold light text of 24 px or more (large text only on the primary colour)", () => {
		queue(boardOf(ORDERS));
		const pin = screen.getAllByTestId("table-pin")[0] as HTMLElement;
		expect(pin.getAttribute("data-tone")).toBe("primary");
		const text = [...pin.querySelectorAll("span")].find(
			(node) => node.textContent === "7",
		) as HTMLElement;
		expect(Number.parseFloat(text.style.fontSize)).toBeGreaterThanOrEqual(24);
		expect(text.className).toContain("font-extrabold");
	});

	it("draw a long table name with a plain pin, the name in words beside it", () => {
		queue(
			boardOf([
				orderOf("a", "accepted", { table: { id: "t", label: "Khu vườn" } }),
			]),
		);
		const pin = screen.getByTestId("table-pin");
		expect(pin.textContent).toBe("");
		expect(screen.getByTestId("open-order")).toHaveTextContent("Khu vườn");
	});
});

describe("the third column", () => {
	it('is named "Xong" in the catalogue and by what the customer hears with a brand\'s pack, the others keep their names', () => {
		queue(boardOf(ORDERS));
		expect(heading("new")).toBe("Mới · 1");
		expect(heading("making")).toBe("Đang pha · 1");
		expect(heading("done")).toBe("Xong · 1");
		cleanup();
		queue(boardOf(ORDERS), true);
		expect(heading("new")).toBe("Mới · 1");
		expect(heading("making")).toBe("Đang pha · 1");
		expect(heading("done")).toBe("Trao tay đây · 1");
	});

	it("is named the same way on the phone's chips", () => {
		queue(boardOf(ORDERS), true);
		const chips = within(screen.getByTestId("lane-tabs")).getAllByRole(
			"button",
		);
		expect(chips.map((chip) => chip.textContent)).toEqual([
			"Mới · 1",
			"Đang pha · 1",
			"Trao tay đây · 1",
		]);
	});
});

describe("the queue as it was (regression)", () => {
	it("puts each order in the lane of its status and says an empty lane is empty", () => {
		queue(boardOf([ORDERS[0] as (typeof ORDERS)[number]]));
		expect(
			within(screen.getByTestId("lane-new")).getAllByTestId("order-card"),
		).toHaveLength(1);
		expect(screen.getByTestId("lane-making")).toHaveTextContent(
			"Không có đơn.",
		);
		expect(screen.getByTestId("lane-done")).toHaveTextContent("Không có đơn.");
	});

	it("keeps the action of each card", () => {
		queue(boardOf(ORDERS));
		expect(screen.getByTestId("card-start")).toBeInTheDocument();
		expect(screen.getAllByTestId("card-done").length).toBeGreaterThan(0);
		expect(screen.getByTestId("new-counter-order")).toBeInTheDocument();
	});

	it('words the "done" buttons as the brand does and keeps the other actions\' words', () => {
		const making = [
			orderOf("t", "preparing", { display_no: "#A31" }),
			orderOf("k", "preparing", {
				display_no: "#A32",
				type: "takeaway",
				table: null,
			}),
			ORDERS[0] as (typeof ORDERS)[number],
		];
		queue(boardOf(making));
		const words = () =>
			screen.getAllByTestId("card-done").map((node) => node.textContent);
		expect(words()).toEqual(["Xong, mang ra", "Xong, chờ khách lấy"]);
		cleanup();
		queue(boardOf(making), true);
		expect(words()).toEqual([
			"Xong · báo “Phần của bạn đây!”",
			"Xong · báo “Phần của bạn đây!”",
		]);
		expect(screen.getByTestId("card-start")).toHaveTextContent("Bắt đầu pha");
	});

	it("keeps the banner of a store that does not take orders, in plain words", () => {
		queue(
			boardOf(ORDERS, { ordering: { accepting: false, reason: "paused" } }),
			true,
		);
		expect(screen.getByTestId("ordering-closed")).toHaveTextContent(
			"Đang tạm ngừng nhận đơn qua ứng dụng.",
		);
	});
});
