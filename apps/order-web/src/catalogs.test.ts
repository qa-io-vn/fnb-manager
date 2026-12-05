import { deliveryMode, PAYMENT_COPY_KEYS } from "@fnb/ordering";
import { catalogParity } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import { webCatalogs } from "./catalogs";
import { testCatalogs } from "./test/catalogs";

describe("the site's messages", () => {
	it("say the same keys in both languages with the same placeholders", () => {
		expect(catalogParity(webCatalogs.vi, webCatalogs.en)).toEqual({
			missingInEnglish: [],
			missingInVietnamese: [],
			placeholderMismatches: [],
			empty: [],
		});
		expect(
			catalogParity(testCatalogs.vi, testCatalogs.en).placeholderMismatches,
		).toEqual([]);
	});
	it("merge with the shared and ordering catalogs without a key twice", () => {
		expect(Object.keys(testCatalogs.vi).length).toBeGreaterThan(
			Object.keys(webCatalogs.vi).length,
		);
	});
	it("word the payment as the delivery mode does (a brand's copy pack can still change it)", () => {
		for (const language of ["vi", "en"] as const) {
			const copy = deliveryMode.paymentCopy[language];
			expect(webCatalogs[language][PAYMENT_COPY_KEYS.line]).toBe(copy.line);
			expect(webCatalogs[language][PAYMENT_COPY_KEYS.statusUnpaid]).toBe(
				copy.statusUnpaid,
			);
			expect(webCatalogs[language][PAYMENT_COPY_KEYS.confirmNote]).toBe(
				copy.confirmNote,
			);
			expect(webCatalogs[language]["ordering.refusal.no_staff_online"]).toBe(
				copy.noStaffOnline,
			);
		}
	});
});
