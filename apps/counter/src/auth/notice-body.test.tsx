import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeBody } from "./notice-body";

// counter:component/notice-body: the staff notice's Markdown as the sign-in screen draws it (the owner writes it on
// the management site, whose hint names ##, - and **).
// - equivalence partitioning: each block and inline of the subset becomes its element, and its marks are not shown;
// - boundary values: heading levels 1 to 6 (the top one is drawn at h3, none below h6, never an h1 or h2 beside the
//   screen's own); a list that starts at another number; an empty notice;
// - decision table: a link's address decides an anchor (https, a host, no credentials) or its words alone;
// - error guessing (security): the injection classes. Raw HTML, javascript: and data: addresses, images, nested
//   emphasis, a very long line and 10,000 characters only ever become text and the elements listed in SUBSET, with no
//   attribute but the ones listed, and nothing of them runs. Words that read as one address beside a link to another,
//   and characters that turn the text around, never hide where a link goes.

/** Every element the notice may hold, and the attributes each may carry. */
const SUBSET: Readonly<Record<string, readonly string[]>> = {
	DIV: ["class", "data-testid"],
	H3: ["class"],
	H4: ["class"],
	H5: ["class"],
	H6: ["class"],
	P: [],
	UL: ["class"],
	OL: ["class", "start"],
	LI: [],
	STRONG: ["class"],
	EM: [],
	CODE: ["class"],
	A: ["class", "href", "rel", "target"],
	// only inside a link: the host the link opens
	SPAN: ["data-link-host"],
	BR: [],
};

declare global {
	interface Window {
		noticeRan?: boolean;
	}
}

function body(markdown: string): HTMLElement {
	render(<NoticeBody markdown={markdown} />);
	return screen.getByTestId("notice-body");
}

/** Fails for an element or an attribute outside the subset, and for a link that is not a plain https one. */
function expectOnlyTheSubset(box: HTMLElement): void {
	for (const element of [box, ...box.querySelectorAll("*")]) {
		const allowed = SUBSET[element.tagName];
		expect(allowed, `element ${element.tagName}`).toBeDefined();
		for (const name of element.getAttributeNames()) {
			expect(allowed, `${element.tagName} ${name}`).toContain(name);
		}
	}
	// the box itself is the only div
	expect(box.querySelectorAll("div")).toHaveLength(0);
	for (const link of box.querySelectorAll("a")) {
		expect(link.getAttribute("href")).toMatch(/^https:\/\/[^\s@]+$/);
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
	}
	// a span is only ever the host of the link it stands in, read from the link's own address
	for (const span of box.querySelectorAll("span")) {
		const link = span.parentElement;
		expect(link?.tagName).toBe("A");
		const host = new URL(link?.getAttribute("href") ?? "").hostname;
		expect(span.getAttribute("data-link-host")).toBe(host);
		expect(span.textContent).toBe(`(${host})`);
		expect(span.previousSibling?.textContent).toMatch(/ $/);
		expect(span.children).toHaveLength(0);
		expect(link?.lastElementChild).toBe(span);
	}
}

const tags = (box: HTMLElement) =>
	[...box.children].map((element) => element.tagName.toLowerCase());

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	delete window.noticeRan;
	// React says a repeated key and an unknown element on the console
	errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	expect(errors).not.toHaveBeenCalled();
	errors.mockRestore();
	cleanup();
	expect(window.noticeRan).toBeUndefined();
});

describe("the notice the management site's hint describes", () => {
	const NOTICE = [
		"## Quy định chung",
		"",
		"Nhân viên giữ **bí mật** thông tin của khách và *không* chia sẻ ra ngoài.",
		"Dòng thứ hai của đoạn.",
		"",
		"- Đăng nhập bằng tài khoản của mình",
		"- Đăng xuất khi hết ca",
		"",
		"### Liên hệ",
		"",
		"1. Hỏi quản lý tại quầy",
		"2. Xem thêm ở [trang nội bộ](https://example.com/noi-quy)",
	].join("\n");

	it("draws headings, a paragraph, a bullet list and a numbered list, in the order written", () => {
		const box = body(NOTICE);
		expect(tags(box)).toEqual(["h3", "p", "ul", "h4", "ol"]);
		expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
			"Quy định chung",
		);
		expect(screen.getByRole("heading", { level: 4 })).toHaveTextContent(
			"Liên hệ",
		);
		const [bullets, numbers] = screen.getAllByRole("list");
		expect(bullets?.tagName).toBe("UL");
		expect(bullets?.querySelectorAll("li")).toHaveLength(2);
		expect(numbers?.tagName).toBe("OL");
		expect(numbers?.querySelectorAll("li")).toHaveLength(2);
		expectOnlyTheSubset(box);
	});

	it("draws bold and italic as emphasis and shows none of the marks", () => {
		const box = body(NOTICE);
		expect(box.querySelector("p strong")).toHaveTextContent("bí mật");
		expect(box.querySelector("p em")).toHaveTextContent("không");
		expect(box.textContent).not.toMatch(/[#*[\]]|\(https/);
		expect(box.textContent).not.toMatch(/(^|\n)\s*(-|\d+\.)\s/);
	});

	it("keeps a line break inside a paragraph", () => {
		const box = body(NOTICE);
		const paragraph = box.querySelector("p");
		expect(paragraph?.querySelectorAll("br")).toHaveLength(1);
		expect(paragraph?.lastChild?.textContent).toBe("Dòng thứ hai của đoạn.");
	});

	it("draws an https link that opens in a new tab without the opener", () => {
		const box = body(NOTICE);
		const link = screen.getByRole("link", {
			name: "trang nội bộ (example.com)",
		});
		expect(link).toHaveAttribute("href", "https://example.com/noi-quy");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
		expectOnlyTheSubset(box);
	});

	it("stays the small scrolling box it was, and breaks a long word rather than widen the screen", () => {
		const box = body(NOTICE);
		for (const name of [
			"max-h-48",
			"overflow-y-auto",
			"min-w-0",
			"break-words",
		]) {
			expect(box).toHaveClass(name);
		}
	});
});

describe("headings (boundary values)", () => {
	it("draws the six levels from h3 down and none below h6", () => {
		const box = body("# a\n## b\n### c\n#### d\n##### e\n###### f");
		expect(tags(box)).toEqual(["h3", "h4", "h5", "h6", "h6", "h6"]);
	});

	it.each([
		["## a\n### b", ["h3", "h4"]],
		["###### a", ["h3"]],
		["### a\n# b", ["h5", "h3"]],
		["####### bảy dấu thăng", ["p"]],
	])("draws the top level of %j at h3", (markdown, expected) => {
		const box = body(markdown);
		expect(tags(box)).toEqual(expected);
		expect(box.querySelector("h1, h2")).toBeNull();
	});
});

describe("lists and an empty notice (boundary values)", () => {
	it("starts a numbered list where the notice does", () => {
		const box = body("7. bảy\n8. tám");
		expect(box.querySelector("ol")).toHaveAttribute("start", "7");
		expect(box.querySelectorAll("ol > li")).toHaveLength(2);
	});

	it.each(["", "   ", "\n\n\n", "## ##"])(
		"draws nothing for the notice %j",
		(markdown) => {
			const box = body(markdown);
			expect(box).toBeEmptyDOMElement();
		},
	);

	it("shows hashes with nothing after them as the characters they are, as the management site's preview does", () => {
		const box = body("##");
		expect(tags(box)).toEqual(["p"]);
		expect(box.textContent).toBe("##");
	});

	it("draws the notice it is given next (state transition)", () => {
		const view = render(<NoticeBody markdown="## Bản một" />);
		expect(screen.getByRole("heading")).toHaveTextContent("Bản một");
		view.rerender(<NoticeBody markdown="Bản **hai**" />);
		expect(screen.queryByRole("heading")).toBeNull();
		expect(screen.getByTestId("notice-body")).toHaveTextContent("Bản hai");
	});
});

describe("nested emphasis (error guessing)", () => {
	it("draws italic inside bold and bold inside italic", () => {
		const box = body("**đậm và *nghiêng* bên trong** rồi *nghiêng và **đậm***");
		expect(box.querySelector("strong > em")).toHaveTextContent("nghiêng");
		expect(box.querySelector("em > strong")).toHaveTextContent("đậm");
		expect(box.textContent).toBe("đậm và nghiêng bên trong rồi nghiêng và đậm");
		expectOnlyTheSubset(box);
	});

	it("draws marks nested deeper than it follows, and marks nothing closes, as the characters typed", () => {
		const deep = "**a *b **c *d **e** d* c** b* a**";
		const box = body(`${deep}\n\n**không đóng\n\n*** * ** _ __`);
		expect(box.querySelectorAll("strong, em").length).toBeLessThanOrEqual(3);
		expect(box.textContent).toContain("**không đóng");
		expect(box.textContent).toContain("*** * ** _ __");
		expectOnlyTheSubset(box);
	});

	it("draws ten thousand marks with nothing to close them without hanging", () => {
		// none of these can close: a run of 5,000, an underscore pair after a space, and a pair with a single mark after it
		const marks = `${"*".repeat(5000)} ${"__a ".repeat(625)}${"**a *b ".repeat(357)}`;
		expect(marks.length).toBeGreaterThanOrEqual(10_000);
		const started = performance.now();
		const box = body(marks);
		expect(box.textContent).toBe(marks.trim());
		expect(performance.now() - started).toBeLessThan(5000);
		expectOnlyTheSubset(box);
	});
});

describe("raw HTML (security)", () => {
	it.each([
		"<script>window.noticeRan = true</script>",
		'<img src=x onerror="window.noticeRan = true">',
		'<a href="javascript:window.noticeRan = true">bấm</a>',
		"<iframe src=https://example.com></iframe>",
		"<svg/onload=window.noticeRan=true>",
		"<style>p{display:none}</style>",
		"</p></div><h1>tiêu đề giả</h1>",
		'<input autofocus onfocus="window.noticeRan = true">',
		"<!-- chú thích -->",
		"&lt;b&gt;không phải thẻ&lt;/b&gt; &amp; &#x3C;",
	])("shows %j as the characters it is", (html) => {
		const box = body(html);
		expect(tags(box)).toEqual(["p"]);
		expect(box.textContent).toBe(html);
		expect(box.querySelector("p")?.children).toHaveLength(0);
		expectOnlyTheSubset(box);
	});

	it("shows HTML inside a heading, a list item, bold and a link's words as text", () => {
		const box = body(
			[
				"## <script>window.noticeRan = true</script>",
				'- <img src=x onerror="window.noticeRan = true">',
				'1. **<b onclick="window.noticeRan = true">đậm</b>**',
				"",
				"[<img src=x onerror=alert`1`>](https://example.com/) và *<u>gạch</u>*",
			].join("\n"),
		);
		expect(tags(box)).toEqual(["h3", "ul", "ol", "p"]);
		expect(box.querySelector("h3")?.textContent).toBe(
			"<script>window.noticeRan = true</script>",
		);
		expect(box.querySelector("ol strong")?.textContent).toBe(
			'<b onclick="window.noticeRan = true">đậm</b>',
		);
		expect(box.querySelector("a")?.textContent).toBe(
			"<img src=x onerror=alert`1`> (example.com)",
		);
		expect(box.querySelector("script, img, b, u, iframe, svg")).toBeNull();
		expectOnlyTheSubset(box);
	});
});

describe("links and images (security)", () => {
	// decision table: scheme x host x credentials x characters; only the last rows are links
	it.each([
		["javascript:alert`1`", null],
		["JaVaScRiPt:alert`1`", null],
		["java\tscript:alert`1`", null],
		["data:text/html,<script>alert`1`</script>", null],
		["vbscript:msgbox", null],
		["file:///etc/passwd", null],
		["http://example.com/", null],
		["//example.com/", null],
		["/duong-dan", null],
		["https://", null],
		["https://nguoi:matkhau@example.com/", null],
		["https://nguoi@example.com/", null],
		["https://example.com/\\@example.org", null],
		["https://example.com/", "https://example.com/"],
		["HTTPS://EXAMPLE.COM/a?b=1#c", "https://example.com/a?b=1#c"],
	])("an address of %j", (address, href) => {
		const box = body(`Xem [chữ của liên kết](${address}) nhé`);
		const link = box.querySelector("a");
		if (href === null) {
			expect(link).toBeNull();
		} else {
			expect(link).toHaveAttribute("href", href);
			expect(link?.textContent).toBe("chữ của liên kết (example.com)");
		}
		expect(box.textContent).toContain("chữ của liên kết");
		expectOnlyTheSubset(box);
	});

	it("never draws an image: its words stay, its address is dropped", () => {
		const box = body(
			"![ảnh một](https://example.com/a.png) ![ảnh hai](javascript:alert`1`) [![ảnh ba](https://example.com/b.png)](https://example.com/)",
		);
		expect(box.querySelector("img")).toBeNull();
		expect(box.textContent).toContain("ảnh một");
		expect(box.textContent).toContain("ảnh hai");
		expect(box.textContent).not.toContain("a.png");
		expectOnlyTheSubset(box);
	});

	it("does not make a link of a bare address", () => {
		const box = body("vào https://example.com/ hoặc javascript:alert(1)");
		expect(box.querySelector("a")).toBeNull();
		expect(box.textContent).toBe(
			"vào https://example.com/ hoặc javascript:alert(1)",
		);
	});
});

describe("long notices (boundary values)", () => {
	it("keeps every character of a very long line with no space", () => {
		const line = "đ".repeat(20_000);
		const box = body(line);
		expect(tags(box)).toEqual(["p"]);
		expect(box.textContent).toBe(line);
	});

	it("draws a notice of 10,000 characters whole", () => {
		const section = [
			"## Mục",
			"",
			"Một đoạn có **chữ đậm**, *chữ nghiêng* và <b>thẻ</b>.",
			"",
			"- việc một",
			"- việc hai",
			"",
		].join("\n");
		const notice = section
			.repeat(Math.ceil(10_000 / section.length))
			.slice(0, 10_000);
		expect(notice).toHaveLength(10_000);
		const box = body(notice);
		const sections = Math.floor(10_000 / section.length);
		expect(box.querySelectorAll("h3").length).toBeGreaterThanOrEqual(sections);
		expect(box.querySelectorAll("li").length).toBeGreaterThanOrEqual(
			sections * 2,
		);
		expect(box.querySelectorAll("strong").length).toBeGreaterThanOrEqual(
			sections,
		);
		expect(box.textContent).toContain("<b>thẻ</b>");
		expectOnlyTheSubset(box);
	});

	it("draws 10,000 characters of every mark at once, and only the subset comes of it", () => {
		const piece =
			"# * ** _ __ ` [ ] ( ) ! < > \\ - 1. <script>window.noticeRan = true</script> [x](javascript:alert`1`) ![y](https://example.com/y.png)\n";
		const notice = piece
			.repeat(Math.ceil(10_000 / piece.length))
			.slice(0, 10_000);
		const box = body(notice);
		expect(box.querySelector("script, img")).toBeNull();
		expectOnlyTheSubset(box);
	});
});

describe("where a link goes (security: the notice sits beside the email and PIN boxes)", () => {
	// decision table: the link's words x its address -> the whole text of the link, and the host shown or not
	it.each([
		// words that are not an address: the host is said after them
		[
			"[chính sách](https://example.com/chinh-sach)",
			"chính sách (example.com)",
			"example.com",
		],
		// words that read as one address, a link that opens another: the true host is said
		[
			"[https://example.com/dang-nhap](https://other.example/dang-nhap)",
			"https://example.com/dang-nhap (other.example)",
			"other.example",
		],
		[
			"[example.com](https://example.com.other.example/)",
			"example.com (example.com.other.example)",
			"example.com.other.example",
		],
		// a look-alike letter (U+0430 for a) in the address: the host is shown as the browser asks for it
		[
			"[example.com](https://ex\u0430mple.example/)",
			"example.com (xn--exmple-4nf.example)",
			"xn--exmple-4nf.example",
		],
		// the words are the address already: nothing is added
		["[example.com](https://example.com/)", "example.com", null],
		[
			"[https://example.com/noi-quy](https://example.com/noi-quy)",
			"https://example.com/noi-quy",
			null,
		],
	])("draws %j as %j", (markdown, text, host) => {
		const box = body(markdown);
		const link = box.querySelector("a");
		expect(link?.textContent).toBe(text);
		expect(
			link?.querySelector("span")?.getAttribute("data-link-host") ?? null,
		).toBe(host);
		expect(screen.getByRole("link")).toHaveAccessibleName(text);
		expectOnlyTheSubset(box);
	});

	it("takes the host from the address, whatever the words hold: marks, a tag, a second address", () => {
		const box = body(
			"[**https://example.com** <span data-link-host=example.com>(example.com)</span>](https://other.example/)",
		);
		const link = box.querySelector("a");
		expect(link).toHaveAttribute("href", "https://other.example/");
		expect(link?.querySelectorAll("span")).toHaveLength(1);
		expect(link?.lastElementChild?.textContent).toBe("(other.example)");
		expect(link?.textContent?.endsWith(" (other.example)")).toBe(true);
		expectOnlyTheSubset(box);
	});

	it("shows no host for words a refused address leaves behind", () => {
		const box = body("[https://example.com](javascript:alert`1`)");
		expect(box.querySelector("a, span")).toBeNull();
		expect(box.textContent).toBe("https://example.com");
	});
});

describe("characters that turn the text around (security)", () => {
	const CONTROLS =
		"\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";

	it("draws a link whose words were stored backwards after an override as they are stored, with its true host", () => {
		// before: the override made the stored words read https://example.com on the screen
		const box = body("[\u202emoc.elpmaxe//:sptth](https://other.example/)");
		const link = box.querySelector("a");
		expect(link?.textContent).toBe("moc.elpmaxe//:sptth (other.example)");
		expect(link).toHaveAttribute("href", "https://other.example/");
		expectOnlyTheSubset(box);
	});

	it("draws none of them, in any block or inline", () => {
		const box = body(
			[
				`## Đề ${CONTROLS}mục`,
				`Lương tháng này: \u202e000.000.9\u202c đồng, **đậm${CONTROLS}** và \`m${CONTROLS}ã\``,
				`- mục ${CONTROLS}một`,
				`1. [chữ${CONTROLS}](https://example.com/)`,
			].join("\n\n"),
		);
		for (const control of CONTROLS) {
			expect(box.textContent).not.toContain(control);
		}
		expect(tags(box)).toEqual(["h3", "p", "ul", "ol"]);
		expect(box.querySelector("p")?.textContent).toBe(
			"Lương tháng này: 000.000.9 đồng, đậm và mã",
		);
		expectOnlyTheSubset(box);
	});

	it("keeps the letters of a right-to-left script and the joiners a script needs", () => {
		const text = "\u0645\u0631\u062d\u0628\u0627 a\u200db\u200cc";
		const box = body(text);
		expect(box.textContent).toBe(text);
	});
});
