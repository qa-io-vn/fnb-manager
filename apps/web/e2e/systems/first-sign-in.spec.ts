import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../support/policy-test";
import {
	createSettingsFixture,
	type SettingsFixture,
	type SettingsLogin,
} from "../support/settings-fixture";

/**
 * The first sign-in of a member of the second listed system (ADR-088), on the two local stacks of switcher.spec.ts
 * and with the same variables (E2E_SYSTEMS, E2E_SYSTEM_DATABASES). The login exists with a password, the way
 * `fnb tenant add-member` creates it: no e-mail is read here. ISTQB: a use case (open the address of the system,
 * sign in, replace the password, sign in again), a decision table of the current password on the new-password page
 * (wrong, right), and the security cases that tokens in an address, as an invitation or a recovery without PKCE
 * returns them, sign nobody in, do not stay in the address bar or in the history entry, and are ended at Auth.
 */
interface ListedSystem {
	id: string;
	label: string;
	url: string;
	publishableKey: string;
}

function pairs(raw: string | undefined): Map<string, string> {
	return new Map(
		(raw ?? "")
			.split(",")
			.map((pair) => pair.split("=") as [string, string])
			.filter(([key, value]) => key && value)
			.map(([key, ...rest]) => [key, rest.join("=")]),
	);
}

const listed: ListedSystem[] = process.env.E2E_SYSTEMS
	? JSON.parse(process.env.E2E_SYSTEMS)
	: [];
const databases = pairs(process.env.E2E_SYSTEM_DATABASES);
const [one, two] = listed;
const configured =
	one !== undefined &&
	two !== undefined &&
	databases.has(one.id) &&
	databases.has(two.id);
const NEW_PASSWORD = "e2e-first-password-of-p2";

test.skip(
	!configured,
	"two local stacks are not configured (E2E_SYSTEMS, E2E_SYSTEM_DATABASES)",
);
test.describe.configure({ mode: "serial" });

let fixture: SettingsFixture;
let page: Page;

test.beforeAll(async ({ browser }) => {
	if (!two) return;
	fixture = await createSettingsFixture({
		E2E_DATABASE_URL: databases.get(two.id),
	});
	page = await browser.newPage();
});

test.afterAll(async () => {
	await page?.close();
	await fixture?.teardown();
});

async function signInHere(login: SettingsLogin, password = login.password) {
	await page.getByLabel("E-mail").fill(login.email);
	await page.getByLabel("Mật khẩu").fill(password);
	await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
}

/** The stored sessions of the listed systems, and any supabase-js default key (there must be none). */
async function storedKeys(target: Page = page): Promise<string[]> {
	const ids = listed.map((system) => system.id);
	return target.evaluate(
		(known) =>
			Object.keys(window.localStorage)
				.filter(
					(key) =>
						known.some((id) => key === `fnb.auth.${id}`) ||
						/^sb-.*-auth-token$/.test(key),
				)
				.sort(),
		ids,
	);
}

async function expectSignInOfSecondSystem() {
	if (!two) return;
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
	await expect(page.getByTestId("login-system")).toHaveAttribute(
		"data-system",
		two.id,
	);
}

test("the address with ?system= opens the second system's sign-in, and the member signs in with the password of the login", async () => {
	if (!two) return;
	await page.goto(`/?system=${two.id}`);
	await expectSignInOfSecondSystem();
	await expect(page.getByTestId("login-system")).toContainText(
		new URL(two.url).host,
	);
	expect(new URL(page.url()).search).toBe("");
	await signInHere(fixture.logins.manager);
	await expect(page.getByTestId("shop-switcher")).toContainText(fixture.name);
	expect(await storedKeys()).toEqual([`fnb.auth.${two.id}`]);
});

test("signed in, the member replaces the password at #/mat-khau-moi without an e-mail, with the current password, and signs in with the new one", async () => {
	if (!two) return;
	await page.goto("/#/mat-khau-moi");
	// with two systems the form names the one whose password it changes
	await expect(page.getByTestId("new-password-system")).toContainText(
		new URL(two.url).host,
	);
	// security: a session alone is not enough, the current password is asked for and Auth checks it
	await page.getByLabel("Mật khẩu hiện tại").fill("not-the-current-password");
	await page.getByLabel("Mật khẩu mới").fill(NEW_PASSWORD);
	await page.getByRole("button", { name: "Lưu mật khẩu" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"Mật khẩu hiện tại không đúng.",
	);
	await page
		.getByLabel("Mật khẩu hiện tại")
		.fill(fixture.logins.manager.password);
	await page.getByRole("button", { name: "Lưu mật khẩu" }).click();
	await page.getByRole("button", { name: "Vào ứng dụng" }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
	await page.evaluate(() => window.localStorage.clear());
	await page.goto(`/?system=${two.id}`);
	await expectSignInOfSecondSystem();
	await signInHere(fixture.logins.manager, NEW_PASSWORD);
	expect(await storedKeys()).toEqual([`fnb.auth.${two.id}`]);
});

/** One more session of the login, made at Auth itself: a link's tokens are never those of the page under test. */
async function sessionAtAuth(
	request: APIRequestContext,
	system: ListedSystem,
	login: SettingsLogin,
	password: string,
): Promise<{ access_token: string; refresh_token: string }> {
	const response = await request.post(
		`${system.url}/auth/v1/token?grant_type=password`,
		{
			headers: { apikey: system.publishableKey },
			data: { email: login.email, password },
		},
	);
	expect(response.status()).toBe(200);
	return response.json();
}

/** What Auth answers to the access token: 200 while its session lives, a refusal once the session was ended. */
async function statusAtAuth(
	request: APIRequestContext,
	system: ListedSystem,
	accessToken: string,
): Promise<number> {
	const response = await request.get(`${system.url}/auth/v1/user`, {
		headers: {
			apikey: system.publishableKey,
			authorization: `Bearer ${accessToken}`,
		},
	});
	return response.status();
}

// Security S2, a decision table of where the tokens stand (after '#', after the route) and what must then hold:
// nobody is signed in, the address is cut, the page says the link was not used, and the session the address
// carried is ended at Auth, so the copy a browser keeps in its history opens nothing.
test("S2: tokens in the address, as an invitation returns them, sign nobody in, do not stay in the address, and their session is ended", async ({
	browser,
	request,
}) => {
	if (!two) return;
	const own = await page.evaluate(
		(key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"),
		`fnb.auth.${two.id}`,
	);
	expect(typeof own.access_token).toBe("string");
	for (const route of ["", "/mat-khau-moi#"]) {
		// real tokens of this system: a session of its own, as a link's are, while the first page stays signed in
		const session = await sessionAtAuth(
			request,
			two,
			fixture.logins.manager,
			NEW_PASSWORD,
		);
		expect(await statusAtAuth(request, two, session.access_token)).toBe(200);
		const fragment = new URLSearchParams({
			access_token: session.access_token,
			expires_in: "3600",
			refresh_token: session.refresh_token,
			token_type: "bearer",
			type: "invite",
		}).toString();
		// another device: a new browser context holds no session and no saved choice
		const context = await browser.newContext();
		const visitor = await context.newPage();
		try {
			await visitor.goto(`/?system=${two.id}#${route}${fragment}`);
			await expect(
				visitor
					.getByRole("heading", { name: "Đăng nhập" })
					.or(visitor.getByText("Liên kết đặt lại không còn hiệu lực.")),
			).toBeVisible();
			await expect(
				visitor.getByRole("heading", { level: 1, name: "Hôm nay" }),
			).toHaveCount(0);
			// the member is told that the link was not used, instead of meeting a plain sign-in screen
			await expect(visitor.getByTestId("system-link-unusable")).toBeVisible();
			expect(await storedKeys(visitor)).toEqual([]);
			expect(new URL(visitor.url()).search).toBe("");
			// the tokens are a working session: they leave the address bar, and Back does not bring them back
			expect(visitor.url()).not.toMatch(/access_token|refresh_token/);
			// and the session itself is ended at Auth: the browser's history may keep the address it was given
			await expect
				.poll(() => statusAtAuth(request, two, session.access_token), {
					timeout: 15_000,
				})
				.toBeGreaterThanOrEqual(400);
			if (route !== "") {
				expect(new URL(visitor.url()).hash).toBe("#/mat-khau-moi");
				await visitor.getByRole("link", { name: "Quên mật khẩu?" }).click();
				await expect(
					visitor.getByRole("button", { name: "Gửi liên kết" }),
				).toBeVisible();
				await visitor.goBack();
				await expect(
					visitor.getByText("Liên kết đặt lại không còn hiệu lực."),
				).toBeVisible();
				expect(visitor.url()).not.toMatch(/access_token|refresh_token/);
			}
		} finally {
			await context.close();
		}
	}
	// the first page was not touched: it is still signed in to the second system, and its session lives at Auth
	expect(await storedKeys()).toEqual([`fnb.auth.${two.id}`]);
	expect(await statusAtAuth(request, two, own.access_token)).toBe(200);
});
