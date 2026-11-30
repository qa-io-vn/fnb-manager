/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { catalogs } from "../i18n/catalog";

// counter:unit/acceptance-script (the owner's phase 1 acceptance script, criterion 2, against the Món tab's words): the
// steps a tester follows on the tablet name only what the Món tab shows.
// - equivalence partitions of a step's instruction: a button the tab shows ("Hết hôm nay", "Bán lại"), the line under a
//   sold-out item, the tab's title; and the gone switch ("Gạt … sang Hết", "Gạt … lại Còn", a bold "Còn" or "Hết");
// - error guessing: the script drifting from the tab again after a copy change, so every bold word of the steps is
//   looked up in the counter's catalogue.

const script = readFileSync(
	join(
		import.meta.dirname,
		"..",
		"..",
		"..",
		"..",
		"docs",
		"acceptance",
		"phase-1-kich-ban.md",
	),
	"utf8",
).replace(/\r\n/g, "\n");

/** The numbered steps of criterion 2 (its "## … Tiêu chí 2" section, not the contents' link), up to its expected result. */
function criterion2Steps(): string[] {
	const start = script.search(/^## [^\n]*Tiêu chí 2:/m);
	expect(start).toBeGreaterThan(-1);
	const section = script.slice(start);
	const steps = section.slice(
		section.indexOf("**Các bước**"),
		section.indexOf("**Kết quả mong đợi**"),
	);
	return steps.split("\n").filter((line) => /^\d+\. /.test(line));
}

const vi = catalogs.vi;

describe("criterion 2 of the acceptance script and the Món tab", () => {
	it("has its seven steps", () => {
		expect(criterion2Steps()).toHaveLength(7);
	});

	it("step 2 presses Hết hôm nay and names the line under the item", () => {
		const step = criterion2Steps()[1] ?? "";
		expect(step).toContain(`**${vi["soldOut.offToday"]}**`);
		expect(step).toContain(`"${vi["soldOut.today"]}"`);
	});

	it("step 6 presses Bán lại", () => {
		const step = criterion2Steps()[5] ?? "";
		expect(step).toContain(`**${vi["soldOut.backOn"]}**`);
	});

	it("never tells the tester to flip the switch the tab no longer has", () => {
		for (const step of criterion2Steps()) {
			expect(step).not.toMatch(/\bGạt\b/);
			expect(step).not.toMatch(/\*\*(Còn|Hết)\*\*/);
		}
		expect(Object.values(vi)).not.toContain("Còn");
		expect(Object.values(vi)).not.toContain("Hết");
	});

	it("every bold word of the tablet's steps is a word the counter shows", () => {
		const words = new Set(Object.values(vi));
		const tablet = criterion2Steps().filter(
			(step) =>
				step.startsWith("1. ") ||
				step.startsWith("2. ") ||
				step.startsWith("6. "),
		);
		const bold = tablet.flatMap((step) =>
			[...step.matchAll(/\*\*([^*]+)\*\*/g)].map((match) => match[1] ?? ""),
		);
		expect(bold).toEqual(["Món", "Còn / hết món", "Hết hôm nay", "Bán lại"]);
		for (const word of bold) expect(words).toContain(word);
	});
});
