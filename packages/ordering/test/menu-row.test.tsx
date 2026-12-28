import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { MenuItem, MenuSize, OptionGroup } from "@fnb/zalo-mini/ordering";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addToCart, EMPTY_CART, rowSizes, sizeCounts } from "../src/cart";
import { type OrderingHost, OrderingHostProvider } from "../src/host/host";
import { orderingCatalogs } from "../src/i18n/catalog";
import { ItemRow } from "../src/screens/menu-screen";
import { restOrderingSource } from "../src/source";
import { line } from "./fixtures";

// Test design (ISTQB) for a dish's sizes on its menu row (a host's sizesOnRow: a café's board lists a dish once with
// its cups, and its guests wanted every "+" to add at once).
// - rowSizes, a decision table: the dish's sizes (one, two, three) x its other choices (none, an optional group, a
//   required group with a default, a required group without one): only a dish of several sizes with nothing left to
//   choose lists them;
// - sizeCounts, equivalence partitions: an empty basket, another store's basket, one size, two sizes of a dish, the
//   same size on two lines (two notes), two dishes;
// - the row, state transitions of a size's stepper: "+" alone → "− 1 +" → "− 2 +" → back; each size has its own; a
//   decision table of what is drawn: sizes listed or not x the shop taking orders or not;
// - accessibility: each "+" and "−" is named by the dish and its size; in English the size reads in English where it
//   has an English label, else in Vietnamese and is marked so;
// - regression: a row that does not list sizes is as before (one "+", the lowest price with "từ"), and the dish's own
//   page still opens from its name.

afterEach(cleanup);

const size = (id: string, label: string | null, price: number): MenuSize => ({
	id,
	label,
	labelEn: label === "Ly vừa" ? "Medium" : null,
	price,
	isDefault: id.endsWith("-m"),
});

function dish(
	sizes: readonly MenuSize[],
	groups: readonly string[] = [],
): MenuItem {
	return {
		id: "d1",
		categoryId: "c1",
		name: "Phin nâu đá",
		nameEn: "Iced milk coffee",
		description: "Cà phê phin, sữa đặc",
		descriptionEn: null,
		photoPath: null,
		labels: [],
		orderTypes: ["table"],
		countsForStamps: true,
		sizes,
		optionGroupIds: groups,
	};
}

const M = size("d1-m", "Ly vừa", 29_000);
const L = size("d1-l", "Ly lớn", 35_000);
const H = size("d1-h", "Ly nóng", 27_000);

function group(minSelect: number, withDefault: boolean): OptionGroup {
	return {
		id: "g1",
		name: "Đường",
		minSelect,
		maxSelect: 1,
		options: [
			{ id: "o1", name: "Ít", priceDelta: 0, isDefault: withDefault },
			{ id: "o2", name: "Vừa", priceDelta: 0, isDefault: false },
		],
	};
}

describe("rowSizes", () => {
	it.each([
		["one size, nothing to choose", [M], [], null],
		["one unnamed size", [size("d1-x", null, 30_000)], [], null],
		["two sizes, nothing to choose", [M, L], [], [M, L]],
		["three sizes, nothing to choose", [H, M, L], [], [H, M, L]],
		["two sizes, an optional group", [M, L], [group(0, false)], [M, L]],
		[
			"two sizes, a required group with a default",
			[M, L],
			[group(1, true)],
			[M, L],
		],
		[
			"two sizes, a required group without a default",
			[M, L],
			[group(1, false)],
			null,
		],
		[
			"one size, a required group without a default",
			[M],
			[group(1, false)],
			null,
		],
	] as const)("%s", (_name, sizes, groups, expected) => {
		expect(rowSizes(dish(sizes), groups)).toEqual(expected);
	});

	it("keeps the menu's order of the sizes", () => {
		expect(rowSizes(dish([L, H, M]), [])?.map((entry) => entry.id)).toEqual([
			"d1-l",
			"d1-h",
			"d1-m",
		]);
	});
});

describe("sizeCounts", () => {
	const put = (cart = EMPTY_CART, overrides: Parameters<typeof line>[0] = {}) =>
		addToCart(cart, "s1", line(overrides)).cart;

	it("is empty for an empty basket and for another store's basket", () => {
		expect(sizeCounts(EMPTY_CART, "s1").size).toBe(0);
		const cart = put(EMPTY_CART, { itemId: "d1", sizeId: "d1-m" });
		expect(sizeCounts(cart, "s2").size).toBe(0);
		expect(sizeCounts(cart, null).size).toBe(0);
	});

	it("counts each size of a dish apart, adding the lines of the same size", () => {
		let cart = put(EMPTY_CART, { itemId: "d1", sizeId: "d1-m", quantity: 2 });
		cart = put(cart, { itemId: "d1", sizeId: "d1-l", quantity: 1 });
		// the same size with a note is a line of its own: its count joins the size's
		cart = put(cart, {
			itemId: "d1",
			sizeId: "d1-m",
			quantity: 3,
			note: "ít đá",
		});
		cart = put(cart, { itemId: "d2", sizeId: "d2-x", quantity: 4 });
		const counts = sizeCounts(cart, "s1");
		expect(counts.get("d1")?.get("d1-m")).toBe(5);
		expect(counts.get("d1")?.get("d1-l")).toBe(1);
		expect(counts.get("d2")?.get("d2-x")).toBe(4);
		expect(counts.get("d1")?.get("d1-h")).toBeUndefined();
		expect(counts.get("d3")).toBeUndefined();
	});
});

function host(): OrderingHost {
	return {
		customer: {
			sessionState: { status: "ready" } as never,
			session: null,
			home: { status: "loading" },
			recover: () => "unknown",
			reloadHome: () => {},
			retrySession: () => {},
		},
		storeLink: { currentStore: "s1", opening: null },
		source: restOrderingSource({
			rest: () => ({ select: async () => [], rpc: async () => null }),
		}),
		config: { channel: "web", onlinePayments: false, sizesOnRow: true },
		legal: { appName: "Quán mẫu" },
		slots: {},
	};
}

function row(
	options: {
		readonly item?: MenuItem;
		readonly sizes?: readonly MenuSize[] | null;
		readonly canAdd?: boolean;
		readonly counts?: Readonly<Record<string, number>>;
		readonly language?: "vi" | "en";
	} = {},
) {
	const onAdd = vi.fn();
	const onLess = vi.fn();
	const item = options.item ?? dish([M, L]);
	const counts = options.counts ?? {};
	const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
	render(
		<I18nProvider
			language={options.language ?? "vi"}
			catalogs={orderingCatalogs}
			copy={null}
		>
			<MemoryRouter>
				<OrderingHostProvider host={host()}>
					<ul>
						<ItemRow
							item={item}
							canAdd={options.canAdd ?? true}
							count={total}
							sizes={options.sizes === undefined ? item.sizes : options.sizes}
							sizeCount={(id) => counts[id] ?? 0}
							onAdd={onAdd}
							onLess={onLess}
						/>
					</ul>
				</OrderingHostProvider>
			</MemoryRouter>
		</I18nProvider>,
	);
	return { onAdd, onLess, item };
}

const sizeLine = (id: string) => {
	const found = screen
		.getAllByTestId("menu-item-size")
		.find((element) => element.getAttribute("data-size-id") === id);
	if (found === undefined) throw new Error(`no line for ${id}`);
	return found;
};

describe("a row that lists its sizes", () => {
	it("gives each size a line with its name, its price and a plus of its own, and no one plus for the dish", () => {
		row();
		expect(screen.getAllByTestId("menu-item-size")).toHaveLength(2);
		expect(
			within(sizeLine("d1-m")).getByTestId("menu-size-label"),
		).toHaveTextContent("Ly vừa");
		expect(
			within(sizeLine("d1-m")).getByTestId("menu-size-price"),
		).toHaveTextContent("29.000");
		expect(
			within(sizeLine("d1-l")).getByTestId("menu-size-label"),
		).toHaveTextContent("Ly lớn");
		expect(
			within(sizeLine("d1-l")).getByTestId("menu-size-price"),
		).toHaveTextContent("35.000");
		expect(screen.getAllByTestId("menu-size-add")).toHaveLength(2);
		expect(screen.queryByTestId("menu-item-add")).toBeNull();
		// each line carries its price, so the row does not say "từ 29.000đ" as well
		expect(screen.queryByTestId("menu-item-price")).toBeNull();
		expect(screen.getByTestId("menu-item")).toHaveAttribute(
			"data-selected",
			"false",
		);
	});

	it("adds the size whose plus is tapped, and no other", () => {
		const { onAdd, onLess, item } = row();
		fireEvent.click(within(sizeLine("d1-l")).getByTestId("menu-size-add"));
		expect(onAdd).toHaveBeenCalledTimes(1);
		expect(onAdd).toHaveBeenCalledWith(item, L);
		fireEvent.click(within(sizeLine("d1-m")).getByTestId("menu-size-add"));
		expect(onAdd).toHaveBeenLastCalledWith(item, M);
		expect(onLess).not.toHaveBeenCalled();
	});

	it("shows each size's own count and takes one of that size out", () => {
		const { onLess, item } = row({ counts: { "d1-m": 2 } });
		const medium = sizeLine("d1-m");
		const large = sizeLine("d1-l");
		expect(within(medium).getByTestId("menu-size-count")).toHaveTextContent(
			"2",
		);
		expect(within(medium).getByTestId("menu-size-add")).toHaveAttribute(
			"data-count",
			"2",
		);
		expect(within(large).queryByTestId("menu-size-count")).toBeNull();
		expect(within(large).queryByTestId("menu-size-less")).toBeNull();
		expect(within(large).getByTestId("menu-size-add")).toHaveAttribute(
			"data-count",
			"0",
		);
		// the dish is in the basket: its whole row is marked
		expect(screen.getByTestId("menu-item")).toHaveAttribute(
			"data-selected",
			"true",
		);
		fireEvent.click(within(medium).getByTestId("menu-size-less"));
		expect(onLess).toHaveBeenCalledWith(item, M);
	});

	it("names every plus and minus by the dish and the size", () => {
		row({ counts: { "d1-m": 1, "d1-l": 1 } });
		for (const name of [
			"Thêm Phin nâu đá, Ly vừa vào giỏ",
			"Thêm Phin nâu đá, Ly lớn vào giỏ",
			"Bớt một Phin nâu đá, Ly vừa",
			"Bớt một Phin nâu đá, Ly lớn",
		])
			expect(screen.getByRole("button", { name })).toBeInTheDocument();
	});

	it("reads a size in English where it has an English label, else in Vietnamese and says so", () => {
		row({ language: "en" });
		const medium = within(sizeLine("d1-m")).getByTestId("menu-size-label");
		expect(medium).toHaveTextContent("Medium");
		expect(medium).not.toHaveAttribute("lang", "vi");
		const large = within(sizeLine("d1-l")).getByTestId("menu-size-label");
		expect(large).toHaveTextContent("Ly lớn");
		expect(large).toHaveAttribute("lang", "vi");
		expect(
			screen.getByRole("button", {
				name: "Add Iced milk coffee, Medium to the basket",
			}),
		).toBeInTheDocument();
	});

	it("lists three sizes in the menu's order", () => {
		row({ item: dish([H, M, L]) });
		expect(
			screen
				.getAllByTestId("menu-item-size")
				.map((element) => element.getAttribute("data-size-id")),
		).toEqual(["d1-h", "d1-m", "d1-l"]);
	});

	it("still opens the dish's own page from its name", () => {
		row();
		const name = screen.getByTestId("menu-item-name");
		expect(name.closest("button")).not.toBeNull();
		expect(name.closest('[data-testid="menu-item-sizes"]')).toBeNull();
	});
});

describe("a row that does not list sizes (regression)", () => {
	it("keeps its one plus and the lowest price with từ when the host lists none", () => {
		const { onAdd, item } = row({ sizes: null });
		expect(screen.queryByTestId("menu-item-sizes")).toBeNull();
		expect(screen.getByTestId("menu-item-price")).toHaveTextContent("29.000");
		expect(screen.getByTestId("menu-item")).toHaveTextContent("từ");
		fireEvent.click(screen.getByTestId("menu-item-add"));
		expect(onAdd).toHaveBeenCalledWith(item);
	});

	it("shows the dish's count and takes one out with no size named", () => {
		const one = dish([M]);
		const { onLess } = row({ item: one, sizes: null, counts: { "d1-m": 3 } });
		expect(screen.getByTestId("menu-item-count")).toHaveTextContent("3");
		fireEvent.click(screen.getByTestId("menu-item-less"));
		expect(onLess).toHaveBeenCalledWith(one);
	});

	it.each([
		[true, null],
		[false, [M, L]],
		[false, null],
	] as const)(
		"draws no size line when the shop takes orders %s and the sizes are %s",
		(canAdd, sizes) => {
			row({ canAdd, sizes });
			expect(screen.queryByTestId("menu-item-sizes")).toBeNull();
			expect(screen.queryByTestId("menu-size-add")).toBeNull();
			// a shop that takes no orders shows the price and no button at all
			expect(screen.queryAllByTestId("menu-item-add")).toHaveLength(
				canAdd ? 1 : 0,
			);
			expect(screen.getByTestId("menu-item-price")).toBeInTheDocument();
		},
	);
});
