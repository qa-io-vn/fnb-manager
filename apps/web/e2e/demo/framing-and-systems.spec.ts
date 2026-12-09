import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "../support/policy-test";

/** A real page of another origin on loopback (its own port), as a site that frames the manager would be. */
async function startFramer(
	target: string,
): Promise<{ url: string; server: Server }> {
	const server = createServer((_request, response) => {
		response.setHeader("content-type", "text/html");
		response.end(
			`<!doctype html><title>framer</title><iframe src="${target}" style="width:800px;height:600px;border:0"></iframe>`,
		);
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/`, server };
}

test("S10: framed by another site, the manager shows a static notice, renders no control, and a click sends nothing", async ({
	page,
	baseURL,
}) => {
	const target = new URL("/", baseURL).href;
	const { url: framer, server } = await startFramer(target);
	try {
		expect(new URL(framer).origin).not.toBe(new URL(target).origin);
		await page.goto(framer);
		const frame = page.frameLocator("iframe");
		await expect(frame.getByTestId("framed-notice")).toHaveText(
			"Mở trang này trong cửa sổ riêng.",
		);
		await expect(
			frame.locator("button, a[href], input, select, textarea"),
		).toHaveCount(0);
		const requests: string[] = [];
		page.on("request", (request) => requests.push(request.url()));
		await page.mouse.click(400, 300);
		await page.mouse.click(60, 40);
		expect(requests).toEqual([]);
	} finally {
		server.close();
	}
});

test("the demo build lists no system: no shop switcher, today's top bar", async ({
	page,
}) => {
	await page.goto("/");
	await expect(page.getByTestId("demo-banner")).toBeVisible();
	await expect(page.getByTestId("shop-switcher")).toHaveCount(0);
	await expect(page.getByTestId("framed-notice")).toHaveCount(0);
});

test("S3: a ?system= the demo build does not list is refused with a notice", async ({
	page,
}) => {
	await page.goto("/?system=p9#/");
	await expect(page.getByTestId("system-link-refused")).toBeVisible();
	await expect(page).toHaveURL(/\/#\/$/);
});

// Security (ADR-088), error guessing: a session's tokens in the address fragment, as Auth returns them for an
// invitation or for a recovery that someone asked for without PKCE. The page reads none of them, and takes them out
// of the address and of the history entry before it shows anything; the same when they arrive in an open tab.
const TOKENS =
	"access_token=aaa.bbb.ccc&expires_in=3600&refresh_token=rrr&token_type=bearer&type=recovery";

test("tokens in the address fragment leave the address bar, and Back does not bring them back", async ({
	page,
}) => {
	await page.goto(`/#/mat-khau-moi#${TOKENS}`);
	await expect(
		page.getByText("Liên kết đặt lại không còn hiệu lực."),
	).toBeVisible();
	await expect(page).toHaveURL(/\/#\/mat-khau-moi$/);
	await page.goto("/#/");
	await expect(page.getByTestId("demo-banner")).toBeVisible();
	await page.goBack();
	await expect(
		page.getByText("Liên kết đặt lại không còn hiệu lực."),
	).toBeVisible();
	expect(page.url()).not.toMatch(/access_token|refresh_token/);
	await expect(page).toHaveURL(/\/#\/mat-khau-moi$/);
});

test("tokens that arrive in an open tab, at the page's root or after a route, leave the address too", async ({
	page,
}) => {
	await page.goto("/");
	await expect(page.getByTestId("demo-banner")).toBeVisible();
	for (const fragment of [TOKENS, `/mat-khau-moi#${TOKENS}`]) {
		await page.evaluate((value) => {
			window.location.hash = value;
		}, fragment);
		await expect
			.poll(() => page.url())
			.not.toMatch(/access_token|refresh_token/);
	}
	expect(
		await page.evaluate(() =>
			Object.keys(window.localStorage).filter(
				(key) => key.startsWith("fnb.auth.") || key.startsWith("sb-"),
			),
		),
	).toEqual([]);
});
