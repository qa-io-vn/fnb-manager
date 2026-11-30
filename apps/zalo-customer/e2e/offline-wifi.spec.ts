// C13 (C16's Wi-Fi card) in the ordering build (VITE_ORDERING=on) on the ordering projects at 390 px: light, dark, and
// an iPhone in WebKit. The data is the demo world with its strict network (?net=strict: a call made or answered while
// the browser is offline fails like a dropped request). ISTQB:
// - state transitions: online (the home read keeps the store's Wi-Fi in Native Storage) → offline → a screen never read
//   (C12, C07) is the offline state with the shop's Wi-Fi and its copy action, no banner → back online, the screen
//   reads its data;
// - equivalence partitions of the store's Wi-Fi: with a password, none published (no card offline);
// - decision table of the card's title, the row this build can reach: the app's store known (the home named it) and the
//   kept entry its own, "Wi-Fi quán" without a store's name (data-named false). The rows of an unknown store ("Wi-Fi
//   quán {store}", its own entry or another store's) need an entry kept before the page loads, which the mock's
//   in-memory Native Storage cannot hold across a load: unit/wifi-memory and component/offline-wifi cover them;
// - error guessing: the app opened offline with nothing kept: C01 is the offline state, no card, no banner;
// - security: only the store's code and name, the network and its password are kept on the phone; the password
//   reaches the clipboard only through the button.
// Every frame goes through the screen checks (axe contrast, 44 px targets, text from 12 px). The screens for the review
// are written to C13_SHOTS_DIR when it is set.
import {
	checkMiniAppScreen,
	expectTextAtLeast12,
} from "@fnb/zalo-mini/testing/design-checks";
import { expect, type Page, test } from "@playwright/test";
import { nativeStorageKeys, watchCustomerPage } from "./customer-checks";

const COPIED = "__C13_COPIED__";
const WIFI = { name: "QuanMau-Khach", password: "camonban2026" };
const KEY = "fnb.store-wifi";

test.use({ viewport: { width: 390, height: 844 } });

async function checkScreen(page: Page): Promise<void> {
	await checkMiniAppScreen(page);
	await expectTextAtLeast12(page);
}

async function shot(page: Page, name: string): Promise<void> {
	const folder = process.env.C13_SHOTS_DIR;
	if (folder === undefined || folder === "") return;
	const project = test.info().project.name;
	if (project !== "ordering-light" && project !== "ordering-dark") return;
	const scheme = project === "ordering-dark" ? "dark" : "light";
	await page.screenshot({ path: `${folder}/${name}-${scheme}-phone.png` });
}

async function copied(page: Page): Promise<string[]> {
	return page.evaluate(
		(name) => (window as unknown as Record<string, string[]>)[name] ?? [],
		COPIED,
	);
}

/**
 * The phone loses its network: the browser says it is offline and the demo world's strict network fails every call, as
 * the API would. The app's own files stay reachable, as a Mini App's are (Zalo runs them from the package on the phone),
 * so a screen's code still loads; only its data cannot.
 */
async function goOffline(page: Page, offline: boolean): Promise<void> {
	await page.evaluate((value) => {
		Object.defineProperty(Navigator.prototype, "onLine", {
			configurable: true,
			get: () => !value,
		});
		window.dispatchEvent(new Event(value ? "offline" : "online"));
	}, offline);
}

test.beforeEach(async ({ page }) => {
	await watchCustomerPage(page, null);
	await page.addInitScript((name) => {
		const list: string[] = [];
		Object.assign(window, { [name]: list });
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: (text: string) => {
					list.push(text);
					return Promise.resolve();
				},
			},
		});
	}, COPIED);
});

test("C13: the home keeps the shop's Wi-Fi; offline, Thông báo never read is C16 with the card and its copy action, then reads when back online", async ({
	page,
}) => {
	await page.goto("./?net=strict");
	await expect(page.getByTestId("home-tiles")).toBeVisible();
	await expect
		.poll(async () => (await nativeStorageKeys(page)).includes(KEY))
		.toBe(true);

	await goOffline(page, true);
	await page.getByTestId("inbox-bell").click();
	const inbox = page.getByTestId("inbox");
	await expect(inbox).toHaveAttribute("data-offline", "true");
	const card = inbox.getByTestId("offline-wifi");
	// the app's store is known and the entry is its own: the card as designed, no store's name in the title
	await expect(card).toHaveAttribute("data-named", "false");
	await expect(card.getByTestId("offline-wifi-title")).toHaveText("Wi-Fi quán");
	await expect(card.getByTestId("offline-wifi-line")).toHaveText(
		`Tên: ${WIFI.name} · Mật khẩu: ${WIFI.password}`,
	);
	// one message, not two: the banner stays away while the offline state is on screen
	await expect(page.getByTestId("offline")).toHaveCount(0);
	await checkScreen(page);
	await shot(page, "customer-c16-offline-wifi");

	await card.getByRole("button", { name: "Sao chép mật khẩu" }).click();
	await expect(card.getByTestId("copy-result")).toHaveText("Đã sao chép");
	expect(await copied(page)).toEqual([WIFI.password]);

	await goOffline(page, false);
	await expect(inbox).not.toHaveAttribute("data-offline", "true");
	await expect(page.getByTestId("offline-screen")).toHaveCount(0);
});

test("C13: Tích điểm of a member, never read, is C16 with the card offline", async ({
	page,
}) => {
	await page.goto("./?net=strict&member=1");
	await expect(page.getByTestId("home-tiles")).toBeVisible();
	await expect
		.poll(async () => (await nativeStorageKeys(page)).includes(KEY))
		.toBe(true);
	await goOffline(page, true);
	await page
		.getByRole("navigation")
		.getByText("Tích điểm", { exact: true })
		.click();
	const state = page.getByTestId("offline-screen");
	await expect(state.getByTestId("offline-wifi")).toBeVisible();
	await expect(page.getByTestId("failed")).toHaveCount(0);
	await checkScreen(page);
});

test("C13: a store that publishes no Wi-Fi keeps nothing, and its offline state has no card", async ({
	page,
}) => {
	await page.goto("./?net=strict&info=phone");
	await expect(page.getByTestId("home-tiles")).toBeVisible();
	await goOffline(page, true);
	await page.getByTestId("inbox-bell").click();
	const state = page.getByTestId("offline-screen");
	await expect(state).toBeVisible();
	await expect(state.getByTestId("offline-wifi")).toHaveCount(0);
	expect(await nativeStorageKeys(page)).not.toContain(KEY);
	await checkScreen(page);
	await shot(page, "customer-c16-offline-no-wifi");
});

test("C13: opened offline with nothing kept, Trang chủ is the offline state without a card or a banner", async ({
	page,
}) => {
	await page.addInitScript(() => {
		Object.defineProperty(Navigator.prototype, "onLine", {
			configurable: true,
			get: () => false,
		});
	});
	await page.goto("./?net=strict");
	const home = page.getByTestId("home");
	await expect(home).toHaveAttribute("data-offline", "true");
	await expect(home.getByTestId("offline-screen")).toBeVisible();
	await expect(home.getByTestId("offline-wifi")).toHaveCount(0);
	await expect(page.getByTestId("offline")).toHaveCount(0);
	await expect(page.getByTestId("offline-retry")).toHaveText("Thử lại");
	expect(await nativeStorageKeys(page)).not.toContain(KEY);
	await checkScreen(page);
	await shot(page, "customer-c16-offline-nothing-kept");
});
