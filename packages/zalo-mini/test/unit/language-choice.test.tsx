import {
	act,
	fireEvent,
	render,
	renderHook,
	screen,
} from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { RestClient } from "../../src/data/rest-client";
import type { Language } from "../../src/i18n/translate";
import { createRestLoyaltyClient } from "../../src/loyalty/rest-loyalty-client";
import type { CustomerLanguage } from "../../src/ordering/language-contract";
import { useI18n } from "../../src/react/i18n";
import { MiniApp, sharedCatalogs } from "../../src/react/index";
import {
	LANGUAGE_STORAGE_KEY,
	readStoredLanguage,
	storeLanguage,
	useLanguageChoice,
	useLanguageChoiceState,
} from "../../src/react/language-choice";
import { OptionPills } from "../../src/react/ui-kit/option-pills";
import type { SessionClient } from "../../src/session/types";
import {
	createMemoryStorage,
	type NativeStorage,
} from "../../src/storage/native-storage";

// Test design (ISTQB) for the customer's language held by the shell (ADR-080, screen 28):
// - equivalence partitions of what the phone keeps: each of the three codes; nothing; a code in another case, another
//   language, markup, an empty value; a storage that throws on reading or writing;
// - state transitions of the choice: never chosen (follows Zalo) → English → English again → Tiếng Việt → Theo Zalo;
//   Zalo's own language changing while the choice follows Zalo and while it does not; a code outside the three refused
//   without a write;
// - the shell: the whole app follows the choice at once, nothing below the catalogues remounts (a screen's own state
//   and so the basket survive), <html lang> follows; an app without a storage (the staff app) keeps no choice and
//   shows Zalo's language as before;
// - the loyalty client sends customer_set_language with the one argument the SQL declares, and refuses another code
//   before any call (security: input validation before the network).

function storageWith(value: string | null): NativeStorage {
	const storage = createMemoryStorage();
	if (value !== null) storage.setItem(LANGUAGE_STORAGE_KEY, value);
	return storage;
}

const throwing: NativeStorage = {
	getItem: () => {
		throw new Error("storage refused");
	},
	setItem: () => {
		throw new Error("storage refused");
	},
	removeItem: () => undefined,
};

describe("the choice kept on the phone (equivalence partitions)", () => {
	it.each(["follow_zalo", "vi", "en"] as const)("reads %s", (code) => {
		expect(readStoredLanguage(storageWith(code))).toBe(code);
	});

	it.each([
		["nothing", null],
		["an empty value", ""],
		["another case", "EN"],
		["a space around it", " en"],
		["another language", "fr"],
		["the old word", "theo_zalo"],
		["markup", '"><img src=x onerror=alert(1)>'],
		["JSON", '{"language":"en"}'],
	])("reads %s as never chosen", (_case, value) => {
		expect(readStoredLanguage(storageWith(value))).toBeNull();
	});

	it("reads a storage that throws as never chosen, and writes to it without throwing", () => {
		expect(readStoredLanguage(throwing)).toBeNull();
		expect(() => storeLanguage(throwing, "en")).not.toThrow();
	});

	it("keeps the code under its one key", () => {
		const storage = createMemoryStorage();
		storeLanguage(storage, "vi");
		expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("vi");
		expect(LANGUAGE_STORAGE_KEY).toBe("fnb.language");
	});
});

describe("the choice's state (state transitions)", () => {
	it("keeps no choice without a storage: the staff app shows Zalo's language", () => {
		const { result } = renderHook(() =>
			useLanguageChoiceState("en", undefined),
		);
		expect(result.current).toBeNull();
	});

	it("follows Zalo until chosen, then holds the choice, writes it, and follows Zalo again on Theo Zalo", () => {
		const storage = createMemoryStorage();
		const { result, rerender } = renderHook(
			({ zalo }: { zalo: Language }) => useLanguageChoiceState(zalo, storage),
			{ initialProps: { zalo: "vi" as Language } },
		);
		expect(result.current).toMatchObject({
			choice: "follow_zalo",
			chosen: false,
			zaloLanguage: "vi",
			language: "vi",
		});
		// Zalo's language changes while the choice follows it
		rerender({ zalo: "en" });
		expect(result.current?.language).toBe("en");
		act(() => result.current?.choose("vi"));
		expect(result.current).toMatchObject({
			choice: "vi",
			chosen: true,
			language: "vi",
		});
		expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("vi");
		// an explicit choice does not move with Zalo
		rerender({ zalo: "vi" });
		act(() => result.current?.choose("en"));
		rerender({ zalo: "vi" });
		expect(result.current?.language).toBe("en");
		act(() => result.current?.choose("follow_zalo"));
		expect(result.current).toMatchObject({
			choice: "follow_zalo",
			chosen: true,
			language: "vi",
		});
		expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("follow_zalo");
	});

	it("starts from what the phone kept", () => {
		const { result } = renderHook(() =>
			useLanguageChoiceState("vi", storageWith("en")),
		);
		expect(result.current).toMatchObject({
			choice: "en",
			chosen: true,
			language: "en",
		});
	});

	it("refuses a code outside the three without writing or switching", () => {
		const storage = storageWith("vi");
		const { result } = renderHook(() => useLanguageChoiceState("en", storage));
		for (const bad of ["fr", "EN", "", "<b>en</b>"])
			act(() => result.current?.choose(bad as CustomerLanguage));
		expect(result.current).toMatchObject({ choice: "vi", language: "vi" });
		expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("vi");
	});

	it("still switches for this run when the phone cannot keep the choice", () => {
		const { result } = renderHook(() => useLanguageChoiceState("vi", throwing));
		act(() => result.current?.choose("en"));
		expect(result.current).toMatchObject({ choice: "en", language: "en" });
	});
});

const pendingClient: SessionClient = {
	connect: () => new Promise(() => undefined),
	start: () => new Promise(() => undefined),
	bind: () => new Promise(() => undefined),
	pair: () => new Promise(() => undefined),
	acceptNotice: () => new Promise(() => undefined),
	texts: () => new Promise(() => undefined),
	forget: () => undefined,
};

/** A screen with its own state (as the basket is state above the screens) and the choice's buttons. */
function Probe() {
	const { t, language } = useI18n();
	const choice = useLanguageChoice();
	const [taps, setTaps] = useState(0);
	return (
		<section>
			<p data-testid="probe-text">{t("shell.plainState")}</p>
			<p data-testid="probe-language">{language}</p>
			<p data-testid="probe-choice">
				{choice === null ? "none" : choice.choice}
			</p>
			<button type="button" onClick={() => setTaps((count) => count + 1)}>
				tap {taps}
			</button>
			{choice === null
				? null
				: (["follow_zalo", "vi", "en"] as const).map((code) => (
						<button
							key={code}
							type="button"
							onClick={() => choice.choose(code)}
						>
							{`choose ${code}`}
						</button>
					))}
		</section>
	);
}

function renderShell(zalo: Language, storage?: NativeStorage) {
	return render(
		<MiniApp
			language={zalo}
			{...(storage === undefined ? {} : { languageStorage: storage })}
			catalogs={sharedCatalogs}
			sessionClient={pendingClient}
			routes={[{ path: "/", element: <Probe /> }]}
			tabs={[]}
			standInHeader={null}
		/>,
	);
}

describe("the shell and the choice", () => {
	it("switches the whole app at once without remounting the screen", () => {
		const storage = createMemoryStorage();
		renderShell("vi", storage);
		expect(screen.getByTestId("probe-text")).toHaveTextContent(
			"Chưa có nội dung ở mục này.",
		);
		expect(document.documentElement.lang).toBe("vi");
		fireEvent.click(screen.getByRole("button", { name: "tap 0" }));
		fireEvent.click(screen.getByRole("button", { name: "tap 1" }));
		fireEvent.click(screen.getByRole("button", { name: "choose en" }));
		expect(screen.getByTestId("probe-text")).toHaveTextContent(
			"Nothing here yet.",
		);
		expect(screen.getByTestId("probe-language")).toHaveTextContent("en");
		expect(document.documentElement.lang).toBe("en");
		// the screen's own state survived the switch: nothing below the catalogues remounted
		expect(screen.getByRole("button", { name: "tap 2" })).toBeInTheDocument();
		expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
		fireEvent.click(screen.getByRole("button", { name: "choose follow_zalo" }));
		expect(screen.getByTestId("probe-language")).toHaveTextContent("vi");
		expect(screen.getByRole("button", { name: "tap 2" })).toBeInTheDocument();
	});

	it("opens in the language the phone kept, whatever Zalo's", () => {
		renderShell("vi", storageWith("en"));
		expect(screen.getByTestId("probe-text")).toHaveTextContent(
			"Nothing here yet.",
		);
		expect(screen.getByTestId("probe-choice")).toHaveTextContent("en");
	});

	it("keeps no choice in an app without a storage (the staff app) and shows Zalo's language", () => {
		renderShell("en");
		expect(screen.getByTestId("probe-choice")).toHaveTextContent("none");
		expect(screen.getByTestId("probe-text")).toHaveTextContent(
			"Nothing here yet.",
		);
		expect(screen.queryByRole("button", { name: "choose vi" })).toBeNull();
	});
});

describe("an option pill's language", () => {
	it("marks a label in another language than the screen's, and only that one", () => {
		render(
			<OptionPills
				legend="Add-ons"
				name="extra"
				value={null}
				onChange={() => undefined}
				options={[
					{ value: "a", label: "Extra shot" },
					{ value: "b", label: "Kem muối", lang: "vi" },
					{ value: "c", label: "<b>Pearls</b>", lang: undefined },
				]}
			/>,
		);
		expect(screen.getByText("Kem muối")).toHaveAttribute("lang", "vi");
		expect(screen.getByText("Extra shot")).not.toHaveAttribute("lang");
		// markup in a label is text
		expect(screen.getByText("<b>Pearls</b>")).toBeInTheDocument();
	});
});

describe("the loyalty client's language", () => {
	function rest(answer: unknown) {
		const calls: { fn: string; args: unknown }[] = [];
		const client: RestClient = {
			select: async () => [],
			rpc: async (fn, args) => {
				calls.push({ fn, args });
				return answer;
			},
		};
		return { client, calls };
	}

	it("sends customer_set_language with its one argument and reads the answer", async () => {
		const { client, calls } = rest({ language: "vi", changed: false });
		await expect(
			createRestLoyaltyClient(client).setLanguage("vi"),
		).resolves.toEqual({
			language: "vi",
			changed: false,
		});
		expect(calls).toEqual([
			{ fn: "customer_set_language", args: { p_language: "vi" } },
		]);
	});

	it("refuses another code before any call, and an answer of another shape", async () => {
		const { client, calls } = rest({ language: "en", changed: true });
		await expect(
			createRestLoyaltyClient(client).setLanguage("de" as CustomerLanguage),
		).rejects.toThrow();
		expect(calls).toEqual([]);
		const bad = rest({ language: "en" });
		await expect(
			createRestLoyaltyClient(bad.client).setLanguage("en"),
		).rejects.toThrow(/changed/);
	});
});
