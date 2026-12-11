import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Menu, OrderingState } from "@fnb/zalo-mini/ordering";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContact } from "../contact";
import type { GuestState } from "../session/guest-provider";
import { testCatalogs } from "../test/catalogs";
import { LandingScreen, REOPEN_CHECK_MS } from "./landing-screen";

// The delivery landing when the guest cannot order (ISTQB): a decision table over the gate's answer (each refusal, a
// limit, a failure) and the brand's contact (given or not), state transition of the landing itself (refused, later,
// failed, ready and not accepting, ready and accepting), and the regression case the change must keep: a brand that
// gives no contact has the screen exactly as it was, down to its markup. A landing without a store has its own rows
// (equivalence partitioning of the address: bare, a code that is no code). A refused landing left open has state
// transitions over the clock (the opening named passes: the gate is asked again, once), with the negative cases that
// must spend none of the gate's limits: a page in the background, the same opening named again, a closure.

const NONE: WebContact = { zalo: null, phone: null, website: null };
const FULL: WebContact = {
	zalo: "https://zalo.me/0900000000",
	phone: "0900000000",
	website: "https://example.com/",
};
/** 20:00 on 10 December 2026 at the shop (UTC+7) */
const NOW = Date.parse("2026-12-10T13:00:00Z");
/** the gate's refusal of a closed shop, as web-order-session sends it: the store's ordering state */
const CLOSED = {
	accepting: false,
	reason: "closed_now",
	opens_at: "2026-12-11T00:00:00+00:00",
	closes_at: null,
};

const config = vi.hoisted(() => ({
	brand: "brand-1",
	title: { vi: "", en: "" },
	copy: null,
	webOrdering: {
		modes: ["delivery"],
		entry: "delivery",
		stores: [] as { code: string; name: string }[],
		darkFrom: null,
		contact: { zalo: null, phone: null, website: null } as {
			zalo: string | null;
			phone: string | null;
			website: string | null;
		},
	},
	art: { mark: null, lockup: null, dishes: [] },
	sharedMessages: { vi: {}, en: {} },
}));
vi.mock("virtual:order-web-config", () => ({ default: config }));

let state: GuestState = { status: "idle" };
const retry = vi.fn();
vi.mock("../session/guest-provider", () => ({
	useGuest: () => ({
		state,
		store: "s-1",
		mode: "delivery",
		table: null,
		connect: () => undefined,
		retry,
		legal: { status: "loading" },
	}),
}));

function orderingState(overrides: Partial<OrderingState>): OrderingState {
	return {
		accepting: true,
		reason: null,
		tillMode: "native",
		orderTypes: ["delivery"],
		paymentMethods: ["counter"],
		opensAt: null,
		closesAt: null,
		lastOrderAt: null,
		pausedUntil: null,
		closureReason: null,
		closureEndsOn: null,
		...overrides,
	};
}

function menuOf(ordering: OrderingState): Menu {
	return {
		store: {
			code: "s-1",
			name: "Shop one",
			address: "1 Synthetic lane",
			openingHours: {},
		} as Menu["store"],
		orderType: "delivery",
		ordering,
		delivery: { offered: true, ordering, zones: [] },
		menuVersion: 1,
		categories: [],
		optionGroups: [],
		unavailableItems: [],
	};
}

let menu: Menu = menuOf(orderingState({}));
vi.mock("@fnb/ordering", async (original) => ({
	...(await original<typeof import("@fnb/ordering")>()),
	useOrdering: () => ({
		menu: { status: "ready", data: menu },
		orders: { status: "ready", data: { orders: [] } },
	}),
	useLegalPopup: () => ({ open: () => undefined, popup: null }),
}));

function tree(language: "vi" | "en", path: string) {
	return (
		<I18nProvider language={language} catalogs={testCatalogs} copy={null}>
			<MemoryRouter initialEntries={[path]}>
				<Routes>
					<Route path="/giao-hang" element={<LandingScreen />} />
					<Route path="/giao-hang/:store" element={<LandingScreen />} />
				</Routes>
			</MemoryRouter>
		</I18nProvider>
	);
}

function open(language: "vi" | "en" = "vi", path = "/giao-hang/s-1") {
	return render(tree(language, path));
}

const refused = (
	refusal: string,
	ordering: object | null = null,
): GuestState => ({
	status: "refused",
	refusal,
	ordering: ordering as Readonly<Record<string, unknown>> | null,
});
const later = (refusal: string): GuestState => ({
	status: "later",
	refusal,
	retryAt: NOW + 60_000,
});
const failed = (reason: "network" | "server"): GuestState => ({
	status: "failed",
	reason,
});

/** the shop's contact as the screen shows it: its links' addresses, in order */
function contactHrefs(): (string | null)[] {
	const block = screen.queryByTestId("shop-contact");
	return block === null
		? []
		: [...block.querySelectorAll("a")].map((link) => link.getAttribute("href"));
}

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
	retry.mockClear();
	config.webOrdering.contact = { ...NONE };
	config.webOrdering.stores = [];
	menu = menuOf(orderingState({}));
	state = { status: "idle" };
});
afterEach(() => {
	vi.useRealTimers();
});

describe("the landing of a brand without a contact is as it is today (regression)", () => {
	it("a closed shop's refusal is its one sentence, the same markup as before the contact existed", () => {
		state = refused("not_accepting", CLOSED);
		open();
		// the markup of the refusal before webOrdering.contact, byte for byte
		expect(screen.getByTestId("landing-refused").outerHTML).toBe(
			'<div class="flex flex-col gap-3" data-testid="landing-refused" data-refusal="not_accepting">' +
				'<p role="alert" class="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink">' +
				"Quán chưa nhận đơn giao lúc này</p></div>",
		);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
		expect(document.querySelectorAll("a")).toHaveLength(0);
	});
	it.each([
		["a limit", later("busy_try_later"), ["P", "BUTTON"]],
		["a server failure", failed("server"), ["P", "BUTTON"]],
		["a lost network", failed("network"), ["P", "BUTTON"]],
		["a blocked device", refused("blocked"), ["P"]],
		["an unknown store", refused("store_unknown"), ["P"]],
		["a mode not offered", refused("mode_not_offered"), ["P"]],
	] as const)(
		"%s shows its words (and its retry) and nothing else",
		(_name, guestState, tags) => {
			state = guestState;
			open();
			const box = screen.getByTestId("landing-refused");
			expect([...box.children].map((child) => child.tagName)).toEqual(tags);
			expect(document.querySelectorAll("a")).toHaveLength(0);
			expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
		},
	);
	it("a store that takes no delivery now shows its line, the menu button and the privacy line, and no link out", () => {
		menu = menuOf(
			orderingState({
				accepting: false,
				reason: "closed_now",
				opensAt: "2026-12-11T00:00:00Z",
			}),
		);
		state = { status: "ready", session: {} as never };
		open();
		const landing = screen.getByTestId("landing");
		expect(screen.getByTestId("landing-accepting")).toHaveAttribute(
			"data-accepting",
			"no",
		);
		// the screen's parts, in order, as before: the kicker, the store's block, the menu button, the privacy line
		expect(
			[...landing.children].map(
				(child) => child.getAttribute("data-testid") ?? child.tagName,
			),
		).toEqual(["P", "DIV", "landing-menu", "landing-privacy"]);
		expect(landing.querySelectorAll("a")).toHaveLength(0);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
});

describe("the landing of a brand with a contact", () => {
	beforeEach(() => {
		config.webOrdering.contact = { ...FULL };
	});

	it("a closed shop: its sentence, when it opens again, its Zalo chat, its phone and its website", () => {
		state = refused("not_accepting", CLOSED);
		open();
		const box = screen.getByTestId("landing-refused");
		expect(box).toHaveAttribute("data-refusal", "not_accepting");
		expect(box.querySelector('[role="alert"]')).toHaveTextContent(
			"Quán chưa nhận đơn giao lúc này",
		);
		// under the words, inside the same box
		expect(box.lastElementChild).toBe(screen.getByTestId("shop-contact"));
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Mở lại lúc 07:00 ngày mai",
		);
		expect(contactHrefs()).toEqual([
			"https://zalo.me/0900000000",
			"tel:0900000000",
			"https://example.com/",
		]);
		const zalo = screen.getByTestId("shop-contact-zalo");
		expect(zalo).toHaveAttribute("target", "_blank");
		expect(zalo).toHaveAttribute("rel", "noopener noreferrer");
	});
	it("a shop whose counter is not open yet tells until when the shop is open", () => {
		state = refused("not_accepting", {
			accepting: false,
			reason: "no_staff_online",
			opens_at: null,
			closes_at: "2026-12-10T15:00:00+00:00",
		});
		open();
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Quán đang mở cửa đến 22:00",
		);
	});
	it("a refusal that carries no hours shows the contact without a line of hours", () => {
		state = refused("not_accepting", { accepting: false, reason: "paused" });
		open();
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
		expect(contactHrefs()).toHaveLength(3);
	});

	// decision table: the gate's answer → the contact shown or not (refusals.ts, refusalOffersContact)
	it.each([
		["mode_not_offered", true, false, refused("mode_not_offered")],
		["blocked", true, false, refused("blocked")],
		["store_unknown", true, false, refused("store_unknown")],
		["busy_try_later", true, true, later("busy_try_later")],
		["rate_limited", true, true, later("rate_limited")],
		["over_capacity", true, true, later("over_capacity")],
		["a server failure", true, true, failed("server")],
		// only the network is missing: a retry, no contact
		["a lost network", false, true, failed("network")],
	])("%s: contact %s, retry %s", (_name, contact, retryShown, guestState) => {
		state = guestState;
		open();
		expect(screen.queryByTestId("shop-contact") !== null).toBe(contact);
		expect(screen.queryByTestId("landing-retry") !== null).toBe(retryShown);
		// no hours are told without the store's state
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
	});

	it.each([
		["zalo", { ...NONE, zalo: FULL.zalo }, ["https://zalo.me/0900000000"]],
		["phone", { ...NONE, phone: FULL.phone }, ["tel:0900000000"]],
		["website", { ...NONE, website: FULL.website }, ["https://example.com/"]],
	])(
		"a brand that gives only its %s shows that one link",
		(_name, contact, hrefs) => {
			config.webOrdering.contact = contact;
			state = refused("not_accepting", CLOSED);
			open();
			expect(contactHrefs()).toEqual(hrefs);
		},
	);

	it("a store that takes no delivery now (a guest with a kept session) shows the contact under its line", () => {
		menu = menuOf(
			orderingState({
				accepting: false,
				reason: "closed_now",
				opensAt: "2026-12-11T00:00:00Z",
			}),
		);
		state = { status: "ready", session: {} as never };
		open();
		const landing = screen.getByTestId("landing");
		expect(
			[...landing.children].map(
				(child) => child.getAttribute("data-testid") ?? child.tagName,
			),
		).toEqual(["P", "DIV", "shop-contact", "landing-menu", "landing-privacy"]);
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Mở lại lúc 07:00 ngày mai",
		);
		expect(contactHrefs()).toEqual([
			"https://zalo.me/0900000000",
			"tel:0900000000",
			"https://example.com/",
		]);
		// the menu stays the screen's action: the chat is one step beside it
		expect(screen.getByTestId("shop-contact-zalo").className).not.toContain(
			"bg-accent",
		);
	});
	it("a store that takes deliveries shows no contact: the guest orders", () => {
		state = { status: "ready", session: {} as never };
		open();
		expect(screen.getByTestId("landing-accepting")).toHaveAttribute(
			"data-accepting",
			"yes",
		);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
	it("while the gate is being passed there is nothing to contact the shop about", () => {
		state = { status: "connecting" };
		open();
		expect(screen.getByTestId("landing-connecting")).toBeInTheDocument();
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
	it("says a closed shop's way out in English", () => {
		state = refused("not_accepting", CLOSED);
		open("en");
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Opens again at 07:00 tomorrow",
		);
		expect(screen.getByTestId("shop-contact-phone")).toHaveTextContent(
			"Call the shop 0900 000 000",
		);
	});
});

describe("a landing without a store (equivalence partitioning of the address)", () => {
	// the bare address of a brand that names no store, and a code that is no code: the words send the guest to the
	// shop's own link, and nothing is asked of the gate
	const ADDRESSES = [
		["the bare address", "/giao-hang"],
		["a code that is no code", "/giao-hang/bad!code"],
	] as const;
	it.each(ADDRESSES)(
		"%s of a brand without a contact shows its one sentence, as it is today (regression)",
		(_name, path) => {
			open("vi", path);
			expect(screen.getByTestId("landing-no-store")).toHaveTextContent(
				"Mở trang đặt món từ đường dẫn của quán.",
			);
			const landing = screen.getByTestId("landing");
			expect(
				[...landing.children].map(
					(child) => child.getAttribute("data-testid") ?? child.tagName,
				),
			).toEqual(["P", "landing-no-store"]);
			expect(landing.querySelectorAll("a, button")).toHaveLength(0);
		},
	);
	it.each(ADDRESSES)(
		"%s of a brand with a contact shows the way to the shop under the sentence, and no hours",
		(_name, path) => {
			config.webOrdering.contact = { ...FULL };
			open("vi", path);
			const landing = screen.getByTestId("landing");
			expect(
				[...landing.children].map(
					(child) => child.getAttribute("data-testid") ?? child.tagName,
				),
			).toEqual(["P", "landing-no-store", "shop-contact"]);
			expect(contactHrefs()).toEqual([
				"https://zalo.me/0900000000",
				"tel:0900000000",
				"https://example.com/",
			]);
			expect(
				screen.queryByTestId("shop-contact-hours"),
			).not.toBeInTheDocument();
			// the chat is the screen's one action here
			expect(screen.getByTestId("shop-contact-zalo").className).toContain(
				"bg-accent",
			);
		},
	);
	it("a brand of several stores lists them and shows no contact: the guest has a step on the page", () => {
		config.webOrdering.contact = { ...FULL };
		config.webOrdering.stores = [
			{ code: "s-1", name: "Shop one" },
			{ code: "s-2", name: "Shop two" },
		];
		open("vi", "/giao-hang");
		expect(screen.getAllByTestId("landing-store-link")).toHaveLength(2);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
});

describe("a refused landing left open (state transitions over the clock: the gate is asked again when the opening named has passed)", () => {
	/** the opening CLOSED names: 07:00 on 11 December at the shop, eleven hours after NOW */
	const UNTIL_OPENING = Date.parse(CLOSED.opens_at) - NOW;
	let visibility: "visible" | "hidden" = "visible";
	beforeEach(() => {
		// every timer in the test's hands, not the date alone
		vi.useRealTimers();
		vi.useFakeTimers({ now: NOW });
		visibility = "visible";
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => visibility,
		});
	});
	afterEach(() => {
		Reflect.deleteProperty(document, "visibilityState");
	});
	const pass = (ms: number) =>
		act(() => {
			vi.advanceTimersByTime(ms);
		});

	it("asks once the opening has passed, not before, and once only", () => {
		config.webOrdering.contact = { ...FULL };
		state = refused("not_accepting", CLOSED);
		open();
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Mở lại lúc 07:00 ngày mai",
		);
		// boundary: one look before the opening
		pass(UNTIL_OPENING - REOPEN_CHECK_MS);
		expect(retry).not.toHaveBeenCalled();
		pass(REOPEN_CHECK_MS);
		expect(retry).toHaveBeenCalledTimes(1);
		// the line that named the opening is gone with it
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
		// the morning goes on with the same answer on the screen: nothing more is asked
		pass(3 * 3_600_000);
		expect(retry).toHaveBeenCalledTimes(1);
	});
	it("asks for a brand without a contact too, and its screen stays the one sentence", () => {
		state = refused("not_accepting", CLOSED);
		open();
		pass(UNTIL_OPENING);
		expect(retry).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("landing-refused").children).toHaveLength(1);
	});
	it("asks nothing while the page is in the background, and at once when it is shown again", () => {
		state = refused("not_accepting", CLOSED);
		open();
		visibility = "hidden";
		pass(UNTIL_OPENING + 3_600_000);
		expect(retry).not.toHaveBeenCalled();
		visibility = "visible";
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(retry).toHaveBeenCalledTimes(1);
	});
	it("asks when the page comes back from the browser's memory after the opening", () => {
		state = refused("not_accepting", CLOSED);
		open();
		// the night passes without one timer of the page running
		vi.setSystemTime(NOW + UNTIL_OPENING + 60_000);
		act(() => {
			window.dispatchEvent(new Event("pageshow"));
		});
		expect(retry).toHaveBeenCalledTimes(1);
	});
	it("does not ask again when the answer names the same opening (a phone whose clock runs ahead): no loop on the gate", () => {
		state = refused("not_accepting", CLOSED);
		const view = open();
		pass(UNTIL_OPENING);
		expect(retry).toHaveBeenCalledTimes(1);
		// the gate is asked and answers the same refusal
		state = { status: "connecting" };
		view.rerender(tree("vi", "/giao-hang/s-1"));
		state = refused("not_accepting", { ...CLOSED });
		view.rerender(tree("vi", "/giao-hang/s-1"));
		pass(3_600_000);
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(retry).toHaveBeenCalledTimes(1);
	});
	it("asks again at the next opening when the answer names a later one", () => {
		state = refused("not_accepting", CLOSED);
		const view = open();
		pass(UNTIL_OPENING);
		expect(retry).toHaveBeenCalledTimes(1);
		// the shop stays closed today: the next opening is a day later
		state = refused("not_accepting", {
			...CLOSED,
			opens_at: "2026-12-12T00:00:00+00:00",
		});
		view.rerender(tree("vi", "/giao-hang/s-1"));
		pass(24 * 3_600_000 - REOPEN_CHECK_MS);
		expect(retry).toHaveBeenCalledTimes(1);
		pass(REOPEN_CHECK_MS);
		expect(retry).toHaveBeenCalledTimes(2);
	});

	// decision table: the gate's answer → whether a passed instant asks again (only a closed shop's own opening)
	it.each([
		[
			"a closure that still holds on the day of the opening named",
			refused("not_accepting", {
				...CLOSED,
				reason: "closed_today",
				closure_ends_on: "2026-12-15",
			}),
		],
		[
			"a pause, which names no opening",
			refused("not_accepting", { accepting: false, reason: "paused" }),
		],
		[
			"a shop open but not taking web deliveries",
			refused("not_accepting", {
				accepting: false,
				reason: "no_staff_online",
				opens_at: null,
				closes_at: "2026-12-10T15:00:00+00:00",
			}),
		],
		["a refusal without the store's state", refused("not_accepting")],
		["a blocked device", refused("blocked", CLOSED)],
		["an unknown store", refused("store_unknown")],
		["a limit (it has its retry button)", later("busy_try_later")],
		["a server failure (it has its retry button)", failed("server")],
		["a lost network (it has its retry button)", failed("network")],
	])("%s never asks by itself", (_name, guestState) => {
		config.webOrdering.contact = { ...FULL };
		state = guestState;
		open();
		pass(UNTIL_OPENING + 48 * 3_600_000);
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("pageshow"));
		});
		expect(retry).not.toHaveBeenCalled();
	});
	it("a closure of five more days tells no opening (the server names one from the regular hours alone)", () => {
		config.webOrdering.contact = { ...FULL };
		state = refused("not_accepting", {
			...CLOSED,
			reason: "closed_today",
			closes_at: "2026-12-10T16:59:00+00:00",
			closure_reason: "a day off",
			closure_ends_on: "2026-12-15",
		});
		open();
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
		expect(contactHrefs()).toHaveLength(3);
	});
	it("keeps no timer and no listener once the landing is left", () => {
		state = refused("not_accepting", CLOSED);
		const { unmount } = open();
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
		vi.setSystemTime(NOW + UNTIL_OPENING + 60_000);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(retry).not.toHaveBeenCalled();
	});
});
