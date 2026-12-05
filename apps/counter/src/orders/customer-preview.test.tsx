/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { catalogs } from "../i18n/catalog";
import { line, orderOf } from "../test/board-fixture";
import { syntheticPack } from "../test/brand-pack";
import {
	CustomerPreview,
	itemsWords,
	previewBody,
	previewShown,
	TableLine,
} from "./customer-preview";
import type { Order, OrderStatus } from "./types";

// counter:component/customer-preview (brand design v2, one order): what the customer will be told when the order is
// ready, and the line staff say at the table.
// - equivalence partitions of the order: a table with one line, a table with several, a takeaway; of the state: in the
//   flow (accepted, preparing, ready, serving) and out of it (awaiting payment, completed, cancelled);
// - decision table of the words: neutral catalogue or the brand's pack x vi or en: the tile, the sentence and the line
//   at the table all follow the pack, and the neutral ones read as the customer's own catalogue does;
// - boundary values: one line (the item alone), two (the item and "1 món khác"), many;
// - security: an item's name is text, never markup;
// - regression of the voice rule: the card holds no price, no refusal and no error, and its art stays out of them.

afterEach(cleanup);

function show(
	node: React.ReactNode,
	options: { readonly copy?: boolean; readonly language?: Language } = {},
) {
	render(
		<I18nProvider
			language={options.language ?? "vi"}
			catalogs={catalogs}
			copy={options.copy === true ? syntheticPack() : null}
		>
			{node}
		</I18nProvider>,
	);
}

const TWO_LINES = [line("Phin nâu đá"), line("Trà bưởi hồng")];

function table(overrides: Partial<Order> = {}): Order {
	return orderOf("a", "preparing", {
		display_no: "#A27",
		table: { id: "t", label: "Bàn 12" },
		lines: TWO_LINES,
		...overrides,
	});
}

function takeaway(overrides: Partial<Order> = {}): Order {
	return orderOf("b", "preparing", {
		display_no: "#A25",
		type: "takeaway",
		table: null,
		lines: [line("Phin bạc xỉu")],
		...overrides,
	});
}

describe("which orders have a preview", () => {
	it.each([
		["accepted", true],
		["preparing", true],
		["ready", true],
		["serving", true],
		["awaiting_payment", false],
		["completed", false],
		["cancelled", false],
	] satisfies [OrderStatus, boolean][])("is %s: %s", (status, shown) => {
		expect(previewShown({ status })).toBe(shown);
	});
});

describe("the items in a few words", () => {
	const words = (lines: Order["lines"], lower = false) =>
		itemsWords(
			{ lines },
			(key, params) =>
				key === "order.preview.more"
					? `${params?.first} và ${params?.count} món khác`
					: key,
			lower,
		);

	it("is the item alone for one line, and the first with how many more for several (boundary)", () => {
		expect(words([line("Phin nâu đá")])).toBe("Phin nâu đá");
		expect(words(TWO_LINES)).toBe("Phin nâu đá và 1 món khác");
		expect(words([...TWO_LINES, line("Bánh mẫu"), line("Nước mẫu")])).toBe(
			"Phin nâu đá và 3 món khác",
		);
		expect(words([])).toBe("");
	});

	it("starts with a small letter when a sentence says it, Vietnamese capitals included", () => {
		expect(words([line("Ô long hạnh nhân")], true)).toBe("ô long hạnh nhân");
		expect(words(TWO_LINES, true)).toBe("phin nâu đá và 1 món khác");
	});
});

describe("the preview", () => {
	it("says the neutral words for a table: the tile, the shop and the sentence the customer's app says", () => {
		show(<CustomerPreview order={table()} />);
		const card = screen.getByTestId("customer-preview");
		expect(card).toHaveTextContent("Khách thấy khi món xong");
		const tile = screen.getByTestId("customer-preview-tile");
		expect(tile).toHaveTextContent("Món của bạn");
		expect(tile).toHaveTextContent("xong rồi!");
		expect(screen.getByTestId("customer-preview-title").textContent).toBe(
			"Quán Mẫu Một",
		);
		expect(screen.getByTestId("customer-preview-body").textContent).toBe(
			"Phin nâu đá và 1 món khác. Nhân viên đang mang ra Bàn 12.",
		);
	});

	it("tells a takeaway's customer to say the number", () => {
		show(<CustomerPreview order={takeaway()} />);
		expect(screen.getByTestId("customer-preview-body").textContent).toBe(
			"Phin bạc xỉu. Quán để sẵn ở quầy, bạn đọc số #A25 là có ngay.",
		);
	});

	it("says it in the brand's voice with a pack", () => {
		show(<CustomerPreview order={table()} />, { copy: true });
		const tile = screen.getByTestId("customer-preview-tile");
		expect(tile).toHaveTextContent("Phần của bạn");
		expect(tile).toHaveTextContent("đây!");
		expect(screen.getByTestId("customer-preview-body").textContent).toBe(
			"Phin nâu đá và 1 món khác. Mẫu ba mang ra Bàn 12 ngay.",
		);
	});

	it("reads the same lines as the customer's app does in the neutral catalogue (the preview does not drift)", () => {
		// the ordering screens' lines live in @fnb/ordering since phase 2C; the Mini App merges them with its own
		const read = (...parts: string[]) =>
			JSON.parse(
				readFileSync(
					join(import.meta.dirname, "..", "..", "..", "..", ...parts),
					"utf8",
				),
			) as Record<string, string>;
		const customerCatalog = (language: string) => ({
			...read(
				"apps",
				"zalo-customer",
				"src",
				"ordering",
				"i18n",
				`${language}.json`,
			),
			...read("packages", "ordering", "src", "i18n", `${language}.json`),
		});
		const customer = customerCatalog("vi");
		expect(catalogs.vi["order.preview.lead"]).toBe(
			customer["order.moment.lead"],
		);
		expect(catalogs.vi["order.preview.answer"]).toBe(
			customer["order.moment.answer"],
		);
		expect(catalogs.vi["order.preview.bodyTable"]).toBe(
			customer["order.moment.bodyTable"],
		);
		expect(catalogs.vi["order.preview.bodyCounter"]).toBe(
			customer["order.moment.bodyCounter"],
		);
		expect(catalogs.vi["order.preview.more"]).toBe(
			customer["order.moment.more"],
		);
		const english = customerCatalog("en");
		expect(catalogs.en["order.preview.lead"]).toBe(
			english["order.moment.lead"],
		);
		expect(catalogs.en["order.preview.answer"]).toBe(
			english["order.moment.answer"],
		);
	});

	it("draws the answer as a tile marked as art, on the darker ground because its lead is under 24 px", () => {
		show(<CustomerPreview order={table()} />);
		const tile = screen.getByTestId("customer-preview-tile");
		expect(tile.getAttribute("data-art")).toBe("answer");
		expect(tile.getAttribute("data-ground")).toBe("deep");
		// the tile is a picture for the eye; the sentence beside it says the same in words
		expect(tile.parentElement?.getAttribute("aria-hidden")).toBe("true");
	});

	it("draws an item's name as text, never as markup", () => {
		show(
			<CustomerPreview
				order={table({ lines: [line("<img src=x onerror=alert(1)>")] })}
			/>,
		);
		const body = screen.getByTestId("customer-preview-body");
		expect(body.querySelector("img")).toBeNull();
		expect(body.textContent).toContain("<img src=x onerror=alert(1)>");
	});

	it("holds no price, no refusal and no error, and no art sits beside one", () => {
		show(<CustomerPreview order={table({ total: 99_000 })} />);
		const card = screen.getByTestId("customer-preview");
		// an amount: digits with a thousands separator, or digits followed by the dong sign
		expect(card.textContent).not.toMatch(/\d[.,]\d{3}|\d\s*(đ|₫)/);
		expect(card.querySelector('[role="alert"]')).toBeNull();
		expect(card.querySelector("[data-price]")).toBeNull();
	});
});

describe("the line said at the table", () => {
	it("is the neutral sentence with the first item in small letters", () => {
		show(<TableLine order={table()} />);
		expect(screen.getByTestId("table-line")).toHaveTextContent(
			"Khi mang món ra bàn, nói",
		);
		expect(screen.getByTestId("table-line-text").textContent).toBe(
			"“Dạ, phin nâu đá và 1 món khác của anh/chị ạ.”",
		);
	});

	it("is the brand's sentence with a pack", () => {
		show(<TableLine order={table()} />, { copy: true });
		expect(screen.getByTestId("table-line")).toHaveTextContent(
			"Khi mang ra bàn, nói",
		);
		expect(screen.getByTestId("table-line-text").textContent).toBe(
			"“Dạ, phin nâu đá và 1 món khác của anh/chị đây ạ.”",
		);
	});

	it("is in English too", () => {
		show(<TableLine order={table({ lines: [line("Iced phin")] })} />, {
			language: "en",
		});
		expect(screen.getByTestId("table-line-text").textContent).toBe(
			"“Here is iced phin for you.”",
		);
	});

	it("is not for a takeaway, which is called by its number", () => {
		show(<TableLine order={takeaway()} />);
		expect(screen.queryByTestId("table-line")).not.toBeInTheDocument();
	});
});

describe("the sentence under the tile", () => {
	it("is built from the order alone", () => {
		const t = (key: string, params?: Record<string, string | number>) =>
			`${key}|${JSON.stringify(params)}`;
		expect(previewBody(table(), t)).toContain("order.preview.bodyTable");
		expect(previewBody(takeaway(), t)).toContain("order.preview.bodyCounter");
	});
});
