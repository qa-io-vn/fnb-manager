import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { E2E_FUNCTION_PORT } from "./support/ports";

// counter:e2e/staff-notice: the staff notice on the sign-in screen, in a real browser, on the production build (its
// content security policy included). The owner writes the notice on the management site, whose hint names ##, - and
// **; the counter draws that Markdown and never shows its marks. It needs no local stack: the sign-in function's
// answers are given here (a person signing in with a PIN who has not accepted the notice yet), and the system's API
// answers nothing.
// - equivalence partitioning: the blocks and inlines of the subset, drawn as elements;
// - boundary values: a line of 2,000 characters with no space and a notice of 10,000 characters, on a tablet and at a
//   phone's width: the box stays inside the screen and scrolls, and the agreement stays in reach;
// - error guessing (security): raw HTML, an image, a javascript: link and a data: link in a notice run nothing, load
//   nothing and add no element; the only link is an https one that opens without the opener, and it shows the host it
//   opens; words that read as another address and characters that turn the text around do not hide where it goes.

const SUPABASE_URL = (
	process.env.SUPABASE_URL ?? "http://127.0.0.1:54321"
).replace(/\/+$/, "");

interface Sent {
	readonly action?: string;
	readonly notice?: { readonly version?: string };
}

/** No backend: the function says the PIN sign-in exists and that this person must accept the notice first. */
async function withNotice(
	context: BrowserContext,
	bodyMarkdown: string,
): Promise<Sent[]> {
	const sent: Sent[] = [];
	const cors = {
		"access-control-allow-origin": "*",
		"access-control-allow-headers": "*",
		"access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
	};
	await context.route(
		new RegExp(`^http://127\\.0\\.0\\.1:${E2E_FUNCTION_PORT}`),
		async (route) => {
			const request = route.request();
			if (request.method() === "OPTIONS") {
				await route.fulfill({ status: 204, headers: cors });
				return;
			}
			const body = (request.postDataJSON() ?? {}) as Sent;
			sent.push(body);
			const answer =
				body.action === "methods"
					? { zalo: false, pin: true }
					: body.action === "pin" && body.notice === undefined
						? {
								status: "notice_required",
								notice: {
									version: "notice-e2e-1",
									title: "Thông báo cho nhân viên (bản thử)",
									body_markdown: bodyMarkdown,
									published_at: "2026-11-01T00:00:00+00:00",
								},
							}
						: null;
			await route.fulfill({
				status: answer === null ? 401 : 200,
				contentType: "application/json",
				headers: cors,
				body: JSON.stringify(answer ?? { error: "pin_refused" }),
			});
		},
	);
	await context.route(
		(url) => url.href.startsWith(`${SUPABASE_URL}/`),
		async (route) => {
			await route.fulfill({
				status: route.request().method() === "OPTIONS" ? 204 : 503,
				contentType: "application/json",
				headers: cors,
				body:
					route.request().method() === "OPTIONS"
						? ""
						: JSON.stringify({ message: "no backend in this test" }),
			});
		},
	);
	// an address in a notice is never asked for; were it, the call would end here and not on the network
	await context.route(
		(url) => url.hostname === "example.com",
		(route) => route.abort(),
	);
	return sent;
}

/** Signs in with an email and a PIN, and waits for the screen that shows the notice. */
async function openNotice(page: Page) {
	await page.goto("./");
	await page.getByTestId("pin-email").fill("staff@example.com");
	await page.getByTestId("pin-code").fill("1357");
	await page.getByTestId("pin-submit").click();
	await expect(page.getByTestId("blocked")).toBeVisible();
	return page.getByTestId("notice-body");
}

// a route does not see the calls of a page that a service worker controls (WebKit), and no worker is needed here
test.use({ serviceWorkers: "block" });

test.describe("the staff notice the owner wrote as Markdown", () => {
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

	test("is drawn as headings, lists and emphasis, with none of its marks", async ({
		context,
		page,
	}) => {
		const sent = await withNotice(context, NOTICE);
		const body = await openNotice(page);
		await expect(
			page.getByRole("heading", { level: 2, name: /Thông báo cho nhân viên/ }),
		).toBeVisible();
		await expect(
			body.getByRole("heading", { level: 3, name: "Quy định chung" }),
		).toBeVisible();
		await expect(
			body.getByRole("heading", { level: 4, name: "Liên hệ" }),
		).toBeVisible();
		await expect(body.locator("ul > li")).toHaveText([
			"Đăng nhập bằng tài khoản của mình",
			"Đăng xuất khi hết ca",
		]);
		await expect(body.locator("ol > li")).toHaveCount(2);
		await expect(body.locator("p strong")).toHaveText("bí mật");
		await expect(body.locator("p em")).toHaveText("không");
		await expect(body.locator("p br")).toHaveCount(1);
		const text = (await body.textContent()) ?? "";
		expect(text).not.toMatch(/[#*[\]]/);
		expect(text).not.toMatch(/\(https/);
		// bold is drawn bolder than the words around it, and a bullet list has its bullets
		const drawn = await body.evaluate((box) => {
			const weight = (selector: string) =>
				Number(
					getComputedStyle(box.querySelector(selector) as Element).fontWeight,
				);
			return {
				strong: weight("p strong"),
				paragraph: weight("p"),
				heading: weight("h3"),
				italic: getComputedStyle(box.querySelector("p em") as Element)
					.fontStyle,
				bullets: getComputedStyle(box.querySelector("ul") as Element)
					.listStyleType,
				numbers: getComputedStyle(box.querySelector("ol") as Element)
					.listStyleType,
			};
		});
		expect(drawn.strong).toBeGreaterThan(drawn.paragraph);
		expect(drawn.heading).toBeGreaterThan(drawn.paragraph);
		expect(drawn.italic).toBe("italic");
		expect(drawn.bullets).toBe("disc");
		expect(drawn.numbers).toBe("decimal");
		// the one link is an https one that opens in a new tab without the opener (not followed here)
		const link = body.getByRole("link", { name: "trang nội bộ" });
		await expect(link).toHaveAttribute("href", "https://example.com/noi-quy");
		// its words are not an address, so the host it opens is said beside them
		await expect(link).toHaveText("trang nội bộ (example.com)");
		await expect(link).toHaveAttribute("target", "_blank");
		await expect(link).toHaveAttribute("rel", "noopener noreferrer");
		// regression: the agreement works as before, and sends the version of the notice that was shown
		await expect(page.getByTestId("pair-submit")).toBeDisabled();
		await page.getByTestId("notice-accept").check();
		await page.getByTestId("pair-submit").click();
		await expect
			.poll(() => sent.filter((body) => body.action === "pin").length)
			.toBe(2);
		expect(sent.filter((body) => body.action === "pin")[1]?.notice).toEqual(
			expect.objectContaining({ version: "notice-e2e-1" }),
		);
	});
});

test.describe("a notice that carries markup (security)", () => {
	const HOSTILE = [
		"## <script>window.noticeRan = 'script'</script>",
		"",
		'<img src="https://example.com/x.png" onerror="window.noticeRan = \'img\'">',
		'<iframe src="https://example.com/"></iframe><svg onload="window.noticeRan = \'svg\'"></svg>',
		"",
		"- [bấm vào đây](javascript:window.noticeRan='link')",
		"- [hoặc đây](data:text/html,<script>window.noticeRan='data'</script>)",
		"- ![ảnh](https://example.com/y.png)",
		"- <style>body{display:none}</style>",
		"",
		"**<b onclick=\"window.noticeRan = 'click'\">đậm</b>** </p></div></section>",
	].join("\n");

	test("is shown as the characters it is: nothing runs, nothing loads, no element comes of it", async ({
		context,
		page,
	}) => {
		const asked: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).hostname === "example.com")
				asked.push(request.url());
		});
		const dialogs: string[] = [];
		page.on("dialog", (dialog) => {
			dialogs.push(dialog.message());
			void dialog.dismiss();
		});
		await withNotice(context, HOSTILE);
		const body = await openNotice(page);
		await expect(body).toContainText(
			"<script>window.noticeRan = 'script'</script>",
		);
		await expect(body).toContainText("onerror=\"window.noticeRan = 'img'\">");
		await expect(body).toContainText("<style>body{display:none}</style>");
		await expect(body).toContainText("bấm vào đây");
		await expect(body).toContainText("ảnh");
		// only the subset's elements, with no attribute that runs or loads anything
		const made = await body.evaluate((box) => ({
			elements: [
				...new Set(
					[...box.querySelectorAll("*")].map((element) => element.tagName),
				),
			].sort(),
			attributes: [
				...new Set(
					[...box.querySelectorAll("*")].flatMap((element) =>
						element.getAttributeNames(),
					),
				),
			].sort(),
			links: box.querySelectorAll("a").length,
		}));
		expect(made.elements).toEqual(["BR", "H3", "LI", "P", "STRONG", "UL"]);
		expect(made.attributes).toEqual(["class"]);
		expect(made.links).toBe(0);
		// the screen around it is whole: the closing tags in the notice closed nothing
		await expect(page.getByTestId("notice-accept")).toBeVisible();
		await expect(page.getByTestId("pair-submit")).toBeVisible();
		await expect(page.getByTestId("blocked-back")).toBeVisible();
		// a tap on the words of the refused links goes nowhere
		await body.getByText("bấm vào đây").click();
		await body.getByText("hoặc đây").click();
		expect(
			await page.evaluate(
				() => (window as { noticeRan?: string }).noticeRan ?? null,
			),
		).toBeNull();
		expect(dialogs).toEqual([]);
		expect(asked).toEqual([]);
		expect(new URL(page.url()).protocol).toBe("http:");
	});

	// error guessing (security): the box sits on the step where staff type an email and a PIN. Words that read as one
	// address over a link to another, and characters that turn the text around, must not hide where a link goes.
	test("a link shows the host it opens beside words that read as another address, and no character turns the text around", async ({
		context,
		page,
	}) => {
		const DISGUISED = [
			"[https://example.com/dang-nhap](https://example.org/dang-nhap)",
			"",
			// stored backwards after an override: it read https://example.com on the screen
			"[\u202emoc.elpmaxe//:sptth](https://example.org/)",
			"",
			"Lương tháng: \u202e000.000.9\u202c đồng",
			"",
			"[example.com](https://example.com/)",
		].join("\n");
		await withNotice(context, DISGUISED);
		const body = await openNotice(page);
		await expect(body.getByRole("link")).toHaveText([
			"https://example.com/dang-nhap (example.org)",
			"moc.elpmaxe//:sptth (example.org)",
			"example.com",
		]);
		const hosts = body.locator("a [data-link-host]");
		await expect(hosts).toHaveText(["(example.org)", "(example.org)"]);
		for (const host of await hosts.all()) await expect(host).toBeVisible();
		const text = (await body.textContent()) ?? "";
		expect(text).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
		expect(text).toContain("Lương tháng: 000.000.9 đồng");
	});
});

test.describe("a long notice (boundary values)", () => {
	const LONG_LINE = "đ".repeat(2000);
	const SECTION = [
		"## Mục",
		"",
		"Một đoạn có **chữ đậm** và *chữ nghiêng*, đủ dài để xuống dòng trên màn hình hẹp.",
		"",
		"- việc một",
		"- việc hai",
		"",
	].join("\n");
	/** what the screen draws of one section: its words, without the marks, the markers and the blank lines */
	const SECTION_DRAWN =
		"Mục" +
		"Một đoạn có chữ đậm và chữ nghiêng, đủ dài để xuống dòng trên màn hình hẹp." +
		"việc một" +
		"việc hai";
	const ROOM = 10_000 - LONG_LINE.length - 2;
	const SECTIONS = Math.floor(ROOM / SECTION.length);
	// a last paragraph brings the notice to 10,000 characters exactly
	const LAST = "x".repeat(ROOM - SECTIONS * SECTION.length);
	const LONG = `${LONG_LINE}\n\n${SECTION.repeat(SECTIONS)}${LAST}`;

	for (const viewport of [
		{ name: "the tablet", size: null },
		{ name: "a phone's width", size: { width: 360, height: 640 } },
	] as const) {
		test(`10,000 characters and a line with no space stay in the box and the box scrolls, on ${viewport.name}`, async ({
			context,
			page,
		}) => {
			expect(LONG).toHaveLength(10_000);
			if (viewport.size !== null) await page.setViewportSize(viewport.size);
			await withNotice(context, LONG);
			const body = await openNotice(page);
			await expect(body).toContainText("việc hai");
			const box = await body.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				return {
					text: element.textContent ?? "",
					sections: element.querySelectorAll("h3").length,
					clientWidth: element.clientWidth,
					scrollWidth: element.scrollWidth,
					clientHeight: element.clientHeight,
					scrollHeight: element.scrollHeight,
					left: rect.left,
					right: rect.right,
					pageWidth: document.documentElement.scrollWidth,
					windowWidth: window.innerWidth,
				};
			});
			// every word of the notice is drawn, from its first line to its last, and none of its marks
			expect(SECTIONS).toBeGreaterThan(50);
			expect(box.sections).toBe(SECTIONS);
			expect(box.text).toBe(
				`${LONG_LINE}${SECTION_DRAWN.repeat(SECTIONS)}${LAST}`,
			);
			await expect(body.locator("p").first()).toHaveText(LONG_LINE);
			// no sideways scroll, in the box or on the page
			expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
			expect(box.pageWidth).toBeLessThanOrEqual(box.windowWidth);
			expect(box.left).toBeGreaterThanOrEqual(0);
			expect(box.right).toBeLessThanOrEqual(box.windowWidth);
			// the small box it was (12rem at most), which scrolls to its end
			expect(box.clientHeight).toBeLessThanOrEqual(192);
			expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
			await body.evaluate((element) => {
				element.scrollTop = element.scrollHeight;
			});
			await expect(body.locator(":scope > *").last()).toBeInViewport();
			// the agreement and the button are still in reach below it
			await page.getByTestId("notice-accept").scrollIntoViewIfNeeded();
			await page.getByTestId("notice-accept").check();
			await expect(page.getByTestId("pair-submit")).toBeEnabled();
		});
	}
});
