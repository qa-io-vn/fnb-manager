import { checkPage, PHONE_WIDTH } from "../support/checks";
import { expect, type Page, test } from "../support/policy-test";

const pagesUrl = process.env.PAGES_URL ?? "";
const apiUrl = process.env.DEPLOYED_API_URL ?? "";

test.skip(pagesUrl === "", "PAGES_URL is not set");

function allowedHosts(): ReadonlySet<string> {
	const hosts = new Set([new URL(pagesUrl).host]);
	if (apiUrl !== "") hosts.add(new URL(apiUrl).host);
	return hosts;
}

interface Watch {
	readonly consoleErrors: string[];
	readonly foreignRequests: string[];
}

function watch(page: Page): Watch {
	const consoleErrors: string[] = [];
	const foreignRequests: string[] = [];
	const hosts = allowedHosts();
	page.on("console", (message) => {
		if (message.type() === "error") consoleErrors.push(message.text());
	});
	page.on("pageerror", (error) => consoleErrors.push(error.message));
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (url.protocol === "data:" || url.protocol === "blob:") return;
		if (!hosts.has(url.host)) foreignRequests.push(url.host);
	});
	return { consoleErrors, foreignRequests };
}

async function expectCleanSignedOutPage(page: Page, seen: Watch) {
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
		"content",
		/noindex/,
	);
	for (const width of [1280, PHONE_WIDTH]) {
		await page.setViewportSize({ width, height: 800 });
		await checkPage(page);
	}
	expect(seen.consoleErrors).toEqual([]);
	expect(seen.foreignRequests).toEqual([]);
}

test("the deployed login page is accessible, quiet and private", async ({
	page,
}) => {
	const seen = watch(page);
	await page.goto("./#/dang-nhap");
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
	await expectCleanSignedOutPage(page, seen);
});

test("the deployed password reset request page is accessible, quiet and private", async ({
	page,
}) => {
	const seen = watch(page);
	await page.goto("./#/quen-mat-khau");
	await expect(page.getByLabel("E-mail")).toBeVisible();
	await expectCleanSignedOutPage(page, seen);
});

test("a deep link on the deployed app sends a signed-out visitor to the login page", async ({
	page,
}) => {
	const seen = watch(page);
	await page.goto("./#/cai-dat");
	await expect(page).toHaveURL(/#\/dang-nhap/);
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
	await expectCleanSignedOutPage(page, seen);
});
