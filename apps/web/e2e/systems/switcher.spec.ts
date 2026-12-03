import type { Page, Request } from "@playwright/test";
import { expect, test } from "../support/policy-test";
import {
	createSettingsFixture,
	type SettingsFixture,
	type SettingsLogin,
} from "../support/settings-fixture";

/**
 * The shop switcher across two systems (design part 1, tests 1.13 use cases and S1, S2, S3, S6, S7), on two local
 * Supabase stacks built from the migrations. Run it with (docs/web-app.md "Several systems"):
 *   E2E_SYSTEMS='[{"id":"p1",…},{"id":"p2",…}]'          the list the page is built with
 *   E2E_SYSTEM_DATABASES='p1=postgresql://…,p2=postgresql://…'   loopback databases for the fixtures
 *   E2E_SYSTEM_MAIL='p2=http://127.0.0.1:<mail port>'     the second stack's mail catcher (password reset)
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
const mail = pairs(process.env.E2E_SYSTEM_MAIL);
const [one, two] = listed;
const configured =
	one !== undefined &&
	two !== undefined &&
	databases.has(one.id) &&
	databases.has(two.id);

test.skip(
	!configured,
	"two local stacks are not configured (E2E_SYSTEMS, E2E_SYSTEM_DATABASES)",
);
test.describe.configure({ mode: "serial" });

const fixtures = new Map<string, SettingsFixture>();
const first = () => fixtures.get(one?.id ?? "") as SettingsFixture;
const second = () => fixtures.get(two?.id ?? "") as SettingsFixture;

test.beforeAll(async () => {
	for (const system of [one, two]) {
		if (!system) continue;
		fixtures.set(
			system.id,
			await createSettingsFixture({
				E2E_DATABASE_URL: databases.get(system.id),
			}),
		);
	}
});

test.afterAll(async () => {
	for (const fixture of fixtures.values()) await fixture.teardown();
});

/** S1: every request to a system's origin carries no bearer or one issued by that system's Auth. */
function watchBearers(page: Page): string[] {
	const problems: string[] = [];
	const origins = new Map(
		listed.map((system) => [new URL(system.url).origin, system.id]),
	);
	page.on("request", (request: Request) => {
		const origin = new URL(request.url()).origin;
		if (!origins.has(origin)) return;
		const bearer = /^Bearer (.+)$/.exec(
			request.headers().authorization ?? "",
		)?.[1];
		if (!bearer || !bearer.startsWith("eyJ")) return;
		const payload = JSON.parse(
			Buffer.from(bearer.split(".")[1] ?? "", "base64url").toString("utf8"),
		) as { iss?: string };
		if (payload.iss !== `${origin}/auth/v1`) {
			problems.push(`${origins.get(origin)} got a token of ${payload.iss}`);
		}
	});
	return problems;
}

async function signInHere(page: Page, login: SettingsLogin) {
	await page.getByLabel("E-mail").fill(login.email);
	await page.getByLabel("Mật khẩu").fill(login.password);
	await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
}

function switcher(page: Page) {
	return page.getByTestId("shop-switcher");
}

/** Opens the menu and checks it stays open (a page that focuses its heading after loading closes a popover). */
async function openSwitcher(page: Page) {
	const menu = page.getByTestId("switcher-menu");
	await expect(async () => {
		if (!(await menu.isVisible())) await switcher(page).click();
		await expect(menu).toBeVisible({ timeout: 2_000 });
		await page.waitForTimeout(400);
		await expect(menu).toBeVisible({ timeout: 100 });
	}).toPass({ timeout: 20_000 });
}

function group(page: Page, systemId: string) {
	return page.locator(
		`[data-testid="switcher-system"][data-system="${systemId}"]`,
	);
}

/** The stored sessions: `fnb.auth.<listed id>`, and any supabase-js default key (there must be none). */
async function storedKeys(page: Page): Promise<string[]> {
	const ids = listed.map((system) => system.id);
	return page.evaluate(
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

/** Every key a system's session left behind (verifiers, user), for the sign-out checks. */
async function keysOf(page: Page, systemId: string): Promise<string[]> {
	return page.evaluate(
		(id) =>
			Object.keys(window.localStorage).filter(
				(key) => key === `fnb.auth.${id}` || key.startsWith(`fnb.auth.${id}-`),
			),
		systemId,
	);
}

let page: Page;
let bearerProblems: string[] = [];

test.beforeAll(async ({ browser }) => {
	page = await browser.newPage();
	bearerProblems = watchBearers(page);
});

test.afterAll(async () => {
	await page.close();
});

test("the login page names the system it signs into; the switcher lists both systems", async () => {
	if (!one || !two) return;
	await page.goto("/");
	await expect(page.getByTestId("login-system")).toHaveAttribute(
		"data-system",
		one.id,
	);
	await expect(page.getByTestId("login-system")).toContainText(
		new URL(one.url).host,
	);
	await signInHere(page, first().logins.owner);
	await expect(switcher(page)).toContainText(first().name);
	await openSwitcher(page);
	await expect(group(page, one.id).getByTestId("switcher-shop")).toHaveText(
		`${first().name}Chủ`,
	);
	await expect(group(page, two.id).getByTestId("switcher-sign-in")).toHaveText(
		`Đăng nhập ${two.label}`,
	);
	await expect(page.locator("body")).not.toContainText(second().name);
});

test("signing in to the second system keeps the first; each session reads only its own data", async () => {
	if (!one || !two) return;
	await group(page, two.id).getByTestId("switcher-sign-in").click();
	await expect(page.getByTestId("login-system")).toHaveAttribute(
		"data-system",
		two.id,
	);
	await signInHere(page, second().logins.owner);
	await expect(switcher(page)).toContainText(second().name);
	await expect(page.locator("main")).not.toContainText(first().name);
	expect(await storedKeys(page)).toEqual([
		`fnb.auth.${one.id}`,
		`fnb.auth.${two.id}`,
	]);

	// S7 from outside the page (the page itself never does this): system 2's token reads none of system 1's
	// rows. Two local stacks share the CLI's default JWT secret, so system 1 even accepts the token (cloud projects
	// do not): which is why the page refuses a foreign issuer itself (S1, the watcher above).
	const token = await page.evaluate(
		(key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").access_token,
		`fnb.auth.${two.id}`,
	);
	const foreign = await fetch(`${one.url}/rest/v1/tenants?select=id`, {
		headers: {
			apikey: (one as ListedSystem & { publishableKey: string }).publishableKey,
			Authorization: `Bearer ${token}`,
		},
	});
	expect(await foreign.text()).not.toContain(first().tenantId);

	await openSwitcher(page);
	await expect(group(page, one.id).getByTestId("switcher-shop")).toHaveText(
		`${first().name}Chủ`,
	);
	await expect(group(page, two.id).getByTestId("switcher-shop")).toHaveText(
		`${second().name}Chủ`,
	);
	await page.keyboard.press("Escape");
});

test("switching keeps each session: no sign-in either way, and the route stays", async () => {
	if (!one || !two) return;
	await page.goto("/#/bao-cao/ngay");
	await expect(switcher(page)).toContainText(second().name);
	// the report moves focus to its heading once loaded, which would close an open menu
	await expect(
		page.getByRole("heading", { level: 1, name: "Báo cáo ngày" }),
	).toBeFocused();
	await openSwitcher(page);
	await group(page, one.id).getByTestId("switcher-shop").click();
	await expect(switcher(page)).toContainText(first().name);
	await expect(page).toHaveURL(/#\/bao-cao\/ngay/);
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(page.locator("main")).not.toContainText(second().name);
	await openSwitcher(page);
	await group(page, two.id).getByTestId("switcher-shop").click();
	await expect(switcher(page)).toContainText(second().name);
	await page.reload();
	await expect(switcher(page)).toContainText(second().name);
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toHaveCount(0);
});

test("S3: an unlisted ?system= is refused, the active system and both sessions unchanged", async () => {
	if (!one || !two) return;
	for (const address of ["/?system=p9#/", "/?system=..%2F#/", "/?code=abc#/"]) {
		await page.goto(address);
		await expect(page.getByTestId("system-link-refused")).toBeVisible();
		await expect(switcher(page)).toContainText(second().name);
		expect(new URL(page.url()).search).toBe("");
	}
	expect(await storedKeys(page)).toEqual([
		`fnb.auth.${one.id}`,
		`fnb.auth.${two.id}`,
	]);
});

test("S2: a code another system issued, sent with this system's id, signs nobody in", async () => {
	if (!one || !two) return;
	const tokenCalls: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/auth/v1/token?grant_type=pkce")) {
			tokenCalls.push(new URL(request.url()).origin);
		}
	});
	await page.goto(
		`/?system=${one.id}&code=00000000-0000-0000-0000-000000000000#/`,
	);
	await expect(switcher(page)).toContainText(first().name);
	expect(tokenCalls.every((origin) => origin === new URL(one.url).origin)).toBe(
		true,
	);
	expect(await storedKeys(page)).toEqual([
		`fnb.auth.${one.id}`,
		`fnb.auth.${two.id}`,
	]);
});

test("sign-out of one system keeps the other", async () => {
	if (!one || !two) return;
	await openSwitcher(page);
	await group(page, two.id).getByTestId("switcher-sign-out").click();
	await expect.poll(() => storedKeys(page)).toEqual([`fnb.auth.${one.id}`]);
	expect(await keysOf(page, two.id)).toEqual([]);
	// the first system is still signed in: switching to it needs no password
	await openSwitcher(page);
	await expect(
		group(page, two.id).getByTestId("switcher-sign-in"),
	).toBeVisible();
	await group(page, one.id).getByTestId("switcher-shop").click();
	await expect(switcher(page)).toContainText(first().name);
	await expect(
		page.getByRole("heading", { level: 1, name: "Hôm nay" }),
	).toBeVisible();
});

test("a password reset for the second system lands in that system only", async ({
	request,
}) => {
	const catcher = two ? mail.get(two.id) : undefined;
	test.skip(
		!catcher,
		"no mail catcher for the second system (E2E_SYSTEM_MAIL)",
	);
	if (!one || !two || !catcher) return;
	const startedAt = Date.now();
	await openSwitcher(page);
	await group(page, two.id).getByTestId("switcher-sign-in").click();
	await expect(page.getByTestId("login-system")).toHaveAttribute(
		"data-system",
		two.id,
	);
	await page.getByRole("link", { name: "Quên mật khẩu?" }).click();
	await page.getByLabel("E-mail").fill(second().logins.manager.email);
	await page.getByRole("button", { name: "Gửi liên kết" }).click();
	await expect(page.getByTestId("reset-sent")).toBeVisible();
	let link = "";
	await expect
		.poll(
			async () => {
				const list = (await (
					await request.get(`${catcher}/api/v1/messages?limit=20`)
				).json()) as {
					messages: {
						ID: string;
						Created: string;
						To: { Address: string }[];
					}[];
				};
				const message = list.messages.find(
					(entry) =>
						Date.parse(entry.Created) >= startedAt - 1_000 &&
						entry.To.some((to) => to.Address === second().logins.manager.email),
				);
				if (!message) return "";
				const body = (await (
					await request.get(`${catcher}/api/v1/message/${message.ID}`)
				).json()) as { Text: string };
				link = /https?:\/\/\S+/.exec(body.Text)?.[0] ?? "";
				return link;
			},
			{ timeout: 20_000 },
		)
		.not.toBe("");
	await page.goto(link.replace(/&amp;/g, "&"));
	await expect(
		page.getByRole("button", { name: "Lưu mật khẩu" }),
	).toBeVisible();
	expect(new URL(page.url()).search).toBe("");
	expect(await storedKeys(page)).toEqual([
		`fnb.auth.${one.id}`,
		`fnb.auth.${two.id}`,
	]);
	await page.getByLabel("Mật khẩu mới").fill("e2e-new-password-of-p2");
	await page.getByRole("button", { name: "Lưu mật khẩu" }).click();
	await page.getByRole("button", { name: "Vào ứng dụng" }).click();
	await expect(switcher(page)).toContainText(second().name);
	await openSwitcher(page);
	await expect(group(page, two.id).getByTestId("switcher-shop")).toHaveText(
		`${second().name}Quản lý`,
	);
	await expect(group(page, one.id).getByTestId("switcher-shop")).toHaveText(
		`${first().name}Chủ`,
	);
	await page.keyboard.press("Escape");
});

test("sign-out of all ends every system's session on this device", async () => {
	if (!one || !two) return;
	if ((await storedKeys(page)).length < 2) {
		test.skip(true, "the reset step did not run");
	}
	await openSwitcher(page);
	await page.getByTestId("switcher-sign-out-all").click();
	await expect.poll(() => storedKeys(page)).toEqual([]);
	expect(await keysOf(page, one.id)).toEqual([]);
	expect(await keysOf(page, two.id)).toEqual([]);
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
	expect(bearerProblems).toEqual([]);
});
