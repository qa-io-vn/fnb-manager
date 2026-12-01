import { describe, expect, it } from "vitest";
import {
	BRAND_NAME_MAX,
	brandNameIssue,
	brandNameLength,
	hasControlCharacter,
	readBrandName,
} from "./brand-name";

// Test design (ISTQB) of a brand's display name as Cài đặt → Thương hiệu checks it before the database decides again
// (the column check of public.brands: char_length between 1 and 80, no [[:cntrl:]]):
// - equivalence partitions: a valid name (Latin, Vietnamese with diacritics, digits and punctuation, emoji), empty,
//   spaces only (and other whitespace only), a control character (C0, DEL, C1, a line break, a tab), a Unicode line
//   separator, and a name with markup (refused since ADR-081: app.display_name_valid refuses < and >);
// - boundary values of the length at 0, 1, 79, 80 and 81 characters, counted in code points (an emoji is one
//   character, as char_length counts it, though two UTF-16 units), and after the trim (spaces around a name of 80 do
//   not make it 82);
// - normalisation: a decomposed Vietnamese name is saved composed (NFC), so its length is the length the database sees.

const A = "a";

describe("the display name (equivalence partitions)", () => {
	it.each([
		["Brand One"],
		["Thương hiệu mẫu"],
		["Brand-1 & Co. (Quận 1)"],
		["Cà phê ☕"],
	])("accepts %s", (name) => {
		expect(readBrandName(name)).toEqual({ value: name, issue: null });
	});

	it("refuses markup (< and >, ADR-081)", () => {
		expect(brandNameIssue('<img src=x onerror="alert(1)">')).toBe("markup");
	});

	it.each([[""], [" "], ["     "], ["  "], ["　"]])(
		"refuses %j as empty",
		(name) => {
			expect(brandNameIssue(name)).toBe("empty");
		},
	);

	it.each([
		["Brand\u0000One"],
		["Brand\nOne"],
		["Brand\r\nOne"],
		["Brand\tOne"],
		["Brand\u001fOne"],
		["Brand\u007fOne"],
		["Brand\u0085One"],
		["Brand\u009fOne"],
		["Brand One"],
		["Brand One"],
	])("refuses %j for its control character", (name) => {
		expect(brandNameIssue(name)).toBe("controlChars");
	});

	it("reads the characters around the control range as printable", () => {
		expect(hasControlCharacter(" ~ ¡")).toBe(false);
		expect(hasControlCharacter("\u001f")).toBe(true);
		expect(hasControlCharacter(" ")).toBe(false);
	});

	it("trims the spaces around a name and keeps the spaces inside", () => {
		expect(readBrandName("  Brand  One  ")).toEqual({
			value: "Brand  One",
			issue: null,
		});
	});

	it("saves a decomposed Vietnamese name composed (NFC)", () => {
		const decomposed = "Thương hiệu".normalize("NFD");
		expect(decomposed).not.toBe("Thương hiệu");
		expect(readBrandName(decomposed).value).toBe("Thương hiệu");
	});
});

describe("the display name (boundary values)", () => {
	it("allows at most 80 characters", () => {
		expect(BRAND_NAME_MAX).toBe(80);
	});

	it.each([
		[0, "empty"],
		[1, null],
		[79, null],
		[80, null],
		[81, "tooLong"],
	] as const)("a name of %i characters: %s", (length, issue) => {
		expect(brandNameIssue(A.repeat(length))).toBe(issue);
	});

	it("counts code points as char_length does, not UTF-16 units", () => {
		const emoji = "😀";
		expect(emoji.length).toBe(2);
		expect(brandNameLength(emoji)).toBe(1);
		expect(brandNameIssue(emoji.repeat(80))).toBeNull();
		expect(brandNameIssue(emoji.repeat(81))).toBe("tooLong");
	});

	it("counts the length after the trim", () => {
		expect(brandNameIssue(`  ${A.repeat(80)}  `)).toBeNull();
		expect(brandNameIssue(`  ${A.repeat(81)}  `)).toBe("tooLong");
	});

	it("names a control character before the length", () => {
		expect(brandNameIssue(`${A.repeat(90)}\n`)).toBe("tooLong");
		expect(brandNameIssue(`${A.repeat(90)}\nb`)).toBe("controlChars");
	});
});

// ADR-081's rule of every display name, as the brand's field reads it (the review of 2026-12-01, #16): each
// bidirectional control, and a lone < or > (not only markup holding both), refused before the server.
describe("the display name under ADR-081 (equivalence partitions)", () => {
	it.each([
		["LRM", "Brand‎One"],
		["RLM", "Brand‏One"],
		["RLE", "Brand‫One"],
		["RLO", "Brand‮One"],
		["LRI", "Brand⁦One"],
		["PDI", "Brand⁩One"],
	])("refuses the bidirectional control %s", (_name, text) => {
		expect(brandNameIssue(text)).toBe("controlChars");
		expect(hasControlCharacter(text)).toBe(true);
	});

	it.each([["Brand < One"], ["Brand > One"], ["<"], [">"]])(
		"refuses %j: a lone angle bracket is markup too",
		(text) => {
			expect(brandNameIssue(text)).toBe("markup");
		},
	);

	it("accepts the characters beside the refused ones", () => {
		expect(brandNameIssue("Brand‍One")).toBeNull();
		expect(brandNameIssue("Brand ≤ One ≥")).toBeNull();
	});
});
