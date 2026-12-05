import {
	LINE_NOTE_MAX,
	MAX_CART_LINES,
	MAX_LINE_QUANTITY,
	ORDER_NOTE_MAX,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import {
	addToCart,
	type Cart,
	cartCount,
	cartSubtotal,
	cleanNote,
	EMPTY_CART,
	lineTotal,
	noteProblem,
	removeLine,
	setQuantity,
	validQuantity,
} from "../src/cart";
import { line } from "./fixtures";

// Test design (ISTQB) for the basket's maths and limits, as the package holds them now:
// - boundary values of a line's quantity: 0 / 1 / 20 / 21, and a fraction, a negative and NaN (equivalence classes
//   of invalid input);
// - boundary values of the lines: the 30th line added, the 31st refused ("full"); a merge at 30 lines still merges;
// - boundary values of the notes: a line note at 100 and 101 code points, an order note at 200 and 201; code points,
//   not UTF-16 units, are counted (an emoji is one); control and bidirectional characters refused at any length;
// - the maths: subtotal and count over lines with options, a merge capped at 20.

const STORE = "mau-1";

describe("a line's quantity (1 to 20)", () => {
	it.each([
		[0, false],
		[1, true],
		[MAX_LINE_QUANTITY, true],
		[MAX_LINE_QUANTITY + 1, false],
		[-1, false],
		[1.5, false],
		[Number.NaN, false],
	])("quantity %s is valid: %s", (quantity, valid) => {
		expect(validQuantity(quantity)).toBe(valid);
		const added = addToCart(EMPTY_CART, STORE, line({ quantity }));
		expect(added.outcome).toBe(valid ? "added" : "invalid");
	});

	it("setQuantity keeps the basket on an invalid quantity, takes 1 and 20", () => {
		const { cart } = addToCart(EMPTY_CART, STORE, line({ quantity: 2 }));
		const key = cart.lines[0]?.key ?? "";
		expect(setQuantity(cart, key, 0)).toBe(cart);
		expect(setQuantity(cart, key, 21)).toBe(cart);
		expect(setQuantity(cart, key, 1).lines[0]?.quantity).toBe(1);
		expect(setQuantity(cart, key, 20).lines[0]?.quantity).toBe(20);
	});

	it("the same choice merges, and a merge past 20 is capped at 20", () => {
		const first = addToCart(EMPTY_CART, STORE, line({ quantity: 19 }));
		const merged = addToCart(first.cart, STORE, line({ quantity: 1 }));
		expect(merged.outcome).toBe("merged");
		expect(merged.cart.lines[0]?.quantity).toBe(20);
		const capped = addToCart(merged.cart, STORE, line({ quantity: 1 }));
		expect(capped.outcome).toBe("capped");
		expect(capped.cart.lines[0]?.quantity).toBe(20);
	});
});

describe("the number of lines (up to 30)", () => {
	function basketOf(count: number): Cart {
		let cart: Cart = EMPTY_CART;
		for (let index = 0; index < count; index += 1)
			cart = addToCart(cart, STORE, line({ sizeId: `size-${index}` })).cart;
		return cart;
	}

	it("the 30th line is added, the 31st refused as full", () => {
		const twentyNine = basketOf(MAX_CART_LINES - 1);
		const thirty = addToCart(twentyNine, STORE, line({ sizeId: "size-x" }));
		expect(thirty.outcome).toBe("added");
		expect(thirty.cart.lines).toHaveLength(MAX_CART_LINES);
		const full = addToCart(thirty.cart, STORE, line({ sizeId: "size-y" }));
		expect(full.outcome).toBe("full");
		expect(full.cart).toBe(thirty.cart);
	});

	it("at 30 lines the same choice still merges", () => {
		const thirty = basketOf(MAX_CART_LINES);
		const merged = addToCart(thirty, STORE, line({ sizeId: "size-0" }));
		expect(merged.outcome).toBe("merged");
	});

	it("a line of another store starts the basket again", () => {
		const one = basketOf(1);
		const other = addToCart(one, "mau-2", line());
		expect(other.cart.store).toBe("mau-2");
		expect(other.cart.lines).toHaveLength(1);
	});
});

describe("notes (a line's ≤ 100, the order's ≤ 200)", () => {
	it.each([
		[LINE_NOTE_MAX, null],
		[LINE_NOTE_MAX + 1, "too_long"],
	])("a line note of %s characters: %s", (length, problem) => {
		expect(noteProblem("a".repeat(length))).toBe(problem);
		const added = addToCart(
			EMPTY_CART,
			STORE,
			line({ note: "a".repeat(length) }),
		);
		expect(added.outcome).toBe(problem === null ? "added" : "invalid");
	});

	it.each([
		[ORDER_NOTE_MAX, null],
		[ORDER_NOTE_MAX + 1, "too_long"],
	])("an order note of %s characters: %s", (length, problem) => {
		expect(noteProblem("b".repeat(length), ORDER_NOTE_MAX)).toBe(problem);
	});

	it("counts code points as Postgres does: 100 emoji fit a line note", () => {
		expect(noteProblem("☕".repeat(LINE_NOTE_MAX))).toBeNull();
		expect(noteProblem("😀".repeat(LINE_NOTE_MAX))).toBeNull();
		expect(noteProblem("😀".repeat(LINE_NOTE_MAX + 1))).toBe("too_long");
	});

	it("the spaces around a note do not count; an empty note is none", () => {
		expect(noteProblem(`  ${"a".repeat(LINE_NOTE_MAX)}  `)).toBeNull();
		expect(cleanNote("   ")).toBeNull();
		expect(cleanNote("  ít đá ")).toBe("ít đá");
	});

	it.each(["\u0000", "\u001f", "\u007f", "\u009f", "‎", "‮", "⁦"])(
		"a note holding U+%s is refused",
		(character) => {
			expect(noteProblem(`ít ${character} đá`)).toBe("control");
		},
	);
});

describe("the basket's maths", () => {
	it("prices a line with its options, the count and the subtotal", () => {
		const withOption = line({
			quantity: 3,
			options: [
				{ id: "o1", name: "Thêm shot", groupName: "Thêm", price: 5000 },
			],
		});
		const first = addToCart(EMPTY_CART, STORE, withOption).cart;
		const both = addToCart(
			first,
			STORE,
			line({ sizeId: "size-2", unitPrice: 30000, quantity: 2 }),
		).cart;
		const [a] = both.lines;
		expect(a === undefined ? 0 : lineTotal(a)).toBe(3 * 30000);
		expect(cartCount(both)).toBe(5);
		expect(cartSubtotal(both)).toBe(3 * 30000 + 2 * 30000);
		const key = both.lines[1]?.key ?? "";
		expect(cartSubtotal(removeLine(both, key))).toBe(90000);
	});

	it("an empty basket counts and costs nothing", () => {
		expect(cartCount(EMPTY_CART)).toBe(0);
		expect(cartSubtotal(EMPTY_CART)).toBe(0);
	});
});
