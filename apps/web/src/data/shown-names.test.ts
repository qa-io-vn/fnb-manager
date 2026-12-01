import { describe, expect, it } from "vitest";
import {
	shownStoreName,
	storeNameRewrite,
	UNCHANGED_TEXT,
} from "./shown-names";

// web:unit/shown-names (ADR-081 and the review of 2026-12-01): the store's shown name, and the rewrite of text written
// before a rename (sent alerts and digests, plans).
// Techniques:
// - equivalence partitions of a store: renamed, not renamed, a display name equal to the POS name, no POS name, a POS
//   name with spaces around it;
// - boundary values of a whole word: the POS name at the start and end of the text, beside punctuation, beside a letter
//   or a digit (no match), inside another word;
// - error guessing of overlapping names (#6, #10): a shown name that holds the POS name ("Nhà Mới Nguyễn Trãi" over
//   "Nguyễn Trãi"), a store that was not renamed whose name holds a renamed store's POS name ("Sao Mai 2" beside "Sao Mai"),
//   both renamed, one store's shown name that is another's POS name, two stores with one POS name;
// - Unicode: text and names in decomposed form (NFD), and names with the characters a pattern would read as syntax.

describe("shownStoreName", () => {
	it.each([
		[{ name: "Tên POS", display_name: "Tên mới" }, "Tên mới"],
		[{ name: "Tên POS", display_name: null }, "Tên POS"],
		[{ name: "Tên POS" }, "Tên POS"],
	])("names %j as %j", (store, shown) => {
		expect(shownStoreName(store)).toBe(shown);
	});
});

describe("storeNameRewrite", () => {
	it("changes nothing when no store was renamed, nor for a store without a POS name", () => {
		expect(storeNameRewrite([])).toBe(UNCHANGED_TEXT);
		expect(
			storeNameRewrite([
				{ name: "Cửa hàng A", posName: "Cửa hàng A" },
				{ name: "Cửa hàng B" },
				{ name: "Cửa hàng C", posName: "  " },
			]),
		).toBe(UNCHANGED_TEXT);
	});

	it("swaps a renamed store's POS name, as a whole word, wherever it stands", () => {
		const rewrite = storeNameRewrite([
			{ name: "Tên mới", posName: "Sao Mai Q1" },
		]);
		expect(rewrite("Sao Mai Q1")).toBe("Tên mới");
		expect(rewrite("Doanh thu Sao Mai Q1 giảm.")).toBe(
			"Doanh thu Tên mới giảm.",
		);
		expect(rewrite("(Sao Mai Q1), Sao Mai Q1: Sao Mai Q1!")).toBe(
			"(Tên mới), Tên mới: Tên mới!",
		);
	});

	it.each([
		["a letter after it", "Sao Mai Q1b"],
		["a digit after it", "Sao Mai Q12"],
		["a letter before it", "aSao Mai Q1"],
		["a Vietnamese letter after it", "Sao Mai Q1ă"],
	])("leaves the POS name with %s", (_case, text) => {
		const rewrite = storeNameRewrite([
			{ name: "Tên mới", posName: "Sao Mai Q1" },
		]);
		expect(rewrite(text)).toBe(text);
	});

	it("keeps text that already spells a shown name holding the POS name (#6)", () => {
		const rewrite = storeNameRewrite([
			{ name: "Nhà Mới Nguyễn Trãi", posName: "Nguyễn Trãi" },
		]);
		expect(rewrite("Nhà Mới Nguyễn Trãi: doanh thu tăng")).toBe(
			"Nhà Mới Nguyễn Trãi: doanh thu tăng",
		);
		expect(rewrite("Nguyễn Trãi: doanh thu tăng")).toBe(
			"Nhà Mới Nguyễn Trãi: doanh thu tăng",
		);
		expect(rewrite("Nguyễn Trãi và Nhà Mới Nguyễn Trãi")).toBe(
			"Nhà Mới Nguyễn Trãi và Nhà Mới Nguyễn Trãi",
		);
	});

	it("keeps a store that was not renamed whose name holds a renamed store's POS name (#10)", () => {
		const rewrite = storeNameRewrite([
			{ name: "Nhà Mới Lê Lợi", posName: "Sao Mai" },
			{ name: "Sao Mai 2", posName: "Sao Mai 2" },
		]);
		expect(rewrite("Doanh thu Sao Mai 2 giảm")).toBe(
			"Doanh thu Sao Mai 2 giảm",
		);
		expect(rewrite("Doanh thu Sao Mai giảm")).toBe(
			"Doanh thu Nhà Mới Lê Lợi giảm",
		);
		expect(rewrite("Sao Mai và Sao Mai 2")).toBe("Nhà Mới Lê Lợi và Sao Mai 2");
	});

	it("swaps the longer name when only it was renamed, and each name when both were", () => {
		const longerOnly = storeNameRewrite([
			{ name: "Sao Mai", posName: "Sao Mai" },
			{ name: "Chi nhánh hai", posName: "Sao Mai 2" },
		]);
		expect(longerOnly("Sao Mai 2 và Sao Mai")).toBe("Chi nhánh hai và Sao Mai");
		const both = storeNameRewrite([
			{ name: "Chi nhánh một", posName: "Sao Mai" },
			{ name: "Chi nhánh hai", posName: "Sao Mai 2" },
		]);
		expect(both("Sao Mai 2 và Sao Mai")).toBe("Chi nhánh hai và Chi nhánh một");
	});

	it("changes nothing for a display name set equal to the POS name", () => {
		const rewrite = storeNameRewrite([
			{ name: "Sao Mai", posName: "Sao Mai" },
			{ name: "Tên mới", posName: "Khác" },
		]);
		expect(rewrite("Sao Mai")).toBe("Sao Mai");
	});

	it("reads a name that is one store's POS name and another's shown name as the POS name", () => {
		const rewrite = storeNameRewrite([
			{ name: "Hai", posName: "Một" },
			{ name: "Ba", posName: "Hai" },
		]);
		expect(rewrite("Một, Hai")).toBe("Hai, Ba");
	});

	it("matches text and names in decomposed form, and a POS name with spaces around it", () => {
		const rewrite = storeNameRewrite([
			{ name: "Tên mới", posName: " Nguyễn Trãi " },
		]);
		expect(rewrite("Nguyễn Trãi hôm nay")).toBe("Tên mới hôm nay");
		expect(rewrite("Nguyễn Trãi")).toBe("Tên mới");
	});

	it("reads a name's pattern characters as text", () => {
		const rewrite = storeNameRewrite([
			{ name: "Tên mới", posName: "Cafe (Q1) + 24/7?" },
			{ name: "Khác", posName: "A.B" },
		]);
		expect(rewrite("Cafe (Q1) + 24/7? mở")).toBe("Tên mới mở");
		expect(rewrite("AxB")).toBe("AxB");
		expect(rewrite("A.B")).toBe("Khác");
	});
});
