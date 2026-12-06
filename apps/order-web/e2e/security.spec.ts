import { expect, test } from "@playwright/test";
import {
	E2E_FRAMER_PORT,
	E2E_SESSION_PORT,
	SITE_ORIGIN,
} from "./support/ports";
import {
	addToBasket,
	fillDetails,
	openShop,
	seededShop,
	toConfirm,
	toDetails,
} from "./support/site";

// Security cases of design proposal 2.3: the CSP is the one written there and nothing breaks it; the page talks to no
// third-party host; framed by another origin it shows words only (nothing to fill or tap).

const PROJECT_ORIGIN = new URL(
	process.env.SUPABASE_URL ?? "http://127.0.0.1:54321",
).origin;
const SESSION_ORIGIN = `http://127.0.0.1:${E2E_SESSION_PORT}`;

test("the CSP meta is exactly the policy of 2.3", async ({ page }) => {
	seededShop();
	await page.goto("/");
	const policy = await page
		.locator('meta[http-equiv="Content-Security-Policy"]')
		.getAttribute("content");
	expect(policy).toBe(
		`default-src 'none'; script-src 'self'; connect-src ${PROJECT_ORIGIN} ${SESSION_ORIGIN}; img-src 'self' ${PROJECT_ORIGIN} data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'`,
	);
});

test("the whole flow breaks no CSP rule and asks no other host", async ({
	page,
}) => {
	const shop = seededShop();
	await page.addInitScript(() => {
		(window as unknown as { violations: string[] }).violations = [];
		document.addEventListener("securitypolicyviolation", (event) => {
			(window as unknown as { violations: string[] }).violations.push(
				`${event.violatedDirective} ${event.blockedURI}`,
			);
		});
	});
	const hosts = new Set<string>();
	page.on("request", (request) => hosts.add(new URL(request.url()).origin));
	await openShop(page, shop);
	await addToBasket(page, "Cà phê sữa");
	await toDetails(page);
	await fillDetails(page, shop.nearZone.name);
	await toConfirm(page);
	expect(
		await page.evaluate(
			() => (window as unknown as { violations: string[] }).violations,
		),
	).toEqual([]);
	expect(
		[...hosts].filter(
			(origin) =>
				![SITE_ORIGIN, PROJECT_ORIGIN, SESSION_ORIGIN].includes(origin),
		),
	).toEqual([]);
});

test("framed by another origin, the page shows words only", async ({
	page,
}) => {
	seededShop();
	await page.goto(`http://127.0.0.1:${E2E_FRAMER_PORT}/`);
	const frame = page.frameLocator("#site");
	await expect(frame.getByTestId("framed")).toBeVisible();
	await expect(
		frame.locator("button, input, textarea, select, a, form"),
	).toHaveCount(0);
});
