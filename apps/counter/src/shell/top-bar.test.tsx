import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { Member } from "../lib/zalo-login";
import { syntheticPack } from "../test/brand-pack";
import { StatusChip, TopBar } from "./top-bar";

// counter:component/top-bar (brand design v2): the brand with "Quầy" and who is on shift, the pills, the person.
// - equivalence partitions of who is on shift: nobody (no line), one person (today: only the signed-in person can be
//   read), several (when the server allows it); of the words: the catalogue's, a brand's pack, the English catalogue;
// - decision table of the line: names given or not x the words with or without a brand pack;
// - error guessing: a name that looks like markup is text; a pack that puts the names first or last still reads;
// - regression: the pills, the account, the sign-out and the clock are where they were;
// - accessibility (axe in the design review: the phone's account button had no name below the sm breakpoint, where only
//   its hidden initial shows): the button is named by the person and their role at every width, for each role, in
//   both languages, with the visible words inside the name; a name that looks like markup stays text.

const MEMBER: Member = {
	display_name: "Lan Mẫu",
	role: "staff",
	stores: [],
	store_ids: null,
	tenant_id: "00000000-0000-4000-8000-000000000001",
};

afterEach(cleanup);

function bar(
	options: {
		readonly names?: readonly string[];
		readonly copy?: ReturnType<typeof syntheticPack> | null;
		readonly language?: Language;
	} = {},
) {
	const onSignOut = vi.fn();
	render(
		<I18nProvider
			language={options.language ?? "vi"}
			catalogs={catalogs}
			copy={options.copy ?? null}
		>
			<TopBar
				member={MEMBER}
				pills={
					<StatusChip tone="positive" testId="a-pill">
						Đã kết nối
					</StatusChip>
				}
				{...(options.names === undefined ? {} : { onShift: options.names })}
				onSignOut={onSignOut}
			/>
		</I18nProvider>,
	);
	return onSignOut;
}

describe("the brand and who is on shift", () => {
	it("names the shop and the counter, and says nobody is on shift when nobody is given", () => {
		bar();
		const header = screen.getByRole("banner");
		expect(within(header).getByText("Quán Mẫu Một")).toBeInTheDocument();
		expect(header).toHaveTextContent("Quầy");
		expect(screen.queryByTestId("on-shift")).not.toBeInTheDocument();
	});

	it("says the neutral words with the person's name on a tag", () => {
		bar({ names: ["Minh"] });
		const line = screen.getByTestId("on-shift");
		expect(line).toHaveTextContent("Đang trong ca:");
		expect(line).toHaveTextContent("Minh");
		const tag = within(line).getByText("Minh");
		expect(tag.getAttribute("data-art")).toBe("tag");
	});

	it("shows every name given, each on its own tag, in the order given", () => {
		bar({ names: ["Minh", "Linh"] });
		const tags = [...document.querySelectorAll('[data-art="tag"]')].map(
			(node) => node.textContent,
		);
		expect(tags).toEqual(["Minh", "Linh"]);
	});

	it("says it in the brand's words when the brand has a pack, in each language it has", () => {
		bar({ names: ["Minh"], copy: syntheticPack() });
		expect(screen.getByTestId("on-shift")).toHaveTextContent("Mẫu ba đây:");
		expect(screen.getByTestId("on-shift")).not.toHaveTextContent(
			"Đang trong ca",
		);
		cleanup();
		// the pack has no English words for this line: the English catalogue answers
		bar({ names: ["Minh"], copy: syntheticPack(), language: "en" });
		expect(screen.getByTestId("on-shift")).toHaveTextContent("On shift:");
	});

	it("draws a name as text, never as markup", () => {
		bar({ names: ["<b>Minh</b>"] });
		const line = screen.getByTestId("on-shift");
		expect(line.querySelector("b")).toBeNull();
		expect(line).toHaveTextContent("<b>Minh</b>");
	});

	it("reads a sentence that ends with the names as well as one that begins with them", () => {
		bar({
			names: ["Minh"],
			copy: {
				vi: { "topbar.onShift": "{names} có mặt" },
				en: {},
			},
		});
		const line = screen.getByTestId("on-shift");
		expect(line.textContent).toBe("Minhcó mặt");
		expect(line).toHaveTextContent("có mặt");
	});
});

describe("the account button's name", () => {
	it.each([
		["staff", "Nhân viên"],
		["manager", "Quản lý"],
		["owner", "Chủ quán"],
	] as const)(
		"names the person and the role (%s), not only the initial",
		(role, word) => {
			render(
				<I18nProvider language="vi" catalogs={catalogs} copy={null}>
					<TopBar
						member={{ ...MEMBER, role }}
						pills={null}
						onSignOut={() => undefined}
					/>
				</I18nProvider>,
			);
			const button = screen.getByRole("button", {
				name: `Tài khoản: Lan Mẫu, ${word}`,
			});
			expect(button).toBe(screen.getByTestId("account"));
			// the initial is all a phone shows, and it is hidden from assistive technology
			const initial = button.querySelector('[aria-hidden="true"]');
			expect(initial?.textContent).toBe("L");
			// the words the wider screens show are inside the name (label in name)
			expect(button).toHaveAccessibleName(
				expect.stringContaining(`Lan Mẫu, ${word}`),
			);
		},
	);

	it("is named by text inside it, not an aria-label that would leave out the initial the eye sees (axe label-content-name-mismatch on a tablet)", () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs} copy={null}>
				<TopBar
					member={{ ...MEMBER, role: "owner" }}
					pills={null}
					onSignOut={() => undefined}
				/>
			</I18nProvider>,
		);
		const button = screen.getByTestId("account");
		expect(button).not.toHaveAttribute("aria-label");
		expect(button).not.toHaveAttribute("aria-labelledby");
		expect(button).toHaveAccessibleName("Tài khoản: Lan Mẫu, Chủ quán");
		// the wider screens' words read as separate words (name, then role), and are not read twice
		const [initial, shown] = button.querySelectorAll('[aria-hidden="true"]');
		expect(initial?.textContent).toBe("L");
		expect(shown?.textContent).toBe("Lan Mẫu Chủ quán");
	});

	it("says it in English", () => {
		bar({ language: "en" });
		expect(
			screen.getByRole("button", { name: "Account: Lan Mẫu, Staff" }),
		).toBeInTheDocument();
	});

	it("keeps a name that looks like markup as text", () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs} copy={null}>
				<TopBar
					member={{ ...MEMBER, display_name: "<i>Lan</i>" }}
					pills={null}
					onSignOut={() => undefined}
				/>
			</I18nProvider>,
		);
		const button = screen.getByTestId("account");
		expect(button).toHaveAccessibleName("Tài khoản: <i>Lan</i>, Nhân viên");
		expect(button.querySelector("i")).toBeNull();
	});
});

describe("the rest of the bar (regression)", () => {
	it("keeps the pills, the account with its role and the sign-out", () => {
		const onSignOut = bar({ names: ["Lan Mẫu"] });
		expect(screen.getByTestId("a-pill")).toHaveTextContent("Đã kết nối");
		const account = screen.getByTestId("account");
		expect(account).toHaveTextContent("Lan Mẫu");
		expect(account).toHaveTextContent("Nhân viên");
		expect(onSignOut).not.toHaveBeenCalled();
		fireEvent.click(account);
		fireEvent.click(screen.getByTestId("sign-out"));
		expect(onSignOut).toHaveBeenCalledTimes(1);
	});

	it("shows the time", () => {
		bar();
		expect(screen.getByTestId("clock").textContent).toMatch(/^\d{2}:\d{2}$/);
	});
});

// the pills on a phone (regression: on a 390 px phone five pills of an icon each lay over the brand's mark, and a dot
// or a globe alone said nothing). jsdom draws no layout, so these read the classes that carry the rule; the phone
// pictures of the journey run show the result.
// - decision table of a pill: quiet or not x its tone (neutral, positive, warning, negative) x a button or not;
// - equivalence partitions of the words: shown on a phone and on a wide screen, read aloud on the tablet in between,
//   for both widths the words can start at (lg, xl);
// - regression: the pills keep their place on a tablet and wider (pushed to the right, never shrunk).
describe("the pills on a phone", () => {
	const chip = (props: Partial<Parameters<typeof StatusChip>[0]> = {}) => {
		render(
			<StatusChip testId="chip" {...props}>
				Lời
			</StatusChip>,
		);
		return screen.getByTestId("chip");
	};

	it("gives the pills a line of their own under the brand and the person, scrolling sideways", () => {
		bar();
		const header = screen.getByRole("banner");
		expect(header.className).toContain("max-sm:flex-wrap");
		const pills = screen.getByTestId("status-pills");
		expect(pills).toContainElement(screen.getByTestId("a-pill"));
		for (const rule of [
			"max-sm:order-last",
			"max-sm:basis-full",
			"max-sm:overflow-x-auto",
			"sm:ml-auto",
			"sm:shrink-0",
		])
			expect(pills.className.split(" ")).toContain(rule);
		// the person stands at the right of the first line
		expect(screen.getByTestId("account").parentElement?.className).toContain(
			"max-sm:ml-auto",
		);
	});

	it("keeps the mark its size beside whatever stands next to it", () => {
		bar();
		// this build has a title, so its initials are the phone's mark
		const mark = screen.getByTestId("brand-mark");
		expect(mark.className).toContain("shrink-0");
		expect(mark.parentElement?.className).toContain("max-sm:shrink-0");
	});

	it.each(["lg", "xl"] as const)(
		"shows a pill's words on a phone and from %s up, and reads them aloud in between",
		(wordsFrom) => {
			const element = chip({ wordsFrom });
			const words = within(element).getByTestId("chip-words");
			expect(words).toHaveTextContent("Lời");
			expect(words.className.split(" ")).toEqual(
				expect.arrayContaining([
					"hidden",
					"max-sm:inline",
					`${wordsFrom}:inline`,
				]),
			);
			const aloud = element.querySelector(".sr-only");
			expect(aloud?.textContent).toBe("Lời");
			expect(aloud?.className.split(" ")).toEqual(
				expect.arrayContaining(["max-sm:hidden", `${wordsFrom}:hidden`]),
			);
		},
	);

	it.each([
		["neutral", false, false, false],
		["positive", false, false, false],
		["warning", false, false, true],
		["negative", false, false, true],
		["positive", true, true, false],
		["neutral", true, true, false],
		// a quiet pill is left out whatever its tone: it never stands first
		["warning", true, true, false],
	] as const)(
		"a %s pill, quiet %s: left out on a phone %s, first on its line %s",
		(tone, quiet, leftOut, first) => {
			const classes = chip({ tone, quiet }).className.split(" ");
			expect(classes.includes("max-sm:hidden")).toBe(leftOut);
			expect(classes.includes("max-sm:order-first")).toBe(first);
			// never squeezed on the scrolling line
			expect(classes).toContain("shrink-0");
		},
	);

	it("keeps a pill that is a button a button, with its name and its state, whether or not it stands first", () => {
		const onClick = vi.fn();
		const element = chip({
			tone: "warning",
			onClick,
			label: "Bật âm báo",
			pressed: false,
		});
		expect(element.tagName).toBe("BUTTON");
		expect(element).toHaveAttribute("aria-label", "Bật âm báo");
		expect(element).toHaveAttribute("aria-pressed", "false");
		expect(element.className).toContain("max-sm:order-first");
		fireEvent.click(element);
		expect(onClick).toHaveBeenCalledTimes(1);
	});
});
