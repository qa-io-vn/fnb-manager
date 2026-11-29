/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { I18nProvider, useI18n } from "@fnb/zalo-mini/i18n";
import {
	catalogParity,
	createTranslator,
	type Language,
} from "@fnb/zalo-mini/i18n/translate";
import { catalogFolders, loadAppCatalogs } from "@fnb/zalo-mini/vite";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadCounterConfig } from "../../vite/counter-config";
import { catalogs } from "./catalog";
import {
	isPlainKey,
	plainKeys,
	plainWordingProblems,
	SIGN_OFF_WORD,
} from "./plain-wording";

// counter:unit/copy-pack (ADR-077 point 8): the counter's catalogue against the brand's pack, the F6 table of ADR-077
// for the counter, and the voice rule of the brand design v2.
// - integration of the convention: the catalogue the build and the app-config command check a pack against (every
//   folder named i18n under src, without the shared messages) is exactly what the app loads;
// - equivalence partitions of resolution: a key the brand words (its text, in each language), a key it leaves (the
//   counter's), a language it has no words for, a key the catalogue lacks (reported, never added), a text with
//   placeholders, a provider with no pack (a brand without one, unchanged);
// - decision table of the voice rule: a message is plain (money, refund, cancellation, error, refusal, e-invoice) or
//   not x the brand's text carries the sign-off word or not; the synthetic brand that has a pack touches only voice keys
//   and never signs a plain one, and a pack that did would be caught (negative control);
// - error guessing: the sign-off word inside another word, with a capital, at the end of a sentence;
// - regression: every message key the source names exists in both languages with the same placeholders.

const appRoot = join(import.meta.dirname, "..", "..");

function sources(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
			? [path]
			: [];
	});
}

describe("the catalogue a counter pack is checked against", () => {
	it("is the one the app loads: the counter's own folder, without the shared messages", () => {
		expect(catalogFolders(appRoot)).toEqual(["src/i18n"]);
		expect(loadAppCatalogs(appRoot, { shared: false })).toEqual(catalogs);
	});

	it("holds the same keys and placeholders in both languages", () => {
		const parity = catalogParity(catalogs.vi, catalogs.en);
		expect(parity.missingInEnglish).toEqual([]);
		expect(parity.missingInVietnamese).toEqual([]);
		expect(parity.placeholderMismatches).toEqual([]);
	});

	it("holds every message key the source names, in both languages", () => {
		const named = new Map<string, string>();
		for (const file of sources(join(appRoot, "src"))) {
			const text = readFileSync(file, "utf8");
			for (const match of text.matchAll(/\bt\(\s*"([A-Za-z][\w.-]*)"/g)) {
				if (match[1] !== undefined) named.set(match[1], file);
			}
		}
		// the scan found the screens' calls (a scan that broke would make this test pass on nothing)
		expect(named.size).toBeGreaterThan(300);
		for (const language of ["vi", "en"] as const) {
			const missing = [...named.keys()].filter(
				(key) => !Object.hasOwn(catalogs[language], key),
			);
			expect(missing, language).toEqual([]);
		}
	});

	it("holds the keys the brand design v2 words, with neutral text", () => {
		for (const key of [
			"topbar.onShift",
			"status.accepting",
			"queue.lane.done",
			"notice.newOrder",
			"order.preview.lead",
			"order.preview.answer",
			"order.preview.bodyTable",
			"order.preview.bodyCounter",
			"order.say.title",
			"order.say.line",
			"shift.clockInButton",
		]) {
			expect(catalogs.vi, key).toHaveProperty([key]);
			expect(catalogs.en, key).toHaveProperty([key]);
		}
		// the neutral words keep today's: the clock-in button and the third column
		expect(catalogs.vi["shift.clockInButton"]).toBe("Vào ca");
		expect(catalogs.vi["queue.lane.done"]).toBe("Xong");
	});
});

function Probe() {
	const { t } = useI18n();
	return <p data-testid="probe">{t("queue.lane.done")}</p>;
}

describe("resolution: the brand's words, then the counter's", () => {
	const pack = {
		vi: {
			"queue.lane.done": "Trao tay",
			"topbar.onShift": "Có mặt: {names}",
		},
		en: { "queue.lane.done": "Handed over" },
	};

	it("answers a key the brand words in its text, in each language, and every other key in the counter's", () => {
		for (const language of ["vi", "en"] as const) {
			const t = createTranslator(catalogs[language], undefined, pack[language]);
			expect(t("queue.lane.new")).toBe(catalogs[language]["queue.lane.new"]);
		}
		expect(
			createTranslator(catalogs.vi, undefined, pack.vi)("queue.lane.done"),
		).toBe("Trao tay");
		expect(
			createTranslator(catalogs.en, undefined, pack.en)("queue.lane.done"),
		).toBe("Handed over");
		// a language the brand has no words for answers in the counter's
		expect(
			createTranslator(
				catalogs.en,
				undefined,
				pack.en,
			)("topbar.onShift", { names: "A" }),
		).toBe("On shift: A");
	});

	it("fills the placeholders of the brand's text", () => {
		expect(
			createTranslator(
				catalogs.vi,
				undefined,
				pack.vi,
			)("topbar.onShift", {
				names: "Lan, Mai",
			}),
		).toBe("Có mặt: Lan, Mai");
	});

	it("never adds a key: one the catalogue lacks is reported and answered as its name", () => {
		const missing: string[] = [];
		const t = createTranslator(catalogs.vi, (key) => missing.push(key), {
			...pack.vi,
			"no.such": "Chữ lạ",
		});
		expect(t("no.such")).toBe("no.such");
		expect(missing).toEqual(["no.such"]);
	});

	it("is what the provider gives the screens, with or without a pack (a brand without one is unchanged)", () => {
		const render1 = (copy: typeof pack | null) =>
			render(
				<I18nProvider language="vi" catalogs={catalogs} copy={copy}>
					<Probe />
				</I18nProvider>,
			);
		render1(pack);
		expect(screen.getByTestId("probe").textContent).toBe("Trao tay");
		cleanup();
		render1(null);
		expect(screen.getByTestId("probe").textContent).toBe("Xong");
		cleanup();
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<Probe />
			</I18nProvider>,
		);
		expect(screen.getByTestId("probe").textContent).toBe("Xong");
	});

	afterEach(cleanup);
});

describe("the voice rule: the brand's sign-off word stays out of money, refunds, cancellations and errors", () => {
	const three = loadCounterConfig({ VITE_BRAND_KEY: "brand-3" }, appRoot);
	const copy = three.copy;
	if (copy === null) throw new Error("brand-3 has no counter pack");

	it("finds the plain messages by their names, and not the voice's", () => {
		for (const key of [
			"order.refusal.payment_required",
			"order.payment.paid",
			"order.refund",
			"order.total",
			"order.conflict",
			"shift.refusal.counter_qr_invalid",
			"pay.title",
			"cancel.title",
			"refund.title",
			"common.failed",
			"common.network",
			"einvoice.pill.failed",
			"paymentExceptions.title",
			"audit.action.payment_confirmed",
		]) {
			expect(isPlainKey(key), key).toBe(true);
			expect(catalogs.vi, key).toHaveProperty([key]);
		}
		for (const key of [
			"topbar.onShift",
			"status.accepting",
			"queue.lane.done",
			"queue.title",
			"notice.newOrder",
			"order.preview.answer",
			"order.say.line",
			"shift.clockInButton",
			"nav.orders",
		]) {
			expect(isPlainKey(key), key).toBe(false);
		}
		expect(plainKeys(catalogs.vi).length).toBeGreaterThan(200);
	});

	it("never carries the sign-off word in a plain message of the merged result of the synthetic brand that has a pack", () => {
		for (const language of ["vi", "en"] as Language[]) {
			expect(plainWordingProblems(catalogs[language], copy[language])).toEqual(
				[],
			);
			const t = createTranslator(catalogs[language], undefined, copy[language]);
			for (const key of plainKeys(catalogs[language])) {
				const text = t(key);
				if (SIGN_OFF_WORD.test(text)) {
					// only where the counter's own text uses the word in its ordinary sense
					expect(SIGN_OFF_WORD.test(catalogs[language][key] ?? ""), key).toBe(
						true,
					);
				}
			}
		}
	});

	it("does sign off voice messages in the pack (the check is not vacuous)", () => {
		const signed = Object.entries(copy.vi).filter(([, text]) =>
			SIGN_OFF_WORD.test(text),
		);
		expect(signed.length).toBeGreaterThan(3);
		for (const [key] of signed) expect(isPlainKey(key), key).toBe(false);
	});

	it("catches a pack that signs a plain message (negative control)", () => {
		const problems = plainWordingProblems(catalogs.vi, {
			"order.refund": "Trả lại {amount} đây!",
			"common.failed": "Lỗi rồi Đây",
			"queue.lane.done": "Của bạn đây",
		});
		expect([...problems].sort()).toEqual([
			"common.failed is a plain message: its text must not carry the sign-off word",
			"order.refund is a plain message: its text must not carry the sign-off word",
		]);
	});

	it("reads the word as a word: inside another word it is not the sign-off", () => {
		expect(SIGN_OFF_WORD.test("Của bạn đây!")).toBe(true);
		expect(SIGN_OFF_WORD.test("của bạn ĐÂY")).toBe(true);
		expect(SIGN_OFF_WORD.test("đây, mời bạn")).toBe(true);
		expect(SIGN_OFF_WORD.test("Hàng đầy")).toBe(false);
		expect(SIGN_OFF_WORD.test("cây đây")).toBe(true);
		expect(SIGN_OFF_WORD.test("đâyđó")).toBe(false);
		expect(SIGN_OFF_WORD.test("Ca gần đó")).toBe(false);
	});
});
