import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type BrandThemeRow,
	brandThemeCss,
	brandThemeOf,
	DISH_ICONS,
	parseMiniAppConfiguration,
	validateBrandThemeRow,
} from "../../src/app-config/index";

// Test design (ISTQB) for theme.dish_icon, the pictogram that stands for "a dish" where an app has no picture of it:
// - equivalence partitions: absent, null (= absent), each named pictogram, a name that is not one, a wrong type;
// - decision table: the row keeps the field only when one was named and the theme carries `dishIcon` only then, so a
//   brand that made no choice builds exactly what it built before the field existed (regression);
// - security: a hostile string is refused whole, never trimmed or cut into a name, and the field writes nothing into
//   the style sheet.

const rows = parseMiniAppConfiguration(
	JSON.parse(
		readFileSync(
			join(import.meta.dirname, "..", "..", "config", "synthetic-brands.json"),
			"utf8",
		),
	),
);
const base = rows.find(
	(row) => row.brand_key === "brand-2" && row.kind === "customer",
)?.theme as BrandThemeRow;

function check(value: unknown): {
	readonly row: BrandThemeRow | null;
	readonly problems: string[];
} {
	const problems: string[] = [];
	return { row: validateBrandThemeRow(value, problems), problems };
}

const REFUSED = `theme.dish_icon must be one of: ${DISH_ICONS.join(", ")}`;

describe("theme.dish_icon", () => {
	it("names a cup and a bowl, and nothing else", () => {
		expect([...DISH_ICONS]).toEqual(["cup", "bowl"]);
	});

	it("leaves a theme that names none exactly as it was", () => {
		for (const value of [base, { ...base, dish_icon: null }]) {
			const { row, problems } = check(value);
			expect(problems).toEqual([]);
			expect(row).not.toBeNull();
			if (row === null) return;
			expect("dish_icon" in row).toBe(false);
			expect("dishIcon" in brandThemeOf(row)).toBe(false);
		}
	});

	it("keeps each named pictogram in the row and in the theme", () => {
		for (const icon of DISH_ICONS) {
			const { row, problems } = check({ ...base, dish_icon: icon });
			expect(problems, icon).toEqual([]);
			expect(row?.dish_icon, icon).toBe(icon);
			if (row === null) return;
			expect(brandThemeOf(row).dishIcon, icon).toBe(icon);
		}
	});

	it("refuses any other name or type, and gives no row", () => {
		for (const bad of [
			"plate",
			"CUP",
			" cup",
			"cup ",
			"",
			"cup;background:url(//x)",
			"<svg onload=alert(1)>",
			1,
			true,
			{},
			["cup"],
		]) {
			const { row, problems } = check({ ...base, dish_icon: bad });
			expect(problems, JSON.stringify(bad)).toEqual([REFUSED]);
			expect(row, JSON.stringify(bad)).toBeNull();
		}
	});

	it("writes nothing into the style sheet", () => {
		const plain = check(base).row;
		const bowl = check({ ...base, dish_icon: "bowl" }).row;
		expect(plain).not.toBeNull();
		expect(bowl).not.toBeNull();
		if (plain === null || bowl === null) return;
		expect(brandThemeCss(brandThemeOf(bowl))).toBe(
			brandThemeCss(brandThemeOf(plain)),
		);
	});
});
