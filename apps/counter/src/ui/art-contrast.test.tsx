/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "@fnb/zalo-mini/app-config";
import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCounterConfig } from "../../vite/counter-config";
import { catalogs } from "../i18n/catalog";
import type { BoardState } from "../orders/board-model";
import { CustomerPreview } from "../orders/customer-preview";
import { QueuePage } from "../orders/queue-page";
import { boardOf, line, orderOf } from "../test/board-fixture";
import { syntheticPack } from "../test/brand-pack";

// counter:component/art-contrast (the brand design v2's colour rule: light text on the brand's primary colour only for
// bold text from 24 px; anything smaller or lighter stands on the darker colour):
// - equivalence partitions of the counter's art: the pin badge on a queue card (the primary colour), the answer tile of
//   the order preview (a lead under 24 px, so the darker colour);
// - boundary values: the pin's text at its smallest (48 px head, 24 px text) and with three characters;
// - decision table: a shape on the primary colour x its text is bold and 24 px or more, or not: every text on a primary
//   shape passes; the tile with a small lead is not on the primary colour at all;
// - static check: no screen of the counter puts text on the primary colour by itself (only the kit's shapes may, and
//   they decide the ground);
// - the theme's own pairs for the synthetic brand that sets a primary colour: light ink on it from 3:1, on the darker
//   colour from 4.5:1, in the light and the dark palette.

const board = vi.hoisted(() => ({ state: null as BoardState | null }));
vi.mock("../orders/board-context", () => ({
	useBoard: () => ({
		state: board.state,
		update: () => undefined,
		dismissResynced: () => undefined,
	}),
	useBoardOffersVietQr: () => false,
}));
vi.mock("../lib/session", () => ({ useSession: () => ({ client: {} }) }));

afterEach(cleanup);

function inProvider(node: React.ReactNode) {
	return (
		<I18nProvider language="vi" catalogs={catalogs} copy={syntheticPack()}>
			<MemoryRouter>{node}</MemoryRouter>
		</I18nProvider>
	);
}

/** The texts drawn on a shape: each leaf element's own text with its inline size and whether it is bold. */
function textsOn(
	shape: Element,
): { px: number; bold: boolean; text: string }[] {
	return [...shape.querySelectorAll("span")]
		.filter((node) => node.children.length === 0 && node.textContent !== "")
		.map((node) => ({
			px: Number.parseFloat((node as HTMLElement).style.fontSize),
			bold: /font-(extra)?bold|font-black/.test(node.className),
			text: node.textContent ?? "",
		}));
}

describe("the counter's art on the brand's colours", () => {
	it("draws every pin of the queue in light bold text of 24 px or more, three characters included", () => {
		board.state = boardOf([
			orderOf("a", "accepted", { table: { id: "1", label: "Bàn 7" } }),
			orderOf("b", "accepted", { table: { id: "2", label: "Bàn 12" } }),
			orderOf("c", "accepted", { table: { id: "3", label: "A12" } }),
		]);
		render(inProvider(<QueuePage />));
		const pins = screen.getAllByTestId("table-pin");
		expect(pins.map((pin) => pin.textContent)).toEqual(["7", "12", "A12"]);
		for (const pin of pins) {
			expect(pin.getAttribute("data-tone")).toBe("primary");
			const texts = textsOn(pin).filter((text) => text.text !== "");
			expect(texts.length).toBeGreaterThan(0);
			for (const text of texts) {
				expect(text.px, text.text).toBeGreaterThanOrEqual(24);
				expect(text.bold, text.text).toBe(true);
			}
		}
	});

	it("puts the order preview's tile on the darker colour, because its lead is under 24 px", () => {
		render(
			inProvider(
				<CustomerPreview
					order={orderOf("a", "preparing", { lines: [line("Mẫu một")] })}
				/>,
			),
		);
		const tile = screen.getByTestId("customer-preview-tile");
		expect(tile.getAttribute("data-ground")).toBe("deep");
		const lead = textsOn(tile).find((text) => text.text === "Phần của bạn");
		expect(lead?.px).toBeLessThan(24);
		expect((tile as HTMLElement).style.background).not.toContain(
			"--brand-primary",
		);
	});

	it("leaves no screen of the counter to put text on the primary colour by itself", () => {
		const offenders: string[] = [];
		const walk = (folder: string) => {
			for (const entry of readdirSync(folder, { withFileTypes: true })) {
				const path = join(folder, entry.name);
				if (entry.isDirectory()) walk(path);
				else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
					const source = readFileSync(path, "utf8");
					if (
						/\b(bg|from|to|via|border|ring)-primary\b|--brand-primary/.test(
							source,
						)
					)
						offenders.push(path);
				}
			}
		};
		walk(join(import.meta.dirname, ".."));
		expect(offenders).toEqual([]);
	});
});

describe("the theme's pairs for a brand that sets a primary colour", () => {
	const three = loadCounterConfig(
		{ VITE_BRAND_KEY: "brand-3" },
		join(import.meta.dirname, "..", ".."),
	);

	it("holds light ink on the primary colour from 3:1 and on the darker colour from 4.5:1, in both palettes", () => {
		for (const palette of [three.theme?.light, three.theme?.dark]) {
			if (palette === undefined) throw new Error("brand-3 has no palette");
			const primary = palette.primary;
			if (primary === undefined) throw new Error("brand-3 has no primary");
			expect(contrastRatio(palette.hero_ink, primary)).toBeGreaterThanOrEqual(
				3,
			);
			expect(
				contrastRatio(palette.hero_ink, palette.hero),
			).toBeGreaterThanOrEqual(4.5);
		}
	});
});
