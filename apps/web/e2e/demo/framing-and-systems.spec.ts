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
