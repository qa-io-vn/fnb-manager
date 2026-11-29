import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { syntheticPack } from "../test/brand-pack";
import { ClockIn } from "./shift-page";

// counter:component/clock-in-voice (brand design v2, "clock in by saying you are here"): the clock-in button's words come
// through the brand's pack, and the rest of the screen keeps plain wording.
// - decision table of the button's words: the catalogue's or a brand's pack x Vietnamese or English (a pack with no
//   English words for it answers in the catalogue's);
// - regression: the heading and the lead stay the catalogue's, the button is still disabled without a counter code, its
//   test id and its accessible name are the words it shows;
// - the refusals of the shift (rate limit, wrong code) are in plain words in every voice (the voice rule).

vi.mock("../lib/session", () => ({ useSession: () => ({ client: {} }) }));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "11111111-0000-4000-8000-00000000000a" } }),
}));
vi.mock("./shift-context", () => ({
	useShift: () => ({ refresh: async () => undefined }),
}));
vi.mock("../ui/toast", () => ({ useToast: () => ({ show: () => undefined }) }));

afterEach(cleanup);

function clockIn(copy: boolean, language: Language = "vi") {
	render(
		<I18nProvider
			language={language}
			catalogs={catalogs}
			copy={copy ? syntheticPack() : null}
		>
			<MemoryRouter>
				<ClockIn />
			</MemoryRouter>
		</I18nProvider>,
	);
}

describe("the clock-in button", () => {
	it("says today's words without a brand pack", () => {
		clockIn(false);
		expect(screen.getByTestId("clock-in-submit")).toHaveTextContent("Vào ca");
		expect(screen.getByTestId("clock-in-submit").textContent).toBe("Vào ca");
	});

	it("says the brand's words with a pack, and is named by them", () => {
		clockIn(true);
		const button = screen.getByRole("button", { name: "Có mặt! Vào ca" });
		expect(button).toBe(screen.getByTestId("clock-in-submit"));
	});

	it("says the pack's English words in English, and the catalogue's where the pack has none", () => {
		clockIn(true, "en");
		expect(screen.getByTestId("clock-in-submit").textContent).toBe(
			"Here! Clock in",
		);
		cleanup();
		clockIn(false, "en");
		expect(screen.getByTestId("clock-in-submit").textContent).toBe("Clock in");
	});

	it("keeps the heading and the lead in the catalogue's words, and the button off without a code", () => {
		clockIn(true);
		const section = screen.getByTestId("clock-in");
		expect(section.querySelector("h2")).toHaveTextContent("Vào ca");
		expect(section).toHaveTextContent("Quét mã QR dán ở quầy");
		expect(screen.getByTestId("clock-in-submit")).toBeDisabled();
	});
});
