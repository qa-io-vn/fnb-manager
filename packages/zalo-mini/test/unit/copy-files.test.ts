import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	COPY_FILE_MAX_BYTES,
	catalogFolders,
	defaultAppRoot,
	loadAppCatalogs,
	resolveCopyFiles,
} from "../../src/app-config/copy-files";
import {
	AppConfigError,
	parseMiniAppConfiguration,
	readAppConfig,
} from "../../src/app-config/index";
import {
	loadMiniAppConfig,
	miniAppCopy,
	miniAppSettings,
} from "../../src/vite/index";

// Test design (ISTQB) for the files of a copy pack (ADR-077), on folders made for the test (integration of the command
// line, the file reader, the validator and the build's check):
// - equivalence partitions of `theme.copy`: absent, inline, a file beside the configuration, a file that is missing,
//   not JSON, too large, or reached through a link that leaves the folder;
// - decision table of the command: the pack is valid or not x --list or one app's file; the app's catalogues come from
//   --app-root or from this workspace;
// - use case: a brand file with a pack next to it becomes a generated app-config.json that holds the pack, which the
//   build embeds whole with ordering and without the ordering texts otherwise;
// - error guessing: a byte order mark, a catalogue key defined twice, a folder that only looks like a catalogue;
// - regression: a configuration without a pack is left exactly as it was and reads no catalogue.

const packageRoot = join(import.meta.dirname, "..", "..");
const work = mkdtempSync(join(tmpdir(), "fnb-copy-files-"));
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

function miniAppRow(
	kind: "staff" | "customer",
	theme: Record<string, unknown> | null,
) {
	return {
		kind,
		title: kind === "staff" ? "Nhân viên Quán Thử Chín" : "Quán Thử Chín",
		header_title_vi: "Quán Thử Chín",
		header_title_en: "Test Shop Nine",
		header_color_light: "#F3F5F8",
		header_color_dark: "#0F1626",
		text_color_light: "black",
		text_color_dark: "white",
		...(theme === null
			? {}
			: { theme: { light: PALETTE, dark: DARK, ...theme } }),
	};
}

/** A folder with a brand file in the owner's format: the brand on top, one staff and one customer row. */
function brandFolder(
	name: string,
	customerTheme: Record<string, unknown> | null,
	files: Readonly<Record<string, string>> = {},
): string {
	const folder = join(work, name);
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		join(folder, "brand-9.json"),
		JSON.stringify({
			brand: "brand-9",
			name: "Quán Thử Chín",
			mini_apps: [
				miniAppRow("staff", {}),
				miniAppRow("customer", customerTheme),
			],
		}),
	);
	for (const [file, content] of Object.entries(files)) {
		writeFileSync(join(folder, file), content);
	}
	return join(folder, "brand-9.json");
}

/** An app folder with a first-load catalogue and an ordering one, as the customer app keeps them. */
function appFolder(name: string): string {
	const root = join(work, name);
	const write = (folder: string, vi: object, en: object) => {
		mkdirSync(join(root, folder), { recursive: true });
		writeFileSync(join(root, folder, "vi.json"), JSON.stringify(vi));
		writeFileSync(join(root, folder, "en.json"), JSON.stringify(en));
	};
	write(
		"src/i18n",
		{ "home.hello": "Xin chào!", "home.helloName": "Xin chào, {name}!" },
		{ "home.hello": "Hello!", "home.helloName": "Hello, {name}!" },
	);
	write(
		"src/ordering/i18n",
		{ "order.ready": "Món xong ở {table}" },
		{ "order.ready": "Ready at {table}" },
	);
	// a folder named i18n with one language only, and a catalogue under node_modules: neither is a catalogue of the app
	mkdirSync(join(root, "src", "half", "i18n"), { recursive: true });
	writeFileSync(join(root, "src", "half", "i18n", "vi.json"), "{}");
	mkdirSync(join(root, "src", "node_modules", "x", "i18n"), {
		recursive: true,
	});
	writeFileSync(
		join(root, "src", "node_modules", "x", "i18n", "vi.json"),
		"{}",
	);
	writeFileSync(
		join(root, "src", "node_modules", "x", "i18n", "en.json"),
		"{}",
	);
	return root;
}

const app = appFolder("app");
const PACK = {
	vi: {
		"home.hello": "Quán thử chín chào bạn!",
		"order.ready": "Món của bạn ở {table}!",
		"session.retry": "Thử lần nữa",
	},
	en: { "home.helloName": "Test nine says hi, {name}!" },
};

function resolved(path: string): unknown {
	return resolveCopyFiles(JSON.parse(readFileSync(path, "utf8")), path);
}

describe("the copy file a brand file names", () => {
	it("is read from beside the brand file and takes the place of its name", () => {
		const path = brandFolder(
			"beside",
			{ copy: "brand-9.copy.json" },
			{ "brand-9.copy.json": JSON.stringify(PACK) },
		);
		const rows = parseMiniAppConfiguration(resolved(path));
		expect(rows[1]?.theme?.copy).toEqual({ vi: PACK.vi, en: PACK.en });
		// the staff row names no pack and keeps none
		expect(rows[0]?.theme).not.toHaveProperty("copy");
	});

	it("is read past an editor's byte order mark", () => {
		const path = brandFolder(
			"bom",
			{ copy: "brand-9.copy.json" },
			{
				"brand-9.copy.json": `${String.fromCodePoint(0xfeff)}${JSON.stringify(PACK)}`,
			},
		);
		expect(parseMiniAppConfiguration(resolved(path))[1]?.theme?.copy).toEqual({
			vi: PACK.vi,
			en: PACK.en,
		});
	});

	it.each([
		["is missing", {}, "which is not beside the configuration file"],
		[
			"is not JSON",
			{ "brand-9.copy.json": "{ vi: " },
			"which is not valid JSON",
		],
		[
			"is too large",
			{
				"brand-9.copy.json": JSON.stringify({
					vi: { a: "x".repeat(COPY_FILE_MAX_BYTES) },
				}),
			},
			`which is larger than ${COPY_FILE_MAX_BYTES} bytes`,
		],
	])(
		"is refused when it %s, naming the row and the file",
		(_name, files, message) => {
			const path = brandFolder(
				`bad-${_name.replaceAll(" ", "-")}`,
				{ copy: "brand-9.copy.json" },
				files as Record<string, string>,
			);
			expect(() => resolved(path)).toThrow(AppConfigError);
			expect(() => resolved(path)).toThrow(
				`row 2: theme.copy names brand-9.copy.json, ${message}`,
			);
		},
	);

	it("is refused when a link leads it outside the brand file's folder", (context) => {
		const outside = join(work, "outside");
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.json"), JSON.stringify(PACK));
		const path = brandFolder("link", { copy: "brand-9.copy.json" });
		try {
			symlinkSync(
				join(outside, "secret.json"),
				join(work, "link", "brand-9.copy.json"),
				"file",
			);
		} catch {
			// this machine does not let the test make a link (Windows without the privilege)
			context.skip();
			return;
		}
		expect(() => resolved(path)).toThrow(
			"which leads outside the folder of the configuration file",
		);
	});

	it("leaves a name with a folder in it to the validator, which refuses it without reading anything", () => {
		const path = brandFolder(
			"traversal",
			{ copy: "../beside/brand-9.copy.json" },
			{},
		);
		const configuration = resolved(path);
		expect(() => parseMiniAppConfiguration(configuration)).toThrow(
			"row 2: theme.copy must name a JSON file beside the brand file",
		);
	});

	it("leaves a configuration without a pack, or with an inline one, as it was (regression)", () => {
		const plain = brandFolder("plain", {});
		const before = JSON.parse(readFileSync(plain, "utf8"));
		expect(resolved(plain)).toEqual(before);
		const inline = brandFolder("inline", { copy: PACK });
		expect(resolved(inline)).toEqual(JSON.parse(readFileSync(inline, "utf8")));
		expect(resolveCopyFiles({ no: "rows" }, plain)).toEqual({ no: "rows" });
	});
});

describe("the catalogues of an app", () => {
	it("are every folder named i18n under src with both languages, merged over the shared messages", () => {
		expect(catalogFolders(app)).toEqual(["src/i18n", "src/ordering/i18n"]);
		const catalogs = loadAppCatalogs(app);
		expect(catalogs.vi["home.hello"]).toBe("Xin chào!");
		expect(catalogs.en["order.ready"]).toBe("Ready at {table}");
		// a message of this package's shared catalogue
		expect(catalogs.vi["session.retry"]).toBe("Thử lại");
		expect(catalogs.en["session.retry"]).toBe("Try again");
	});

	it("leave out the folders a build does not carry", () => {
		const carried = loadAppCatalogs(app, { without: ["src/ordering/i18n"] });
		expect(carried.vi).toHaveProperty(["home.hello"]);
		expect(carried.vi).not.toHaveProperty(["order.ready"]);
	});

	it("refuse a key that two catalogues define, as the apps do", () => {
		const twice = appFolder("twice");
		mkdirSync(join(twice, "src", "more", "i18n"), { recursive: true });
		for (const language of ["vi", "en"]) {
			writeFileSync(
				join(twice, "src", "more", "i18n", `${language}.json`),
				JSON.stringify({ "home.hello": "Lần hai" }),
			);
		}
		expect(() => loadAppCatalogs(twice)).toThrow(
			"message key home.hello is defined twice",
		);
	});

	it("are found for the two Mini Apps of this workspace", () => {
		expect(defaultAppRoot("customer").replaceAll("\\", "/")).toMatch(
			/\/apps\/zalo-customer$/,
		);
		expect(defaultAppRoot("staff").replaceAll("\\", "/")).toMatch(
			/\/apps\/zalo-staff$/,
		);
	});
});

describe("the build's copy pack", () => {
	const settings = (file: string) =>
		miniAppSettings({ MINI_APP_CONFIG: file }, "build", work);

	function generated(name: string, copy: unknown): string {
		const path = brandFolder(name, copy === undefined ? {} : { copy });
		const [, customer] = parseMiniAppConfiguration(resolved(path));
		if (customer === undefined) throw new Error("no customer row");
		const out = join(work, `${name}.app-config.json`);
		writeFileSync(
			out,
			JSON.stringify({
				app: {
					title: customer.title,
					headerTitle: {
						vi: customer.header_title_vi,
						en: customer.header_title_en,
					},
					headerColor: {
						light: customer.header_color_light,
						dark: customer.header_color_dark,
					},
					textColor: {
						light: customer.text_color_light,
						dark: customer.text_color_dark,
					},
				},
				listCSS: [],
				listSyncJS: [],
				listAsyncJS: [],
				theme: customer.theme,
			}),
		);
		return out;
	}

	it("is the whole pack with ordering, and without the ordering texts otherwise", () => {
		const config = loadMiniAppConfig(
			settings(generated("build", PACK)),
			"customer",
		);
		expect(miniAppCopy(config, app)).toEqual({ vi: PACK.vi, en: PACK.en });
		expect(miniAppCopy(config, app, ["src/ordering/i18n"])).toEqual({
			vi: {
				"home.hello": "Quán thử chín chào bạn!",
				"session.retry": "Thử lần nữa",
			},
			en: PACK.en,
		});
	});

	it("is nothing when the build carries none of its texts", () => {
		const config = loadMiniAppConfig(
			settings(
				generated("ordering-only", { vi: { "order.ready": "Ở {table}!" } }),
			),
			"customer",
		);
		expect(miniAppCopy(config, app, ["src/ordering/i18n"])).toBeNull();
	});

	it("fails the build for a key the app does not have, even in a catalogue the build does not carry", () => {
		const config = loadMiniAppConfig(
			settings(generated("unknown", { vi: { "order.gone": "Chào" } })),
			"customer",
		);
		expect(() => miniAppCopy(config, app, ["src/ordering/i18n"])).toThrow(
			'theme.copy.vi "order.gone" is not a message of the app',
		);
	});

	it("fails the build for other placeholders than the app's", () => {
		const config = loadMiniAppConfig(
			settings(
				generated("placeholders", { vi: { "order.ready": "Ở {ban}!" } }),
			),
			"customer",
		);
		expect(() => miniAppCopy(config, app)).toThrow(
			'theme.copy.vi "order.ready" must keep the placeholders of the app\'s text ({table}); it has {ban}',
		);
	});

	it("reads no catalogue for a brand without a pack (regression)", () => {
		const config = loadMiniAppConfig(
			settings(generated("no-pack", undefined)),
			"customer",
		);
		// a folder that does not exist would fail any read
		expect(miniAppCopy(config, join(work, "no-such-app"))).toBeNull();
	});

	it("reads the synthetic brand-3's pack from its file beside the synthetic configuration", () => {
		const config = loadMiniAppConfig(
			{ ...miniAppSettings({}, "build", work), brand: "brand-3" },
			"customer",
		);
		const copy = config.theme?.copy;
		expect(typeof copy).toBe("object");
		expect((copy as { vi: Record<string, string> }).vi["home.hello"]).toBe(
			"Quán mẫu ba chào bạn!",
		);
		expect(config.theme?.copy_rules).toEqual({ no_emoji: true });
		// the two other synthetic brands have none
		for (const brand of ["brand-1", "brand-2"]) {
			const other = loadMiniAppConfig(
				{ ...miniAppSettings({}, "build", work), brand },
				"customer",
			);
			expect(other.theme?.copy).toBeUndefined();
		}
	});
});

describe("app-config command with a copy pack", () => {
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

	it("writes the customer file of a brand file with the pack inside, the brand taken from the file", () => {
		const path = brandFolder(
			"cli-ok",
			{ copy: "brand-9.copy.json", copy_rules: { no_emoji: true } },
			{ "brand-9.copy.json": JSON.stringify(PACK) },
		);
		const out = join(work, "cli-ok.out.json");
		expect(
			run([
				"--config",
				path,
				"--app",
				"customer",
				"--app-root",
				app,
				"--out",
				out,
			]),
		).toContain("app-config: wrote the customer app-config.json of brand-9");
		const config = readAppConfig(JSON.parse(readFileSync(out, "utf8")));
		expect(config.theme?.copy).toEqual({ vi: PACK.vi, en: PACK.en });
		expect(miniAppCopy(config, app)).toEqual({ vi: PACK.vi, en: PACK.en });
		// the staff row has no pack: its file is written without the app's catalogues being needed
		const staffOut = join(work, "cli-ok.staff.json");
		run([
			"--config",
			path,
			"--app",
			"staff",
			"--app-root",
			join(work, "no-such-app"),
			"--out",
			staffOut,
		]);
		expect(
			readAppConfig(JSON.parse(readFileSync(staffOut, "utf8"))).theme?.copy,
		).toBeUndefined();
	}, 60_000);

	it("fails with one line a problem, each naming the brand, the app, the language and the key", () => {
		const path = brandFolder(
			"cli-bad",
			{ copy: "brand-9.copy.json" },
			{
				"brand-9.copy.json": JSON.stringify({
					vi: { "home.gone": "Chào", "order.ready": "Xong rồi" },
					en: { "home.helloName": "Hi {who}" },
				}),
			},
		);
		const out = join(work, "cli-bad.out.json");
		const stderr = failure([
			"--config",
			path,
			"--app",
			"customer",
			"--app-root",
			app,
			"--out",
			out,
		]);
		expect(stderr.trim().split(/\r?\n/)).toEqual([
			'app-config: brand-9 customer: theme.copy.vi "home.gone" is not a message of the app',
			'app-config: brand-9 customer: theme.copy.vi "order.ready" must keep the placeholders of the app\'s text ({table}); it has none',
			'app-config: brand-9 customer: theme.copy.en "home.helloName" must keep the placeholders of the app\'s text ({name}); it has {who}',
		]);
		expect(() => readFileSync(out, "utf8")).toThrow();
		// --list checks every row's pack too
		expect(
			failure([
				"--config",
				path,
				"--list",
				"--app",
				"customer",
				"--app-root",
				app,
			]),
		).toContain('theme.copy.vi "home.gone" is not a message of the app');
	}, 60_000);

	it("fails for a text that may not be shown, before any catalogue is read", () => {
		const path = brandFolder(
			"cli-markup",
			{ copy: "brand-9.copy.json" },
			{
				"brand-9.copy.json": JSON.stringify({
					vi: { "home.hello": "<b>Chào</b>" },
					fr: {},
				}),
			},
		);
		const stderr = failure(["--config", path, "--list"]);
		expect(stderr).toContain(
			"row 2: theme.copy has unknown languages: fr (it takes vi and en)",
		);
		expect(stderr).toContain(
			'row 2: theme.copy.vi "home.hello" must not hold <, > or a backtick',
		);
	}, 60_000);

	it("says so when a pack cannot be checked because the app's folder is not there", () => {
		const path = brandFolder(
			"cli-no-app",
			{ copy: "brand-9.copy.json" },
			{ "brand-9.copy.json": JSON.stringify(PACK) },
		);
		expect(
			failure([
				"--config",
				path,
				"--app",
				"customer",
				"--app-root",
				join(work, "no-such-app"),
				"--out",
				join(work, "cli-no-app.out.json"),
			]),
		).toContain("the copy pack cannot be checked");
	}, 60_000);
});
