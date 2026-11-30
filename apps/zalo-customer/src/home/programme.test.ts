import { describe, expect, it } from "vitest";
import { appCatalogs } from "../i18n/catalog";
import { PROGRAMME_WORDED_KEYS, programmeKey } from "./programme";

// Unit tests of the wording by what a programme credits (C5): equivalence partitions of the programme (with points,
// stamps only, none known) → the key read; every stamps-only variant exists in both languages with the same
// placeholders and never speaks of points (the purpose screen is the consent statement: it names only what is
// processed).

describe("the programme's wording (C5)", () => {
	it.each([
		["a programme with points", { pointsEnabled: true }, "join.purpose.intro"],
		[
			"a stamps-only programme",
			{ pointsEnabled: false },
			"join.purpose.introStamps",
		],
		["no programme known", null, "join.purpose.intro"],
	] as const)("%s reads %s", (_case, programme, key) => {
		expect(programmeKey("join.purpose.intro", programme)).toBe(key);
	});

	it.each(PROGRAMME_WORDED_KEYS)(
		"%s has a stamps-only variant in both languages that never names points",
		(key) => {
			const variant = programmeKey(key, { pointsEnabled: false });
			expect(variant).toBe(`${key}Stamps`);
			const catalogs = appCatalogs as Readonly<
				Record<"vi" | "en", Readonly<Record<string, string>>>
			>;
			for (const language of ["vi", "en"] as const) {
				const base = catalogs[language][key];
				const stamps = catalogs[language][variant];
				expect(base, `${language} ${key}`).toBeDefined();
				expect(stamps, `${language} ${variant}`).toBeDefined();
				const holes = (text: string | undefined) =>
					[...(text ?? "").matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
				expect(holes(stamps)).toEqual(holes(base));
			}
			expect(catalogs.vi[variant]).not.toMatch(/điểm/i);
			expect(catalogs.en[variant]).not.toMatch(/point/i);
		},
	);
});
