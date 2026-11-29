import {
	type Catalog,
	LANGUAGES,
	type Language,
	placeholderNames,
} from "../i18n/translate.ts";

// A brand's own words for its Mini Apps (the "voice pack", ADR-077): a small set of texts that replace the app's
// neutral ones, key by key and language by language. It lives with the brand's configuration (inline in `theme.copy`,
// or as a JSON file beside the brand file that `theme.copy` names), never in this repository. Everything here is pure:
// the checks of a text on its own, and the checks against the app's catalogues (the key exists and the placeholders
// are the same). Reading files is `copy-files.ts`, for the command line and the build only.

/** The longest text of a pack, in characters after trimming. */
export const COPY_TEXT_MAX_LENGTH = 240;
/** A pack is a few dozen lines; a larger one is a mistake (or an attempt to fill the bundle). */
export const COPY_MAX_TEXTS = 1000;
/** The file `theme.copy` may name: a plain JSON file name, so it can only sit beside the brand file. */
export const COPY_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.json$/;
/** A message key as the catalogues write them (`order.stage.serving_noTable`). */
export const COPY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

/**
 * Where a pack is written in a theme row, as its messages name it: `theme.copy` is the words of the row's own Mini App,
 * `theme.counter_copy` the words of the counter web app, which reads the staff row (ADR-066, ADR-077 point 8).
 */
export type CopyField = "theme.copy" | "theme.counter_copy";

/** A validated pack: both languages, each possibly empty. */
export type BrandCopy = Readonly<Record<Language, Catalog>>;

export interface CopyRules {
	/** True refuses emoji and pictographs (Unicode Extended_Pictographic) in every text. */
	readonly no_emoji?: boolean;
}

export const EMPTY_COPY: BrandCopy = { vi: {}, en: {} };

const CONTROL = /\p{Cc}/u;
// characters that reorder or break a line without being seen: the bidirectional overrides and isolates (U+202A to
// U+202E, U+2066 to U+2069) and the line and paragraph separators (U+2028, U+2029)
function hasInvisible(text: string): boolean {
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2066 && code <= 0x2069) ||
			code === 0x2028 ||
			code === 0x2029
		)
			return true;
	}
	return false;
}
const MARKUP = /[<>`]/;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const SCHEME = /:\/\//;
const WWW = /(^|[^\p{L}\p{N}])www\./iu;
// a bare domain: a label, a dot and a common top-level domain, not inside a longer word ("TP.HCM" is not one)
const DOMAIN =
	/(^|[^\p{L}\p{N}.-])[a-z0-9-]+(\.[a-z0-9-]+)*\.(vn|com|net|org|io|me|app|co|info|biz|shop|store|online|site|xyz|dev|link|page|asia|edu|gov|ly|gl|cc|tv)(?![\p{L}\p{N}-])/iu;
// a phone number: eight digits or more, with the spaces, dots, hyphens and brackets people write between them
const PHONE = /(?:\d[\s.()-]*){8,}/;
const PLACEHOLDER = /\{\w+\}/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What is wrong with one text of a pack, on its own (no catalogue needed); empty when it may be shown. */
export function copyTextProblems(text: string, rules: CopyRules): string[] {
	const problems: string[] = [];
	const length = [...text].length;
	if (length < 1 || length > COPY_TEXT_MAX_LENGTH) {
		problems.push(`must be 1 to ${COPY_TEXT_MAX_LENGTH} characters`);
	}
	if (CONTROL.test(text) || hasInvisible(text)) {
		problems.push("must not hold a control character or a line break");
	}
	if (MARKUP.test(text)) {
		problems.push("must not hold <, > or a backtick");
	}
	if (SCHEME.test(text) || WWW.test(text) || DOMAIN.test(text)) {
		problems.push("must not hold a link or a web address");
	}
	if (PHONE.test(text)) {
		problems.push("must not hold a phone number (8 digits or more)");
	}
	if (rules.no_emoji === true && PICTOGRAPH.test(text)) {
		problems.push("must not hold an emoji (copy_rules.no_emoji)");
	}
	if (/[{}]/.test(text.replace(PLACEHOLDER, ""))) {
		problems.push("has a brace outside a {placeholder}");
	}
	return problems;
}

/** Checks `theme.copy_rules`; an absent one is no rule. */
export function validateCopyRules(
	value: unknown,
	problems: string[],
): CopyRules | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isRecord(value)) {
		problems.push("theme.copy_rules must be an object");
		return undefined;
	}
	const unknown = Object.keys(value).filter((key) => key !== "no_emoji");
	if (unknown.length > 0) {
		problems.push(`theme.copy_rules has unknown fields: ${unknown.join(", ")}`);
	}
	const noEmoji = value.no_emoji;
	if (noEmoji === undefined || noEmoji === null) return {};
	if (typeof noEmoji !== "boolean") {
		problems.push("theme.copy_rules.no_emoji must be true or false");
		return {};
	}
	return { no_emoji: noEmoji };
}

/**
 * Checks a pack on its own and returns it with both languages and every text trimmed, or adds its problems (each names
 * the language and the key) and returns null. An unknown language is refused; a language left out is an empty one.
 */
export function validateCopyPack(
	value: unknown,
	rules: CopyRules,
	problems: string[],
	field: CopyField = "theme.copy",
): BrandCopy | null {
	if (!isRecord(value)) {
		problems.push(
			`${field} must be the name of a JSON file beside the brand file, or an object such as {"vi": {…}, "en": {…}}`,
		);
		return null;
	}
	const before = problems.length;
	const unknown = Object.keys(value).filter(
		(key) => !(LANGUAGES as readonly string[]).includes(key),
	);
	if (unknown.length > 0) {
		problems.push(
			`${field} has unknown languages: ${unknown.join(", ")} (it takes ${LANGUAGES.join(" and ")})`,
		);
	}
	const copy: Record<Language, Record<string, string>> = { vi: {}, en: {} };
	let texts = 0;
	for (const language of LANGUAGES) {
		const given = value[language];
		if (given === undefined || given === null) continue;
		if (!isRecord(given)) {
			problems.push(`${field}.${language} must be an object of key and text`);
			continue;
		}
		for (const [key, text] of Object.entries(given)) {
			texts += 1;
			const where = `${field}.${language} "${key.slice(0, 100)}"`;
			if (!COPY_KEY_PATTERN.test(key)) {
				problems.push(`${where} is not a message key`);
				continue;
			}
			if (typeof text !== "string") {
				problems.push(`${where} must be a text`);
				continue;
			}
			const trimmed = text.trim();
			const found = copyTextProblems(trimmed, rules);
			if (found.length > 0) {
				for (const problem of found) problems.push(`${where} ${problem}`);
				continue;
			}
			copy[language][key] = trimmed;
		}
	}
	if (texts > COPY_MAX_TEXTS) {
		problems.push(`${field} holds more than ${COPY_MAX_TEXTS} texts`);
	}
	return problems.length > before ? null : copy;
}

function braces(names: readonly string[]): string {
	return names.length === 0
		? "none"
		: names.map((name) => `{${name}}`).join(", ");
}

/**
 * What is wrong with a pack against the app's catalogues (the shared, app and feature messages merged): a key the app
 * does not have, or a text whose placeholders are not exactly the app's. Empty when every text can stand in.
 */
export function copyCatalogProblems(
	copy: BrandCopy,
	catalogs: Readonly<Record<Language, Catalog>>,
	field: CopyField = "theme.copy",
): string[] {
	const problems: string[] = [];
	for (const language of LANGUAGES) {
		const catalog = catalogs[language];
		for (const [key, text] of Object.entries(copy[language])) {
			const where = `${field}.${language} "${key}"`;
			if (!Object.hasOwn(catalog, key)) {
				problems.push(`${where} is not a message of the app`);
				continue;
			}
			const wanted = placeholderNames(catalog[key] ?? "");
			const given = placeholderNames(text);
			if (wanted.join(",") !== given.join(",")) {
				problems.push(
					`${where} must keep the placeholders of the app's text (${braces(wanted)}); it has ${braces(given)}`,
				);
			}
		}
	}
	return problems;
}

/** The texts of a pack whose key is in the given catalogues: what a build that carries only those catalogues embeds. */
export function copyWithin(
	copy: BrandCopy,
	catalogs: Readonly<Record<Language, Catalog>>,
): BrandCopy {
	const within = (language: Language): Catalog =>
		Object.fromEntries(
			Object.entries(copy[language]).filter(([key]) =>
				Object.hasOwn(catalogs[language], key),
			),
		);
	return { vi: within("vi"), en: within("en") };
}

/** Whether a pack replaces nothing. */
export function isEmptyCopy(copy: BrandCopy): boolean {
	return LANGUAGES.every(
		(language) => Object.keys(copy[language]).length === 0,
	);
}
