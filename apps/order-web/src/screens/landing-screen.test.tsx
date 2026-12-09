import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Menu, OrderingState } from "@fnb/zalo-mini/ordering";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContact } from "../contact";
import type { GuestState } from "../session/guest-provider";
import { testCatalogs } from "../test/catalogs";
import { LandingScreen } from "./landing-screen";

// The delivery landing when the guest cannot order (ISTQB): a decision table over the gate's answer (each refusal, a
// limit, a failure) and the brand's contact (given or not), state transition of the landing itself (refused, later,
// failed, ready and not accepting, ready and accepting), and the regression case the change must keep: a brand that
// gives no contact has the screen exactly as it was, down to its markup.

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

function open(language: "vi" | "en" = "vi") {
	return render(
		<I18nProvider language={language} catalogs={testCatalogs} copy={null}>
			<MemoryRouter initialEntries={["/giao-hang/s-1"]}>
				<Routes>
					<Route path="/giao-hang/:store" element={<LandingScreen />} />
				</Routes>
			</MemoryRouter>
		</I18nProvider>,
	);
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
	config.webOrdering.contact = { ...NONE };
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
