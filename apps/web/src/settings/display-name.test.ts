import { describe, expect, it } from "vitest";
import {
	DISPLAY_NAME_MAX,
	displayNameLength,
	hasRefusedCharacter,
	readDisplayName,
} from "./display-name";

// web:unit/display-name (ADR-081's app.display_name_valid as the web reads it before the server decides): the rule of
// every display name, a store's (clearable) and a brand's (never empty).
// Techniques:
// - equivalence partitions: a valid name (Vietnamese with diacritics, digits and punctuation, an emoji), empty and
//   blank (cleared for a store, refused for a brand), a C0 control, DEL, a C1 control, a line break, a tab, the two
//   Unicode line separators, each bidirectional control (the Arabic letter mark U+061C too), each invisible character
//   the server refuses (U+200B, U+2060 to U+2064, U+FEFF; migration menu_text_invisible, merged with this branch), an
//   emoji's joiner kept, a lone < and a lone >, both;
// - boundary values: 79, 80 and 81 characters counted in code points (an emoji is one), spaces around 80 characters;
//   the code points either side of each refused range (U+001F/U+0020, U+007E/U+007F, U+009F/U+00A0, U+061B/U+061C/
//   U+061D, U+200A/U+200B/U+200C, U+200D/U+200E, U+2029/U+202A, U+202E/U+202F, U+205F/U+2060, U+2064/U+2065,
//   U+2065/U+2066, U+2069/U+206A); a byte order mark at either end is trimmed, inside the name refused;
// - the order of the checks (a refused character is named before the length);
// - security (error guessing): markup and bidirectional overrides that would spoof a name on a ticket or a screen.

describe("readDisplayName", () => {
	it.each([
		["Cửa hàng mẫu Quận 1"],
		["Brand-1 & Co. (Q1)"],
		["Cà phê ☕"],
		["a"],
	])("accepts %j", (name) => {
		expect(readDisplayName(name, true)).toEqual({ value: name, issue: null });
		expect(readDisplayName(name, false)).toEqual({ value: name, issue: null });
	});

	it("trims the name and composes it to NFC", () => {
		expect(readDisplayName("  Nguyễn Trãi \t", true)).toEqual({
			value: "Nguyễn Trãi",
			issue: null,
		});
	});

	it.each([[""], ["   "], ["　"], ["\n"]])(
		"clears a store's name with %j and refuses it for a brand",
		(name) => {
			expect(readDisplayName(name, true)).toEqual({ value: "", issue: null });
			expect(readDisplayName(name, false)).toEqual({
				value: "",
				issue: "empty",
			});
		},
	);

	it.each([
		["a C0 control", "A\u0001B"],
		["a line break", "A\nB"],
		["a tab", "A\tB"],
		["DEL", "A\u007fB"],
		["a C1 control", "A\u0085B"],
		["the C1 control U+009F", "A\u009fB"],
		["the line separator", "A B"],
		["the paragraph separator", "A B"],
		["LRM", "A‎B"],
		["RLM", "A‏B"],
		["LRE", "A‪B"],
		["RLE", "A‫B"],
		["PDF", "A‬B"],
		["LRO", "A‭B"],
		["RLO", "A‮B"],
		["LRI", "A⁦B"],
		["RLI", "A⁧B"],
		["FSI", "A⁨B"],
		["PDI", "A⁩B"],
	])("refuses %s", (_case, name) => {
		expect(readDisplayName(name, true).issue).toBe("controlChars");
		expect(hasRefusedCharacter(name)).toBe(true);
	});

	// what app.display_name_valid refuses by code point since migrations menu_text_letter_mark and menu_text_invisible
	it.each([
		["the Arabic letter mark U+061C", "Quán؜A"],
		["the zero-width space U+200B", "Quán​A"],
		["the word joiner U+2060", "Quán⁠A"],
		["the invisible plus U+2064", "Quán⁤A"],
		["a byte order mark U+FEFF inside the name", "Quán﻿A"],
	])("refuses %s, for a store and a brand alike", (_case, name) => {
		expect(hasRefusedCharacter(name)).toBe(true);
		expect(readDisplayName(name, true).issue).toBe("controlChars");
		expect(readDisplayName(name, false).issue).toBe("controlChars");
	});

	it("trims a byte order mark at either end, as the name is sent trimmed", () => {
		expect(readDisplayName("﻿Quán A﻿", false)).toEqual({
			value: "Quán A",
			issue: null,
		});
	});

	it.each([
		["U+061B", "Quán؛A"],
		["U+061D", "Quán؝A"],
		["U+200A", "Quán A"],
		["U+200C, the zero-width non-joiner", "Quán‌A"],
		["U+205F", "Quán A"],
		["an emoji's zero-width joiner", "Quán \u{1f468}‍\u{1f373}"],
	])("accepts %s beside the invisible characters", (_case, name) => {
		expect(hasRefusedCharacter(name)).toBe(false);
		expect(readDisplayName(name, true)).toEqual({ value: name, issue: null });
	});

	it.each([
		["U+0020", "A B"],
		["U+007E", "A~B"],
		["U+00A0", "A B"],
		["U+200D", "A‍B"],
		["U+202F", "A B"],
		["U+2065", "A⁥B"],
		["U+206A", "A⁪B"],
	])("accepts %s beside a refused range", (_case, name) => {
		expect(hasRefusedCharacter(name)).toBe(false);
		expect(readDisplayName(name, true).issue).toBeNull();
	});

	it.each([
		["a lone <", "A < B"],
		["a lone >", "A > B"],
		["markup", '<img src=x onerror="alert(1)">'],
	])("refuses %s", (_case, name) => {
		expect(readDisplayName(name, true).issue).toBe("markup");
		expect(readDisplayName(name, false).issue).toBe("markup");
	});

	it("names a refused character before the length", () => {
		expect(readDisplayName(`${"a".repeat(90)}‮`, true).issue).toBe(
			"controlChars",
		);
		expect(readDisplayName(`${"a".repeat(90)}<`, true).issue).toBe("markup");
	});

	it.each([
		[DISPLAY_NAME_MAX - 1, null],
		[DISPLAY_NAME_MAX, null],
		[DISPLAY_NAME_MAX + 1, "tooLong"],
	])("reads %i characters as %s", (length, issue) => {
		expect(readDisplayName("a".repeat(length), true).issue).toBe(issue);
		// an emoji outside the basic plane is two UTF-16 units but one character, as char_length counts it
		expect(readDisplayName("😀".repeat(length), false).issue).toBe(issue);
	});

	it("counts the length after the trim, in code points", () => {
		expect(readDisplayName(`  ${"a".repeat(80)}  `, true)).toEqual({
			value: "a".repeat(80),
			issue: null,
		});
		expect(displayNameLength("☕😀")).toBe(2);
		expect("☕😀".length).toBe(3);
	});
});
