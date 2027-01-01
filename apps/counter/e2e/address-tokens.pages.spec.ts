import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// counter:e2e/address-tokens (ADR-088): what the counter does, before it renders, with a session's tokens in the
// address it is opened with. The counter shares its host with the manager page, so Auth accepts its address as the
// return address of a recovery that anyone can ask for with a member's e-mail address; asked for without PKCE, the
// link returns with the member's working session in the address. The build is the one of the Pages folder
// (pages-site.ts) and needs no local stack: the spec answers every request to the counter's system itself and
// records it, so each case reads what the page sent, to whom and with which key.
// - decision table of the token (its place: the fragment, after a route, after an encoded '#', the query, a tab
//   that is already open; its issuer: the counter's own Auth, any other) against what must hold: the address is
//   cut, nobody is signed in, and only the counter's own Auth is asked to end the session, with the counter's key;
// - security: the token never travels to another origin, and a token of another issuer is sent nowhere at all.
// Chromium and WebKit (the iPad's engine) both run it. The service worker is kept out: it leaves every request of
// another origin to the browser (public/sw.js), and under a worker WebKit shows a spec none of the page's requests.

const SYSTEM_URL = (
	process.env.SUPABASE_URL ?? "http://127.0.0.1:54321"
).replace(/\/+$/, "");
const PUBLISHABLE_KEY =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";

interface Seen {
	readonly method: string;
	readonly url: string;
	readonly apikey: string | null;
	readonly authorization: string | null;
}

function part(value: object): string {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** An access token in Auth's shape for one issuer. Nobody signed it: the spec's own answers are its Auth. */
function tokenOf(origin: string, session: string): string {
	return [
		part({ alg: "HS256", typ: "JWT" }),
		part({
			iss: `${origin}/auth/v1`,
			sub: "00000000-0000-4000-8000-000000000001",
			session_id: session,
			role: "authenticated",
			exp: Math.floor(Date.now() / 1000) + 3600,
		}),
		"AbCdEfGh12345678",
	].join(".");
}

const withTokens = (token: string) =>
	`access_token=${token}&expires_in=3600&refresh_token=AbCdEfGh12345678&token_type=bearer&type=recovery`;

/** Answers every request to the counter's system (no content) and records it; nothing reaches a real Auth. */
async function answerSystem(context: BrowserContext): Promise<Seen[]> {
	const seen: Seen[] = [];
	const origin = new URL(SYSTEM_URL).origin;
	await context.route(
		(url) => url.origin === origin,
		async (route) => {
			const request = route.request();
			seen.push({
				method: request.method(),
				url: request.url(),
				apikey: await request.headerValue("apikey"),
				authorization: await request.headerValue("authorization"),
			});
			await route.fulfill({
				status: 204,
				headers: { "access-control-allow-origin": "*" },
			});
		},
	);
	return seen;
}

/** Every request that leaves the page's own origin and names the token: its address, a header or its body. */
function carriersOf(
	context: BrowserContext,
	token: string,
	baseURL: string | undefined,
): string[] {
	const own = new URL(baseURL ?? "http://127.0.0.1").origin;
	const carriers: string[] = [];
	context.on("request", (request) => {
		if (new URL(request.url()).origin === own) return;
		const headers = Object.values(request.headers()).join(" ");
		const body = request.postData() ?? "";
		if (`${request.url()} ${headers} ${body}`.includes(token)) {
			carriers.push(`${request.method()} ${request.url()}`);
		}
	});
	return carriers;
}

const signOuts = (seen: readonly Seen[]) =>
	seen.filter((request) => new URL(request.url).pathname.endsWith("/logout"));

function signOutOf(token: string): Seen {
	return {
		method: "POST",
		url: `${SYSTEM_URL}/auth/v1/logout?scope=local`,
		apikey: PUBLISHABLE_KEY,
		authorization: `Bearer ${token}`,
	};
}

/** The counter's stored sessions, under its own key or supabase-js's. */
async function sessionKeys(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		Object.keys(window.localStorage)
			.filter(
				(key) => key.startsWith("fnb-counter-auth") || key.startsWith("sb-"),
			)
			.sort(),
	);
}

test.use({ serviceWorkers: "block" });

test.describe("security: a session's tokens in the counter's address", () => {
	for (const [place, address] of [
		["in the fragment", (tokens: string) => `./#${tokens}`],
		["after a route", (tokens: string) => `./#/ban#${tokens}`],
		["after an encoded '#'", (tokens: string) => `./#/ban%23${tokens}`],
		["in the query", (tokens: string) => `./?${tokens}`],
	] as const) {
		test(`decision table, a token of the counter's own Auth ${place}: the address is cut, nobody is signed in, and that Auth alone is asked to end the session`, async ({
			baseURL,
			context,
			page,
		}) => {
			const token = tokenOf(SYSTEM_URL, `counter-${place.length}`);
			const seen = await answerSystem(context);
			const carriers = carriersOf(context, token, baseURL);
			await page.goto(address(withTokens(token)));
			await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
			expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
			await expect.poll(() => signOuts(seen)).toEqual([signOutOf(token)]);
			expect(carriers).toEqual([
				`POST ${SYSTEM_URL}/auth/v1/logout?scope=local`,
			]);
			expect(await sessionKeys(page)).toEqual([]);
			// a reload has nothing left to read, and asks nothing again
			await page.reload();
			await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
			expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
			expect(signOuts(seen)).toHaveLength(1);
		});
	}

	test("decision table, a token another Auth issued: the address is cut and the token is sent nowhere", async ({
		baseURL,
		context,
		page,
	}) => {
		const token = tokenOf("https://unlisted.example", "elsewhere");
		const seen = await answerSystem(context);
		const carriers = carriersOf(context, token, baseURL);
		await page.goto(`./#${withTokens(token)}`);
		await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
		expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
		await page.waitForLoadState("networkidle");
		expect(signOuts(seen)).toEqual([]);
		expect(carriers).toEqual([]);
		expect(await sessionKeys(page)).toEqual([]);
	});

	test("state transition, tokens arrive in a tab that is already open: the same holds, once", async ({
		context,
		page,
	}) => {
		const token = tokenOf(SYSTEM_URL, "open-tab");
		const seen = await answerSystem(context);
		await page.goto("./");
		await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
		await page.evaluate((fragment) => {
			window.location.hash = fragment;
		}, withTokens(token));
		await expect
			.poll(() => page.url())
			.not.toMatch(/access_token|refresh_token/);
		await expect.poll(() => signOuts(seen)).toEqual([signOutOf(token)]);
		await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
		expect(await sessionKeys(page)).toEqual([]);
	});
});
