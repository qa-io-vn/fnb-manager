import type { CartLine } from "@fnb/ordering";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TableConfirmScreen } from "./table-confirm-screen";

// The table's confirm screen (2.3 table screen 5) lists each line as the cart does: the dish, then its size and the
// options the guest chose (cartLineDetails), so the round is checked before it goes to the kitchen.

function line(overrides: Partial<CartLine>): CartLine {
	return {
		key: "k1",
		itemId: "i1",
		itemName: "Phở bò",
		itemNameEn: "Beef pho",
		sizeId: "s1",
		sizeLabel: null,
		unitPrice: 50000,
		options: [],
		quantity: 1,
		note: null,
		countsForStamps: false,
		...overrides,
	};
}

const lines: readonly CartLine[] = [
	line({
		key: "k1",
		sizeLabel: "Lớn",
		sizeLabelEn: "Large",
		quantity: 2,
		options: [
			{
				id: "o1",
				name: "Tái",
				nameEn: "Rare",
				groupName: "Cách nấu",
				price: 0,
			},
			{
				id: "o2",
				name: "Thêm trứng",
				nameEn: null,
				groupName: "Thêm",
				price: 5000,
			},
		],
	}),
	line({ key: "k2", itemId: "i2", itemName: "Trà đá", itemNameEn: null }),
];

let language: "vi" | "en" = "vi";
const checkCart = vi.fn(() => new Promise<never>(() => undefined));
const ordering = {
	client: { checkCart, placeOrder: vi.fn() },
	cart: { store: "s1", lines },
	store: "s1",
	menu: { status: "loading" },
	table: null,
	settlePlacement: vi.fn(),
	reloadMenu: vi.fn(),
};
const customer = { recover: () => undefined };
const guest = {
	store: "s1",
	table: { token: "tableToken5aaaaaaaaaa", label: "Bàn 5" },
	reloadLegal: vi.fn(),
};

vi.mock("@fnb/zalo-mini/i18n", async (original) => ({
	...(await original<typeof import("@fnb/zalo-mini/i18n")>()),
	useI18n: () => ({ t: (key: string) => key, language }),
}));
vi.mock("@fnb/ordering", async (original) => ({
	...(await original<typeof import("@fnb/ordering")>()),
	useOrdering: () => ordering,
	useOrderingCustomer: () => customer,
	useMenuPoll: () => undefined,
	useOnline: () => true,
}));
vi.mock("../session/guest-provider", () => ({ useGuest: () => guest }));
vi.mock("../tab-storage", () => ({ useTabStorage: () => ({}) }));

function renderScreen() {
	return render(
		<MemoryRouter>
			<TableConfirmScreen />
		</MemoryRouter>,
	);
}

/** the confirm screen's line row at index, after checking there are count of them */
function lineRow(index: number, count = 2): HTMLElement {
	const rows = screen.getAllByTestId("confirm-line");
	expect(rows).toHaveLength(count);
	const row = rows[index];
	if (row === undefined) throw new Error(`no line ${index}`);
	return row;
}

describe("TableConfirmScreen", () => {
	it("shows each line's size and chosen options under the dish, as the cart does", () => {
		language = "vi";
		renderScreen();
		const first = lineRow(0);
		const second = lineRow(1);
		expect(first).toHaveTextContent("2 × Phở bò");
		expect(within(first).getByTestId("confirm-line-options")).toHaveTextContent(
			"Lớn · Tái · Thêm trứng",
		);
		// a line of one size and no options has no options row
		expect(second).toHaveTextContent("1 × Trà đá");
		expect(
			within(second).queryByTestId("confirm-line-options"),
		).not.toBeInTheDocument();
	});

	it("shows the options in the guest's language, falling back to Vietnamese", () => {
		language = "en";
		renderScreen();
		const first = lineRow(0);
		expect(first).toHaveTextContent("2 × Beef pho");
		expect(within(first).getByTestId("confirm-line-options")).toHaveTextContent(
			"Large · Rare · Thêm trứng",
		);
	});
});
