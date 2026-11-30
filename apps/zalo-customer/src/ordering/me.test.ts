import {
	createMemoryStorage,
	createZaloCustomerSessionClient,
	RestError,
} from "@fnb/zalo-mini";
import { readCustomerStore } from "@fnb/zalo-mini/loyalty";
import {
	createRestOrderingClient,
	FAVOURITES_MAX,
	ME_FUNCTIONS,
	type OrderingClient,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import { createOrderingWorld } from "../demo/ordering-world";
import {
	createDemoWorld,
	DEMO_DEFAULTS,
	DEMO_STORE_PHONE,
	demoStoreInfo,
} from "../demo/world";
import { starOutcome } from "./favourites";
import { feedbackRefusalKey } from "./feedback-screen";
import {
	initialOf,
	openState,
	pinText,
	sellerOf,
	sellingWays,
	shownPhone,
	sinceText,
	storeRows,
	waysText,
} from "./me";

// Test design (ISTQB) for C08 "Tôi" below the screens (ADR-076): the pure rules and the demo world, the stand-in of
// the server the browser tests run on (it must answer as docs/api.md 3.34 specifies):
// - decision table: which rows and sheets a store has the information for (address, phone, Wi-Fi with and without a
//   password, seller with its fallbacks);
// - boundary values: favourites at 49, 50 and 51; a feedback of 0, 1, 500 and 501 characters; a rating of 0, 1, 5, 6;
//   the daily limit at the 3rd and the 4th feedback and one millisecond before and at 24 hours; the opening hours at
//   the minute a store opens and closes; a table's number of 3 and 4 digits;
// - state transitions of the star: off → on → off, on a refusal and on a lost answer back to where it was; of a
//   feedback: new → read → answered;
// - security: another customer's feedback and order are never answered; markup is kept as text; malformed input is
//   a 400 before anything is read.

const START = Date.UTC(2026, 10, 30, 3, 0, 0); // Monday 10:00 in Vietnam
const DAY = 86_400_000;
const FOREIGN_ORDER = "ffffffff-0000-4000-8000-000000000001";
const id = (n: number) =>
	`12345678-1234-4234-8234-${String(n).padStart(12, "0")}`;

function store(info: Record<string, unknown> = {}, extra: object = {}) {
	return readCustomerStore({
		code: "mau-1",
		name: "Cửa hàng Mẫu 1",
		address: "12 Đường Số 1",
		opening_hours: {
			mon: [
				["07:00", "11:00"],
				["13:00", "22:00"],
			],
			tue: [["07:00", "22:00"]],
		},
		receipt_numbers_reset: "yearly",
		...info,
		...extra,
	});
}

async function setup() {
	let clock = START;
	const world = createDemoWorld(DEMO_DEFAULTS, () => clock);
	const ordering = createOrderingWorld(world.now, null);
	world.extend(ordering);
	const sessions = createZaloCustomerSessionClient({
		endpoint: "demo",
		brandKey: "brand-1",
		publishableKey: "demo",
		storage: createMemoryStorage(),
		getAccessToken: async () => "mock-zalo-access-token",
		fetch: world.sessionFetch,
		now: () => clock,
	});
	const state = await sessions.connect();
	if (state.status !== "ready") throw new Error("no session");
	const rest = world.rest(state.session.accessToken);
	const client: OrderingClient = createRestOrderingClient(rest);
	return {
		till: ordering.till,
		client,
		rest,
		at: (time: number) => {
			clock = time;
		},
	};
}

describe("which rows a store has the information for (decision table)", () => {
	it.each([
		["nothing set", [], [true, false, false, false, true]],
		["a phone", ["phone"], [true, true, false, false, true]],
		["a Wi-Fi with a password", ["wifi"], [true, false, true, true, true]],
		["an open Wi-Fi", ["open_wifi"], [true, false, true, false, true]],
		["a seller", ["seller"], [true, false, false, false, true]],
		[
			"everything",
			["phone", "wifi", "seller", "booking"],
			[true, true, true, true, true],
		],
	] as const)("%s", (_name, info, expected) => {
		const rows = storeRows(store(demoStoreInfo(info)), {
			entityName: null,
			policyVersion: null,
			documents: [],
		});
		expect([
			rows.directions,
			rows.phone,
			rows.wifi,
			rows.wifiPassword,
			rows.seller,
		]).toEqual(expected);
	});

	it("hides directions without an address and the seller's row when nothing at all is known", () => {
		const bare = store({}, { address: null });
		const rows = storeRows(bare, null);
		expect(rows.directions).toBe(false);
		expect(rows.seller).toBe(false);
		// the tenant's name alone is enough to say who sells
		expect(
			storeRows(bare, {
				entityName: "Công ty Mẫu",
				policyVersion: null,
				documents: [],
			}).seller,
		).toBe(true);
		expect(storeRows(null, null)).toEqual({
			directions: false,
			phone: false,
			wifi: false,
			wifiPassword: false,
			seller: false,
		});
	});

	it("names the seller from the store's entries, else the tenant's name and the store's address", () => {
		const legal = {
			entityName: "Công ty Mẫu",
			policyVersion: null,
			documents: [],
		};
		expect(sellerOf(store(), legal)).toEqual({
			name: "Công ty Mẫu",
			registrationNo: null,
			address: "12 Đường Số 1",
			phone: null,
		});
		expect(sellerOf(store(demoStoreInfo(["seller", "phone"])), legal)).toEqual({
			name: "Hộ kinh doanh Quán Mẫu",
			registrationNo: "0100000000-001",
			address: "12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
			phone: DEMO_STORE_PHONE,
		});
	});
});

describe("what the card shows", () => {
	it("writes a phone as people read it", () => {
		expect(shownPhone(DEMO_STORE_PHONE)).toBe("0900 000 321");
		expect(shownPhone("+6591234567")).toBe("+6591234567");
	});

	it.each([
		// Monday in Vietnam: 07:00–11:00 and 13:00–22:00
		[Date.UTC(2026, 10, 29, 23, 59), "closed"],
		[Date.UTC(2026, 10, 30, 0, 0), "open"],
		[Date.UTC(2026, 10, 30, 3, 59), "open"],
		[Date.UTC(2026, 10, 30, 4, 0), "closed"],
		[Date.UTC(2026, 10, 30, 6, 0), "open"],
		[Date.UTC(2026, 10, 30, 14, 59), "open"],
		[Date.UTC(2026, 10, 30, 15, 0), "closed"],
	])("at %i the store is %s (boundary values of the hours)", (now, kind) => {
		const state = openState(store(), now);
		expect(state.kind).toBe(kind);
		if (state.kind === "open" || state.kind === "closed")
			expect(state.hours).toBe("07:00–11:00, 13:00–22:00");
	});

	it("says closed today on a day without hours and nothing for a store without any", () => {
		// Wednesday has no hours in this store
		expect(openState(store(), Date.UTC(2026, 11, 2, 3, 0)).kind).toBe(
			"closed_today",
		);
		expect(openState(store({}, { opening_hours: null }), START).kind).toBe(
			"unknown",
		);
	});

	it("takes the customer's initial, the month joined and a table's number", () => {
		expect(initialOf("lan")).toBe("L");
		expect(initialOf("  đạt")).toBe("Đ");
		expect(initialOf("<b>An</b>")).toBe("B");
		expect(initialOf("")).toBeNull();
		expect(initialOf(null)).toBeNull();
		expect(sinceText("2026-10-03")).toBe("10/2026");
		expect(pinText("Bàn 12")).toBe("12");
		expect(pinText("Bàn 120 ")).toBe("120");
		expect(pinText("Bàn 1200")).toBeNull();
		expect(pinText("Quầy bar")).toBeNull();
	});
});

describe("the star (state transitions)", () => {
	const ok = (on: boolean, count: number) =>
		({ state: "ok", on, changed: true, count, max: 50 }) as const;
	const refused = (refusal: string) =>
		({ state: "refused", refusal, retryAt: null, count: 50, max: 50 }) as const;

	it("goes on and off as the server answers", () => {
		expect(starOutcome(false, ok(true, 1))).toEqual({
			on: true,
			note: { key: "favourites.on", tone: "status" },
			count: 1,
		});
		expect(starOutcome(true, ok(false, 0)).on).toBe(false);
		expect(starOutcome(true, ok(false, 0)).note.key).toBe("favourites.off");
	});

	it.each([
		["too_many", "favourites.full"],
		["unknown_item", "favourites.unknown"],
		["rate_limited", "favourites.rateLimited"],
		["something_new", "favourites.failed"],
	])("goes back on the refusal %s, with its words", (refusal, key) => {
		const outcome = starOutcome(false, refused(refusal));
		expect(outcome.on).toBe(false);
		expect(outcome.note.key).toBe(key);
		expect(outcome.note.tone).toBe("alert");
		if (refusal === "too_many")
			expect(outcome.note.params).toEqual({ max: 50 });
	});

	it("goes back to where it was when the answer is lost", () => {
		expect(starOutcome(true, null)).toEqual({
			on: true,
			note: { key: "favourites.failed", tone: "alert" },
			count: null,
		});
		expect(starOutcome(false, null).on).toBe(false);
	});
});

describe("favourites in the demo world", () => {
	it("stars and unstars an item, idempotently, the most recent first", async () => {
		const { client, at } = await setup();
		expect(await client.favourites()).toEqual({ items: [], count: 0, max: 50 });
		expect(
			await client.setFavourite(DEMO_ITEMS.milkCoffee, true),
		).toMatchObject({ state: "ok", on: true, changed: true, count: 1 });
		at(START + 1000);
		await client.setFavourite(DEMO_ITEMS.peachTea, true);
		expect(await client.setFavourite(DEMO_ITEMS.peachTea, true)).toMatchObject({
			state: "ok",
			on: true,
			changed: false,
			count: 2,
		});
		const list = await client.favourites();
		expect(list.items.map((item) => item.itemId)).toEqual([
			DEMO_ITEMS.peachTea,
			DEMO_ITEMS.milkCoffee,
		]);
		expect(
			await client.setFavourite(DEMO_ITEMS.milkCoffee, false),
		).toMatchObject({ state: "ok", on: false, changed: true, count: 1 });
		expect(
			await client.setFavourite(DEMO_ITEMS.milkCoffee, false),
		).toMatchObject({ state: "ok", on: false, changed: false, count: 1 });
	});

	it("takes the 50th and refuses the 51st until one is removed (boundary values)", async () => {
		const { client, till } = await setup();
		expect(till.fillFavourites(49)).toBe(49);
		expect(
			await client.setFavourite(DEMO_ITEMS.milkCoffee, true),
		).toMatchObject({ state: "ok", on: true, count: 50 });
		expect(await client.setFavourite(DEMO_ITEMS.peachTea, true)).toEqual({
			state: "refused",
			refusal: "too_many",
			retryAt: null,
			count: FAVOURITES_MAX,
			max: FAVOURITES_MAX,
		});
		// a starred item can still be starred again (nothing changes), and removing one makes room
		expect(
			await client.setFavourite(DEMO_ITEMS.milkCoffee, true),
		).toMatchObject({ state: "ok", changed: false, count: 50 });
		await client.setFavourite(DEMO_ITEMS.milkCoffee, false);
		expect(await client.setFavourite(DEMO_ITEMS.peachTea, true)).toMatchObject({
			state: "ok",
			count: 50,
		});
	});

	it("refuses an item the brand does not show, keeps a hidden favourite, and refuses malformed input", async () => {
		const { client, till, rest } = await setup();
		expect(await client.setFavourite(id(1), true)).toMatchObject({
			state: "refused",
			refusal: "unknown_item",
		});
		await client.setFavourite(DEMO_ITEMS.milkCoffee, true);
		till.hideFavourite(DEMO_ITEMS.milkCoffee);
		expect((await client.favourites()).items[0]).toMatchObject({
			itemId: DEMO_ITEMS.milkCoffee,
			shown: false,
		});
		await expect(
			rest.rpc(ME_FUNCTIONS.setFavourite, { p_item: "x", p_on: true }),
		).rejects.toBeInstanceOf(RestError);
		await expect(
			rest.rpc(ME_FUNCTIONS.setFavourite, { p_item: id(1), p_on: "yes" }),
		).rejects.toBeInstanceOf(RestError);
	});
});

describe("feedback in the demo world", () => {
	const send = (client: OrderingClient, n: number, text: string, extra = {}) =>
		client.sendFeedback({
			requestId: id(n),
			store: "mau-1",
			text,
			rating: null,
			order: null,
			...extra,
		});

	it.each([
		[0, "text_invalid"],
		[1, null],
		[500, null],
		[501, "text_invalid"],
	] as const)(
		"of %i characters: %s (boundary values)",
		async (length, refusal) => {
			const { client } = await setup();
			const answer = await send(client, 1, "ạ".repeat(length));
			if (refusal === null) expect(answer.state).toBe("sent");
			else expect(answer).toMatchObject({ state: "refused", refusal });
		},
	);

	it("keeps the text cleaned, with its line breaks and its markup as text", async () => {
		const { client } = await setup();
		const answer = await send(client, 1, "  <b>Ồn</b>\r\nquá  ");
		if (answer.state !== "sent") throw new Error("not sent");
		expect(answer.feedback).toMatchObject({
			text: "<b>Ồn</b>\nquá",
			status: "new",
			rating: null,
			orderNo: null,
			answer: null,
		});
	});

	it("is one feedback for one request id, and a conflict when the content differs", async () => {
		const { client, till } = await setup();
		await send(client, 1, "Ngon");
		expect(await send(client, 1, "Ngon")).toMatchObject({
			state: "sent",
			replayed: true,
		});
		expect(await send(client, 1, "Khác")).toMatchObject({
			state: "refused",
			refusal: "request_conflict",
		});
		expect(till.feedbackSent()).toBe(1);
	});

	it("takes three in 24 hours and the fourth only once the first is a day old (boundary values)", async () => {
		const { client, at } = await setup();
		for (const n of [1, 2, 3]) {
			at(START + n * 1000);
			expect((await send(client, n, `Góp ý ${n}`)).state).toBe("sent");
		}
		const mine = await client.myFeedback();
		expect(mine.leftToday).toBe(0);
		expect(mine.nextAt).toBe(new Date(START + 1000 + DAY).toISOString());
		expect(await send(client, 4, "Góp ý 4")).toEqual({
			state: "refused",
			refusal: "daily_limit",
			retryAt: new Date(START + 1000 + DAY).toISOString(),
		});
		at(START + 1000 + DAY - 1);
		expect((await send(client, 5, "Góp ý 5")).state).toBe("refused");
		at(START + 1000 + DAY);
		expect((await send(client, 6, "Góp ý 6")).state).toBe("sent");
		expect((await client.myFeedback()).feedback.map((f) => f.text)).toEqual([
			"Góp ý 6",
			"Góp ý 3",
			"Góp ý 2",
			"Góp ý 1",
		]);
	});

	it.each([
		[0, "rating_invalid"],
		[1, null],
		[5, null],
		[6, "rating_invalid"],
		[2.5, "rating_invalid"],
	] as const)(
		"with a rating of %s: %s (boundary values)",
		async (rating, refusal) => {
			const { rest } = await setup();
			const answer = (await rest.rpc(ME_FUNCTIONS.sendFeedback, {
				p_feedback: {
					request_id: id(1),
					store: "mau-1",
					text: "Ngon",
					rating,
					order: null,
				},
			})) as { state: string; refusal: string | null };
			expect(answer.refusal).toBe(refusal);
		},
	);

	it("refuses another store, another customer's order and a malformed body", async () => {
		const { client, rest } = await setup();
		expect(await send(client, 1, "Ngon", { store: "mau-9" })).toMatchObject({
			refusal: "store_unknown",
		});
		expect(
			await send(client, 2, "Ngon", { order: FOREIGN_ORDER }),
		).toMatchObject({ refusal: "unknown_order" });
		for (const body of [
			null,
			[],
			{ request_id: "1", store: "mau-1", text: "x", rating: null, order: null },
			{ request_id: id(1), store: "mau-1", text: "x", extra: 1 },
			{ request_id: id(1), store: "mau-1", text: "x".repeat(2001) },
		]) {
			await expect(
				rest.rpc(ME_FUNCTIONS.sendFeedback, { p_feedback: body }),
			).rejects.toBeInstanceOf(RestError);
		}
	});

	it("goes from new to read to answered, and the customer reads the answer (state transitions)", async () => {
		const { client, till } = await setup();
		await send(client, 1, "Ngon");
		expect((await client.myFeedback()).feedback[0]?.status).toBe("new");
		expect(till.readFeedback()).toBe("read");
		expect((await client.myFeedback()).feedback[0]).toMatchObject({
			status: "read",
			answer: null,
		});
		expect(till.answerFeedback("Cảm ơn <i>bạn</i>")).toBe("answered");
		// answered is final
		till.answerFeedback("Lần hai");
		expect((await client.myFeedback()).feedback[0]).toMatchObject({
			status: "answered",
			answer: "Cảm ơn <i>bạn</i>",
		});
	});

	it("never answers another customer's feedback, and puts both in the customer's copy", async () => {
		const { client } = await setup();
		expect((await client.myFeedback()).feedback).toEqual([]);
		await send(client, 1, "Của tôi");
		await client.setFavourite(DEMO_ITEMS.milkCoffee, true);
		const mine = await client.myFeedback();
		expect(mine.feedback.map((entry) => entry.text)).toEqual(["Của tôi"]);
		expect(JSON.stringify(mine)).not.toContain("khách khác");
		const copy = await client.exportData();
		const section = (key: string) =>
			copy.sections.find((entry) => entry.key === key)?.value;
		expect(section("feedback")).toHaveLength(1);
		expect(section("favourites")).toHaveLength(1);
		expect(JSON.stringify(copy.raw)).not.toContain("khách khác");
	});

	it("words every refusal the server names, and any other generally", () => {
		expect(feedbackRefusalKey("daily_limit")).toBe(
			"feedback.refusal.daily_limit",
		);
		expect(feedbackRefusalKey("unknown_order")).toBe(
			"feedback.refusal.unknown_order",
		);
		expect(feedbackRefusalKey("something_new")).toBe("feedback.refusal.other");
	});
});

// Critic item, "Thông tin người bán": the goods line follows what the store offers this build. Decision table: table
// orders (by the order types, or a table named) x takeaway offered x delivery offered; none while the menu is unknown.
describe("the ways the seller sells through the app", () => {
	it.each([
		["a table store", ["table"], false, false, false, ["table"]],
		["a delivery-only store", ["delivery"], false, false, true, ["delivery"]],
		[
			"every way",
			["table", "takeaway", "delivery"],
			false,
			true,
			true,
			["table", "takeaway", "delivery"],
		],
		[
			"a table named at a store read without types",
			[],
			true,
			false,
			false,
			["table"],
		],
		["the menu unknown", null, false, false, false, []],
	] as const)("%s", (_case, orderTypes, seated, takeaway, delivery, ways) => {
		expect(sellingWays({ orderTypes, seated, takeaway, delivery })).toEqual(
			ways,
		);
	});

	it("joins the ways as people write a list: the last two with the catalogue's word", () => {
		const last = (rest: string, final: string) => `${rest} và ${final}`;
		expect(waysText([], last)).toBe("");
		expect(waysText(["mang đi"], last)).toBe("mang đi");
		expect(waysText(["a", "b"], last)).toBe("a và b");
		expect(waysText(["a", "b", "c"], last)).toBe("a, b và c");
	});
});
