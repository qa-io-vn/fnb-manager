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
// - regression: the pills, the account, the sign-out and the clock are where they were.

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
