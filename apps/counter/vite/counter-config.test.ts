import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	appConfigJson,
	buildAppConfig,
	validateMiniAppRow,
} from "@fnb/zalo-mini/app-config";
import { afterAll, describe, expect, it } from "vitest";
import { loadCounterConfig } from "./counter-config";

// counter:unit/config (ADR-066, ADR-077 point 8): what a build of the counter knows of its brand and of its words.
// - equivalence partitions of the source: the synthetic configuration with a brand that has no pack (brand-1, brand-2),
//   one that has (brand-3, its pack named by a file beside the synthetic configuration), a brand key the configuration
//   does not hold, and a generated app-config.json (COUNTER_APP_CONFIG) with and without a pack;
// - decision table of the build's check: the pack's keys are the counter's catalogue (accepted) or not (the build
//   fails with the key's name), its placeholders are the counter's or not;
// - error guessing: a file that does not exist; a pack still named by a file in a generated configuration; a hand-edited
//   text with markup;
// - regression: a brand without a pack has `copy: null`, and its title and theme are what they were.

const appRoot = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "fnb-counter-config-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const PALETTE = {
	surface: "#F3F5F8",
	surface_raised: "#FFFFFF",
	surface_sunken: "#E6EAF0",
	ink: "#14213D",
	ink_muted: "#4A5568",
	line: "#CBD2DC",
	accent: "#14213D",
	accent_ink: "#FFFFFF",
	highlight: "#1F4E8C",
	hero: "#14213D",
	hero_ink: "#F3F5F8",
	tile: "#E0A458",
};
const DARK = {
	...PALETTE,
	surface: "#0F1626",
	surface_raised: "#18223A",
	surface_sunken: "#0A0F1A",
	ink: "#EEF1F6",
	ink_muted: "#B4BCCB",
	line: "#2E3A52",
	accent: "#E0A458",
	accent_ink: "#14213D",
	highlight: "#8FB8F0",
	hero: "#0A0F1A",
	hero_ink: "#EEF1F6",
};

/** A generated app-config.json of a staff row, as the app-config command writes it. */
function generated(
	name: string,
	counterCopy: unknown,
	edit: (value: Record<string, unknown>) => void = () => undefined,
): string {
	const config = buildAppConfig(
		validateMiniAppRow({
			brand_key: "brand-9",
			kind: "staff",
			title: "Nhân viên Quán Thử Chín",
			header_title_vi: "Quán Thử Chín",
			header_title_en: "Test Shop Nine",
			header_color_light: "#F3F5F8",
			header_color_dark: "#0F1626",
			text_color_light: "black",
			text_color_dark: "white",
			theme: {
				light: PALETTE,
				dark: DARK,
				...(counterCopy === undefined ? {} : { counter_copy: counterCopy }),
			},
		}),
	);
	const value = JSON.parse(appConfigJson(config)) as Record<string, unknown>;
	edit(value);
	const path = join(work, `${name}.json`);
	writeFileSync(path, JSON.stringify(value));
	return path;
}

describe("the counter's configuration from the synthetic brands", () => {
	it("gives a brand without a pack no copy, the title and the theme it had (regression)", () => {
		const one = loadCounterConfig({}, appRoot);
		expect(one.brand).toBe("brand-1");
		expect(one.copy).toBeNull();
		expect(one.theme).toBeNull();
		expect(one.title.vi).toBe("Quán Mẫu Một");
		const two = loadCounterConfig({ VITE_BRAND_KEY: "brand-2" }, appRoot);
		expect(two.copy).toBeNull();
		expect(two.theme?.wordmark).toBe("QMH");
	});

	it("gives brand-3 the pack its file beside the synthetic configuration holds, in both languages", () => {
		const three = loadCounterConfig({ VITE_BRAND_KEY: "brand-3" }, appRoot);
		expect(three.theme?.wordmark).toBe("QMB");
		expect(three.copy?.vi["status.accepting"]).toBe(
			"Mẫu ba đây! Đang nhận đơn",
		);
		expect(three.copy?.en["shift.clockInButton"]).toBe("Here! Clock in");
		// a text of the pack the counter does not reword is not in it
		expect(three.copy?.vi).not.toHaveProperty(["order.refund"]);
	});

	it("keeps the default synthetic brand for a key the configuration does not hold", () => {
		const unknown = loadCounterConfig({ VITE_BRAND_KEY: "brand-77" }, appRoot);
		expect(unknown.brand).toBe("brand-77");
		expect(unknown.copy).toBeNull();
		expect(unknown.title.vi).toBe("Quán Mẫu Một");
	});
});

describe("the counter's configuration from a generated app-config.json", () => {
	it("carries the pack the file holds, checked against the counter's own catalogue", () => {
		const path = generated("ok", {
			vi: { "queue.lane.done": "Trao tay" },
			en: { "queue.lane.done": "Handed over" },
		});
		const config = loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot);
		expect(config.copy).toEqual({
			vi: { "queue.lane.done": "Trao tay" },
			en: { "queue.lane.done": "Handed over" },
		});
		expect(config.title.vi).toBe("Quán Thử Chín");
		expect(config.theme?.light.accent).toBe("#14213D");
	});

	it("has no copy when the file holds no pack or an empty one", () => {
		expect(
			loadCounterConfig(
				{ COUNTER_APP_CONFIG: generated("none", undefined) },
				appRoot,
			).copy,
		).toBeNull();
		expect(
			loadCounterConfig(
				{ COUNTER_APP_CONFIG: generated("empty", { vi: {} }) },
				appRoot,
			).copy,
		).toBeNull();
	});

	it("fails the build for a key the counter does not have, naming it", () => {
		const path = generated("unknown", { vi: { "home.gone": "Chào" } });
		expect(() =>
			loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot),
		).toThrow('theme.counter_copy.vi "home.gone" is not a message of the app');
	});

	it("fails the build for a key only the staff Mini App has", () => {
		const path = generated("staff-key", { vi: { "session.retry": "Thử nữa" } });
		expect(() =>
			loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot),
		).toThrow(
			'theme.counter_copy.vi "session.retry" is not a message of the app',
		);
	});

	it("fails the build for other placeholders than the counter's", () => {
		const path = generated("placeholders", {
			vi: { "status.shiftSince": "Vào ca" },
		});
		expect(() =>
			loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot),
		).toThrow(
			'theme.counter_copy.vi "status.shiftSince" must keep the placeholders',
		);
	});

	it("refuses a hand-edited text with markup, before the build reads the catalogue", () => {
		const path = generated(
			"markup",
			{ vi: { "queue.lane.done": "Xong" } },
			(value) => {
				const theme = value.theme as {
					counter_copy: { vi: Record<string, string> };
				};
				theme.counter_copy.vi["queue.lane.done"] =
					"<img src=x onerror=alert(1)>";
			},
		);
		expect(() =>
			loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot),
		).toThrow(
			'theme.counter_copy.vi "queue.lane.done" must not hold <, > or a backtick',
		);
	});

	it("refuses a pack still named by a file: the command writes the pack itself", () => {
		const path = generated("named", "brand-9.counter.copy.json");
		expect(() =>
			loadCounterConfig({ COUNTER_APP_CONFIG: path }, appRoot),
		).toThrow("theme.counter_copy names the file brand-9.counter.copy.json");
	});

	it("says so when the named file does not exist", () => {
		expect(() =>
			loadCounterConfig(
				{ COUNTER_APP_CONFIG: join(work, "no-such-file.json") },
				appRoot,
			),
		).toThrow("which does not exist");
	});
});
