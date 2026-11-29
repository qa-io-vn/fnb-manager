import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	catalogFolders,
	defaultCounterRoot,
	loadAppCatalogs,
	resolveCopyFiles,
} from "../../src/app-config/copy-files";
import {
	AppConfigError,
	appConfigJson,
	type BrandCopy,
	buildAppConfig,
	buildCopyOf,
	buildCounterCopyOf,
	buildThemeOf,
	copyCatalogProblems,
	parseMiniAppConfiguration,
	readAppConfig,
	validateBrandThemeRow,
	validateMiniAppRow,
} from "../../src/app-config/index";

// Test design (ISTQB) for the counter's copy pack, `theme.counter_copy` of the staff row (ADR-077 point 8), the F6
// table of ADR-077 applied to the counter's own catalogue:
// - equivalence partitions of the field: absent, a pack inline, the name of a file beside the brand file, a file name
//   with a folder in it, a text that may not be shown; of the row: staff (accepted) and customer (refused);
// - decision table against the counter's catalogue (the staff Mini App's is another one): the key is the counter's,
//   the staff app's only, or nobody's x the placeholders are the same, one is missing, one is extra, one is renamed;
// - state transitions of the pack: a row, the generated app-config.json, the build's check (an unknown key fails it,
//   a hand-edited text is refused, a pack still named by its file is refused), and back to nothing for a brand without
//   one;
// - independence: `copy` (the Mini App's words) and `counter_copy` (the counter's) never answer for each other;
// - error guessing: the counter's catalogue repeats the few shared messages it needs, so merging the shared ones over
//   it would fail with a key defined twice;
// - regression: a brand without a counter pack is validated and built as before and reads no catalogue.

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

function row(
	kind: "staff" | "customer",
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		brand_key: "brand-9",
		kind,
		title: kind === "staff" ? "Nhân viên Quán Thử Chín" : "Quán Thử Chín",
		header_title_vi: "Quán Thử Chín",
		header_title_en: "Test Shop Nine",
		header_color_light: "#F3F5F8",
		header_color_dark: "#0F1626",
		text_color_light: "black",
		text_color_dark: "white",
		theme: { light: PALETTE, dark: DARK, ...extra },
	};
}

const COUNTER = loadAppCatalogs(defaultCounterRoot(), { shared: false });
const STAFF_APP = loadAppCatalogs(
	join(defaultCounterRoot(), "..", "zalo-staff"),
);

/** A key of the counter's catalogue with one placeholder, and one with two, found rather than named. */
function keyWith(names: readonly string[]): string {
	const wanted = [...names].sort().join(",");
	const found = Object.keys(COUNTER.vi).find((key) => {
		const used = [...(COUNTER.vi[key] ?? "").matchAll(/\{(\w+)\}/g)]
			.map((match) => match[1])
			.filter((name, index, all) => all.indexOf(name) === index)
			.sort()
			.join(",");
		return used === wanted;
	});
	if (found === undefined)
		throw new Error(`the counter has no text with ${wanted}`);
	return found;
}

describe("the counter's catalogue", () => {
	it("is the counter's own folders, found by the same convention as the Mini Apps'", () => {
		expect(defaultCounterRoot().replaceAll("\\", "/")).toMatch(
			/\/apps\/counter$/,
		);
		expect(catalogFolders(defaultCounterRoot())).toEqual(["src/i18n"]);
		expect(COUNTER.vi).toHaveProperty(["queue.title"]);
		expect(COUNTER.en).toHaveProperty(["queue.title"]);
	});

	it("repeats a few shared messages, so merging the shared ones over it fails with a key defined twice (why `shared` exists)", () => {
		expect(() => loadAppCatalogs(defaultCounterRoot())).toThrow(
			/message key \S+ is defined twice/,
		);
	});

	it("is not the staff Mini App's: some keys are in one only and some mean other things in each (why the packs are two)", () => {
		expect(COUNTER.vi).not.toHaveProperty(["session.retry"]);
		expect(STAFF_APP.vi).toHaveProperty(["session.retry"]);
		// the same key, another text: a brand's one pack could not word both
		expect(STAFF_APP.vi["queue.title"]).toBeDefined();
		expect(STAFF_APP.vi["queue.title"]).not.toBe(COUNTER.vi["queue.title"]);
	});
});

describe("the counter's pack against the counter's catalogue (decision table)", () => {
	const pack = (vi: Record<string, string>, en: Record<string, string> = {}) =>
		({ vi, en }) satisfies BrandCopy;
	const none = keyWith([]);
	const one = keyWith(["time"]);
	const two = keyWith(["amount", "time"]);

	it("accepts a counter key with the same placeholders, in any order and repeated", () => {
		expect(
			copyCatalogProblems(
				pack(
					{
						[none]: "Chữ khác",
						[one]: "Từ {time} nhé, {time}",
					},
					{ [none]: "Other words" },
				),
				COUNTER,
				"theme.counter_copy",
			),
		).toEqual([]);
		expect(two).not.toBe(one);
	});

	it("names the counter's field in what it refuses", () => {
		expect(
			copyCatalogProblems(
				pack({ "home.gone": "Chào" }, { nope: "Hi" }),
				COUNTER,
				"theme.counter_copy",
			),
		).toEqual([
			'theme.counter_copy.vi "home.gone" is not a message of the app',
			'theme.counter_copy.en "nope" is not a message of the app',
		]);
	});

	it("refuses a key of the staff Mini App that the counter does not have", () => {
		const staffOnly = Object.keys(STAFF_APP.vi).find(
			(key) => !Object.hasOwn(COUNTER.vi, key),
		);
		if (staffOnly === undefined) throw new Error("no staff-only key");
		expect(
			copyCatalogProblems(
				pack({ [staffOnly]: "Chữ khác" }),
				COUNTER,
				"theme.counter_copy",
			),
		).toEqual([
			`theme.counter_copy.vi "${staffOnly}" is not a message of the app`,
		]);
	});

	it.each([
		["a missing placeholder", () => [one, "Từ lúc nào đó"], "none"],
		["an extra placeholder", () => [none, "Từ {time}"], "{time}"],
		["a renamed placeholder", () => [one, "Từ {gio}"], "{gio}"],
	])("refuses %s", (_name, pick, has) => {
		const [key, text] = pick() as [string, string];
		const problems = copyCatalogProblems(
			pack({ [key]: text }),
			COUNTER,
			"theme.counter_copy",
		);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain(
			`theme.counter_copy.vi "${key}" must keep the placeholders of the app's text`,
		);
		expect(problems[0]).toContain(`it has ${has}`);
	});
});

describe("theme.counter_copy in a brand's staff row", () => {
	it("keeps a valid pack trimmed, with the rules of the same theme", () => {
		const parsed = validateMiniAppRow(
			row("staff", {
				counter_copy: { vi: { "queue.lane.done": "  Trao tay  " } },
				copy_rules: { no_emoji: true },
			}),
		);
		expect(parsed.theme?.counter_copy).toEqual({
			vi: { "queue.lane.done": "Trao tay" },
			en: {},
		});
		expect(parsed.theme?.copy_rules).toEqual({ no_emoji: true });
	});

	it("applies the text rules and names its own field in what it refuses", () => {
		const problems: string[] = [];
		validateBrandThemeRow(
			{
				light: PALETTE,
				dark: DARK,
				counter_copy: {
					vi: {
						"queue.lane.done": "<b>Xong</b>",
						"queue.title": "Gọi 0912 345 678",
					},
					fr: {},
				},
			},
			problems,
		);
		expect(problems).toEqual([
			"theme.counter_copy has unknown languages: fr (it takes vi and en)",
			'theme.counter_copy.vi "queue.lane.done" must not hold <, > or a backtick',
			'theme.counter_copy.vi "queue.title" must not hold a phone number (8 digits or more)',
		]);
	});

	it("applies no_emoji to the counter's pack as to the Mini App's", () => {
		const given = { vi: { "queue.lane.done": "Xong 🎉" } };
		const withRule: string[] = [];
		validateBrandThemeRow(
			{
				light: PALETTE,
				dark: DARK,
				counter_copy: given,
				copy_rules: { no_emoji: true },
			},
			withRule,
		);
		expect(withRule).toEqual([
			'theme.counter_copy.vi "queue.lane.done" must not hold an emoji (copy_rules.no_emoji)',
		]);
		const without: string[] = [];
		validateBrandThemeRow(
			{ light: PALETTE, dark: DARK, counter_copy: given },
			without,
		);
		expect(without).toEqual([]);
	});

	it("keeps the name of a file beside the brand file, and refuses a name with a folder in it", () => {
		const named = validateMiniAppRow(
			row("staff", { counter_copy: "brand-9.counter.copy.json" }),
		);
		expect(named.theme?.counter_copy).toBe("brand-9.counter.copy.json");
		expect(() =>
			validateMiniAppRow(row("staff", { counter_copy: "../brand-9.json" })),
		).toThrow("theme.counter_copy must name a JSON file beside the brand file");
	});

	it("is refused in a customer row: the counter reads the staff row", () => {
		expect(() =>
			validateMiniAppRow(
				row("customer", { counter_copy: { vi: { "queue.title": "Đơn" } } }),
			),
		).toThrow("theme.counter_copy belongs to the staff row");
	});

	it("is nothing for a brand without one, and a null one is absent (regression)", () => {
		const plain = validateMiniAppRow(row("staff"));
		expect(plain.theme).not.toHaveProperty("counter_copy");
		const nulled = validateMiniAppRow(row("staff", { counter_copy: null }));
		expect(nulled.theme).not.toHaveProperty("counter_copy");
	});
});

describe("the counter's pack in a generated app-config.json and in the build", () => {
	const counterCopy = {
		vi: { "queue.lane.done": "Trao tay" },
		en: { "queue.lane.done": "Handed over" },
	};
	const miniAppCopy = { vi: { "session.retry": "Thử nữa" } };

	it("is written into the generated file and read back the same, and never rides in the theme the screens style with", () => {
		const config = buildAppConfig(
			validateMiniAppRow(row("staff", { counter_copy: counterCopy })),
		);
		const read = readAppConfig(JSON.parse(appConfigJson(config)));
		expect(read.theme?.counter_copy).toEqual(counterCopy);
		expect(buildCounterCopyOf(read, COUNTER)).toEqual(counterCopy);
		expect(buildThemeOf(read)).not.toHaveProperty("counter_copy");
	});

	it("is checked again when the generated file is read: a hand-edited text with markup is refused", () => {
		const generated = JSON.parse(
			appConfigJson(
				buildAppConfig(
					validateMiniAppRow(row("staff", { counter_copy: counterCopy })),
				),
			),
		);
		generated.theme.counter_copy.vi["queue.lane.done"] =
			"<img src=x onerror=alert(1)>";
		expect(() => readAppConfig(generated)).toThrow(
			'theme.counter_copy.vi "queue.lane.done" must not hold <, > or a backtick',
		);
	});

	it("is checked against the counter's catalogue by the build: an unknown key or other placeholders fail it", () => {
		const unknown = buildAppConfig(
			validateMiniAppRow(
				row("staff", { counter_copy: { vi: { "home.gone": "Chào" } } }),
			),
		);
		expect(() => buildCounterCopyOf(unknown, COUNTER)).toThrow(
			'theme.counter_copy.vi "home.gone" is not a message of the app',
		);
		const renamed = buildAppConfig(
			validateMiniAppRow(
				row("staff", {
					counter_copy: { en: { [keyWith(["time"])]: "From {when}" } },
				}),
			),
		);
		expect(() => buildCounterCopyOf(renamed, COUNTER)).toThrow(AppConfigError);
	});

	it("refuses a pack still named by its file: the command writes the pack itself", () => {
		const named = buildAppConfig(
			validateMiniAppRow(
				row("staff", { counter_copy: "brand-9.counter.copy.json" }),
			),
		);
		expect(() => buildCounterCopyOf(named, COUNTER)).toThrow(
			"theme.counter_copy names the file brand-9.counter.copy.json",
		);
	});

	it("is independent of the Mini App's pack: each build reads only its own", () => {
		const both = buildAppConfig(
			validateMiniAppRow(
				row("staff", { copy: miniAppCopy, counter_copy: counterCopy }),
			),
		);
		// the Mini App's check never sees the counter's key (it is not a message of the staff app) ...
		expect(() => buildCopyOf(both, STAFF_APP)).not.toThrow();
		expect(buildCopyOf(both, STAFF_APP)).toEqual({ ...miniAppCopy, en: {} });
		// ... and the counter's never sees the Mini App's
		expect(buildCounterCopyOf(both, COUNTER)).toEqual(counterCopy);
		const onlyCounter = buildAppConfig(
			validateMiniAppRow(row("staff", { counter_copy: counterCopy })),
		);
		expect(buildCopyOf(onlyCounter, STAFF_APP)).toBeNull();
	});

	it("is nothing for a brand without one or with an empty one (regression)", () => {
		const plain = buildAppConfig(validateMiniAppRow(row("staff")));
		expect(buildCounterCopyOf(plain, COUNTER)).toBeNull();
		const empty = buildAppConfig(
			validateMiniAppRow(row("staff", { counter_copy: { vi: {} } })),
		);
		expect(buildCounterCopyOf(empty, COUNTER)).toBeNull();
	});
});

describe("the synthetic brand-3's counter pack", () => {
	const configuration = join(
		import.meta.dirname,
		"..",
		"..",
		"config",
		"synthetic-brands.json",
	);
	const rows = parseMiniAppConfiguration(
		resolveCopyFiles(
			JSON.parse(readFileSync(configuration, "utf8")),
			configuration,
		),
	);

	it("is read from its file beside the synthetic configuration and is valid for the counter", () => {
		const staff = rows.find(
			(each) => each.brand_key === "brand-3" && each.kind === "staff",
		);
		const given = staff?.theme?.counter_copy;
		if (given === undefined || typeof given === "string")
			throw new Error("brand-3 has no counter pack");
		expect(copyCatalogProblems(given, COUNTER, "theme.counter_copy")).toEqual(
			[],
		);
		expect(Object.keys(given.vi).length).toBeGreaterThan(5);
		// the pack for the Mini App of the same row is another thing: this row has none
		expect(staff?.theme).not.toHaveProperty("copy");
	});

	it("leaves the other synthetic brands without a counter pack (regression)", () => {
		for (const each of rows.filter((entry) => entry.brand_key !== "brand-3")) {
			expect(each.theme?.counter_copy, each.brand_key).toBeUndefined();
		}
		// brand-3's customer row keeps its own pack and has no counter one
		const customer = rows.find(
			(each) => each.brand_key === "brand-3" && each.kind === "customer",
		);
		expect(customer?.theme?.counter_copy).toBeUndefined();
		expect(typeof customer?.theme?.copy).toBe("object");
	});
});

describe("app-config command with a counter pack", () => {
	const packageRoot = join(import.meta.dirname, "..", "..");
	const work = mkdtempSync(join(tmpdir(), "fnb-counter-copy-"));
	afterAll(() => rmSync(work, { recursive: true, force: true }));
	const cli = join(packageRoot, "src", "app-config", "cli.ts");
	const tsx = join(
		packageRoot,
		"..",
		"..",
		"node_modules",
		"tsx",
		"dist",
		"cli.mjs",
	);
	const run = (args: readonly string[]) =>
		execFileSync(process.execPath, [tsx, cli, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
	const failure = (args: readonly string[]): string => {
		try {
			run(args);
		} catch (error) {
			return String((error as { stderr?: unknown }).stderr ?? "");
		}
		throw new Error("the command did not fail");
	};

	/** A counter folder with a catalogue of its own, with a key the shared messages also have. */
	function counterFolder(name: string): string {
		const root = join(work, name);
		mkdirSync(join(root, "src", "i18n"), { recursive: true });
		writeFileSync(
			join(root, "src", "i18n", "vi.json"),
			JSON.stringify({
				"queue.title": "Hàng đợi",
				"status.shiftSince": "Ca từ {time}",
				"role.owner": "Chủ quán",
			}),
		);
		writeFileSync(
			join(root, "src", "i18n", "en.json"),
			JSON.stringify({
				"queue.title": "Queue",
				"status.shiftSince": "Shift since {time}",
				"role.owner": "Owner",
			}),
		);
		return root;
	}

	function brandFile(
		name: string,
		staffTheme: Record<string, unknown>,
		files: Record<string, string> = {},
	): string {
		const folder = join(work, name);
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "brand-9.json"),
			JSON.stringify({
				brand: "brand-9",
				name: "Quán Thử Chín",
				mini_apps: [
					{ ...row("staff", staffTheme), brand_key: undefined },
					{ ...row("customer"), brand_key: undefined },
				],
			}),
		);
		for (const [file, content] of Object.entries(files)) {
			writeFileSync(join(folder, file), content);
		}
		return join(folder, "brand-9.json");
	}

	const counter = counterFolder("counter");
	const PACK = {
		vi: {
			"queue.title": "Trước quầy",
			"status.shiftSince": "Vào ca lúc {time}",
		},
		en: { "queue.title": "At the counter" },
	};

	it("writes the staff file with the counter's pack inside, checked against the counter's own catalogue", () => {
		const path = brandFile(
			"ok",
			{ counter_copy: "brand-9.counter.copy.json" },
			{ "brand-9.counter.copy.json": JSON.stringify(PACK) },
		);
		const out = join(work, "ok.staff.json");
		expect(
			run([
				"--config",
				path,
				"--app",
				"staff",
				"--counter-root",
				counter,
				"--out",
				out,
			]),
		).toContain("app-config: wrote the staff app-config.json of brand-9");
		const config = readAppConfig(JSON.parse(readFileSync(out, "utf8")));
		expect(config.theme?.counter_copy).toEqual(PACK);
		expect(
			buildCounterCopyOf(config, loadAppCatalogs(counter, { shared: false })),
		).toEqual(PACK);
		// the customer row has none: its file needs no counter folder
		run([
			"--config",
			path,
			"--app",
			"customer",
			"--counter-root",
			join(work, "no-such-counter"),
			"--out",
			join(work, "ok.customer.json"),
		]);
	}, 60_000);

	it("fails with one line a problem, naming the brand, the app, the field, the language and the key", () => {
		const path = brandFile(
			"bad",
			{ counter_copy: "brand-9.counter.copy.json" },
			{
				"brand-9.counter.copy.json": JSON.stringify({
					vi: { "home.gone": "Chào", "status.shiftSince": "Vào ca" },
					en: { "queue.title": "At {place}" },
				}),
			},
		);
		const stderr = failure([
			"--config",
			path,
			"--list",
			"--counter-root",
			counter,
		]);
		expect(stderr.trim().split(/\r?\n/)).toEqual([
			'app-config: brand-9 staff: theme.counter_copy.vi "home.gone" is not a message of the app',
			'app-config: brand-9 staff: theme.counter_copy.vi "status.shiftSince" must keep the placeholders of the app\'s text ({time}); it has none',
			'app-config: brand-9 staff: theme.counter_copy.en "queue.title" must keep the placeholders of the app\'s text (none); it has {place}',
		]);
	}, 60_000);

	it("lists a valid brand file and says so when the counter's folder is not there", () => {
		const path = brandFile(
			"list",
			{ counter_copy: "brand-9.counter.copy.json" },
			{ "brand-9.counter.copy.json": JSON.stringify(PACK) },
		);
		expect(
			run(["--config", path, "--list", "--counter-root", counter]),
		).toContain("brand-9 staff");
		expect(
			failure([
				"--config",
				path,
				"--list",
				"--counter-root",
				join(work, "no-such-counter"),
			]),
		).toContain("the counter's copy pack cannot be checked");
	}, 60_000);

	it("refuses a counter pack in a customer row before any catalogue is read", () => {
		const folder = join(work, "customer-row");
		mkdirSync(folder, { recursive: true });
		const path = join(folder, "brand-9.json");
		writeFileSync(
			path,
			JSON.stringify({
				brand: "brand-9",
				mini_apps: [
					{
						...row("customer", { counter_copy: PACK }),
						brand_key: undefined,
					},
				],
			}),
		);
		expect(failure(["--config", path, "--list"])).toContain(
			"row 1: theme.counter_copy belongs to the staff row",
		);
	}, 60_000);
});
