import { type Catalog, catalogsToShow } from "@fnb/zalo-mini";
import { describe, expect, it } from "vitest";
import loyaltyScreensEn from "../loyalty/screens/i18n/en.json";
import loyaltyScreensVi from "../loyalty/screens/i18n/vi.json";
import { bootCatalogs } from "./boot";
import { catalogs } from "./catalog";

// G-107: the app boots with the first-load messages only (Vietnamese held, English fetched when Zalo is in English);
// the loyalty screens' texts travel with their chunk. Together they must still be every text the app has.

function without(catalog: Catalog, moved: Catalog): Catalog {
	return Object.fromEntries(
		Object.entries(catalog).filter(([key]) => !Object.hasOwn(moved, key)),
	);
}

describe("the catalogues the staff app boots with", () => {
	it("hold Vietnamese at once: every text but the loyalty screens' own", () => {
		const vi = bootCatalogs.vi;
		expect(typeof vi).toBe("object");
		expect(vi).toEqual(without(catalogs.vi, loyaltyScreensVi));
		expect(Object.keys(loyaltyScreensVi).length).toBeGreaterThan(100);
		for (const key of Object.keys(loyaltyScreensVi))
			expect(Object.hasOwn(vi as Catalog, key)).toBe(false);
	});

	it("fetch English only on demand, with the same keys as Vietnamese", async () => {
		const en = bootCatalogs.en;
		expect(typeof en).toBe("function");
		const shown = await catalogsToShow(bootCatalogs, "en");
		expect(shown.language).toBe("en");
		expect(shown.catalogs.en).toEqual(without(catalogs.en, loyaltyScreensEn));
		expect(Object.keys(shown.catalogs.en).sort()).toEqual(
			Object.keys(bootCatalogs.vi as Catalog).sort(),
		);
		expect(shown.catalogs.en["tab.home"]).not.toBe(
			(bootCatalogs.vi as Catalog)["tab.home"],
		);
	});

	it("boot in Vietnamese without a promise, as the app did before", () => {
		const shown = catalogsToShow(bootCatalogs, "vi");
		expect(shown).not.toBeInstanceOf(Promise);
	});

	it("keep the loyalty screens' texts in both languages, key for key", () => {
		expect(Object.keys(loyaltyScreensEn).sort()).toEqual(
			Object.keys(loyaltyScreensVi).sort(),
		);
	});
});
