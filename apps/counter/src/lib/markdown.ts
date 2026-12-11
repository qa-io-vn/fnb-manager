/**
 * The Markdown the counter draws (the staff notice on the sign-in screen, which the owner writes on the management
 * site under Cài đặt → Pháp lý with a hint to use `##`, `-` and `**`): a small subset read into plain data, which the
 * screen turns into elements. Nothing here makes markup from text, so whatever the text holds (tags, scripts, image
 * syntax, a `javascript:` address) can only ever be drawn as text.
 *
 * - blocks, as the management site's preview reads them: headings (`#` to `######`, a line of hashes alone is a
 *   paragraph), bullet lists (`-`, `*`, `+`), numbered lists (`1.` or `1)`), paragraphs; a blank line ends a paragraph;
 * - a line break inside a paragraph stays a line break (the notice was drawn line for line before, and the staff Mini
 *   App draws it so);
 * - inlines: `**bold**` and `__bold__`, `*italic*` and `_italic_` (one inside the other too), `` `code` ``, a backslash
 *   before a mark to show the mark, and links: `[words](https://…)` is a link only for an `https` address with a host
 *   and no credentials; any other address leaves the words alone, and an image (`![words](…)`) leaves its words;
 * - the three marks the hint names read as the preview reads them. For bold that means the preview's own pattern
 *   first: two asterisks, any words without an asterisk (a space at either end included: `** bold **`), two
 *   asterisks. Only when that does not fit (an asterisk inside: nested marks) do the stricter rules below decide,
 *   under which a mark must touch its words;
 * - a link tells where it goes: its host is kept beside its words unless the words are that address themselves, so
 *   words that read as one address never open another unseen;
 * - the characters that turn the direction of text around (the bidirectional controls: overrides, embeddings,
 *   isolates, marks) are dropped before reading, so a notice is shown in the order it is stored;
 * - everything else (HTML, tables, quotes, rules) is text.
 *
 * It reads in one pass per nesting level: a mark with nothing to close it is remembered, so a long line of unclosed
 * marks costs no more than its length.
 */

/** An inline; `at` is where it starts in the text it was read from, which no other inline beside it shares. */
export type MarkdownInline =
	| { readonly kind: "text"; readonly at: number; readonly text: string }
	| { readonly kind: "break"; readonly at: number }
	| { readonly kind: "code"; readonly at: number; readonly text: string }
	| {
			readonly kind: "strong" | "emphasis";
			readonly at: number;
			readonly children: readonly MarkdownInline[];
	  }
	| {
			readonly kind: "link";
			readonly at: number;
			readonly href: string;
			readonly text: string;
			/** the host the link opens, to show beside its words; null when the words are that address themselves */
			readonly host: string | null;
	  };

export interface MarkdownListItem {
	readonly line: number;
	readonly inlines: readonly MarkdownInline[];
}

/** A block; `line` is the line of the text it starts on. */
export type MarkdownBlock =
	| {
			readonly kind: "heading";
			readonly line: number;
			readonly level: number;
			readonly inlines: readonly MarkdownInline[];
	  }
	| {
			readonly kind: "paragraph";
			readonly line: number;
			readonly inlines: readonly MarkdownInline[];
	  }
	| {
			readonly kind: "list";
			readonly line: number;
			readonly ordered: boolean;
			readonly start: number;
			readonly items: readonly MarkdownListItem[];
	  };

const MAX_HEADING_LEVEL = 6;
const MAX_ORDINAL_DIGITS = 9;
/** bold inside italic inside bold: deeper marks are drawn as they were typed */
export const MAX_NESTING = 3;
export const LINK_MAX_LENGTH = 2000;
const LINE_BREAK = /\r\n|\r|\n/;
const ESCAPABLE = "\\`*_{}[]()#+-.!>~|";
const WORD = /[\p{L}\p{N}]/u;
/**
 * The characters that change the direction text is shown in, whatever its letters: ALM, LRM and RLM, the embeddings
 * and overrides (LRE, RLE, PDF, LRO, RLO) and the isolates (LRI, RLI, FSI, PDI). A notice in Vietnamese or English
 * needs none of them, and one of them makes words read in another order than they are stored.
 */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** A text without the characters that turn its direction around. */
export function withoutDirectionControls(text: string): string {
	return text.replace(DIRECTION_CONTROLS, "");
}

/** The address a link may open: `https` only, with a host, without credentials; null for anything else. */
export function safeLinkOf(destination: string): string | null {
	if (destination.length > LINK_MAX_LENGTH) return null;
	if (!/^https:\/\/[^\s\\]+$/i.test(destination)) return null;
	// a control character is never part of an address a person meant
	for (const char of destination) {
		if ((char.codePointAt(0) ?? 0) < 0x20) return null;
	}
	try {
		const url = new URL(destination);
		if (
			url.protocol !== "https:" ||
			url.hostname === "" ||
			url.username !== "" ||
			url.password !== ""
		)
			return null;
		return url.href;
	} catch {
		return null;
	}
}

/**
 * The host a link opens, to show beside its words, or null when the words already are that address: the host alone,
 * or the address with or without its scheme (case and a slash at the end aside). `href` is an address safeLinkOf
 * accepts. The host and the address compared are the ones the browser will ask (an international name in its ASCII
 * form), never the ones typed, so a look-alike letter in the words or the address cannot pass for the host.
 */
export function hostToShow(words: string, href: string): string | null {
	const url = new URL(href);
	const host = url.hostname;
	const plain = (value: string) =>
		value.trim().toLowerCase().replace(/\/+$/, "");
	const said = plain(words);
	const address = plain(url.href);
	return said === host ||
		said === address ||
		said === address.slice("https://".length)
		? null
		: host;
}

function isSpace(char: string | undefined): boolean {
	return char === undefined || /\s/.test(char);
}

function isWord(char: string | undefined): boolean {
	return char !== undefined && WORD.test(char);
}

function runLength(text: string, at: number, mark: string): number {
	let end = at;
	while (text[end] === mark) end += 1;
	return end - at;
}

/** The marks with nothing left to close them, from where the reading stands to the end of the text. */
interface Unclosed {
	"*1": boolean;
	"*2": boolean;
	_1: boolean;
	_2: boolean;
	"`": boolean;
}

/**
 * The run that closes an opening of `size` marks: the first run after `from` that follows a character that is not a
 * space, is of the right size (the third mark of a run of three is left to the other pair), and, for an underscore, is
 * not inside a word. Answers where the closing marks start and where the run ends. Whether a run closes depends on
 * the run alone, so when none is found from one opening, none is there for any later one.
 */
function closingRun(
	text: string,
	from: number,
	mark: "*" | "_",
	size: 1 | 2,
): { readonly at: number; readonly end: number } | null {
	let index = text.indexOf(mark, from);
	while (index !== -1) {
		const length = runLength(text, index, mark);
		const end = index + length;
		const fits = size === 1 ? length === 1 || length === 3 : length >= 2;
		if (
			fits &&
			!isSpace(text[index - 1]) &&
			(mark === "*" || !isWord(text[end]))
		)
			return { at: end - size, end };
		index = text.indexOf(mark, end);
	}
	return null;
}

/** `[words](destination)` at a bracket: words without brackets, a destination without spaces or parentheses. */
function linkAt(
	text: string,
	at: number,
): {
	readonly words: string;
	readonly destination: string;
	readonly end: number;
} | null {
	let close = at + 1;
	while (close < text.length) {
		const char = text[close];
		if (char === "]") break;
		if (char === "[" || char === "\n") return null;
		close += 1;
	}
	if (close >= text.length || close === at + 1 || text[close + 1] !== "(")
		return null;
	let end = close + 2;
	while (end < text.length) {
		const char = text[end] as string;
		if (char === ")") break;
		if (char === "(" || /\s/.test(char)) return null;
		end += 1;
	}
	if (end >= text.length || end === close + 2) return null;
	return {
		words: text.slice(at + 1, close),
		destination: text.slice(close + 2, end),
		end: end + 1,
	};
}

function inlinesOfText(
	text: string,
	depth: number,
	offset: number,
): MarkdownInline[] {
	const inlines: MarkdownInline[] = [];
	const unclosed: Unclosed = {
		"*1": false,
		"*2": false,
		_1: false,
		_2: false,
		"`": false,
	};
	let plain = "";
	let plainAt = 0;
	let index = 0;
	const flush = () => {
		if (plain !== "")
			inlines.push({ kind: "text", at: offset + plainAt, text: plain });
		plain = "";
	};
	const write = (words: string) => {
		if (plain === "") plainAt = index;
		plain += words;
	};
	while (index < text.length) {
		const char = text[index] as string;
		if (char === "\n") {
			flush();
			inlines.push({ kind: "break", at: offset + index });
			index += 1;
			continue;
		}
		if (char === "\\") {
			const next = text[index + 1];
			if (next !== undefined && ESCAPABLE.includes(next)) {
				write(next);
				index += 2;
				continue;
			}
		}
		if (char === "`" && !unclosed["`"]) {
			const end = text.indexOf("`", index + 1);
			if (end === -1) {
				unclosed["`"] = true;
			} else if (
				end > index + 1 &&
				!text.slice(index + 1, end).includes("\n")
			) {
				flush();
				inlines.push({
					kind: "code",
					at: offset + index,
					text: text.slice(index + 1, end),
				});
				index = end + 1;
				continue;
			}
		}
		if (char === "[" || (char === "!" && text[index + 1] === "[")) {
			const image = char === "!";
			const link = linkAt(text, image ? index + 1 : index);
			if (link !== null) {
				const href = image ? null : safeLinkOf(link.destination);
				if (href === null) {
					write(link.words);
				} else {
					flush();
					inlines.push({
						kind: "link",
						at: offset + index,
						href,
						text: link.words,
						host: hostToShow(link.words, href),
					});
				}
				index = link.end;
				continue;
			}
		}
		if (char === "*" || char === "_") {
			const length = runLength(text, index, char);
			if (char === "*" && length === 2 && depth < MAX_NESTING) {
				// the bold of the management site's preview, read first so the hinted mark is drawn here as the owner saw
				// it: two asterisks, words without an asterisk (a space at either end included), two asterisks
				const next = text.indexOf("*", index + 2);
				if (next > index + 2 && text[next + 1] === "*") {
					flush();
					inlines.push({
						kind: "strong",
						at: offset + index,
						children: inlinesOfText(
							text.slice(index + 2, next),
							depth + 1,
							offset + index + 2,
						),
					});
					index = next + 2;
					continue;
				}
			}
			const opens =
				!isSpace(text[index + length]) &&
				(char === "*" || !isWord(text[index - 1]));
			if (!opens || depth >= MAX_NESTING) {
				// marks before a space, at the end, inside a word or too deep: all of them are text
				write(char.repeat(length));
				index += length;
				continue;
			}
			const size = length >= 2 ? 2 : 1;
			const memo = `${char}${size}` as keyof Unclosed;
			if (!unclosed[memo]) {
				const close = closingRun(text, index + size + 1, char, size);
				if (close === null) {
					unclosed[memo] = true;
				} else {
					flush();
					inlines.push({
						kind: size === 2 ? "strong" : "emphasis",
						at: offset + index,
						children: inlinesOfText(
							text.slice(index + size, close.at),
							depth + 1,
							offset + index + size,
						),
					});
					index = close.end;
					continue;
				}
			}
			// nothing closes them: a single mark is text; of a longer run all but the last are text, and the last is
			// read again as a single mark (so a run is never walked mark by mark)
			const literal = size === 2 ? length - 1 : 1;
			write(char.repeat(literal));
			index += literal;
			continue;
		}
		write(char);
		index += 1;
	}
	flush();
	return inlines;
}

/** The inlines of a text; a line break in it is a line break, and a character that turns its direction is dropped. */
export function markdownInlines(text: string): MarkdownInline[] {
	return inlinesOfText(withoutDirectionControls(text), 0, 0);
}

function isSpaceOrTab(char: string | undefined): boolean {
	return char === " " || char === "\t";
}

function isDigit(char: string | undefined): boolean {
	return char !== undefined && char >= "0" && char <= "9";
}

function withoutClosingHashes(text: string): string {
	let end = text.length;
	while (end > 0 && text[end - 1] === "#") end -= 1;
	if (end === text.length) return text;
	if (end === 0) return "";
	return isSpaceOrTab(text[end - 1]) ? text.slice(0, end).trimEnd() : text;
}

/**
 * The heading a line is: one to six hashes, then a space and its words. Hashes with nothing after them are no heading
 * (the line is a paragraph of hashes, as the management site's preview shows it), so nothing the owner typed is lost.
 */
function headingOf(line: string): { level: number; text: string } | null {
	let level = 0;
	while (level < line.length && line[level] === "#") level += 1;
	if (level === 0 || level > MAX_HEADING_LEVEL) return null;
	if (!isSpaceOrTab(line[level])) return null;
	return { level, text: withoutClosingHashes(line.slice(level).trim()) };
}

function listItemOf(
	line: string,
): { ordered: boolean; number: number; text: string } | null {
	const marker = line[0];
	if (
		(marker === "-" || marker === "*" || marker === "+") &&
		isSpaceOrTab(line[1])
	) {
		return { ordered: false, number: 1, text: line.slice(2).trim() };
	}
	let digits = 0;
	while (digits <= MAX_ORDINAL_DIGITS && isDigit(line[digits])) digits += 1;
	if (digits === 0 || digits > MAX_ORDINAL_DIGITS) return null;
	const delimiter = line[digits];
	if (delimiter !== "." && delimiter !== ")") return null;
	if (!isSpaceOrTab(line[digits + 1])) return null;
	return {
		ordered: true,
		number: Number(line.slice(0, digits)),
		text: line.slice(digits + 2).trim(),
	};
}

/** The blocks of a Markdown text, read line by line as the management site's preview reads them. */
export function markdownBlocks(markdown: string): MarkdownBlock[] {
	const blocks: MarkdownBlock[] = [];
	const pending: {
		paragraph: { line: number; texts: string[] } | null;
		list: {
			line: number;
			ordered: boolean;
			start: number;
			items: { line: number; text: string }[];
		} | null;
	} = { paragraph: null, list: null };
	const flushParagraph = () => {
		const { paragraph } = pending;
		if (paragraph === null) return;
		blocks.push({
			kind: "paragraph",
			line: paragraph.line,
			inlines: markdownInlines(paragraph.texts.join("\n")),
		});
		pending.paragraph = null;
	};
	const flushList = () => {
		const { list } = pending;
		if (list === null) return;
		blocks.push({
			kind: "list",
			line: list.line,
			ordered: list.ordered,
			start: list.start,
			items: list.items.map((item) => ({
				line: item.line,
				inlines: markdownInlines(item.text),
			})),
		});
		pending.list = null;
	};
	withoutDirectionControls(markdown)
		.split(LINE_BREAK)
		.forEach((raw, line) => {
			const text = raw.trim();
			if (text === "") {
				flushParagraph();
				return;
			}
			const heading = headingOf(text);
			if (heading !== null) {
				flushParagraph();
				flushList();
				if (heading.text !== "")
					blocks.push({
						kind: "heading",
						line,
						level: heading.level,
						inlines: markdownInlines(heading.text),
					});
				return;
			}
			const item = listItemOf(text);
			if (item !== null) {
				flushParagraph();
				if (pending.list !== null && pending.list.ordered !== item.ordered)
					flushList();
				pending.list ??= {
					line,
					ordered: item.ordered,
					start: item.number,
					items: [],
				};
				pending.list.items.push({ line, text: item.text });
				return;
			}
			flushList();
			pending.paragraph ??= { line, texts: [] };
			pending.paragraph.texts.push(text);
		});
	flushParagraph();
	flushList();
	return blocks;
}

/**
 * The element level of each heading level a text uses: its top level is drawn at `base`, the next one below it, never
 * below h6 (a notice whose first heading is `##` starts where one with `#` does).
 */
export function headingLevels(
	blocks: readonly MarkdownBlock[],
	base: number,
): Map<number, number> {
	const levels = blocks.flatMap((block) =>
		block.kind === "heading" ? [block.level] : [],
	);
	const top = levels.reduce(
		(lowest, level) => Math.min(lowest, level),
		MAX_HEADING_LEVEL,
	);
	return new Map(
		levels.map((level) => [
			level,
			Math.min(MAX_HEADING_LEVEL, base + level - top),
		]),
	);
}
