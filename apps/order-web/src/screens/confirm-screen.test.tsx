import type { CartLine } from "@fnb/ordering";
import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { CartCheck, OrderingState } from "@fnb/zalo-mini/ordering";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContact } from "../contact";
import { testCatalogs } from "../test/catalogs";
import { ConfirmScreen } from "./confirm-screen";

// The delivery's confirm screen when the order cannot go (ISTQB): a decision table over the problem shown (the store
// takes no order now, a refusal that sends the guest to the shop, one the guest settles on the page), the brand's
// contact (given or not) and the store's own number (set or not); and the regression case: a brand that gives no
// contact has the problem's box as it was.

const NONE: WebContact = { zalo: null, phone: null, website: null };
const FULL: WebContact = {
	zalo: "https://zalo.me/0900000000",
	phone: "0900000000",
	website: "https://example.com/",
};
/** 20:00 on 10 December 2026 at the shop (UTC+7) */
const NOW = Date.parse("2026-12-10T13:00:00Z");
const ZONE = "11111111-1111-4111-8111-111111111111";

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

function orderingState(overrides: Partial<OrderingState> = {}): OrderingState {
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

function checkOf(overrides: Partial<CartCheck> = {}): CartCheck {
	return {
		state: "ok",
		refusal: null,
		unavailableItems: [],
		badLines: [],
		lines: [],
		subtotal: 50000,
		discountAmount: 0,
		total: 65000,
		reward: null,
		voucher: null,
		voucherDetail: {} as CartCheck["voucherDetail"],
		offer: null,
		deliveryFee: 15000,
		delivery: null,
		menuVersion: 1,
		ordering: orderingState(),
		...overrides,
	};
}

const line: CartLine = {
	key: "k1",
	itemId: "i1",
	itemName: "Cà phê sữa",
	itemNameEn: null,
	sizeId: "s1",
	sizeLabel: null,
	unitPrice: 50000,
	options: [],
	quantity: 1,
	note: null,
	countsForStamps: false,
};

let check: CartCheck = checkOf();
let placed: { state: string; refusal: string | null; order: null } = {
	state: "refused",
	refusal: "blocked",
	order: null,
};
/** the number the store itself set (the menu's), which "Gọi cho quán" offers */
let storePhone: string | null = null;
const zone = {
	id: ZONE,
	name: "Near",
	areaNames: [],
	fee: 15000,
	freeFrom: null,
	minOrder: 0,
	etaMinutes: 20,
};

// one object each, as the real hooks answer: the screen checks the basket again whenever one of them changes
const customer = { recover: () => undefined };
const platform = { storage: window.localStorage };
const guest = {
	legal: { status: "ready", data: { policyVersion: "2026-12-01" } },
	regate: async () => false,
	reloadLegal: () => undefined,
};

vi.mock("@fnb/ordering", async (original) => ({
	...(await original<typeof import("@fnb/ordering")>()),
	useOrdering: () => ordering,
	useOrderingCustomer: () => customer,
	useMenuPoll: () => undefined,
	useOnline: () => true,
	usePlatform: () => platform,
	useShopPhone: () => storePhone,
	// the store's phone sheet needs the host's data: stood in by a button, shown as the real one is (a number set)
	CallShopButton: ({ testId }: { readonly testId: string }) =>
		storePhone === null ? null : (
			<button type="button" data-testid={testId}>
				call
			</button>
		),
}));
vi.mock("../session/guest-provider", () => ({ useGuest: () => guest }));
vi.mock("../tab-storage", () => ({
	useTabStorage: () => window.sessionStorage,
}));

const ordering = {
	client: {
		checkCart: vi.fn(async () => check),
		placeOrder: vi.fn(async () => placed),
	},
	cart: { store: "s-1", lines: [line] },
	store: "s-1",
	menu: {
		status: "ready",
		data: { menuVersion: 1, delivery: { zones: [zone] } },
	},
	deliveryDraft: {
		zone: ZONE,
		address: "12 Synthetic lane",
		receiverName: "Guest",
		receiverPhone: "0901234567",
		note: "",
	},
	deliverySave: false,
	login: null,
	settlePlacement: vi.fn(),
	reloadMenu: vi.fn(),
};

function open() {
	return render(
		<I18nProvider language="vi" catalogs={testCatalogs} copy={null}>
			<MemoryRouter>
				<ConfirmScreen />
			</MemoryRouter>
		</I18nProvider>,
	);
}

const closed = () =>
	checkOf({
		ordering: orderingState({
			accepting: false,
			reason: "closed_now",
			opensAt: "2026-12-11T00:00:00Z",
		}),
	});

/** the parts of the problem's box, in order */
async function problemParts(): Promise<string[]> {
	const box = await screen.findByTestId("confirm-problem");
	return [...box.children].map(
		(child) => child.getAttribute("data-testid") ?? child.tagName,
	);
}

function contactHrefs(): (string | null)[] {
	const block = screen.queryByTestId("shop-contact");
	return block === null
		? []
		: [...block.querySelectorAll("a")].map((link) => link.getAttribute("href"));
}

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
	config.webOrdering.contact = { ...NONE };
	check = checkOf();
	placed = { state: "refused", refusal: "blocked", order: null };
	storePhone = null;
	window.sessionStorage.clear();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("the confirm screen of a brand without a contact is as it is today (regression)", () => {
	it("a store that closed meanwhile: its words, and the store's own number when it set one", async () => {
		check = closed();
		open();
		expect(await problemParts()).toEqual(["P"]);
		expect(screen.getByTestId("confirm-problem")).toHaveAttribute(
			"data-refusal",
			"closed_now",
		);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
	it("with the store's own number: the words and Gọi cho quán, nothing else", async () => {
		check = closed();
		storePhone = "0900000321";
		open();
		expect(await problemParts()).toEqual(["P", "confirm-call-shop"]);
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
});

describe("the confirm screen of a brand with a contact", () => {
	beforeEach(() => {
		config.webOrdering.contact = { ...FULL };
	});

	it("a store that closed meanwhile: when it opens again and the three links, the chat as one step among others", async () => {
		check = closed();
		open();
		expect(await problemParts()).toEqual(["P", "shop-contact"]);
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Mở lại lúc 07:00 ngày mai",
		);
		expect(contactHrefs()).toEqual([
			"https://zalo.me/0900000000",
			"tel:0900000000",
			"https://example.com/",
		]);
		expect(screen.getByTestId("shop-contact-zalo").className).not.toContain(
			"bg-accent",
		);
		// the order still cannot go
		expect(screen.getByTestId("confirm-submit")).toBeDisabled();
	});
	it("the store's own number stays the one to call: the brand's phone is left out beside it", async () => {
		check = closed();
		storePhone = "0900000321";
		open();
		expect(await problemParts()).toEqual([
			"P",
			"confirm-call-shop",
			"shop-contact",
		]);
		expect(contactHrefs()).toEqual([
			"https://zalo.me/0900000000",
			"https://example.com/",
		]);
	});

	// decision table: the placement's refusal → the contact shown or not
	it.each([
		["blocked", true, ["P", "shop-contact"]],
		["busy_try_later", true, ["P", "shop-contact"]],
		// "Theo dõi đơn đó hoặc gọi quán": the open delivery first, the contact under it
		[
			"too_many_open_orders",
			true,
			["P", "confirm-view-orders", "shop-contact"],
		],
		// the guest settles these on the page: no contact
		["item_unavailable", false, ["P", "confirm-back-to-cart"]],
		["receiver_phone_invalid", false, ["P", "confirm-edit-details"]],
		["policy_outdated", false, ["P"]],
		["something_new", false, ["P"]],
	])("a placement refused %s: contact %s", async (refusal, contact, parts) => {
		placed = { state: "refused", refusal, order: null };
		open();
		const submit = await screen.findByTestId("confirm-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		await userEvent.click(submit);
		await waitFor(() =>
			expect(screen.getByTestId("confirm-problem")).toHaveAttribute(
				"data-refusal",
				refusal,
			),
		);
		expect(await problemParts()).toEqual(parts);
		expect(screen.queryByTestId("shop-contact") !== null).toBe(contact);
		// the store takes orders: no hours are told
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
	});
	// decision table, the row the one above cannot tell: the store is open AND its state names a closing time (as an
	// open store's does), and the refusal is the gate's or the device's, not the store's. The contact is offered; "open
	// until 22:00" would be true and beside the point, so no hours are told.
	it.each([
		"blocked",
		"rate_limited",
		"busy_try_later",
		"too_many_open_orders",
	])(
		"a placement refused %s at a store that is open until 22:00 shows the contact and no hours (negative)",
		async (refusal) => {
			check = checkOf({
				ordering: orderingState({
					accepting: true,
					closesAt: "2026-12-10T15:00:00Z",
					lastOrderAt: "2026-12-10T14:45:00Z",
				}),
			});
			placed = { state: "refused", refusal, order: null };
			open();
			const submit = await screen.findByTestId("confirm-submit");
			await waitFor(() => expect(submit).toBeEnabled());
			await userEvent.click(submit);
			await waitFor(() =>
				expect(screen.getByTestId("confirm-problem")).toHaveAttribute(
					"data-refusal",
					refusal,
				),
			);
			expect(contactHrefs()).toHaveLength(3);
			expect(
				screen.queryByTestId("shop-contact-hours"),
			).not.toBeInTheDocument();
		},
	);
	it("a store closed by a closure of several days tells no opening at confirm either", async () => {
		check = checkOf({
			ordering: orderingState({
				accepting: false,
				reason: "closed_today",
				opensAt: "2026-12-11T00:00:00Z",
				closesAt: "2026-12-10T16:59:00Z",
				closureReason: "a day off",
				closureEndsOn: "2026-12-15",
			}),
		});
		open();
		expect(await problemParts()).toEqual(["P", "shop-contact"]);
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
	});
	it("a basket below the zone's minimum goes back to the basket, without the contact", async () => {
		check = checkOf({
			delivery: {
				state: "below_minimum",
				zone,
				fee: 15000,
				minOrder: 100000,
				offered: true,
			},
		});
		open();
		expect(await problemParts()).toEqual(["P", "confirm-back-to-cart"]);
	});
	it("an order that can go shows no problem and no contact", async () => {
		open();
		const submit = await screen.findByTestId("confirm-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		expect(screen.queryByTestId("confirm-problem")).not.toBeInTheDocument();
		expect(screen.queryByTestId("shop-contact")).not.toBeInTheDocument();
	});
});
