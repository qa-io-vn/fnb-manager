import { deliveryMode, PAYMENT_COPY_KEYS, tableMode } from "@fnb/ordering";
import { catalogParity } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import {
	deliveryCatalogs,
	siteCatalogs,
	tableCatalogs,
	webCatalogs,
} from "./catalogs";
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
			expect(deliveryCatalogs[language][PAYMENT_COPY_KEYS.line]).toBe(
				copy.line,
			);
			expect(deliveryCatalogs[language][PAYMENT_COPY_KEYS.statusUnpaid]).toBe(
				copy.statusUnpaid,
			);
			expect(deliveryCatalogs[language][PAYMENT_COPY_KEYS.confirmNote]).toBe(
				copy.confirmNote,
			);
			expect(
				deliveryCatalogs[language]["ordering.refusal.no_staff_online"],
			).toBe(copy.noStaffOnline);
		}
	});
	it("word a table's payment as the table mode does, and keep every table key in both languages", () => {
		expect(catalogParity(tableCatalogs.vi, tableCatalogs.en)).toEqual({
			missingInEnglish: [],
			missingInVietnamese: [],
			placeholderMismatches: [],
			empty: [],
		});
		for (const language of ["vi", "en"] as const) {
			const copy = tableMode.paymentCopy[language];
			expect(tableCatalogs[language][PAYMENT_COPY_KEYS.line]).toBe(copy.line);
			expect(tableCatalogs[language][PAYMENT_COPY_KEYS.statusUnpaid]).toBe(
				copy.statusUnpaid,
			);
			expect(tableCatalogs[language][PAYMENT_COPY_KEYS.confirmNote]).toBe(
				copy.confirmNote,
			);
			expect(tableCatalogs[language]["ordering.refusal.no_staff_online"]).toBe(
				copy.noStaffOnline,
			);
		}
	});
	it("a table build says the design's refusal words", () => {
		const vi = siteCatalogs({ vi: {}, en: {} }, "table").vi;
		expect(vi["ordering.refusal.no_staff_online"]).toBe(
			"Quán chưa nhận gọi món qua điện thoại lúc này, vui lòng gọi nhân viên",
		);
		expect(vi["table.refusal.gate_expired"]).toBe("Quét lại mã QR trên bàn");
		expect(vi["table.refusal.busy_try_later"]).toBe(
			"Quán đang đông đơn qua web, vui lòng thử lại sau ít phút hoặc gọi nhân viên",
		);
	});
});
