/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { colors } from "@fnb/design-tokens";
import {
	contrastRatio,
	DEFAULT_STATUS_COLOURS,
} from "@fnb/zalo-mini/app-config";
import { describe, expect, it } from "vitest";
import { loadCounterConfig } from "../../vite/counter-config";
import { button } from "./kit";

// counter:component/button-contrast (axe in the design review: "Bắt đầu pha", the filled warning button, was ink on the
// light palette's amber at about 2.8:1):
// - equivalence partitions of the kit's filled buttons with a ground of their own (positive, warning, destructive) and
//   of the palettes (the design tokens' light and dark, each synthetic brand's light and dark over them);
// - boundary value: every label at 4.5:1 or more (normal-size bold text), the old ink on amber below it;
// - static check: the label of a filled warning shape anywhere in the counter is never ink.

const appRoot = join(import.meta.dirname, "..", "..");

type Palette = Readonly<Record<string, string>>;

/** The design tokens' palette, keyed the way the theme keys it (surface_raised). */
function tokens(scheme: "light" | "dark"): Palette {
	return Object.fromEntries(
		Object.entries(colors[scheme]).map(([name, hex]) => [
			name.replaceAll("-", "_"),
			hex,
		]),
	);
}

function palettes(): { label: string; palette: Palette }[] {
	const list: { label: string; palette: Palette }[] = [];
	for (const scheme of ["light", "dark"] as const) {
		list.push({ label: `tokens ${scheme}`, palette: tokens(scheme) });
		for (const brand of ["brand-1", "brand-2", "brand-3"]) {
			const theme = loadCounterConfig({ VITE_BRAND_KEY: brand }, appRoot).theme;
			const own = theme?.[scheme];
			if (own === undefined) continue;
			list.push({
				label: `${brand} ${scheme}`,
				palette: {
					...tokens(scheme),
					...DEFAULT_STATUS_COLOURS[scheme],
					...(own as Palette),
				},
			});
		}
	}
	return list;
}

/** The ground and the label of a kit button's resting state (the classes without a state prefix). */
function pairOf(classes: string): { ground: string; label: string } {
	const plain = classes.split(/\s+/).filter((name) => !name.includes(":"));
	const ground = plain.find((name) => name.startsWith("bg-"))?.slice(3);
	const label = plain
		.filter((name) => name.startsWith("text-"))
		.map((name) => name.slice(5))
		.find((name) => !["body", "sm", "base", "lg", "xl"].includes(name));
	if (ground === undefined || label === undefined)
		throw new Error(`no ground or label in ${classes}`);
	return {
		ground: ground.replaceAll("-", "_"),
		label: label.replaceAll("-", "_"),
	};
}

describe("the filled buttons of the counter's kit", () => {
	const filled = {
		warning: button.warning,
		positive: button.positive,
		destructive: button.destructive,
	};

	it("puts the warning button's label on the surface colour, not ink", () => {
		expect(pairOf(button.warning)).toEqual({
			ground: "warning",
			label: "surface",
		});
	});

	for (const { label, palette } of palettes()) {
		it.each(Object.entries(filled))(
			`holds the %s button's label at 4.5:1 or more (${label})`,
			(_name, classes) => {
				const pair = pairOf(classes);
				const ground = palette[pair.ground];
				const text = palette[pair.label];
				if (ground === undefined || text === undefined)
					throw new Error(`${label} has no ${pair.ground} or ${pair.label}`);
				expect(contrastRatio(text, ground)).toBeGreaterThanOrEqual(4.5);
			},
		);
	}

	it("would have failed with ink on the light amber (the defect)", () => {
		const light = tokens("light");
		expect(
			contrastRatio(light.ink as string, light.warning as string),
		).toBeLessThan(3);
	});

	it("leaves no filled warning shape of the counter with an ink label", () => {
		const offenders: string[] = [];
		const sources = [
			"src/ui/kit.tsx",
			"src/create/create-order-page.tsx",
			"src/orders/queue-page.tsx",
			"src/orders/order-detail.tsx",
		];
		for (const file of sources) {
			const source = readFileSync(join(appRoot, file), "utf8");
			// bg-warning itself, not bg-warning-soft (ink on the soft amber is the theme's own 4.5:1 pair)
			for (const match of source.matchAll(
				/"[^"]*\bbg-warning(?![\w-])[^"]*"/g,
			)) {
				if (/(^|\s)text-ink(\s|"|$)/.test(match[0])) offenders.push(file);
			}
		}
		expect(offenders).toEqual([]);
	});
});
