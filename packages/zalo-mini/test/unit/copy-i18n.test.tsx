import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrandCopy } from "../../src/app-config/index";
import {
	type Catalog,
	createTranslator,
	mergeCatalogs,
	placeholderNames,
} from "../../src/i18n/translate";
import { I18nProvider, useI18n } from "../../src/react/i18n";
import { sharedCatalogs, withSharedMessages } from "../../src/react/index";

// Test design (ISTQB) for how a text is resolved once a brand has a copy pack (ADR-077):
// - decision table of one key: in the pack or not x in the app's catalogue, the shared catalogue or neither; the order
//   is the brand's words, then the app's, then the shared ones, and a key no catalogue has stays missing;
// - equivalence partitions of the pack a provider gets: none, the app's, one language only, null on a nested provider,
//   left out on a nested provider (the one above applies);
// - state transition: the language changes and the other language's words apply;
// - security: a pack's text is drawn as text whatever it holds (the validator refuses markup; the screen never trusts it).

const APP: Readonly<Record<"vi" | "en", Catalog>> = {
	vi: { "home.hello": "Xin chào!", "home.helloName": "Xin chào, {name}!" },
	en: { "home.hello": "Hello!", "home.helloName": "Hello, {name}!" },
};
const CATALOGS = withSharedMessages(APP);
const PACK: BrandCopy = {
	vi: {
		"home.hello": "Quán thử chào bạn!",
		"home.helloName": "Quán thử chào {name}!",
		"popup.close": "Đóng lại",
	},
	en: { "home.hello": "The test shop says hi!" },
};

function Show({ keys }: { readonly keys: readonly string[] }) {
	const { t, language } = useI18n();
	return (
		<ul data-language={language}>
			{keys.map((key) => (
				<li key={key} data-testid={key}>
					{t(key, { name: "An" })}
				</li>
			))}
		</ul>
	);
}

afterEach(() => vi.restoreAllMocks());

describe("the translator with a brand's overrides", () => {
	it("answers the brand's words first, then the app's, then the shared ones (decision table)", () => {
		const missing: string[] = [];
		const t = createTranslator(
			CATALOGS.vi,
			(key) => missing.push(key),
			PACK.vi,
		);
		// in the pack and in the app's catalogue
		expect(t("home.hello")).toBe("Quán thử chào bạn!");
		// in the pack and in the shared catalogue
		expect(t("popup.close")).toBe("Đóng lại");
		// in the shared catalogue only
		expect(t("session.retry")).toBe(sharedCatalogs.vi["session.retry"]);
		// placeholders are filled in the brand's words as in the app's
		expect(t("home.helloName", { name: "An" })).toBe("Quán thử chào An!");
		expect(missing).toEqual([]);
	});

	it("never adds a key: one that only the pack has is still missing", () => {
		const missing: string[] = [];
		const t = createTranslator(CATALOGS.vi, (key) => missing.push(key), {
			"home.gone": "Chào",
		});
		expect(t("home.gone")).toBe("home.gone");
		expect(missing).toEqual(["home.gone"]);
	});

	it("is the catalogue alone without overrides, with null and with an empty pack (regression)", () => {
		for (const overrides of [undefined, null, {}]) {
			const t = createTranslator(CATALOGS.vi, undefined, overrides);
			expect(t("home.hello")).toBe("Xin chào!");
			expect(t("home.helloName", { name: "An" })).toBe("Xin chào, An!");
		}
	});

	it("does not read an override from a prototype", () => {
		const t = createTranslator(
			{ toString: "Chữ", constructor: "Dựng" },
			undefined,
			{},
		);
		expect(t("toString")).toBe("Chữ");
		expect(t("constructor")).toBe("Dựng");
	});

	it("keeps the app's catalogues free of the shared keys, so the order between them is never in doubt", () => {
		expect(() =>
			mergeCatalogs(sharedCatalogs.vi, { "popup.close": "Khép" }),
		).toThrow("message key popup.close is defined twice");
	});

	it("names the placeholders of a text once each, in order", () => {
		expect(placeholderNames("Còn {left} trên {total}, {left} nữa")).toEqual([
			"left",
			"total",
		]);
		expect(placeholderNames("Không có gì")).toEqual([]);
	});
});

describe("the provider with a brand's copy pack", () => {
	const KEYS = ["home.hello", "home.helloName", "popup.close", "session.retry"];

	it("shows the brand's words where it has some and the catalogues' elsewhere", () => {
		render(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={PACK}>
				<Show keys={KEYS} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent(
			"Quán thử chào bạn!",
		);
		expect(screen.getByTestId("home.helloName")).toHaveTextContent(
			"Quán thử chào An!",
		);
		expect(screen.getByTestId("popup.close")).toHaveTextContent("Đóng lại");
		expect(screen.getByTestId("session.retry")).toHaveTextContent("Thử lại");
	});

	it("uses each language's own words: an English text the pack lacks is the catalogue's", () => {
		const { rerender } = render(
			<I18nProvider language="en" catalogs={CATALOGS} copy={PACK}>
				<Show keys={KEYS} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent(
			"The test shop says hi!",
		);
		expect(screen.getByTestId("home.helloName")).toHaveTextContent(
			"Hello, An!",
		);
		expect(screen.getByTestId("popup.close")).toHaveTextContent("Close");
		rerender(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={PACK}>
				<Show keys={KEYS} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent(
			"Quán thử chào bạn!",
		);
	});

	it("is unchanged without a pack (regression)", () => {
		render(
			<I18nProvider language="vi" catalogs={CATALOGS}>
				<Show keys={KEYS} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent("Xin chào!");
		expect(screen.getByTestId("popup.close")).toHaveTextContent("Đóng");
	});

	it("reaches a provider nested for a feature's messages, which adds its own keys", () => {
		const feature = {
			vi: mergeCatalogs(CATALOGS.vi, { "bills.title": "Hóa đơn" }),
			en: mergeCatalogs(CATALOGS.en, { "bills.title": "Bills" }),
		};
		const pack: BrandCopy = {
			vi: { ...PACK.vi, "bills.title": "Hóa đơn của quán thử" },
			en: {},
		};
		render(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={pack}>
				<I18nProvider language="vi" catalogs={feature}>
					<Show keys={["home.hello", "bills.title"]} />
				</I18nProvider>
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent(
			"Quán thử chào bạn!",
		);
		expect(screen.getByTestId("bills.title")).toHaveTextContent(
			"Hóa đơn của quán thử",
		);
	});

	it("is turned off below a nested provider that is given null", () => {
		render(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={PACK}>
				<I18nProvider language="vi" catalogs={CATALOGS} copy={null}>
					<Show keys={["home.hello"]} />
				</I18nProvider>
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.hello")).toHaveTextContent("Xin chào!");
	});

	it("draws a pack's text as text, whatever it holds", () => {
		const hostile: BrandCopy = {
			vi: { "home.hello": '<img src=x onerror="window.__hit = 1"><b>Chào</b>' },
			en: {},
		};
		const { container } = render(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={hostile}>
				<Show keys={["home.hello"]} />
			</I18nProvider>,
		);
		expect(container.querySelector("img, b")).toBeNull();
		expect(screen.getByTestId("home.hello").textContent).toBe(
			'<img src=x onerror="window.__hit = 1"><b>Chào</b>',
		);
		expect((window as unknown as { __hit?: number }).__hit).toBeUndefined();
	});

	it("reports a key no catalogue has, with or without a pack", () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		render(
			<I18nProvider language="vi" catalogs={CATALOGS} copy={PACK}>
				<Show keys={["home.gone"]} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("home.gone")).toHaveTextContent("home.gone");
		expect(error).toHaveBeenCalledWith("missing message: home.gone");
	});
});
