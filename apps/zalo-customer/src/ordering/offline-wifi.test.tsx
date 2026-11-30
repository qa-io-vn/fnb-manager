import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import { DEMO_WIFI } from "../demo/world";
import { setSearch } from "../test/render-app";
import { renderOrderingApp } from "../test/render-ordering";
import { cachedWifi, WIFI_MEMORY_KEY } from "./wifi-memory";

// zalo-customer:component/offline-wifi (C13: C16's Wi-Fi card, and the offline state on C01, C07, C12 and C14 when
// nothing is cached), the ordering build on the demo world:
// - equivalence partitions of the store's Wi-Fi: with a password (the card and its copy action), an open network (the
//   card says no password is needed, nothing to copy), none published (no card; an earlier entry is forgotten);
// - state transitions: online (the home read keeps the Wi-Fi) → offline → a screen never read shows the offline state
//   with the card → back online → the screen reads its data; a screen read before stays with the banner (cached
//   content);
// - decision table per screen (C01, C07, C12, C14) x read before or not, offline: the offline state or the screen with
//   the banner; the banner and the offline state never together;
// - decision table of the card's title: the app's store known and the same as the kept entry's ("Wi-Fi quán"), unknown
//   (opened offline without a link: "Wi-Fi quán {store}" with the kept entry's store, its own or another's);
// - error guessing: the app opened offline with nothing kept (no card), with an entry from an earlier visit (the card,
//   named with its store), with another store's entry at a table of mau-1 (no card: never another store's Wi-Fi as
//   this one's), with another store's entry and no link (the card named with that store, never unnamed), with a
//   malformed entry or one written before the store's name was kept (no card, no crash);
// - security: the password and the store's name are drawn as text and the password copied only by the button; nothing
//   but the store's code and name and its Wi-Fi is kept.

function goOnline(online: boolean): void {
	Object.defineProperty(window.navigator, "onLine", {
		configurable: true,
		get: () => online,
	});
	act(() => {
		window.dispatchEvent(new Event(online ? "online" : "offline"));
	});
}

const KEPT = JSON.stringify({
	store: "mau-1",
	storeName: "Cửa hàng Mẫu 1",
	name: DEMO_WIFI.name,
	password: DEMO_WIFI.password,
});

/** mau-2's Wi-Fi, kept from an earlier visit through one of its tables. */
const KEPT_OTHER = JSON.stringify({
	store: "mau-2",
	storeName: "Cửa hàng Mẫu 2",
	name: "Mang-Khac",
	password: "khac12345",
});

afterEach(() => {
	goOnline(true);
	setSearch("");
	vi.restoreAllMocks();
});

async function homeRead(): Promise<void> {
	await screen.findByTestId("home-tiles");
}

describe("online: the home keeps the store's Wi-Fi", () => {
	it("keeps the published network and its password, and nothing else", async () => {
		renderOrderingApp();
		await homeRead();
		await waitFor(() =>
			expect(cachedWifi()).toEqual({
				store: "mau-1",
				storeName: "Cửa hàng Mẫu 1",
				name: DEMO_WIFI.name,
				password: DEMO_WIFI.password,
			}),
		);
		expect(
			Object.keys(JSON.parse(nativeStorage.getItem(WIFI_MEMORY_KEY))).sort(),
		).toEqual(["name", "password", "store", "storeName"]);
	});

	it("forgets an earlier entry when the store publishes no Wi-Fi", async () => {
		renderOrderingApp({
			settings: { storeInfo: ["phone"] },
			storage: { [WIFI_MEMORY_KEY]: KEPT },
		});
		await homeRead();
		await waitFor(() => expect(cachedWifi()).toBeNull());
	});
});

describe("offline after the home was read", () => {
	it("C12 never read: the offline state with the card, its copy action and no banner; back online the list", async () => {
		const app = renderOrderingApp();
		await homeRead();
		await waitFor(() => expect(cachedWifi()).not.toBeNull());
		app.world.setOffline(true);
		goOnline(false);
		fireEvent.click(screen.getByTestId("inbox-bell"));
		const inbox = await screen.findByTestId("inbox");
		expect(inbox).toHaveAttribute("data-offline", "true");
		expect(within(inbox).getByRole("heading", { level: 1 })).toHaveTextContent(
			"Thông báo",
		);
		const state = within(inbox).getByTestId("offline-screen");
		expect(within(state).getByRole("heading")).toHaveTextContent(
			"Mất kết nối mạng",
		);
		const card = within(state).getByTestId("offline-wifi");
		// the app knows its store (the home named it) and the entry is that store's: the card as designed
		expect(card).toHaveAttribute("data-named", "false");
		expect(within(card).getByTestId("offline-wifi-title").textContent).toBe(
			"Wi-Fi quán",
		);
		expect(within(card).getByTestId("offline-wifi-line")).toHaveTextContent(
			`Tên: ${DEMO_WIFI.name} · Mật khẩu: ${DEMO_WIFI.password}`,
		);
		expect(screen.queryByTestId("offline")).toBeNull();

		const writeText = vi.fn(async (_text: string) => undefined);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		fireEvent.click(
			within(card).getByRole("button", { name: "Sao chép mật khẩu" }),
		);
		await waitFor(() =>
			expect(within(card).getByTestId("copy-result")).toHaveTextContent(
				"Đã sao chép",
			),
		);
		expect(writeText).toHaveBeenCalledWith(DEMO_WIFI.password);

		app.world.setOffline(false);
		goOnline(true);
		await waitFor(() =>
			expect(screen.getByTestId("inbox")).not.toHaveAttribute("data-offline"),
		);
		expect(screen.queryByTestId("offline-screen")).toBeNull();
	});

	it("C07 never read (a member): the offline state with the card on Tích điểm", async () => {
		const app = renderOrderingApp({ settings: { member: true } });
		await homeRead();
		await waitFor(() => expect(cachedWifi()).not.toBeNull());
		app.world.setOffline(true);
		goOnline(false);
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Tích điểm"),
		);
		expect(
			within(await screen.findByTestId("offline-screen")).getByTestId(
				"offline-wifi",
			),
		).toBeInTheDocument();
		expect(screen.queryByTestId("failed")).toBeNull();
	});

	it("C14 read before: the list stays on screen with the banner, no offline state", async () => {
		const app = renderOrderingApp();
		await homeRead();
		fireEvent.click(within(screen.getByRole("navigation")).getByText("Tôi"));
		const rows = await screen.findAllByTestId("account-row");
		const history = rows.find(
			(row) => row.getAttribute("data-row") === "orders",
		);
		if (history === undefined) throw new Error("no order history row");
		fireEvent.click(history);
		const orders = await screen.findByTestId("orders");
		expect(orders).not.toHaveAttribute("data-offline");
		app.world.setOffline(true);
		goOnline(false);
		expect(screen.getByTestId("orders")).not.toHaveAttribute("data-offline");
		expect(screen.queryByTestId("offline-screen")).toBeNull();
		expect(screen.getByTestId("offline")).toHaveTextContent(
			"Bạn đang ngoại tuyến.",
		);
	});

	it("an open network: the card says no password is needed and offers nothing to copy", async () => {
		const app = renderOrderingApp({ settings: { storeInfo: ["open_wifi"] } });
		await homeRead();
		await waitFor(() => expect(cachedWifi()?.password).toBeNull());
		app.world.setOffline(true);
		goOnline(false);
		fireEvent.click(screen.getByTestId("inbox-bell"));
		const card = within(
			await screen.findByTestId("offline-screen"),
		).getByTestId("offline-wifi");
		expect(card).toHaveAttribute("data-open", "true");
		expect(within(card).getByTestId("offline-wifi-line")).toHaveTextContent(
			`Tên: ${DEMO_WIFI.name} · Không cần mật khẩu`,
		);
		expect(within(card).queryByRole("button")).toBeNull();
	});

	it("a store that publishes no Wi-Fi: the offline state without a card", async () => {
		const app = renderOrderingApp({ settings: { storeInfo: ["phone"] } });
		await homeRead();
		app.world.setOffline(true);
		goOnline(false);
		fireEvent.click(screen.getByTestId("inbox-bell"));
		const state = await screen.findByTestId("offline-screen");
		expect(within(state).queryByTestId("offline-wifi")).toBeNull();
		expect(within(state).getByTestId("offline-retry")).toHaveTextContent(
			"Thử lại",
		);
	});
});

describe("opened offline", () => {
	function openOffline(
		options: { search?: string; storage?: Record<string, string> } = {},
	) {
		goOnline(false);
		return renderOrderingApp({
			settings: { network: "strict", member: true },
			...(options.search === undefined ? {} : { search: options.search }),
			...(options.storage === undefined ? {} : { storage: options.storage }),
		});
	}

	it("C01 with nothing kept: the whole tab is the offline state without a card, and no banner", async () => {
		openOffline();
		const home = await screen.findByTestId("home");
		await waitFor(() => expect(home).toHaveAttribute("data-offline", "true"));
		expect(within(home).getByTestId("offline-screen")).toBeInTheDocument();
		expect(screen.queryByTestId("offline-wifi")).toBeNull();
		expect(screen.queryByTestId("home-tiles")).toBeNull();
		expect(screen.queryByTestId("failed")).toBeNull();
		expect(screen.queryByTestId("offline")).toBeNull();
	});

	it("C01 with the Wi-Fi kept from an earlier visit: the card, named with its store (the app's store is not known)", async () => {
		openOffline({ storage: { [WIFI_MEMORY_KEY]: KEPT } });
		const state = await screen.findByTestId("offline-screen");
		const card = within(state).getByTestId("offline-wifi");
		expect(card).toHaveAttribute("data-named", "true");
		expect(within(card).getByTestId("offline-wifi-title").textContent).toBe(
			"Wi-Fi quán Cửa hàng Mẫu 1",
		);
		expect(within(state).getByTestId("offline-wifi-line")).toHaveTextContent(
			`Tên: ${DEMO_WIFI.name} · Mật khẩu: ${DEMO_WIFI.password}`,
		);
	});

	it("C01 with another store's Wi-Fi kept (a visit through its table) and no link: the card names that store", async () => {
		openOffline({ storage: { [WIFI_MEMORY_KEY]: KEPT_OTHER } });
		const state = await screen.findByTestId("offline-screen");
		const card = within(state).getByTestId("offline-wifi");
		expect(within(card).getByTestId("offline-wifi-title").textContent).toBe(
			"Wi-Fi quán Cửa hàng Mẫu 2",
		);
		expect(within(card).getByTestId("offline-wifi-line")).toHaveTextContent(
			"Tên: Mang-Khac · Mật khẩu: khac12345",
		);
		// never the unnamed title, which would read as the store the app orders from
		expect(within(state).queryByText("Wi-Fi quán", { exact: true })).toBeNull();
	});

	it("an entry written before the store's name was kept: no card, no crash", async () => {
		openOffline({
			storage: {
				[WIFI_MEMORY_KEY]: JSON.stringify({
					store: "mau-2",
					name: "Mang-Khac",
					password: "khac12345",
				}),
			},
		});
		const state = await screen.findByTestId("offline-screen");
		expect(within(state).queryByTestId("offline-wifi")).toBeNull();
		expect(document.body).not.toHaveTextContent("khac12345");
	});

	it("C14 with the Wi-Fi kept: the offline state with the card, never the spinner", async () => {
		openOffline({
			search: "?route=/don-hang",
			storage: { [WIFI_MEMORY_KEY]: KEPT },
		});
		const orders = await screen.findByTestId("orders");
		expect(orders).toHaveAttribute("data-offline", "true");
		expect(within(orders).getByTestId("offline-wifi")).toBeInTheDocument();
		expect(screen.queryByTestId("loading")).toBeNull();
	});

	it("another store's Wi-Fi is never shown: a table of mau-1 with mau-2's entry kept", async () => {
		openOffline({
			search: "?store=mau-1&src=table&t=demo-table-12&route=/thong-bao",
			storage: { [WIFI_MEMORY_KEY]: KEPT_OTHER },
		});
		const state = await screen.findByTestId("offline-screen");
		expect(within(state).queryByTestId("offline-wifi")).toBeNull();
		expect(document.body).not.toHaveTextContent("khac12345");
	});

	it.each([
		["text that is not JSON", "{not json"],
		[
			"a name too long for the database",
			JSON.stringify({
				store: "mau-1",
				storeName: "Cửa hàng Mẫu 1",
				name: "x".repeat(65),
				password: null,
			}),
		],
		[
			"markup in the name",
			JSON.stringify({
				store: "mau-1",
				storeName: "<i>Mẫu</i>",
				name: "<b>Mang</b>",
				password: "p",
			}),
		],
	])("an entry of %s: no crash", async (label, value) => {
		openOffline({ storage: { [WIFI_MEMORY_KEY]: value } });
		const state = await screen.findByTestId("offline-screen");
		if (label === "markup in the name") {
			// kept (the database allows it) and drawn as text, never as markup, the store's name too
			expect(within(state).getByTestId("offline-wifi-line")).toHaveTextContent(
				"Tên: <b>Mang</b>",
			);
			expect(within(state).getByTestId("offline-wifi-title")).toHaveTextContent(
				"Wi-Fi quán <i>Mẫu</i>",
			);
			expect(state.querySelector("b")).toBeNull();
			expect(state.querySelector("i")).toBeNull();
		} else {
			expect(within(state).queryByTestId("offline-wifi")).toBeNull();
		}
	});
});
