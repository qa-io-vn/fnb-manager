import type { Language } from "@fnb/zalo-mini";
import type { CustomerLanguage } from "@fnb/zalo-mini/loyalty";
import { LANGUAGE_STORAGE_KEY, zaloLanguageOf } from "@fnb/zalo-mini/react";
import {
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { nativeStorage } from "zmp-sdk";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import type { DemoSettings } from "../demo/world";
import { renderCustomerApp } from "../test/render-app";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of screen 28 (ADR-080): Tôi → Cài đặt → "Ngôn ngữ · Language" on the demo world.
// - decision table of the language the app opens in: Zalo's language (vi, en, another one), what the phone kept (none,
//   follow_zalo, vi, en, a value it does not know), the language on the login's profile and whether the customer is a
//   member (a visitor's profile is never read);
// - state transitions of the choice: follow → English → English again (no second save) → Theo Zalo; the whole app
//   switches at once (the tabs, the screen's title, <html lang>) without losing the basket or leaving the screen;
// - a member's choice goes to the profile (customer_set_language), a visitor's stays on the phone; a save that fails
//   leaves the phone's choice, says so, and is made the next time the app opens (LanguageSync), and a phone that chose
//   differently from the profile saves its own;
// - security / error guessing: a value on the phone that is not one of the three codes (markup) is ignored; the
//   choice never changes what the server prices.

const TABLE = "?store=mau-1&src=table&t=demo-table-12";

function nav(): HTMLElement {
	return screen.getByRole("navigation");
}

function tabLabels(): string[] {
	return within(nav())
		.getAllByRole("button")
		.map((button) => button.textContent?.trim() ?? "");
}

async function openSettings(me = "Tôi"): Promise<void> {
	fireEvent.click(
		within(await screen.findByRole("navigation")).getByText(me, {
			exact: true,
		}),
	);
	await screen.findByTestId("account");
	const row = screen
		.getAllByTestId("account-row")
		.find((entry) => entry.getAttribute("data-row") === "settings");
	if (row === undefined) throw new Error("no settings row");
	fireEvent.click(row);
	await screen.findByTestId("settings-language");
}

function radio(option: CustomerLanguage): HTMLInputElement {
	return screen.getByTestId(`language-${option}`) as HTMLInputElement;
}

function checked(): string | null {
	return screen.getByTestId("language-options").getAttribute("data-choice");
}

async function openApp(
	options: {
		readonly zalo?: Language;
		readonly kept?: string;
		readonly settings?: Partial<DemoSettings>;
	} = {},
) {
	const rendered = renderOrderingApp({
		search: TABLE,
		language: options.zalo ?? "vi",
		...(options.kept === undefined
			? {}
			: { storage: { [LANGUAGE_STORAGE_KEY]: options.kept } }),
		...(options.settings === undefined ? {} : { settings: options.settings }),
	});
	await screen.findByTestId("ordering-menu");
	return rendered;
}

describe("the language the app opens in (decision table)", () => {
	it.each<
		[
			string,
			{
				readonly zalo: Language;
				readonly kept?: string;
				readonly settings?: Partial<DemoSettings>;
			},
			Language,
			CustomerLanguage,
		]
	>([
		["Zalo in Vietnamese, nothing chosen", { zalo: "vi" }, "vi", "follow_zalo"],
		["Zalo in English, nothing chosen", { zalo: "en" }, "en", "follow_zalo"],
		[
			"Zalo in another language (French), nothing chosen",
			{ zalo: zaloLanguageOf(() => ({ zaloLanguage: "fr" })) },
			"vi",
			"follow_zalo",
		],
		[
			"Zalo in English, Tiếng Việt kept",
			{ zalo: "en", kept: "vi" },
			"vi",
			"vi",
		],
		[
			"Zalo in Vietnamese, English kept",
			{ zalo: "vi", kept: "en" },
			"en",
			"en",
		],
		[
			"Zalo in English, Theo Zalo kept",
			{ zalo: "en", kept: "follow_zalo" },
			"en",
			"follow_zalo",
		],
		[
			"a value the phone does not know (markup)",
			{ zalo: "vi", kept: '"><img src=x onerror=alert(1)>' },
			"vi",
			"follow_zalo",
		],
		["an upper-case code", { zalo: "vi", kept: "EN" }, "vi", "follow_zalo"],
		[
			"a member whose profile holds English, nothing chosen on this phone",
			{ zalo: "vi", settings: { member: true, profileLanguage: "en" } },
			"en",
			"en",
		],
		[
			"a visitor whose login holds English (never read for a visitor)",
			{ zalo: "vi", settings: { member: false, profileLanguage: "en" } },
			"vi",
			"follow_zalo",
		],
		[
			"a member whose phone chose Tiếng Việt and whose profile holds English",
			{
				zalo: "en",
				kept: "vi",
				settings: { member: true, profileLanguage: "en" },
			},
			"vi",
			"vi",
		],
	])("%s", async (_case, start, shown, choice) => {
		await openApp(start);
		await waitFor(() => expect(document.documentElement.lang).toBe(shown));
		expect(
			within(nav()).getByText(shown === "en" ? "Menu" : "Thực đơn", {
				exact: true,
			}),
		).toBeInTheDocument();
		await openSettings(shown === "en" ? "Me" : "Tôi");
		expect(checked()).toBe(choice);
		expect(radio(choice).checked).toBe(true);
	});

	it("names Zalo's own language under Theo Zalo, in the app's language", async () => {
		await openApp({ zalo: "en" });
		await openSettings("Me");
		const follow = screen
			.getAllByTestId("language-option")
			.find((option) => option.getAttribute("data-language") === "follow_zalo");
		expect(follow).toHaveTextContent(/^Follow Zalo\s*Now English$/);
		cleanup();
		await openApp({ zalo: "vi" });
		await openSettings();
		expect(screen.getByTestId("settings-language")).toHaveTextContent(
			/Theo Zalo\s*Đang là Tiếng Việt/,
		);
		// each language is named in its own words, and the heading carries both: a screen reader reads two words, not
		// "Ngôn ngữLanguage" (the dot between them is hidden from it)
		const heading = screen.getByRole("heading", { name: "Ngôn ngữ Language" });
		expect(heading).toHaveTextContent("Ngôn ngữ · Language");
		expect(within(heading).getByText("Language")).toHaveAttribute("lang", "en");
		const english = screen
			.getAllByTestId("language-option")
			.find((option) => option.getAttribute("data-language") === "en");
		expect(english).toHaveAttribute("lang", "en");
	});
});

describe("choosing a language (state transitions)", () => {
	it("switches a visitor's whole app at once, keeps it on the phone only, and keeps the basket and the screen", async () => {
		const { world } = await openApp();
		const row = (await screen.findAllByTestId("menu-item")).find(
			(element) =>
				element.getAttribute("data-item-id") === DEMO_ITEMS.blackCoffee,
		);
		if (row === undefined) throw new Error("no black coffee");
		fireEvent.click(
			within(row).getByRole("button", { name: "Thêm Cà phê đen vào giỏ" }),
		);
		await screen.findByTestId("cart-bar");
		await openSettings();
		expect(tabLabels()).toEqual(["Trang chủ", "Thực đơn", "Tích điểm", "Tôi"]);

		fireEvent.click(radio("en"));
		expect(radio("en").checked).toBe(true);
		// the whole app at once, the same screen still open
		expect(screen.getByTestId("settings-language")).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { level: 1, name: "Settings" }),
		).toBeInTheDocument();
		expect(tabLabels()).toEqual(["Home", "Menu", "Stamps", "Me"]);
		await waitFor(() => expect(document.documentElement.lang).toBe("en"));
		expect(screen.getByTestId("language-announce")).toHaveTextContent(
			"Switched to English.",
		);
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
		// a visitor's choice stays on the phone
		expect(world.language()).toBe("follow_zalo");
		expect(world.languageSaves()).toBe(0);

		// the basket survived, and reads in English now
		fireEvent.click(within(nav()).getByText("Menu", { exact: true }));
		fireEvent.click(
			within(await screen.findByTestId("cart-bar")).getByRole("button"),
		);
		expect(await screen.findByTestId("cart-line-name")).toHaveTextContent(
			"Black coffee",
		);
		expect(screen.getByTestId("cart-line-name")).not.toHaveAttribute("lang");
	});

	it("saves a member's choice on the profile once, not again for the same choice, and follows Zalo again", async () => {
		const { world } = await openApp({ zalo: "vi", settings: { member: true } });
		await openSettings();
		fireEvent.click(radio("en"));
		await waitFor(() => expect(world.language()).toBe("en"));
		expect(world.languageSaves()).toBe(1);
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");

		// a second tap on the chosen language sends nothing
		fireEvent.click(radio("en"));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(world.languageSaves()).toBe(1);

		fireEvent.click(radio("follow_zalo"));
		await waitFor(() => expect(world.language()).toBe("follow_zalo"));
		expect(world.languageSaves()).toBe(2);
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("follow_zalo");
		// Theo Zalo shows Zalo's own language: Vietnamese here
		await waitFor(() => expect(document.documentElement.lang).toBe("vi"));
		expect(
			screen.getByRole("heading", { level: 1, name: "Cài đặt" }),
		).toBeInTheDocument();
		expect(screen.queryByTestId("language-not-saved")).not.toBeInTheDocument();
	});

	it("keeps the phone's choice when the profile save fails, says so, and saves it the next time the app opens", async () => {
		const first = await openApp({
			zalo: "vi",
			settings: { member: true, network: "error-once" },
		});
		await openSettings();
		fireEvent.click(radio("en"));
		expect(await screen.findByTestId("language-not-saved")).toHaveTextContent(
			"Changed on this phone. It could not be saved to your account yet",
		);
		expect(screen.getByTestId("language-not-saved")).toHaveAttribute(
			"role",
			"status",
		);
		expect(tabLabels()).toEqual(["Home", "Menu", "Stamps", "Me"]);
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
		expect(first.world.language()).toBe("follow_zalo");
		expect(first.world.languageSaves()).toBe(0);
		// the next choice clears the notice
		fireEvent.click(radio("vi"));
		await waitFor(() => expect(first.world.language()).toBe("vi"));
		expect(screen.queryByTestId("language-not-saved")).not.toBeInTheDocument();

		// the next time the app opens with English kept and a profile that differs, the phone's choice is saved
		cleanup();
		const next = await openApp({
			zalo: "vi",
			kept: "en",
			settings: { member: true, profileLanguage: "vi" },
		});
		await waitFor(() => expect(next.world.language()).toBe("en"));
		expect(next.world.languageSaves()).toBe(1);
		expect(document.documentElement.lang).toBe("en");
	});

	it("adopts the profile's language on a phone that never chose, without saving it back", async () => {
		const { world } = await openApp({
			zalo: "vi",
			settings: { member: true, profileLanguage: "en" },
		});
		await waitFor(() => expect(document.documentElement.lang).toBe("en"));
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(world.languageSaves()).toBe(0);
	});

	it("leaves a member's profile alone when the phone kept the same language, and saves the next change", async () => {
		const { world } = await openApp({
			zalo: "vi",
			kept: "en",
			settings: { member: true, profileLanguage: "en" },
		});
		await waitFor(() => expect(document.documentElement.lang).toBe("en"));
		await openSettings("Me");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(world.languageSaves()).toBe(0);
		fireEvent.click(radio("vi"));
		await waitFor(() => expect(world.language()).toBe("vi"));
		expect(world.languageSaves()).toBe(1);
	});
});

describe("the language card in the loyalty build", () => {
	it("switches the build without ordering as well: a visitor's tabs and screen in English, kept on the phone", async () => {
		const { world } = renderCustomerApp();
		fireEvent.click(
			within(await screen.findByRole("navigation")).getByText("Tài khoản", {
				exact: true,
			}),
		);
		await screen.findByTestId("settings-language");
		expect(
			screen.getByRole("heading", { level: 1, name: "Tài khoản" }),
		).toBeInTheDocument();
		fireEvent.click(radio("en"));
		expect(
			screen.getByRole("heading", { level: 1, name: "Account" }),
		).toBeInTheDocument();
		expect(
			within(nav()).getByText("Home", { exact: true }),
		).toBeInTheDocument();
		expect(nativeStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
		expect(world.languageSaves()).toBe(0);
	});
});
