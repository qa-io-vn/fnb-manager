import { describe, expect, it } from "vitest";
import {
	headingLevels,
	hostToShow,
	LINK_MAX_LENGTH,
	MAX_NESTING,
	type MarkdownBlock,
	type MarkdownInline,
	markdownBlocks,
	markdownInlines,
	safeLinkOf,
	withoutDirectionControls,
} from "./markdown";

// counter:unit/markdown: the Markdown subset the counter draws (the staff notice the owner writes on the management
// site, whose hint names ##, - and **).
// - equivalence partitioning: each block (heading, bullet list, numbered list, paragraph) and each inline (text, line
//   break, bold, italic, code, link, image, escape), and what is not in the subset (HTML, quotes, tables, rules);
// - boundary values: heading levels 1, 6 and 7; a list number of 9 and 10 digits; a link address at and past its
//   longest; marks nested to the deepest level and one deeper; an empty text;
// - decision table: a link's address (scheme x host x credentials x characters) decides link or words only;
// - error guessing (security): the injection classes: raw HTML, javascript: and data: addresses in every disguise,
//   images, nested and unbalanced emphasis, a very long line, 10,000 and 100,000 characters, thousands of unclosed
//   marks (the reading stays linear), control characters.

/** The inlines as a compact string: bold as <b>…</b>, italic <i>…</i>, code <c>…</c>, a link <a href>…</a>, a break ⏎. */
function shown(inlines: readonly MarkdownInline[]): string {
	return inlines
		.map((inline) => {
			switch (inline.kind) {
				case "break":
					return "⏎";
				case "strong":
					return `<b>${shown(inline.children)}</b>`;
				case "emphasis":
					return `<i>${shown(inline.children)}</i>`;
				case "code":
					return `<c>${inline.text}</c>`;
				case "link":
					return `<a ${inline.href}>${inline.text}</a>`;
				default:
					return inline.text;
			}
		})
		.join("");
}

const read = (text: string) => shown(markdownInlines(text));

/** The blocks as lines: "h2 words", "p words", "ul a | b", "ol@3 a | b". */
function outline(blocks: readonly MarkdownBlock[]): string[] {
	return blocks.map((block) => {
		if (block.kind === "heading")
			return `h${block.level} ${shown(block.inlines)}`;
		if (block.kind === "paragraph") return `p ${shown(block.inlines)}`;
		const items = block.items.map((item) => shown(item.inlines)).join(" | ");
		return block.ordered ? `ol@${block.start} ${items}` : `ul ${items}`;
	});
}

/** Every kind of node in a reading, nested ones included. */
function kinds(inlines: readonly MarkdownInline[]): Set<string> {
	const seen = new Set<string>();
	for (const inline of inlines) {
		seen.add(inline.kind);
		if (inline.kind === "strong" || inline.kind === "emphasis") {
			for (const kind of kinds(inline.children)) seen.add(kind);
		}
	}
	return seen;
}

/** Every link address in a reading. */
function links(inlines: readonly MarkdownInline[]): string[] {
	return inlines.flatMap((inline) => {
		if (inline.kind === "link") return [inline.href];
		if (inline.kind === "strong" || inline.kind === "emphasis")
			return links(inline.children);
		return [];
	});
}

function allLinks(blocks: readonly MarkdownBlock[]): string[] {
	return blocks.flatMap((block) =>
		block.kind === "list"
			? block.items.flatMap((item) => links(item.inlines))
			: links(block.inlines),
	);
}

describe("the blocks of a notice", () => {
	it("reads the notice the hint describes: ## headings, - lists and **bold**", () => {
		const notice = [
			"## Mục đích xử lý dữ liệu",
			"",
			"Quán ghi lại **giờ vào ca** và *tên hiển thị* của bạn.",
			"",
			"## Dữ liệu được thu thập",
			"- Tên hiển thị",
			"- Giờ vào ca, giờ ra ca",
			"",
			"1. Đọc thông báo",
			"2. Bấm đồng ý",
		].join("\n");
		expect(outline(markdownBlocks(notice))).toEqual([
			"h2 Mục đích xử lý dữ liệu",
			"p Quán ghi lại <b>giờ vào ca</b> và <i>tên hiển thị</i> của bạn.",
			"h2 Dữ liệu được thu thập",
			"ul Tên hiển thị | Giờ vào ca, giờ ra ca",
			"ol@1 Đọc thông báo | Bấm đồng ý",
		]);
	});

	it("keeps a line break inside a paragraph, and ends the paragraph at a blank line", () => {
		expect(
			outline(markdownBlocks("Dòng một\nDòng hai\r\nDòng ba\n\n\nĐoạn sau")),
		).toEqual(["p Dòng một⏎Dòng hai⏎Dòng ba", "p Đoạn sau"]);
	});

	it("lets bold run over a line break of its paragraph", () => {
		expect(outline(markdownBlocks("**hai\ndòng** rồi thôi"))).toEqual([
			"p <b>hai⏎dòng</b> rồi thôi",
		]);
	});

	// boundary values: the heading's level
	it.each([
		["# Một", "h1 Một"],
		["###### Sáu", "h6 Sáu"],
		["####### Bảy", "p ####### Bảy"],
		["#Không cách", "p #Không cách"],
		["## Đóng ##", "h2 Đóng"],
		["## C# và F#", "h2 C# và F#"],
	])("reads %j as %j", (line, expected) => {
		expect(outline(markdownBlocks(line))).toEqual([expected]);
	});

	// boundary values: six hashes are the deepest heading, seven are text
	it("shows hashes with nothing after them as the text they are, as the preview does, so nothing typed is lost", () => {
		expect(outline(markdownBlocks("##"))).toEqual(["p ##"]);
		expect(outline(markdownBlocks("#"))).toEqual(["p #"]);
		expect(outline(markdownBlocks("## "))).toEqual(["p ##"]);
		expect(outline(markdownBlocks("######"))).toEqual(["p ######"]);
		expect(outline(markdownBlocks("#######"))).toEqual(["p #######"]);
		expect(outline(markdownBlocks("Trên\n\n###\n\nDưới"))).toEqual([
			"p Trên",
			"p ###",
			"p Dưới",
		]);
	});
	it("drops only a heading whose words are closing hashes alone", () => {
		expect(markdownBlocks("## ##")).toEqual([]);
		expect(markdownBlocks("# #")).toEqual([]);
	});

	// equivalence partitioning: the list markers; boundary values: the digits of a list number
	it.each([
		["- a\n* b\n+ c", ["ul a | b | c"]],
		["1. a\n2) b", ["ol@1 a | b"]],
		["7. a\n8. b", ["ol@7 a | b"]],
		["- a\n1. b\n- c", ["ul a", "ol@1 b", "ul c"]],
		["  - lùi vào\n    - lùi nữa", ["ul lùi vào | lùi nữa"]],
		["123456789. chín chữ số", ["ol@123456789 chín chữ số"]],
		["1234567890. mười chữ số", ["p 1234567890. mười chữ số"]],
		["-không cách", ["p -không cách"]],
		["1.không cách", ["p 1.không cách"]],
		["2024. Năm", ["ol@2024 Năm"]],
	])("reads the list %j", (text, expected) => {
		expect(outline(markdownBlocks(text))).toEqual(expected);
	});

	it("keeps a list across a blank line and ends it at a paragraph", () => {
		expect(outline(markdownBlocks("- a\n\n- b\nchữ\n- c"))).toEqual([
			"ul a | b",
			"p chữ",
			"ul c",
		]);
	});

	it("reads what is not in the subset as text", () => {
		expect(
			outline(markdownBlocks("> trích\n\n---\n\n| a | b |\n\n<div>x</div>")),
		).toEqual(["p > trích", "p ---", "p | a | b |", "p <div>x</div>"]);
	});

	// boundary values: nothing to read
	it.each(["", " ", "\n\n\n", "\r\n \t \r\n"])(
		"reads %j as no block",
		(text) => {
			expect(markdownBlocks(text)).toEqual([]);
		},
	);

	it("gives every block its line and every item its own, as keys that do not repeat", () => {
		const blocks = markdownBlocks("# a\n\nb\nc\n\n- d\n- e\n\n1. f");
		expect(blocks.map((block) => block.line)).toEqual([0, 2, 5, 8]);
		const list = blocks[2];
		expect(
			list?.kind === "list" && list.items.map((item) => item.line),
		).toEqual([5, 6]);
	});

	it("places the top heading of a text at the level given, and never below h6", () => {
		const levels = (text: string, base: number) =>
			Object.fromEntries(headingLevels(markdownBlocks(text), base));
		expect(levels("## a\n### b\n## c", 3)).toEqual({ 2: 3, 3: 4 });
		expect(levels("# a\n### b", 3)).toEqual({ 1: 3, 3: 5 });
		expect(levels("#### a\n###### b", 5)).toEqual({ 4: 5, 6: 6 });
		expect(levels("không có đề mục", 3)).toEqual({});
	});
});

describe("the inlines of a line", () => {
	// equivalence partitioning: one of each
	it.each([
		["chữ thường", "chữ thường"],
		["**đậm**", "<b>đậm</b>"],
		["__đậm__", "<b>đậm</b>"],
		["*nghiêng*", "<i>nghiêng</i>"],
		["_nghiêng_", "<i>nghiêng</i>"],
		["`mã`", "<c>mã</c>"],
		[
			"trước **đậm** giữa *nghiêng* sau",
			"trước <b>đậm</b> giữa <i>nghiêng</i> sau",
		],
		["**hai** lần **đậm**", "<b>hai</b> lần <b>đậm</b>"],
		["a*b*c", "a<i>b</i>c"],
	])("reads %j as %j", (text, expected) => {
		expect(read(text)).toBe(expected);
	});

	// nested emphasis: one inside the other, both ways, and three marks together
	it.each([
		["**đậm *nghiêng* đậm**", "<b>đậm <i>nghiêng</i> đậm</b>"],
		["*nghiêng **đậm** nghiêng*", "<i>nghiêng <b>đậm</b> nghiêng</i>"],
		["***cả hai***", "<b><i>cả hai</i></b>"],
		["**đậm *nghiêng***", "<b>đậm <i>nghiêng</i></b>"],
		["*nghiêng **đậm***", "<i>nghiêng <b>đậm</b></i>"],
		["__đậm _nghiêng_ đậm__", "<b>đậm <i>nghiêng</i> đậm</b>"],
		["**đậm _nghiêng_ và `mã`**", "<b>đậm <i>nghiêng</i> và <c>mã</c></b>"],
		["_nghiêng **đậm**_", "<i>nghiêng <b>đậm</b></i>"],
	])("reads the nested %j as %j", (text, expected) => {
		expect(read(text)).toBe(expected);
	});

	// boundary values: the deepest nesting that is drawn, and one deeper
	it("draws marks nested to the deepest level and leaves deeper ones as typed", () => {
		expect(MAX_NESTING).toBe(3);
		expect(read("**a *b __c__ b* a**")).toBe("<b>a <i>b <b>c</b> b</i> a</b>");
		expect(read("**a *b __c _d_ c__ b* a**")).toBe(
			"<b>a <i>b <b>c _d_ c</b> b</i> a</b>",
		);
	});

	// error guessing: marks that open or close nothing are text, never lost and never an empty element
	it.each([
		["2 * 3 * 4", "2 * 3 * 4"],
		["* một mình", "* một mình"],
		["**chưa đóng", "**chưa đóng"],
		["chưa mở**", "chưa mở**"],
		["*chưa đóng", "*chưa đóng"],
		["**a*", "*<i>a</i>"],
		["*a**", "*a**"],
		["****", "****"],
		["** chưa đóng", "** chưa đóng"],
		["chưa mở **", "chưa mở **"],
		["__ gạch dưới __", "__ gạch dưới __"],
		["* nghiêng *", "* nghiêng *"],
		["snake_case_name và __init__.py", "snake_case_name và <b>init</b>.py"],
		["ten_bien_dai", "ten_bien_dai"],
		["_", "_"],
		["*", "*"],
		["``", "``"],
		["`chưa đóng", "`chưa đóng"],
		["`hai\ndòng`", "`hai⏎dòng`"],
	])("reads the stray marks of %j as %j", (text, expected) => {
		expect(read(text)).toBe(expected);
	});

	// The management site's preview is what the owner saw when writing the notice, so the three marks its hint names
	// (##, - and **) must draw the same here. Each row is what the preview's own reader draws for the text (compared
	// with apps/web/src/settings/legal/markdown.ts when this table was written; that app's markdown test holds the
	// same rows). Decision table for bold: a space after the opening pair x a space before the closing pair x what
	// follows; boundary values: one space as the only words, a third asterisk at the close.
	it.each([
		["**chữ đậm** ở đây", "<b>chữ đậm</b> ở đây"],
		["** chữ đậm ** ở đây", "<b> chữ đậm </b> ở đây"],
		["**chữ đậm ** ở đây", "<b>chữ đậm </b> ở đây"],
		["** chữ đậm** ở đây", "<b> chữ đậm</b> ở đây"],
		["**  đậm**", "<b>  đậm</b>"],
		["**đậm  **", "<b>đậm  </b>"],
		["a ** b ** c", "a <b> b </b> c"],
		["**a** và ** b **", "<b>a</b> và <b> b </b>"],
		["** **", "<b> </b>"],
		// the nearest closing pair ends the bold, as in the preview: what follows is text
		["**a ** b**", "<b>a </b> b**"],
		["**a***", "<b>a</b>*"],
		["**a **b** c**", "<b>a </b>b<b> c</b>"],
		["**hai\ndòng**", "<b>hai⏎dòng</b>"],
	])("reads the hinted bold %j as the preview does: %j", (text, expected) => {
		expect(read(text)).toBe(expected);
	});
	it("reads the hint itself as the preview does", () => {
		expect(
			outline(markdownBlocks("## Đề mục\n- mục\n- mục hai\n**chữ đậm**")),
		).toEqual(["h2 Đề mục", "ul mục | mục hai", "p <b>chữ đậm</b>"]);
	});

	it("shows a mark after a backslash as the mark", () => {
		expect(read("\\*không nghiêng\\* và \\# và \\[x\\](y)")).toBe(
			"*không nghiêng* và # và [x](y)",
		);
		expect(read("C:\\thu-muc\\tep")).toBe("C:\\thu-muc\\tep");
		expect(read("cuối dòng \\")).toBe("cuối dòng \\");
	});

	it("gives the inlines beside one another positions that do not repeat", () => {
		const positions = (inlines: readonly MarkdownInline[]): number[] =>
			inlines.map((inline) => inline.at);
		const top = markdownInlines(
			"a **b *c* d** e\n`f` [g](https://example.com/)",
		);
		expect(new Set(positions(top)).size).toBe(top.length);
		const bold = top[1];
		expect(bold?.kind).toBe("strong");
		if (bold?.kind === "strong") {
			expect(new Set(positions(bold.children)).size).toBe(bold.children.length);
			// a nested inline is placed in the whole text, not in its parent's words
			expect(bold.children[0]?.at).toBe(4);
		}
	});
});

describe("links", () => {
	it("draws a link for an https address and keeps its words", () => {
		expect(read("Xem [chính sách](https://example.com/chinh-sach) nhé")).toBe(
			"Xem <a https://example.com/chinh-sach>chính sách</a> nhé",
		);
	});

	// decision table: scheme x host x credentials x characters -> the address a link may open, or none
	it.each([
		["https://example.com", "https://example.com/"],
		["https://example.com/a?b=c#d", "https://example.com/a?b=c#d"],
		["HTTPS://EXAMPLE.COM/A", "https://example.com/A"],
		["https://example.com:8443/a", "https://example.com:8443/a"],
		["https://xn--caf-dma.example/", "https://xn--caf-dma.example/"],
	])("lets %j through as %j", (destination, href) => {
		expect(safeLinkOf(destination)).toBe(href);
	});

	it.each([
		["plain http", "http://example.com/"],
		["javascript", "javascript:alert(1)"],
		["javascript in capitals", "JaVaScRiPt:alert(1)"],
		["javascript after a space", " javascript:alert(1)"],
		["javascript with a tab inside", "java\tscript:alert(1)"],
		["javascript with a line break inside", "java\nscript:alert(1)"],
		["javascript behind an entity", "&#106;avascript:alert(1)"],
		["javascript behind a percent code", "%6Aavascript:alert(1)"],
		["javascript with slashes", "javascript://example.com/%0Aalert(1)"],
		["data", "data:text/html,<script>alert(1)</script>"],
		["vbscript", "vbscript:msgbox(1)"],
		["file", "file:///etc/passwd"],
		["blob", "blob:https://example.com/1"],
		["mailto", "mailto:someone"],
		["tel", "tel:0900000000"],
		["a path of the counter", "/#/quan-ly"],
		["a relative address", "../x"],
		["a protocol-relative address", "//example.com/x"],
		["https with one slash", "https:/example.com"],
		["https with backslashes", "https:\\\\example.com"],
		[
			"https with a backslash in the path",
			"https://example.com\\@evil.example",
		],
		["https with no host", "https://"],
		["https with credentials", "https://user:pass@example.com/"],
		["https with a user only", "https://user@example.com/"],
		["https with a space", "https://example.com/a b"],
		["https with a control character", "https://example.com/\u0001"],
		["https with a null", "https://example.com/\u0000"],
		["an empty address", ""],
		["https with a bad port", "https://example.com:99999/"],
	])("refuses an address that is %s", (_, destination) => {
		expect(safeLinkOf(destination)).toBeNull();
	});

	// boundary values: the longest address a link may carry
	it("lets an address of the longest length through and refuses one character more", () => {
		const base = "https://example.com/";
		const longest = base + "a".repeat(LINK_MAX_LENGTH - base.length);
		expect(longest.length).toBe(LINK_MAX_LENGTH);
		expect(safeLinkOf(longest)).toBe(longest);
		expect(safeLinkOf(`${longest}a`)).toBeNull();
	});

	// error guessing (security): the address is refused, the words stay, nothing of the address is drawn
	it.each([
		["[bấm đây](javascript:alert(1))", "[bấm đây](javascript:alert(1))"],
		["[bấm đây](javascript:alert`1`)", "bấm đây"],
		["[bấm đây](JAVASCRIPT:void0)", "bấm đây"],
		["[bấm đây](data:text/html;base64,PHNjcmlwdD4=)", "bấm đây"],
		["[bấm đây](http://example.com/)", "bấm đây"],
		["[bấm đây](//example.com/)", "bấm đây"],
		["[bấm đây](https://user:pass@example.com/)", "bấm đây"],
		["[bấm đây](mailto:someone)", "bấm đây"],
		["[bấm đây](#/quan-ly)", "bấm đây"],
	])("reads %j without a link", (text, expected) => {
		const inlines = markdownInlines(text);
		expect(shown(inlines)).toBe(expected);
		expect(links(inlines)).toEqual([]);
	});

	it("never draws an image: its words stay, with or without a good address", () => {
		for (const text of [
			"![ảnh](https://example.com/a.png)",
			"![ảnh](javascript:alert`1`)",
			"![ảnh](data:image/svg+xml;base64,PHN2Zz4=)",
		]) {
			const inlines = markdownInlines(text);
			expect(shown(inlines)).toBe("ảnh");
			expect([...kinds(inlines)]).toEqual(["text"]);
		}
		// an image inside a link's words is no link either: brackets do not nest
		expect(
			links(
				markdownInlines(
					"[![x](https://example.com/a.png)](https://example.com/)",
				),
			),
		).toEqual([]);
	});

	it("reads brackets that are not a link as text", () => {
		expect(read("[chỉ ngoặc]")).toBe("[chỉ ngoặc]");
		expect(read("[a](b c)")).toBe("[a](b c)");
		expect(read("[a]()")).toBe("[a]()");
		expect(read("[](https://example.com/)")).toBe("[](https://example.com/)");
		expect(read("[a] (https://example.com/)")).toBe(
			"[a] (https://example.com/)",
		);
		expect(read("[a\nb](https://example.com/)")).toBe(
			"[a⏎b](https://example.com/)",
		);
	});

	it("does not turn a bare address into a link", () => {
		expect(read("vào https://example.com/ nhé")).toBe(
			"vào https://example.com/ nhé",
		);
	});
});

describe("injection (security)", () => {
	const HTML = [
		"<script>alert(1)</script>",
		"<img src=x onerror=alert(1)>",
		'<a href="javascript:alert(1)">x</a>',
		"<iframe src=https://example.com></iframe>",
		"<svg/onload=alert(1)>",
		"<style>*{display:none}</style>",
		"</p></div><h1>x</h1>",
		"&lt;script&gt;alert(1)&lt;/script&gt;",
		"<!-- chú thích -->",
	];

	it.each(HTML)("reads the HTML %j as the characters it is", (html) => {
		const blocks = markdownBlocks(html);
		expect(outline(blocks)).toEqual([`p ${html}`]);
		const [block] = blocks;
		expect(block?.kind === "paragraph" && [...kinds(block.inlines)]).toEqual([
			"text",
		]);
	});

	it("reads HTML inside every block and inline as text, and makes no link of it", () => {
		const blocks = markdownBlocks(
			[
				"## <script>alert(1)</script>",
				"- <img src=x onerror=alert(1)>",
				"1. **<b onclick=alert(1)>đậm</b>**",
				'[<img src=x>](javascript:alert`1`) và *<a href="javascript:x">y</a>*',
			].join("\n"),
		);
		expect(outline(blocks)).toEqual([
			"h2 <script>alert(1)</script>",
			"ul <img src=x onerror=alert(1)>",
			"ol@1 <b><b onclick=alert(1)>đậm</b></b>",
			'p <img src=x> và <i><a href="javascript:x">y</a></i>',
		]);
		expect(allLinks(blocks)).toEqual([]);
	});

	it("only ever answers the kinds of node the screen draws", () => {
		// each class in a block of its own: a stray star in the HTML must not pair with the marks of the next line
		const everything = [
			HTML.join("\n"),
			"**a *b* `c`** [d](https://example.com/) ![e](https://example.com/e.png)",
			"[f](javascript:alert`1`)",
		].join("\n\n");
		const seen = new Set<string>();
		for (const block of markdownBlocks(everything)) {
			seen.add(block.kind);
			const lines =
				block.kind === "list"
					? block.items.map((item) => item.inlines)
					: [block.inlines];
			for (const line of lines) for (const kind of kinds(line)) seen.add(kind);
		}
		expect([...seen].sort()).toEqual([
			"break",
			"code",
			"emphasis",
			"link",
			"paragraph",
			"strong",
			"text",
		]);
		expect(allLinks(markdownBlocks(everything))).toEqual([
			"https://example.com/",
		]);
	});

	it("keeps every character of a very long line with no space", () => {
		const line = "x".repeat(100_000);
		const blocks = markdownBlocks(line);
		expect(outline(blocks)).toEqual([`p ${line}`]);
	});

	it("keeps every character of a notice of 10,000 characters", () => {
		const sentence = "Quán ghi lại giờ vào ca của bạn. ";
		const text = sentence
			.repeat(Math.ceil(10_000 / sentence.length))
			.slice(0, 10_000);
		expect(text.length).toBe(10_000);
		const [block] = markdownBlocks(text);
		expect(block?.kind === "paragraph" && shown(block.inlines)).toBe(
			text.trim(),
		);
	});

	it("reads a notice of 10,000 characters of every block", () => {
		const part =
			"## Đề mục\n\nMột **đoạn** có *nhấn mạnh* và `mã`.\n\n- mục một\n- mục hai\n\n";
		const text = part.repeat(Math.ceil(10_000 / part.length));
		expect(text.length).toBeGreaterThanOrEqual(10_000);
		const blocks = markdownBlocks(text);
		const count = Math.ceil(10_000 / part.length);
		expect(blocks.filter((block) => block.kind === "heading")).toHaveLength(
			count,
		);
		expect(blocks.filter((block) => block.kind === "list")).toHaveLength(count);
		expect(blocks.filter((block) => block.kind === "paragraph")).toHaveLength(
			count,
		);
	});

	// error guessing: marks that never close, in the thousands. The reading must stay linear: a quadratic one takes
	// minutes on these, a linear one milliseconds, so a wide bound tells them apart even on a busy machine.
	it.each([
		["single stars", "*a "],
		["double stars", "**a "],
		["single underscores", "_a "],
		["double underscores", "__a "],
		["backticks before a line break", "`a\n"],
		["open brackets", "[a "],
		["brackets without an address", "[a] "],
		["links cut short", "[a](https://example.com/ "],
		["stars alone", "*"],
		["three stars and a word", "***a "],
		["bold with a stray star inside", "**a*b** "],
		["backslashes", "\\"],
	])("reads 100,000 characters of unclosed %s in linear time", (_, piece) => {
		const text = piece.repeat(Math.ceil(100_000 / piece.length));
		const started = performance.now();
		const blocks = markdownBlocks(text);
		const elapsed = performance.now() - started;
		expect(blocks.length).toBeGreaterThan(0);
		expect(elapsed).toBeLessThan(2_000);
	});

	it("reads nesting far deeper than it draws without failing", () => {
		const deep = `${"**a *b ".repeat(2_000)}${"b* a** ".repeat(2_000)}`;
		const started = performance.now();
		const inlines = markdownInlines(deep);
		expect(performance.now() - started).toBeLessThan(2_000);
		const depthOf = (nodes: readonly MarkdownInline[]): number =>
			nodes.reduce(
				(deepest, node) =>
					node.kind === "strong" || node.kind === "emphasis"
						? Math.max(deepest, 1 + depthOf(node.children))
						: deepest,
				0,
			);
		expect(depthOf(inlines)).toBeLessThanOrEqual(MAX_NESTING);
	});

	it("keeps control characters and odd spaces as text and reads on", () => {
		const text = "a\u0000b\u0007c\u200bd\u00a0e **đậm**";
		expect(read(text)).toBe("a\u0000b\u0007c\u200bd\u00a0e <b>đậm</b>");
	});
});

describe("the direction of the text (security: a notice is shown in the order it is stored)", () => {
	// decision table: each character that turns the direction of text around is dropped, wherever it stands
	const CONTROLS = [
		["ALM", "\u061c"],
		["LRM", "\u200e"],
		["RLM", "\u200f"],
		["LRE", "\u202a"],
		["RLE", "\u202b"],
		["PDF", "\u202c"],
		["LRO", "\u202d"],
		["RLO", "\u202e"],
		["LRI", "\u2066"],
		["RLI", "\u2067"],
		["FSI", "\u2068"],
		["PDI", "\u2069"],
	] as const;
	it.each(CONTROLS)("drops %s from a text", (_name, control) => {
		expect(withoutDirectionControls(`a${control}b`)).toBe("ab");
		expect(read(`Lương: ${control}000.000.9 đồng`)).toBe(
			"Lương: 000.000.9 đồng",
		);
	});
	// boundary values: the characters next to the dropped ranges, and the invisible ones a script may need, stay
	it.each([
		["U+061B, before ALM", "\u061b"],
		["U+061D, after ALM", "\u061d"],
		["zero width space, before LRM", "\u200b"],
		["zero width non-joiner", "\u200c"],
		["zero width joiner", "\u200d"],
		["U+2010, after RLM", "\u2010"],
		["line separator, before LRE", "\u2028"],
		["paragraph separator", "\u2029"],
		["narrow no-break space, after RLO", "\u202f"],
		["U+2065, before LRI", "\u2065"],
		["U+206A, after PDI", "\u206a"],
		["an Arabic letter (its own direction is the text's)", "\u0627"],
	])("keeps %s", (_name, char) => {
		expect(withoutDirectionControls(`a${char}b`)).toBe(`a${char}b`);
	});
	it("drops them in every block and inline, so no part of a notice is turned around", () => {
		const rlo = "\u202e";
		const blocks = markdownBlocks(
			[
				`## ${rlo}Đề mục`,
				`- ${rlo}mục`,
				`1. ${rlo}một`,
				`chữ ${rlo}**đậm${rlo}** và \`m${rlo}ã\``,
				`[${rlo}chữ](https://example.com/)`,
			].join("\n\n"),
		);
		expect(JSON.stringify(blocks)).not.toContain(rlo);
		expect(outline(blocks)).toEqual([
			"h2 Đề mục",
			"ul mục",
			"ol@1 một",
			"p chữ <b>đậm</b> và <c>mã</c>",
			"p <a https://example.com/>chữ</a>",
		]);
	});
	it("reads the words a turned-around link would have shown backwards as they are stored", () => {
		// stored: the address written backwards after an override; shown before: a link reading https://example.com
		const [link] = markdownInlines(
			"[\u202emoc.elpmaxe//:sptth](https://other.example/)",
		);
		expect(link).toMatchObject({
			kind: "link",
			text: "moc.elpmaxe//:sptth",
			href: "https://other.example/",
			host: "other.example",
		});
	});
	it("a mark split by a control is the mark again, and still only text and the subset come of it", () => {
		expect(read("*\u200e*đậm*\u200f*")).toBe("<b>đậm</b>");
		expect(read("<scr\u202eipt>")).toBe("<script>");
	});
});

describe("where a link goes (security: words that read as one address never open another unseen)", () => {
	// decision table: the words x the address -> the host shown beside the words, or none
	it.each([
		["chính sách", "https://example.com/chinh-sach", "example.com"],
		["https://example.com", "https://other.example/", "other.example"],
		["example.com", "https://other.example/", "other.example"],
		[
			"https://example.com/",
			"https://example.com.other.example/",
			"example.com.other.example",
		],
		["example.com", "https://example.com/dang-nhap", null],
		["EXAMPLE.com", "https://example.com/", null],
		["https://example.com", "https://example.com/", null],
		["https://example.com/", "https://example.com/", null],
		["example.com/noi-quy", "https://example.com/noi-quy", null],
		["https://example.com/noi-quy", "https://example.com/noi-quy/", null],
		["  example.com  ", "https://example.com/", null],
		// another page of the same host is still said: the words name a page the link does not open
		["https://example.com/a", "https://example.com/b", "example.com"],
		// an international name is shown as the browser will ask for it
		["quán", "https://xn--qun-fla.example.com/", "xn--qun-fla.example.com"],
		["quán", "https://quán.example.com/", "xn--qun-fla.example.com"],
		// a look-alike letter (U+0430, the Cyrillic one, for a): the words cannot pass for the host, which is shown as
		// the browser asks for it
		[
			"ex\u0430mple.example",
			"https://ex\u0430mple.example/",
			"xn--exmple-4nf.example",
		],
		["example.com", "https://ex\u0430mple.example/", "xn--exmple-4nf.example"],
	])("words %j, address %j: host %j", (words, href, host) => {
		expect(hostToShow(words, href)).toBe(host);
		expect(markdownInlines(`[${words}](${href})`)[0]).toMatchObject({
			kind: "link",
			host,
		});
	});
	it("takes the host from the address the browser will open, not from how it was typed", () => {
		expect(
			markdownInlines("[bấm](HTTPS://EXAMPLE.COM:443/a)")[0],
		).toMatchObject({ href: "https://example.com/a", host: "example.com" });
	});
});
