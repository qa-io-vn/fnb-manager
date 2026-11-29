import { describe, expect, it } from "vitest";
import {
	AppConfigError,
	appConfigJson,
	type BrandCopy,
	type BrandThemeRow,
	buildAppConfig,
	buildCopyOf,
	buildThemeOf,
	COPY_TEXT_MAX_LENGTH,
	copyCatalogProblems,
	copyTextProblems,
	copyWithin,
	EMPTY_COPY,
	isEmptyCopy,
	parseMiniAppConfiguration,
	readAppConfig,
	validateBrandThemeRow,
	validateCopyPack,
	validateCopyRules,
	validateMiniAppRow,
} from "../../src/app-config/index";

// Test design (ISTQB) for a brand's copy pack (ADR-077; the checks of a text and of a pack, apart from any file):
// - equivalence partitions of a text: plain words, a control character, markup, a link, a phone number, an emoji with
//   and without the no_emoji rule, a brace outside a placeholder; of a pack: no pack, an empty one, Vietnamese only,
//   English only, both, an unknown language, a language that is not an object, a text that is not a text;
// - boundary values: a text of 0, 1, 240 and 241 characters (counted after trimming, by character and not by UTF-16
//   unit); a digit run of 7 and of 8;
// - decision table of a text against the app's catalogue: the key is known or not x the placeholders are the same, one
//   is missing, one is extra, one is renamed (and the same ones in another order or repeated);
// - error guessing and security: markup and script through a pack, a key that names a prototype property, a file name
//   that tries to leave the folder, a hand-edited generated configuration, a pack too large to be a pack;
// - regression: a brand without a pack is validated and built exactly as before.

const CATALOGS = {
	vi: {
		"home.hello": "Xin chào!",
		"home.helloName": "Xin chào, {name}!",
		"stamps.left": "Còn {left} trên {total} dấu",
		"shell.close": "Đóng",
	},
	en: {
		"home.hello": "Hello!",
		"home.helloName": "Hello, {name}!",
		"stamps.left": "{left} of {total} stamps to go",
		"shell.close": "Close",
	},
} as const;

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
} as const;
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
} as const;

function theme(extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { light: PALETTE, dark: DARK, ...extra };
}

function row(extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		brand_key: "brand-9",
		kind: "customer",
		title: "Quán Thử Chín",
		header_title_vi: "Quán Thử Chín",
		header_title_en: "Test Shop Nine",
		header_color_light: "#F3F5F8",
		header_color_dark: "#0F1626",
		text_color_light: "black",
		text_color_dark: "white",
		theme: theme(extra),
	};
}

function packProblems(
	value: unknown,
	rules: { no_emoji?: boolean } = {},
): string[] {
	const problems: string[] = [];
	validateCopyPack(value, rules, problems);
	return problems;
}

function themeProblems(value: unknown): string[] {
	const problems: string[] = [];
	validateBrandThemeRow(value, problems);
	return problems;
}

/** A digit run of a given length, built here so that no phone-shaped literal sits in the source. */
function digits(count: number): string {
	return "0912345678".repeat(3).slice(0, count);
}

describe("a text of a copy pack, on its own", () => {
	it("accepts plain Vietnamese words with marks, punctuation and placeholders", () => {
		for (const text of [
			"Quán mẫu chào bạn!",
			"Còn {left} ly nữa, ly thứ {total} quán mời.",
			"Mở cửa 07:00–23:00 mỗi ngày",
			"Wi‑Fi của quán · mật khẩu ở quầy",
			"Quán ở TP.HCM, tầng 2",
			"A",
		]) {
			expect(copyTextProblems(text, { no_emoji: true }), text).toEqual([]);
		}
	});

	it.each([
		[0, false],
		[1, true],
		[COPY_TEXT_MAX_LENGTH, true],
		[COPY_TEXT_MAX_LENGTH + 1, false],
	])("of %i characters: accepted %s (boundary values)", (length, accepted) => {
		const problems = copyTextProblems("ạ".repeat(length), {});
		expect(problems.length === 0).toBe(accepted);
		if (!accepted) {
			expect(problems).toContain(
				`must be 1 to ${COPY_TEXT_MAX_LENGTH} characters`,
			);
		}
	});

	it("counts characters, not UTF-16 units, and trims before it counts", () => {
		// a letter outside the basic plane is one character though it takes two units
		const wide = "𝒜".repeat(COPY_TEXT_MAX_LENGTH);
		expect(wide.length).toBe(COPY_TEXT_MAX_LENGTH * 2);
		expect(copyTextProblems(wide, {})).toEqual([]);
		const padded = `   ${"a".repeat(COPY_TEXT_MAX_LENGTH)}   `;
		expect(packProblems({ vi: { "home.hello": padded } })).toEqual([]);
		expect(packProblems({ vi: { "home.hello": "   " } })).toEqual([
			`theme.copy.vi "home.hello" must be 1 to ${COPY_TEXT_MAX_LENGTH} characters`,
		]);
	});

	it.each([
		["a line break", "Dòng một\nDòng hai"],
		["a tab", "Cột\tmột"],
		["a NUL", `Chào${String.fromCodePoint(0)}bạn`],
		["an escape", `Chào${String.fromCodePoint(27)}[31m`],
		["a right-to-left override", `Chào ${String.fromCodePoint(0x202e)}nạb`],
		["a line separator", `Chào${String.fromCodePoint(0x2028)}bạn`],
	])("refuses %s", (_name, text) => {
		expect(copyTextProblems(text, {})).toContain(
			"must not hold a control character or a line break",
		);
	});

	it.each([
		["<b>Chào</b>"],
		["Chào <script>alert(1)</script>"],
		["a > b"],
		["Mã `rm -rf`"],
		["<img src=x onerror=alert(1)>"],
	])("refuses markup: %s", (text) => {
		expect(copyTextProblems(text, {})).toContain(
			"must not hold <, > or a backtick",
		);
	});

	it.each([
		["https://quan-mau.example"],
		["Xem ở zalo://qr"],
		["Vào www.quan-mau.example nhé"],
		["WWW.QUANMAU.VN"],
		["Ghé quanmau.vn"],
		["Xem quan-mau.com/thuc-don"],
		["dat.ban.quanmau.com.vn"],
		["Nhắn zalo.me"],
	])("refuses a link or a web address: %s", (text) => {
		expect(copyTextProblems(text, {})).toContain(
			"must not hold a link or a web address",
		);
	});

	it("does not mistake an abbreviation, a time or a sentence end for a web address", () => {
		for (const text of [
			"Quán ở TP.HCM",
			"v.v. và còn nữa",
			"Mở cửa 7.30 sáng",
			"Xong rồi. Mời bạn",
			"Tỉ lệ 1:1",
		]) {
			expect(copyTextProblems(text, {}), text).toEqual([]);
		}
	});

	it.each([
		[7, true],
		[8, false],
		[10, false],
	])("a run of %i digits: accepted %s (boundary values)", (count, accepted) => {
		const problems = copyTextProblems(`Gọi ${digits(count)} nhé`, {});
		expect(problems.length === 0).toBe(accepted);
	});

	it("refuses a phone number however it is spaced, and lets dates of a few digits and hours through", () => {
		const prefix = digits(4);
		for (const text of [
			`${prefix} ${digits(3)} ${digits(3)}`,
			`${prefix}.${digits(3)}.${digits(3)}`,
			`(${digits(3)}) ${prefix}-${prefix}`,
			`+${digits(11)}`,
		]) {
			expect(copyTextProblems(text, {}), text).toEqual([
				"must not hold a phone number (8 digits or more)",
			]);
		}
		for (const text of ["07:00–23:00", "Ly thứ 10", "Bàn 12, tầng 2, 3 người"])
			expect(copyTextProblems(text, {}), text).toEqual([]);
	});

	it("refuses an emoji only when the brand sets no_emoji (decision table)", () => {
		const cases: ReadonlyArray<
			readonly [string, boolean | undefined, boolean]
		> = [
			["Chào bạn ☕", true, false],
			["Chào bạn ☕", false, true],
			["Chào bạn ☕", undefined, true],
			["Chào bạn 😀", true, false],
			["Yêu quán ♥", true, false],
			["Chào bạn", true, true],
			["Ly số 10", true, true],
		];
		for (const [text, noEmoji, accepted] of cases) {
			const problems = copyTextProblems(
				text,
				noEmoji === undefined ? {} : { no_emoji: noEmoji },
			);
			expect(problems.length === 0, `${text} ${String(noEmoji)}`).toBe(
				accepted,
			);
		}
	});

	it("refuses a brace that is not a placeholder", () => {
		for (const text of ["Chào { name}", "Chào {name", "Chào name}", "{}"]) {
			expect(copyTextProblems(text, {}), text).toEqual([
				"has a brace outside a {placeholder}",
			]);
		}
		expect(copyTextProblems("Chào {name}, {name}!", {})).toEqual([]);
	});
});

describe("a copy pack, on its own", () => {
	it("accepts no language, one language or both, and answers both languages", () => {
		expect(validateCopyPack({}, {}, [])).toEqual(EMPTY_COPY);
		expect(validateCopyPack({ vi: {}, en: null }, {}, [])).toEqual(EMPTY_COPY);
		expect(
			validateCopyPack({ en: { "home.hello": "Hi there!" } }, {}, []),
		).toEqual({ vi: {}, en: { "home.hello": "Hi there!" } });
		expect(
			validateCopyPack(
				{ vi: { "home.hello": "  Chào nha!  " }, en: { "home.hello": "Hi!" } },
				{},
				[],
			),
		).toEqual({
			vi: { "home.hello": "Chào nha!" },
			en: { "home.hello": "Hi!" },
		});
		expect(isEmptyCopy(EMPTY_COPY)).toBe(true);
		expect(isEmptyCopy({ vi: {}, en: { a: "b" } })).toBe(false);
	});

	it("refuses an unknown language, naming it", () => {
		expect(
			packProblems({ vi: {}, fr: { "home.hello": "Salut" }, zh: {} }),
		).toEqual([
			"theme.copy has unknown languages: fr, zh (it takes vi and en)",
		]);
	});

	it.each([
		["a list", []],
		["a number", 7],
		["a text that is no file name", true],
	])("refuses %s in place of a pack", (_name, value) => {
		expect(packProblems(value)).toEqual([
			'theme.copy must be the name of a JSON file beside the brand file, or an object such as {"vi": {…}, "en": {…}}',
		]);
	});

	it("refuses a language that is not an object and a text that is not a text, naming the key", () => {
		expect(packProblems({ vi: "Chào" })).toEqual([
			"theme.copy.vi must be an object of key and text",
		]);
		expect(
			packProblems({
				vi: { "home.hello": 5, "home.helloName": ["Chào {name}"] },
				en: { "home.hello": { text: "Hi" } },
			}),
		).toEqual([
			'theme.copy.vi "home.hello" must be a text',
			'theme.copy.vi "home.helloName" must be a text',
			'theme.copy.en "home.hello" must be a text',
		]);
	});

	it("names the language and the key of every text it refuses, and returns no pack", () => {
		const problems: string[] = [];
		const pack = validateCopyPack(
			{
				vi: {
					"home.hello": "<b>Chào</b>",
					"shell.close": "Xem quanmau.vn",
				},
				en: { "home.hello": `Call ${digits(9)}` },
			},
			{},
			problems,
		);
		expect(pack).toBeNull();
		expect(problems).toEqual([
			'theme.copy.vi "home.hello" must not hold <, > or a backtick',
			'theme.copy.vi "shell.close" must not hold a link or a web address',
			'theme.copy.en "home.hello" must not hold a phone number (8 digits or more)',
		]);
	});

	it("refuses a key that is not a message key, a prototype's name among them", () => {
		const hostile = JSON.parse(
			'{"vi": {"__proto__": "Chào", "constructor": "Chào", "a b": "Chào", "": "Chào", "<x>": "Chào"}}',
		);
		const problems = packProblems(hostile);
		expect(problems).toContain(
			'theme.copy.vi "__proto__" is not a message key',
		);
		expect(problems).toContain('theme.copy.vi "a b" is not a message key');
		expect(problems).toContain('theme.copy.vi "" is not a message key');
		expect(problems).toContain('theme.copy.vi "<x>" is not a message key');
		// "constructor" is shaped like a key: the catalogue check refuses it, with an own-property lookup
		expect(
			copyCatalogProblems({ vi: { constructor: "Chào" }, en: {} }, CATALOGS),
		).toEqual(['theme.copy.vi "constructor" is not a message of the app']);
	});

	it("refuses a pack with more texts than a pack ever has", () => {
		const many = Object.fromEntries(
			Array.from({ length: 1001 }, (_unused, index) => [`k.${index}`, "Chào"]),
		);
		expect(packProblems({ vi: many })).toEqual([
			"theme.copy holds more than 1000 texts",
		]);
	});

	it("checks copy_rules: an unknown field and a value that is not true or false", () => {
		const problems: string[] = [];
		expect(validateCopyRules(undefined, problems)).toBeUndefined();
		expect(validateCopyRules({}, problems)).toEqual({});
		expect(validateCopyRules({ no_emoji: true }, problems)).toEqual({
			no_emoji: true,
		});
		expect(problems).toEqual([]);
		validateCopyRules({ no_emoji: "yes", no_links: true }, problems);
		validateCopyRules("strict", problems);
		expect(problems).toEqual([
			"theme.copy_rules has unknown fields: no_links",
			"theme.copy_rules.no_emoji must be true or false",
			"theme.copy_rules must be an object",
		]);
	});
});

describe("a copy pack against the app's catalogue (decision table)", () => {
	const pack = (vi: Record<string, string>, en: Record<string, string> = {}) =>
		({ vi, en }) satisfies BrandCopy;

	it("accepts a known key with the same placeholders, in any order and repeated", () => {
		expect(
			copyCatalogProblems(
				pack(
					{
						"home.hello": "Quán mẫu chào bạn!",
						"home.helloName": "{name} ơi, {name} vào đi!",
						"stamps.left": "Đủ {total} dấu là có quà, còn {left} thôi",
					},
					{ "stamps.left": "{total} stamps make a gift: {left} to go" },
				),
				CATALOGS,
			),
		).toEqual([]);
	});

	it("refuses a key the app does not have, in the language it was given for", () => {
		expect(
			copyCatalogProblems(
				pack({ "home.gone": "Chào" }, { "home.hello": "Hi", nope: "Hi" }),
				CATALOGS,
			),
		).toEqual([
			'theme.copy.vi "home.gone" is not a message of the app',
			'theme.copy.en "nope" is not a message of the app',
		]);
	});

	it.each([
		[
			"a missing placeholder",
			"stamps.left",
			"Còn {left} dấu",
			"({left}, {total}); it has {left}",
		],
		[
			"an extra placeholder",
			"home.helloName",
			"Chào {name} ở {table}",
			"({name}); it has {name}, {table}",
		],
		[
			"a renamed placeholder",
			"home.helloName",
			"Chào {ten}",
			"({name}); it has {ten}",
		],
		[
			"a placeholder where the app has none",
			"home.hello",
			"Chào {name}",
			"(none); it has {name}",
		],
		[
			"no placeholder where the app has one",
			"home.helloName",
			"Chào bạn",
			"({name}); it has none",
		],
	])("refuses %s", (_name, key, text, detail) => {
		expect(copyCatalogProblems(pack({ [key]: text }), CATALOGS)).toEqual([
			`theme.copy.vi "${key}" must keep the placeholders of the app's text ${detail}`,
		]);
	});

	it("keeps only the texts of the catalogues a build carries", () => {
		const whole = pack(
			{ "home.hello": "Chào nha", "shell.close": "Đóng lại" },
			{ "home.hello": "Hi" },
		);
		expect(
			copyWithin(whole, {
				vi: { "shell.close": "Đóng" },
				en: { "shell.close": "Close" },
			}),
		).toEqual({ vi: { "shell.close": "Đóng lại" }, en: {} });
		expect(copyWithin(whole, CATALOGS)).toEqual(whole);
	});
});

describe("theme.copy in a brand's row", () => {
	it("keeps a valid pack, trimmed, with its rules", () => {
		const problems: string[] = [];
		const validated = validateBrandThemeRow(
			theme({
				copy: { vi: { "home.hello": " Chào nha! " } },
				copy_rules: { no_emoji: true },
			}),
			problems,
		) as BrandThemeRow;
		expect(problems).toEqual([]);
		expect(validated.copy).toEqual({
			vi: { "home.hello": "Chào nha!" },
			en: {},
		});
		expect(validated.copy_rules).toEqual({ no_emoji: true });
	});

	it("applies no_emoji to the pack of the same theme", () => {
		const copy = { vi: { "home.hello": "Chào ☕" } };
		expect(themeProblems(theme({ copy }))).toEqual([]);
		expect(
			themeProblems(theme({ copy, copy_rules: { no_emoji: true } })),
		).toEqual([
			'theme.copy.vi "home.hello" must not hold an emoji (copy_rules.no_emoji)',
		]);
	});

	it("keeps the name of a file beside the brand file as it is", () => {
		const validated = validateBrandThemeRow(
			theme({ copy: "brand-9.copy.json" }),
			[],
		) as BrandThemeRow;
		expect(validated.copy).toBe("brand-9.copy.json");
	});

	it.each([
		["../brand-9.copy.json"],
		["..\\brand-9.copy.json"],
		["copy/brand-9.copy.json"],
		["/etc/brand-9.copy.json"],
		["C:\\brand-9.copy.json"],
		["brand-9.copy.txt"],
		[".hidden.json"],
		["brand 9.json"],
		[""],
	])(
		"refuses the file name %j (it could name something outside the folder, or no JSON file)",
		(name) => {
			expect(themeProblems(theme({ copy: name }))).toEqual([
				"theme.copy must name a JSON file beside the brand file (a file name such as brand-1.copy.json, without a folder)",
			]);
		},
	);

	it("treats a null copy and null rules like absent ones, and refuses nothing else of the theme", () => {
		const validated = validateBrandThemeRow(
			theme({ copy: null, copy_rules: null }),
			[],
		) as BrandThemeRow;
		expect(validated.copy).toBeUndefined();
		expect(validated.copy_rules).toBeUndefined();
	});
});

describe("the pack in a generated app-config.json and in the build", () => {
	const copy = {
		vi: { "home.hello": "Quán thử chín chào bạn!" },
		en: { "home.hello": "Test nine says hi!" },
	};

	it("is written into the generated file and read back the same", () => {
		const config = buildAppConfig(validateMiniAppRow(row({ copy })));
		const read = readAppConfig(JSON.parse(appConfigJson(config)));
		expect(read.theme?.copy).toEqual(copy);
		expect(buildCopyOf(read, CATALOGS)).toEqual(copy);
		// the pack never rides in the theme the screens style themselves with
		expect(buildThemeOf(read)).not.toHaveProperty("copy");
	});

	it("is checked again when the generated file is read: a hand-edited pack with markup is refused", () => {
		const generated = JSON.parse(
			appConfigJson(buildAppConfig(validateMiniAppRow(row({ copy })))),
		);
		generated.theme.copy.vi["home.hello"] = "<img src=x onerror=alert(1)>";
		expect(() => readAppConfig(generated)).toThrow(
			'theme.copy.vi "home.hello" must not hold <, > or a backtick',
		);
	});

	it("is checked against the catalogues by the build: an unknown key or other placeholders fail it", () => {
		const unknown = buildAppConfig(
			validateMiniAppRow(row({ copy: { vi: { "home.gone": "Chào" } } })),
		);
		expect(() => buildCopyOf(unknown, CATALOGS)).toThrow(
			'theme.copy.vi "home.gone" is not a message of the app',
		);
		const renamed = buildAppConfig(
			validateMiniAppRow(
				row({ copy: { en: { "home.helloName": "Hi {who}" } } }),
			),
		);
		expect(() => buildCopyOf(renamed, CATALOGS)).toThrow(AppConfigError);
	});

	it("refuses a pack still named by its file: the command writes the pack itself", () => {
		const named = buildAppConfig(
			validateMiniAppRow(row({ copy: "brand-9.copy.json" })),
		);
		expect(() => buildCopyOf(named, CATALOGS)).toThrow(
			"theme.copy names the file brand-9.copy.json",
		);
	});

	it("is nothing for a brand without a pack or with an empty one (regression)", () => {
		const plain = validateMiniAppRow(row());
		expect(plain.theme).not.toHaveProperty("copy");
		expect(plain.theme).not.toHaveProperty("copy_rules");
		expect(buildCopyOf(buildAppConfig(plain), CATALOGS)).toBeNull();
		const empty = buildAppConfig(validateMiniAppRow(row({ copy: { vi: {} } })));
		expect(buildCopyOf(empty, CATALOGS)).toBeNull();
		const themeless = { ...row() };
		delete themeless.theme;
		expect(
			buildCopyOf(buildAppConfig(validateMiniAppRow(themeless)), CATALOGS),
		).toBeNull();
	});
});

describe("a brand file as the configuration", () => {
	it("takes the top-level brand as the key of rows that name none, and ignores what it does not read", () => {
		const { brand_key: _unused, ...withoutKey } = row();
		const rows = parseMiniAppConfiguration({
			brand: "brand-9",
			name: "Quán Thử Chín",
			stores: ["00000000-0000-4000-8000-000000000009"],
			mini_apps: [
				{ ...withoutKey, id: "1234" },
				{ ...withoutKey, kind: "staff", brand_key: "brand-8" },
			],
		});
		expect(rows.map((entry) => `${entry.brand_key} ${entry.kind}`)).toEqual([
			"brand-9 customer",
			"brand-8 staff",
		]);
		expect(rows[0]).not.toHaveProperty("id");
	});

	it("still needs a brand key when the file names no brand", () => {
		const { brand_key: _unused, ...withoutKey } = row();
		expect(() =>
			parseMiniAppConfiguration({ mini_apps: [withoutKey] }),
		).toThrow("row 1: brand_key is required");
	});
});
