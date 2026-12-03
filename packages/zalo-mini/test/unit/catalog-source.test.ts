import { describe, expect, it, vi } from "vitest";
import {
	type CatalogSource,
	catalogsToShow,
	fallbackLanguage,
	type ShownCatalogs,
} from "../../src/i18n/catalog-source";

// G-107: an app that never switches language boots with the catalogue of the language it shows, and fetches a
// language left on demand only when that language is the one shown.

const VI = { greeting: "Xin chào" } as const;
const EN = { greeting: "Hello" } as const;

function held(): CatalogSource {
	return { vi: VI, en: EN };
}

function englishOnDemand(load: () => Promise<typeof EN>): CatalogSource {
	return { vi: VI, en: load };
}

describe("catalogsToShow (decision table: held or on demand × shown language × fetch outcome)", () => {
	it("answers at once, without a promise, when the shown language's catalogue is held", () => {
		const load = vi.fn(async () => EN);
		const shown = catalogsToShow(englishOnDemand(load), "vi");
		expect(shown).not.toBeInstanceOf(Promise);
		expect(shown).toEqual({ language: "vi", catalogs: { vi: VI, en: VI } });
		// the language left on demand is never fetched while it is not shown
		expect(load).not.toHaveBeenCalled();
	});

	it("keeps every held catalogue as it is when nothing is on demand", () => {
		expect(catalogsToShow(held(), "en")).toEqual({
			language: "en",
			catalogs: { vi: VI, en: EN },
		});
	});

	it("fetches a language on demand once, when it is the one shown, and shows it", async () => {
		const load = vi.fn(async () => EN);
		const shown = catalogsToShow(englishOnDemand(load), "en");
		expect(shown).toBeInstanceOf(Promise);
		await expect(shown).resolves.toEqual({
			language: "en",
			catalogs: { vi: VI, en: EN },
		});
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("falls back to the held language when the fetch fails (a dropped connection), rather than a blank screen", async () => {
		const shown = catalogsToShow(
			englishOnDemand(() => Promise.reject(new Error("offline"))),
			"en",
		);
		await expect(shown).resolves.toEqual({
			language: "vi",
			catalogs: { vi: VI, en: VI },
		});
	});

	it("passes the failure on when no language is held to fall back on", async () => {
		const failure = new Error("offline");
		const source: CatalogSource = {
			vi: () => Promise.reject(failure),
			en: () => Promise.reject(new Error("also offline")),
		};
		expect(fallbackLanguage(source)).toBeNull();
		await expect(
			catalogsToShow(source, "vi") as Promise<ShownCatalogs>,
		).rejects.toBe(failure);
	});

	it("names Vietnamese first as the fallback, and English when only English is held", () => {
		expect(fallbackLanguage(held())).toBe("vi");
		expect(fallbackLanguage({ vi: async () => VI, en: EN })).toBe("en");
	});
});
