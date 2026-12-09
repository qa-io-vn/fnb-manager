import type { Page } from "@playwright/test";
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
 * returns them, sign nobody in and do not stay in the address bar or in the history entry.
 */
interface ListedSystem {
	id: string;
	label: string;
	url: string;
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

test("S2: tokens in the address, as an invitation returns them, sign nobody in and do not stay in the address", async ({
	browser,
}) => {
	if (!two) return;
	// real tokens of this system, valid at its Auth while the first page stays signed in
	const session = await page.evaluate(
		(key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"),
		`fnb.auth.${two.id}`,
	);
	expect(typeof session.access_token).toBe("string");
	const fragment = new URLSearchParams({
		access_token: session.access_token,
		expires_in: "3600",
		refresh_token: session.refresh_token,
		token_type: "bearer",
		type: "invite",
	}).toString();
	for (const address of [
		`/?system=${two.id}#${fragment}`,
		`/?system=${two.id}#/mat-khau-moi#${fragment}`,
	]) {
		// another device: a new browser context holds no session and no saved choice
		const context = await browser.newContext();
		const visitor = await context.newPage();
		try {
			await visitor.goto(address);
			await expect(
				visitor
					.getByRole("heading", { name: "Đăng nhập" })
					.or(visitor.getByText("Liên kết đặt lại không còn hiệu lực.")),
			).toBeVisible();
			await expect(
				visitor.getByRole("heading", { level: 1, name: "Hôm nay" }),
			).toHaveCount(0);
			expect(await storedKeys(visitor)).toEqual([]);
			expect(new URL(visitor.url()).search).toBe("");
			// the tokens are a working session: they leave the address bar, and Back does not bring them back
			expect(visitor.url()).not.toMatch(/access_token|refresh_token/);
			if (address.includes("#/mat-khau-moi#")) {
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
	// the first page was not touched: it is still signed in to the second system
	expect(await storedKeys()).toEqual([`fnb.auth.${two.id}`]);
});
