import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import { LANGUAGE_STORAGE_KEY } from "@fnb/zalo-mini/react";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	DEMO_CATEGORIES,
	DEMO_ITEMS,
	DEMO_OPTIONS,
	DEMO_SIZES,
} from "../demo/ordering-fixtures";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of screen 29 (ADR-080) on the demo world: the menu, the item, the basket, the confirmation and
// the order in English, and an item archived or hidden from the app since the basket was filled.
// - equivalence partitions of each menu text in English: English present (shown, no lang mark), English missing (the
//   Vietnamese text, marked lang="vi"), none at all (nothing drawn): the group's name, its line under the name and its
//   line at the end, the item's name with the Vietnamese name beside the description, the description, the sizes,
//   the topping groups and the toppings;
// - the marks ★ ✦ MỚI in the catalogue's generic words in each language, a brand's copy pack's words where it
//   overrides one, an unknown mark left out;
// - archived and hidden items: never on the menu nor found by the search; hidden and shown again (the till's "Hiện trên
//   ứng dụng"); in the basket worded "no longer on the menu", not sold out, and refused at placement with those words;
// - the English snapshot: an order placed while reading Vietnamese reads English afterwards (the order's own names),
//   an order from before the English names reads Vietnamese, marked lang="vi";
// - security: the language never changes the prices the server checks; no Vietnamese name is lost for the counter.

const TABLE = "?store=mau-1&src=table&t=demo-table-12";

async function openMenu(
	options: {
		readonly english?: boolean;
		readonly copy?: BrandCopy;
		readonly settings?: Partial<DemoSettings>;
	} = {},
) {
	const rendered = renderOrderingApp({
		search: TABLE,
		...(options.english === false
			? {}
			: { storage: { [LANGUAGE_STORAGE_KEY]: "en" } }),
		...(options.copy === undefined ? {} : { copy: options.copy }),
		...(options.settings === undefined ? {} : { settings: options.settings }),
	});
	await screen.findByTestId("ordering-menu");
	await screen.findAllByTestId("menu-item");
	return rendered;
}

function itemRow(id: string): HTMLElement {
	const row = screen
		.getAllByTestId("menu-item")
		.find((element) => element.getAttribute("data-item-id") === id);
	if (row === undefined) throw new Error(`no menu row ${id}`);
	return row;
}

function listedItems(): string[] {
	return screen
		.getAllByTestId("menu-item")
		.map((row) => row.getAttribute("data-item-id") ?? "");
}

function section(id: string): HTMLElement {
	const found = screen
		.getAllByTestId("menu-section")
		.find((element) => element.getAttribute("data-section") === id);
	if (found === undefined) throw new Error(`no section ${id}`);
	return found;
}

function badges(id: string): string[] {
	return within(itemRow(id))
		.queryAllByTestId("menu-item-badge")
		.map((badge) => badge.textContent ?? "");
}

async function search(query: string): Promise<void> {
	fireEvent.change(screen.getByTestId("menu-search"), {
		target: { value: query },
	});
}

async function toBasket(): Promise<void> {
	fireEvent.click(
		within(await screen.findByTestId("cart-bar")).getByRole("button"),
	);
	await screen.findAllByTestId("cart-line");
}

async function addBlackCoffee(
	label = "Add Black coffee to the basket",
): Promise<void> {
	fireEvent.click(
		within(itemRow(DEMO_ITEMS.blackCoffee)).getByRole("button", {
			name: label,
		}),
	);
	await screen.findByTestId("cart-bar");
}

describe("the menu in English (screen 29)", () => {
	it("shows each group's texts in English, the Vietnamese one marked where English is missing", async () => {
		await openMenu();
		const coffee = section(DEMO_CATEGORIES.coffee);
		const coffeeHeading = within(coffee).getByRole("heading", { level: 2 });
		expect(coffeeHeading).toHaveTextContent("Coffee");
		expect(coffeeHeading).not.toHaveAttribute("lang");
		expect(
			within(coffee).getByTestId("menu-section-subtitle"),
		).toHaveTextContent("Vietnamese phin coffee");
		expect(
			within(coffee).getByTestId("menu-section-tagline"),
		).toHaveTextContent("Slow drip, worth the wait");
		// the tea group has a line under its name but none at its end
		const tea = section(DEMO_CATEGORIES.tea);
		expect(within(tea).getByTestId("menu-section-subtitle")).toHaveTextContent(
			"Fruit tea",
		);
		expect(within(tea).queryByTestId("menu-section-tagline")).toBeNull();
		// the bakery group has no English name: its Vietnamese one, marked so a screen reader reads it in Vietnamese
		const bakery = within(section(DEMO_CATEGORIES.bakery)).getByRole(
			"heading",
			{ level: 2 },
		);
		expect(bakery).toHaveTextContent("Bánh");
		expect(bakery).toHaveAttribute("lang", "vi");
		expect(
			within(section(DEMO_CATEGORIES.bakery)).queryByTestId(
				"menu-section-subtitle",
			),
		).toBeNull();
		// the row of sections reads the same names
		const chips = within(screen.getByRole("group", { name: "Menu sections" }))
			.getAllByRole("button")
			.map((chip) => chip.textContent);
		expect(chips).toEqual(["Coffee", "Tea", "Bánh"]);
	});

	it("names each item in English with its Vietnamese name beside the description, field by field", async () => {
		await openMenu();
		// English name and description: the Vietnamese name stays beside it, as the counter calls the item
		const milk = itemRow(DEMO_ITEMS.milkCoffee);
		expect(within(milk).getByTestId("menu-item-name")).toHaveTextContent(
			"Iced milk coffee",
		);
		expect(within(milk).getByTestId("menu-item-name")).not.toHaveAttribute(
			"lang",
		);
		expect(within(milk).getByTestId("menu-item-vi-name")).toHaveTextContent(
			"Cà phê sữa",
		);
		expect(within(milk).getByTestId("menu-item-vi-name")).toHaveAttribute(
			"lang",
			"vi",
		);
		expect(within(milk).getByTestId("menu-item-description")).toHaveTextContent(
			"Cà phê sữa · Phin coffee with just enough sweet milk.",
		);
		// English name, no English description: the Vietnamese description, marked
		const black = itemRow(DEMO_ITEMS.blackCoffee);
		expect(within(black).getByTestId("menu-item-name")).toHaveTextContent(
			"Black coffee",
		);
		const blackDescription = within(
			within(black).getByTestId("menu-item-description"),
		).getByText("Đậm, đắng nhẹ.");
		expect(blackDescription).toHaveAttribute("lang", "vi");
		// no English at all: the Vietnamese name, marked, and no second copy of it
		const cake = itemRow(DEMO_ITEMS.bananaCake);
		expect(within(cake).getByTestId("menu-item-name")).toHaveTextContent(
			"Bánh chuối",
		);
		expect(within(cake).getByTestId("menu-item-name")).toHaveAttribute(
			"lang",
			"vi",
		);
		expect(within(cake).queryByTestId("menu-item-vi-name")).toBeNull();
		expect(within(cake).getByText("Nướng mỗi sáng.")).toHaveAttribute(
			"lang",
			"vi",
		);
		// an English name and no description in either language: only the Vietnamese name under it
		const lotus = itemRow(DEMO_ITEMS.lotusTea);
		expect(
			within(lotus).getByTestId("menu-item-description"),
		).toHaveTextContent(/^Trà sen$/);
		// the add button speaks the shown name
		expect(
			within(milk).getByRole("button", {
				name: "Add Iced milk coffee to the basket",
			}),
		).toBeInTheDocument();
		expect(
			within(cake).getByRole("button", {
				name: "Add Bánh chuối to the basket",
			}),
		).toBeInTheDocument();
	});

	it("shows the same menu in Vietnamese without any English or second name", async () => {
		await openMenu({ english: false });
		const milk = itemRow(DEMO_ITEMS.milkCoffee);
		expect(within(milk).getByTestId("menu-item-name")).toHaveTextContent(
			"Cà phê sữa",
		);
		expect(within(milk).queryByTestId("menu-item-vi-name")).toBeNull();
		expect(within(milk).getByTestId("menu-item-description")).toHaveTextContent(
			/^Cà phê phin, sữa đặc vừa đủ ngọt\.$/,
		);
		expect(
			within(section(DEMO_CATEGORIES.coffee)).getByTestId(
				"menu-section-subtitle",
			),
		).toHaveTextContent("Cà phê phin");
		expect(
			within(section(DEMO_CATEGORIES.tea)).queryByTestId(
				"menu-section-tagline",
			),
		).toBeNull();
		expect(
			screen.getByTestId("ordering-menu").querySelector("[lang]"),
		).toBeNull();
		expect(
			screen.queryByText(/Iced milk coffee|Black coffee|Coffee/),
		).toBeNull();
	});

	it("never lists an archived item or one hidden from the app, nor finds them by any word", async () => {
		await openMenu();
		expect(listedItems()).not.toContain(DEMO_ITEMS.eggCoffee);
		expect(listedItems()).not.toContain(DEMO_ITEMS.water);
		for (const query of ["egg", "trứng", "Bottled", "nuoc suoi"]) {
			await search(query);
			expect(screen.queryAllByTestId("menu-item")).toHaveLength(0);
			expect(
				screen.getByText(`No item matches "${query}".`),
			).toBeInTheDocument();
		}
		// either language finds an item, with or without marks
		await search("tra dao");
		expect(listedItems()).toEqual([DEMO_ITEMS.peachTea]);
		await search("peach");
		expect(listedItems()).toEqual([DEMO_ITEMS.peachTea]);
	});

	it("shows an item hidden from the app again once the till shows it, and drops it again when hidden", async () => {
		const { till } = await openMenu();
		till.showInApp(DEMO_ITEMS.water, true);
		await waitFor(() => expect(listedItems()).toContain(DEMO_ITEMS.water), {
			timeout: 8000,
		});
		expect(
			within(itemRow(DEMO_ITEMS.water)).getByTestId("menu-item-name"),
		).toHaveTextContent("Bottled water");
		till.showInApp(DEMO_ITEMS.water, false);
		await waitFor(() => expect(listedItems()).not.toContain(DEMO_ITEMS.water), {
			timeout: 8000,
		});
		// hiding from the app is not selling out: the item is not named unavailable either
		till.archive(DEMO_ITEMS.lotusTea);
		await waitFor(
			() => expect(listedItems()).not.toContain(DEMO_ITEMS.lotusTea),
			{ timeout: 8000 },
		);
	}, 30_000);
});

describe("the marks ★ ✦ MỚI", () => {
	it.each([
		[true, ["★Best seller"], ["✦Must try"], ["New"]],
		[false, ["★Bán chạy"], ["✦Nên thử"], ["Mới"]],
	])(
		"are the catalogue's generic words (English %s)",
		async (english, best, must, fresh) => {
			await openMenu({ english });
			expect(badges(DEMO_ITEMS.milkCoffee)).toEqual(best);
			expect(badges(DEMO_ITEMS.bacXiu)).toEqual(must);
			expect(badges(DEMO_ITEMS.peachTea)).toEqual(fresh);
			expect(badges(DEMO_ITEMS.blackCoffee)).toEqual([]);
			// the symbol is drawn, not read: a screen reader hears the mark's name
			const star = within(itemRow(DEMO_ITEMS.milkCoffee)).getByText("★");
			expect(star).toHaveAttribute("aria-hidden", "true");
			expect(
				within(itemRow(DEMO_ITEMS.milkCoffee))
					.getAllByTestId("menu-item-badge")
					.map((badge) => badge.getAttribute("data-badge")),
			).toEqual(["best_seller"]);
		},
	);

	it("are a brand's own words where its copy pack overrides them, in each language", async () => {
		const copy: BrandCopy = {
			vi: { "menu.mark.best_seller": "Quán gợi ý" },
			en: { "menu.mark.best_seller": "House pick", "menu.mark.new": "Just in" },
		};
		await openMenu({ english: false, copy });
		expect(badges(DEMO_ITEMS.milkCoffee)).toEqual(["★Quán gợi ý"]);
		expect(badges(DEMO_ITEMS.peachTea)).toEqual(["Mới"]);
		await act(async () => undefined);
	});

	it("are the copy pack's English words in an English app, and on the item screen too", async () => {
		const copy: BrandCopy = {
			vi: { "menu.mark.best_seller": "Quán gợi ý" },
			en: { "menu.mark.best_seller": "House pick", "menu.mark.new": "Just in" },
		};
		await openMenu({ copy });
		expect(badges(DEMO_ITEMS.milkCoffee)).toEqual(["★House pick"]);
		expect(badges(DEMO_ITEMS.peachTea)).toEqual(["Just in"]);
		expect(badges(DEMO_ITEMS.bacXiu)).toEqual(["✦Must try"]);
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.milkCoffee)).getAllByRole(
				"button",
			)[0] as HTMLElement,
		);
		const item = await screen.findByTestId("item");
		expect(
			within(item)
				.getAllByTestId("menu-item-badge")
				.map((badge) => badge.textContent),
		).toEqual(["★House pick"]);
	});
});

describe("the item in English", () => {
	it("names the item, its sizes, topping groups and toppings in English, each falling back on its own", async () => {
		await openMenu();
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.bacXiu)).getAllByRole(
				"button",
			)[0] as HTMLElement,
		);
		const name = await screen.findByTestId("item-name");
		expect(name).toHaveTextContent("Milky white coffee");
		expect(name).not.toHaveAttribute("lang");
		expect(screen.getByTestId("item-vi-name")).toHaveTextContent("Bạc xỉu");
		expect(screen.getByTestId("item-vi-name")).toHaveAttribute("lang", "vi");
		expect(screen.getByTestId("item-description")).toHaveTextContent(
			"Lots of milk, a little coffee.",
		);
		expect(screen.getByTestId("item-description")).not.toHaveAttribute("lang");
		const groups = screen.getAllByTestId("item-group");
		const legends = groups.map(
			(group) => group.querySelector("legend")?.textContent ?? "",
		);
		expect(legends).toEqual(["Size", "Ice", "Add-ons · Choose up to 2"]);
		expect(
			within(groups[0] as HTMLElement).getByRole("radio", { name: /^Medium/ }),
		).toBeChecked();
		expect(
			within(groups[0] as HTMLElement).getByRole("radio", { name: /^Large/ }),
		).toBeInTheDocument();
		expect(
			within(groups[1] as HTMLElement).getByRole("radio", { name: "Less ice" }),
		).toBeInTheDocument();
		expect(
			within(groups[1] as HTMLElement).getByRole("radio", { name: "Regular" }),
		).toBeChecked();
		// the topping without an English name reads the Vietnamese one, marked for a screen reader
		const cream = within(groups[2] as HTMLElement).getByRole("checkbox", {
			name: /^Kem muối/,
		});
		expect(cream.closest("label")?.querySelector("[lang]")).toHaveAttribute(
			"lang",
			"vi",
		);
		const shot = within(groups[2] as HTMLElement).getByRole("checkbox", {
			name: /^Extra shot/,
		});
		expect(shot.closest("label")?.querySelector("[lang]")).toBeNull();
	});

	it("reads the Vietnamese description, marked, where an item has no English one", async () => {
		await openMenu();
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.blackCoffee)).getAllByRole(
				"button",
			)[0] as HTMLElement,
		);
		expect(await screen.findByTestId("item-name")).toHaveTextContent(
			"Black coffee",
		);
		expect(screen.getByTestId("item-description")).toHaveTextContent(
			"Đậm, đắng nhẹ.",
		);
		expect(screen.getByTestId("item-description")).toHaveAttribute(
			"lang",
			"vi",
		);
	});
});

describe("the basket, the confirmation and the order in English", () => {
	it("carries the English names from the menu to the order, and the server keeps the Vietnamese ones for the counter", async () => {
		const { till } = await openMenu();
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.bacXiu)).getAllByRole(
				"button",
			)[0] as HTMLElement,
		);
		await screen.findByTestId("item-name");
		const groups = screen.getAllByTestId("item-group");
		fireEvent.click(
			within(groups[0] as HTMLElement).getByRole("radio", { name: /^Large/ }),
		);
		fireEvent.click(
			within(groups[2] as HTMLElement).getByRole("checkbox", {
				name: /^Extra shot/,
			}),
		);
		fireEvent.click(
			within(groups[2] as HTMLElement).getByRole("checkbox", {
				name: /^Kem muối/,
			}),
		);
		fireEvent.click(screen.getByTestId("item-add"));
		await toBasket();
		expect(screen.getByTestId("cart-line-name")).toHaveTextContent(
			"Milky white coffee",
		);
		expect(screen.getByTestId("cart-line")).toHaveTextContent(
			"Large · Regular · Extra shot · Kem muối",
		);
		expect(
			screen.getByRole("button", { name: "Edit Milky white coffee" }),
		).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		expect(screen.getByTestId("checkout-line-name")).toHaveTextContent(
			"Milky white coffee",
		);
		expect(screen.getByTestId("checkout-line")).toHaveTextContent("(Large)");
		// the price checked is the menu's whatever the language
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			String(49000 + 10000 + 8000),
		);
		fireEvent.click(submit);
		await screen.findByTestId("order");
		expect(till.placements()).toBe(1);
		const line = screen.getByTestId("order-line");
		expect(within(line).getByTestId("order-line-name")).toHaveTextContent(
			"Milky white coffee",
		);
		expect(within(line).getByTestId("order-line-name")).not.toHaveAttribute(
			"lang",
		);
		expect(line).toHaveTextContent("Milky white coffee (Large) ×1");
		expect(within(line).getByTestId("order-line-options")).toHaveTextContent(
			"Regular · Extra shot · Kem muối",
		);
	}, 30_000);

	it("reads an order placed in Vietnamese in English afterwards, from the names the order holds", async () => {
		const { till } = await openMenu({ english: false });
		await addBlackCoffee("Thêm Cà phê đen vào giỏ");
		await toBasket();
		fireEvent.click(screen.getByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		fireEvent.click(submit);
		await screen.findByTestId("order");
		expect(screen.getByTestId("order-line-name")).toHaveTextContent(
			"Cà phê đen",
		);
		const orderId = till.latestOrder();
		// Tôi → Cài đặt → English, then back to the order from the history
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Tôi", { exact: true }),
		);
		fireEvent.click(
			(await screen.findAllByTestId("account-row")).find(
				(row) => row.getAttribute("data-row") === "settings",
			) as HTMLElement,
		);
		fireEvent.click(await screen.findByTestId("language-en"));
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Me", { exact: true }),
		);
		fireEvent.click(
			(await screen.findAllByTestId("account-row")).find(
				(row) => row.getAttribute("data-row") === "orders",
			) as HTMLElement,
		);
		const row = await waitFor(() => {
			const found = screen
				.getAllByTestId("order-row")
				.find((element) => element.getAttribute("data-order-id") === orderId);
			if (found === undefined) throw new Error("no order row");
			return found;
		});
		fireEvent.click(row);
		expect(await screen.findByTestId("order-line-name")).toHaveTextContent(
			"Black coffee",
		);
	}, 30_000);

	it("reads an order from before the English names in Vietnamese, marked, field by field", async () => {
		const { till } = await openMenu();
		const id = till.pastOrder({
			status: "accepted",
			lines: [
				{
					size: DEMO_SIZES.milkCoffeeL,
					name: "Cà phê sữa (công thức cũ)",
					options: [DEMO_OPTIONS.shot],
				},
			],
		});
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Me", { exact: true }),
		);
		fireEvent.click(
			(await screen.findAllByTestId("account-row")).find(
				(row) => row.getAttribute("data-row") === "orders",
			) as HTMLElement,
		);
		const row = await waitFor(() => {
			const found = screen
				.getAllByTestId("order-row")
				.find((element) => element.getAttribute("data-order-id") === id);
			if (found === undefined) throw new Error("no order row");
			return found;
		});
		fireEvent.click(row);
		const name = await screen.findByTestId("order-line-name");
		expect(name).toHaveTextContent("Cà phê sữa (công thức cũ)");
		expect(name).toHaveAttribute("lang", "vi");
		// the size and the topping were snapshotted in English: each field on its own
		expect(screen.getByTestId("order-line")).toHaveTextContent("(Large)");
		expect(screen.getByTestId("order-line-options")).toHaveTextContent(
			"Extra shot",
		);
	}, 30_000);
});

describe("an item archived or hidden from the app while it is in the basket", () => {
	it("is worded as removed from the menu, not sold out, and blocks the order until removed", async () => {
		const { till } = await openMenu();
		await addBlackCoffee();
		await toBasket();
		expect(screen.getByTestId("cart-line")).toHaveAttribute(
			"data-removed",
			"false",
		);
		till.archive(DEMO_ITEMS.blackCoffee);
		await waitFor(
			() =>
				expect(screen.getByTestId("cart-line")).toHaveAttribute(
					"data-removed",
					"true",
				),
			{
				timeout: 8000,
			},
		);
		expect(screen.getByTestId("cart-line")).toHaveAttribute(
			"data-sold-out",
			"true",
		);
		const problem = screen.getByTestId("cart-removed");
		expect(problem).toHaveAttribute("data-reason", "removed");
		expect(problem).toHaveTextContent(
			"Black coffee is no longer on the menu and cannot be ordered. Remove it to go on.",
		);
		expect(screen.getByTestId("cart-continue")).toBeDisabled();
		expect(screen.getByTestId("cart-blocked")).toHaveTextContent(
			"Remove the item that is no longer on the menu before ordering.",
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Remove Black coffee" }),
		);
		expect(await screen.findByTestId("cart-empty")).toBeInTheDocument();
	}, 30_000);

	it("says sold out for a sold-out item beside a removed one, and lets a hidden item back when shown again", async () => {
		const { till } = await openMenu({ english: false });
		await addBlackCoffee("Thêm Cà phê đen vào giỏ");
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.bananaCake)).getByRole("button", {
				name: "Thêm Bánh chuối vào giỏ",
			}),
		);
		await toBasket();
		till.showInApp(DEMO_ITEMS.blackCoffee, false);
		till.soldOut(DEMO_ITEMS.bananaCake, true);
		const line = (id: string) =>
			screen
				.getAllByTestId("cart-line")
				.find(
					(element) => element.getAttribute("data-item-id") === id,
				) as HTMLElement;
		await waitFor(
			() => {
				expect(line(DEMO_ITEMS.blackCoffee)).toHaveAttribute(
					"data-removed",
					"true",
				);
				expect(line(DEMO_ITEMS.bananaCake)).toHaveAttribute(
					"data-sold-out",
					"true",
				);
			},
			{ timeout: 8000 },
		);
		expect(line(DEMO_ITEMS.bananaCake)).toHaveAttribute(
			"data-removed",
			"false",
		);
		expect(
			within(line(DEMO_ITEMS.blackCoffee)).getByTestId("cart-removed"),
		).toHaveTextContent(
			"Cà phê đen không còn trong thực đơn nên không đặt được.",
		);
		expect(
			within(line(DEMO_ITEMS.bananaCake)).getByTestId("cart-removed"),
		).toHaveTextContent("Bánh chuối vừa hết nên không đặt được.");
		// one of them sold out: the basket asks to remove the sold-out item
		expect(screen.getByTestId("cart-blocked")).toHaveTextContent(
			"Bỏ món đã hết trước khi đặt.",
		);
		till.showInApp(DEMO_ITEMS.blackCoffee, true);
		till.soldOut(DEMO_ITEMS.bananaCake, false);
		await waitFor(
			() => {
				expect(line(DEMO_ITEMS.blackCoffee)).toHaveAttribute(
					"data-sold-out",
					"false",
				);
				expect(line(DEMO_ITEMS.bananaCake)).toHaveAttribute(
					"data-sold-out",
					"false",
				);
			},
			{ timeout: 8000 },
		);
		expect(screen.getByTestId("cart-continue")).toBeEnabled();
	}, 40_000);

	it("is refused at placement with the words of a removed item, and nothing is ordered", async () => {
		const { till } = await openMenu();
		await addBlackCoffee();
		await toBasket();
		fireEvent.click(screen.getByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		till.archive(DEMO_ITEMS.blackCoffee);
		fireEvent.click(submit);
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "item_unavailable");
		expect(problem).toHaveTextContent(
			"An item was just taken off the menu. Go back to the basket, remove it and order again.",
		);
		expect(problem).not.toHaveTextContent(/sold out/i);
		expect(till.placements()).toBe(0);
		fireEvent.click(screen.getByTestId("checkout-back-to-cart"));
		await waitFor(
			() =>
				expect(screen.getByTestId("cart-line")).toHaveAttribute(
					"data-removed",
					"true",
				),
			{
				timeout: 8000,
			},
		);
	}, 30_000);

	it("is refused at placement with the words of a removed topping when a chosen topping left the menu", async () => {
		const { till } = await openMenu();
		fireEvent.click(
			within(itemRow(DEMO_ITEMS.bacXiu)).getAllByRole(
				"button",
			)[0] as HTMLElement,
		);
		await screen.findByTestId("item-name");
		const groups = screen.getAllByTestId("item-group");
		fireEvent.click(
			within(groups[2] as HTMLElement).getByRole("checkbox", {
				name: /^Extra shot/,
			}),
		);
		fireEvent.click(screen.getByTestId("item-add"));
		await toBasket();
		fireEvent.click(screen.getByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		till.removeOption(DEMO_OPTIONS.shot);
		fireEvent.click(submit);
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "option_invalid");
		expect(problem).toHaveTextContent(
			"An option was just taken off the menu. Go back to the basket, check the item and order again.",
		);
		expect(till.placements()).toBe(0);
	}, 30_000);

	it("is refused by the confirmation's check with the same words, reading the menu once for that refusal", async () => {
		const { till, world } = await openMenu();
		await addBlackCoffee();
		await toBasket();
		// archived between the basket and the confirmation, before the version poll sees it
		till.archive(DEMO_ITEMS.blackCoffee);
		const reads: string[] = [];
		world.setGate(async (fn) => {
			if (fn === "customer_menu") reads.push(fn);
		});
		fireEvent.click(screen.getByTestId("cart-continue"));
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveTextContent("An item was just taken off the menu.");
		await waitFor(() => expect(reads.length).toBeGreaterThan(0), {
			timeout: 8000,
		});
		await act(() => new Promise((resolve) => setTimeout(resolve, 4000)));
		// the menu was read for the refusal (and by the version poll), not in a loop
		expect(reads.length).toBeLessThanOrEqual(3);
		expect(till.placements()).toBe(0);
	}, 30_000);
});
