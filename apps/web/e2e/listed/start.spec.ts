import type { BrowserContext, Page } from "@playwright/test";
import {
	LISTED_SYSTEMS,
	type ListedSystem,
	SYSTEM_ONE,
	SYSTEM_TWO,
} from "../support/listed-systems";
import { expect, test } from "../support/policy-test";

/**
 * What the page does when it starts (main.tsx), before the app renders, on a build over a list of two systems
 * beside the two single-system variables: the build of deploy-web.yml once WEB_SYSTEMS_JSON is set. No stack is
 * needed: the spec answers every request to the two invented systems itself and records it, so each case reads
 * what the page sent, to whom and with which key. ISTQB:
 * - a decision table of a token in the address (its place: fragment, after a route, query, an open tab; its issuer:
 *   a listed system, any other) against what must hold: the address is cut, the page says the link was not used,
 *   nothing is stored, and only a listed issuer is asked to end the session, with that system's own key;
 * - equivalence partitions of the sessions a device holds when the page starts: under a key no system of this build
 *   owns (removed, and ended where the issuer is listed), and of the single project under supabase-js's own key on
 *   the day the list is deployed (adopted by its entry, never ended, with the device's tenant and stores);
 * - security S1 throughout: a token travels only to the system that issued it.
 */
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

/** Answers every request to the two systems (an empty result; no content for a sign-out) and records it. */
async function answerSystems(context: BrowserContext): Promise<Seen[]> {
	const seen: Seen[] = [];
	const origins = LISTED_SYSTEMS.map((system) => system.url);
	await context.route(
		(url) => origins.includes(url.origin),
		async (route) => {
			const request = route.request();
			seen.push({
				method: request.method(),
				url: request.url(),
				apikey: await request.headerValue("apikey"),
				authorization: await request.headerValue("authorization"),
			});
			const signOut = new URL(request.url()).pathname.endsWith("/logout");
			await route.fulfill({
				status: signOut ? 204 : 200,
				headers: { "access-control-allow-origin": "*" },
				...(signOut ? {} : { contentType: "application/json", body: "[]" }),
			});
		},
	);
	return seen;
}

/**
 * Every request that leaves the page's own origin and names the token anywhere: its address, a header or its body.
 * (The page's own server is given the address the browser was opened with, which nothing in the page can undo.)
 */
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

function signOutOf(system: ListedSystem, token: string): Seen {
	return {
		method: "POST",
		url: `${system.url}/auth/v1/logout?scope=local`,
		apikey: system.publishableKey,
		authorization: `Bearer ${token}`,
	};
}

/** The device's stored sessions: the listed systems' keys, any other `fnb.auth.*` key and supabase-js's own. */
async function sessionKeys(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		Object.keys(window.localStorage)
			.filter((key) => key.startsWith("fnb.auth.") || key.startsWith("sb-"))
			.sort(),
	);
}

async function signInScreen(page: Page) {
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
}

const withTokens = (token: string) =>
	`access_token=${token}&expires_in=3600&refresh_token=AbCdEfGh12345678&token_type=bearer&type=recovery`;

test.describe("security S2: a token in the address the page is opened with", () => {
	for (const [place, address] of [
		["in the fragment", (tokens: string) => `/?system=p1#${tokens}`],
		[
			"after a route",
			(tokens: string) => `/?system=p1#/mat-khau-moi#${tokens}`,
		],
		[
			"after an encoded '#'",
			(tokens: string) => `/?system=p1#/mat-khau-moi%23${tokens}`,
		],
		["in the query", (tokens: string) => `/?${tokens}#/dang-nhap`],
	] as const) {
		test(`decision table, a listed system's token ${place}: the address is cut, the link is called unusable, and only that system is asked to end the session`, async ({
			baseURL,
			context,
			page,
		}) => {
			const token = tokenOf(SYSTEM_ONE.url, `in-${place.length}`);
			const seen = await answerSystems(context);
			const carriers = carriersOf(context, token, baseURL);
			await page.goto(address(withTokens(token)));
			await expect(page.getByTestId("system-link-unusable")).toBeVisible();
			expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
			await expect
				.poll(() => signOuts(seen))
				.toEqual([signOutOf(SYSTEM_ONE, token)]);
			// S1: the token went to its own system's sign-out and nowhere else, system 2 included
			expect(carriers).toEqual([
				`POST ${SYSTEM_ONE.url}/auth/v1/logout?scope=local`,
			]);
			expect(
				seen.filter((request) => request.url.startsWith(SYSTEM_TWO.url)),
			).toEqual([]);
			// nobody is signed in and nothing of the link is kept
			expect(await sessionKeys(page)).toEqual([]);
			await page.reload();
			expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
			expect(signOuts(seen)).toHaveLength(1);
		});
	}

	test("decision table, a token no listed system issued: the address is cut and nobody is asked anything about it", async ({
		baseURL,
		context,
		page,
	}) => {
		const token = tokenOf("https://unlisted.example", "elsewhere");
		const seen = await answerSystems(context);
		const carriers = carriersOf(context, token, baseURL);
		await page.goto(`/?system=p1#${withTokens(token)}`);
		await expect(page.getByTestId("system-link-unusable")).toBeVisible();
		await signInScreen(page);
		expect(page.url()).not.toMatch(/access_token|refresh_token|AbCdEfGh/);
		await page.waitForLoadState("networkidle");
		expect(signOuts(seen)).toEqual([]);
		expect(carriers).toEqual([]);
		expect(await sessionKeys(page)).toEqual([]);
	});

	test("state transition, tokens arrive in a tab that is already open: the same holds, once per token", async ({
		context,
		page,
	}) => {
		const token = tokenOf(SYSTEM_TWO.url, "open-tab");
		const seen = await answerSystems(context);
		await page.goto("/?system=p2");
		await signInScreen(page);
		await expect(page.getByTestId("system-link-unusable")).toHaveCount(0);
		await page.evaluate((fragment) => {
			window.location.hash = fragment;
		}, withTokens(token));
		await expect
			.poll(() => page.url())
			.not.toMatch(/access_token|refresh_token/);
		await expect(page.getByTestId("system-link-unusable")).toBeVisible();
		// the token is system 2's: its Auth is asked with its own key, never system 1's
		await expect
			.poll(() => signOuts(seen))
			.toEqual([signOutOf(SYSTEM_TWO, token)]);
		expect(await sessionKeys(page)).toEqual([]);
	});
});

test.describe("the sessions a device holds when the page starts", () => {
	function storedSession(token: string) {
		return JSON.stringify({
			access_token: token,
			refresh_token: "AbCdEfGh12345678",
			token_type: "bearer",
			expires_in: 3600,
			expires_at: Math.floor(Date.now() / 1000) + 3600,
			user: {
				id: "00000000-0000-4000-8000-000000000001",
				aud: "authenticated",
				role: "authenticated",
				// written in two parts: no whole address stands in a tracked file
				email: ["member", "example.com"].join("@"),
				app_metadata: {},
				user_metadata: {},
				created_at: "2026-01-01T00:00:00Z",
			},
		});
	}

	test("equivalence partitions of a key no listed system owns: each is removed, and its session ended only where the issuer is listed", async ({
		context,
		page,
	}) => {
		const renamed = tokenOf(SYSTEM_TWO.url, "renamed-entry");
		const gone = tokenOf("https://unlisted.example", "left-the-list");
		const seen = await answerSystems(context);
		await page.goto("/?system=p2");
		await signInScreen(page);
		await page.evaluate(
			(stored) => {
				for (const [key, value] of Object.entries(stored)) {
					window.localStorage.setItem(key, value);
				}
			},
			{
				// an entry of this list under the id it had before, and a system that left the list
				"fnb.auth.old": storedSession(renamed),
				"fnb.auth.p9": storedSession(gone),
				"fnb.auth.p9-code-verifier": "AbCdEfGh12345678",
			},
		);
		await page.reload();
		await signInScreen(page);
		expect(await sessionKeys(page)).toEqual([]);
		await expect
			.poll(() => signOuts(seen))
			.toEqual([signOutOf(SYSTEM_TWO, renamed)]);
	});

	test("use case, the day the list is deployed: the single project's session and the device's tenant and stores go to its entry, listed last, and the session is not ended", async ({
		baseURL,
		context,
		page,
	}) => {
		const token = tokenOf(SYSTEM_ONE.url, "of-the-one-system-page");
		const seen = await answerSystems(context);
		const carriers = carriersOf(context, token, baseURL);
		await page.goto("/?system=p2");
		await signInScreen(page);
		const preferences = {
			activeSystemId: "default",
			scopes: { default: { tenantId: "t-of-before", storeIds: ["s-2"] } },
		};
		await page.evaluate(
			(stored) => {
				window.localStorage.clear();
				for (const [key, value] of Object.entries(stored)) {
					window.localStorage.setItem(key, value);
				}
			},
			{
				// what the page of one system left on the device: supabase-js's own key, and the scope `default`
				"sb-127-auth-token": storedSession(token),
				"fnb.preferences.v2": JSON.stringify(preferences),
			},
		);
		await page.goto("/");
		await expect.poll(() => sessionKeys(page)).toEqual(["fnb.auth.p1"]);
		const adopted = await page.evaluate(() => ({
			session: JSON.parse(window.localStorage.getItem("fnb.auth.p1") ?? "{}"),
			preferences: JSON.parse(
				window.localStorage.getItem("fnb.preferences.v2") ?? "{}",
			),
		}));
		expect(adopted.session.access_token).toBe(token);
		expect(adopted.preferences.activeSystemId).toBe("p1");
		expect(adopted.preferences.scopes.p1).toEqual(preferences.scopes.default);
		// signed in to system 1 without a sign-in screen: the app asks system 1 for its data with the session
		await expect
			.poll(() =>
				seen.some(
					(request) =>
						request.url.startsWith(`${SYSTEM_ONE.url}/rest/v1/`) &&
						request.authorization === `Bearer ${token}`,
				),
			)
			.toBe(true);
		await expect(page.getByRole("heading", { name: "Đăng nhập" })).toHaveCount(
			0,
		);
		// the adopted session is the member's own: nothing ends it, and it never travels to system 2 (S1)
		expect(signOuts(seen)).toEqual([]);
		expect(
			carriers.filter((carrier) => !carrier.includes(SYSTEM_ONE.url)),
		).toEqual([]);
	});
});
