import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import type {
	DeliveryZone,
	InboxItem,
	Menu,
	Order,
	OrderingState,
} from "@fnb/zalo-mini/ordering";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import {
	belowMinimum,
	chosenZone,
	deliveryAvailable,
	deliveryHoldKey,
	deliveryOpen,
	failureKey,
	feeWords,
	fieldProblemKey,
	freeFromHint,
	latestOnly,
	minimumOf,
	orderingFor,
	refusalField,
	refusalLifted,
	zoneFee,
} from "./delivery";
import {
	DELIVERY_MEMORY_KEY,
	deliveryRemembered,
	detailsOfAnotherLogin,
	EMPTY_DELIVERY,
	forgetDelivery,
	rememberDelivery,
	rememberedDelivery,
	rememberedLogin,
	sessionLogin,
} from "./delivery-memory";
import { orderingCatalogs } from "./i18n/catalog";
import { inboxText, PRICE_MARK } from "./inbox";
import {
	deliveryEtaLine,
	deliveryReasonKey,
	isTerminal,
	orderStage,
	timelineSteps,
} from "./order-view";
import { fulfilmentOf } from "./ordering-data";

// the country code apart, so no full phone number sits in the repository (the public-safe scan)
const VN = "+84";

// Unit tests of delivery's rules in the customer app (ADR-078; the owner's decisions for C05, C06, C12, C14):
// - boundary values of the fee: 0 is "Miễn phí giao" and never has a free-from hint; free_from - 1 pays the fee and
//   free_from is free; a zone that is never free always pays; the minimum: 0 says nothing, min_order - 1 is under it
//   and min_order is not;
// - equivalence partitions of the zone choice: one zone is chosen without asking, two or more need the customer's
//   choice, and a chosen zone that is gone is no choice;
// - decision table of the fulfilment: chosen (none, table, takeaway, delivery) x a table's link (none, at the table,
//   refused or failed) x takeaway offered x delivery offered; delivery offered only with the counter method;
// - a check asked again answers out of order: only the last question counts (latestOnly);
// - decision table of a refusal lifted by a newer check (C14): the refusal (a hold of the store, ordering_off,
//   payment_not_allowed, one about the basket, none) x the store accepting x the refused way to pay offered → whether
//   C05 drops its words;
// - the details kept on the phone: none by default, kept for a login and read back, a token that names another login
//   (the old one found deleted), and a session token that is no JWT;
// - state transitions of a delivery order (accepted, preparing, ready, on its way, delivered, failed, cancelled)
//   against its stage, its steps and whether it has ended; the arrival estimate's boundary (before, at and after it);
// - error guessing: a refusal named like a property of every object ("constructor") is no field; a failure reason
//   this app does not know reads as other; a stored memory that is malformed or a storage that throws gives an empty
//   form; the inbox words of the three delivery kinds carry no address.

const ZONE = "dddddddd-0000-4000-8000-0000000000d1";
const ZONE_2 = "dddddddd-0000-4000-8000-0000000000d2";

function zone(overrides: Partial<DeliveryZone> = {}): DeliveryZone {
	return {
		id: ZONE,
		name: "Khu gần",
		areaNames: ["Đường Số 1"],
		fee: 15000,
		freeFrom: 150000,
		minOrder: 0,
		etaMinutes: 20,
		...overrides,
	};
}

const OPEN: OrderingState = {
	accepting: true,
	reason: null,
	tillMode: "native",
	orderTypes: ["table", "delivery"],
	paymentMethods: ["counter"],
	opensAt: null,
	closesAt: null,
	lastOrderAt: null,
	pausedUntil: null,
	closureReason: null,
	closureEndsOn: null,
};
const PAUSED: OrderingState = { ...OPEN, accepting: false, reason: "paused" };

function menu(delivery: Partial<Menu["delivery"]> = {}): Menu {
	return {
		store: {
			code: "mau-1",
			name: "Cửa hàng Mẫu 1",
			address: null,
			openingHours: {} as Menu["store"]["openingHours"],
		},
		orderType: null,
		ordering: OPEN,
		delivery: { offered: true, ordering: OPEN, zones: [zone()], ...delivery },
		menuVersion: 1,
		categories: [],
		optionGroups: [],
		unavailableItems: [],
	};
}

const T0 = "2026-11-30T03:00:00.000Z";

function order(overrides: Partial<Order> = {}): Order {
	return {
		id: "99999999-0000-4000-8000-000000000002",
		orderNo: 2,
		displayNo: "#002",
		businessDate: "2026-11-30",
		source: "app",
		type: "delivery",
		tableLabel: null,
		pickupAt: null,
		startAt: null,
		scheduled: false,
		status: "accepted",
		paymentStatus: "unpaid",
		paymentMethod: "counter",
		version: 1,
		subtotal: 29000,
		deliveryFee: 15000,
		discountAmount: 0,
		offer: null,
		total: 44000,
		note: null,
		placedAt: T0,
		paymentDueAt: null,
		acceptedAt: T0,
		preparingAt: null,
		doneAt: null,
		completedAt: null,
		paidAt: null,
		cancelledAt: null,
		cancelReason: null,
		lines: [],
		timeline: [],
		money: null,
		readyEstimateAt: null,
		delivery: {
			zoneId: ZONE,
			zoneName: "Khu gần",
			fee: 15000,
			etaMinutes: 20,
			etaAt: "2026-11-30T03:30:00.000Z",
			outForDeliveryAt: null,
			failedAt: null,
			failedReason: null,
		},
		deliveryContact: {
			state: "visible",
			address: "Tòa Mẫu A",
			note: null,
			receiverName: "Khách Mẫu",
			receiverPhone: `${VN}912345678`,
			visibleUntil: null,
		},
		...overrides,
	};
}

describe("a zone's fee, its free-from hint and its minimum", () => {
	it("words a fee of 0 as free delivery and gives it no free-from hint", () => {
		expect(feeWords(0)).toEqual({ kind: "free" });
		expect(feeWords(15000)).toEqual({ kind: "fee", amount: 15000 });
		expect(freeFromHint(zone({ fee: 0, freeFrom: 150000 }))).toBeNull();
		expect(freeFromHint(zone({ fee: 15000, freeFrom: null }))).toBeNull();
		expect(freeFromHint(zone())).toBe(150000);
	});

	it("pays the fee one đồng under free_from and nothing from free_from on", () => {
		expect(zoneFee(zone(), 149999)).toBe(15000);
		expect(zoneFee(zone(), 150000)).toBe(0);
		expect(zoneFee(zone(), 150001)).toBe(0);
		expect(zoneFee(zone({ freeFrom: null }), 10_000_000)).toBe(15000);
		expect(feeWords(zoneFee(zone(), 150000))).toEqual({ kind: "free" });
	});

	it("says nothing of a minimum of 0, and is under a minimum one đồng below it", () => {
		expect(minimumOf(zone({ minOrder: 0 }))).toBeNull();
		expect(belowMinimum(zone({ minOrder: 0 }), 0)).toBe(false);
		expect(minimumOf(zone({ minOrder: 80000 }))).toBe(80000);
		expect(belowMinimum(zone({ minOrder: 80000 }), 79999)).toBe(true);
		expect(belowMinimum(zone({ minOrder: 80000 }), 80000)).toBe(false);
	});
});

describe("the zone an order goes to", () => {
	it("is the only zone without asking, whatever was chosen before", () => {
		expect(chosenZone([zone()], null)?.id).toBe(ZONE);
		expect(chosenZone([zone()], ZONE_2)?.id).toBe(ZONE);
	});

	it("needs a choice among two or more, and a choice that is gone is none", () => {
		const two = [zone(), zone({ id: ZONE_2, name: "Khu xa" })];
		expect(chosenZone(two, null)).toBeNull();
		expect(chosenZone(two, ZONE_2)?.name).toBe("Khu xa");
		expect(chosenZone(two, "dddddddd-0000-4000-8000-0000000000d9")).toBeNull();
		expect(chosenZone([], ZONE)).toBeNull();
	});
});

describe("the ordering state a fulfilment follows", () => {
	it("is the store's polled state for a delivery, off where the store does not deliver, and held by the store's own hold", () => {
		expect(orderingFor(menu({ ordering: PAUSED }), "table")).toBe(OPEN);
		expect(
			orderingFor(menu({ offered: false, zones: [] }), "delivery"),
		).toMatchObject({ accepting: false, reason: "ordering_off" });
		// the store paused since delivery's state was read with the menu (the version poll's state)
		const busy = { ...OPEN, accepting: false, reason: "busy" };
		expect(orderingFor({ ...menu(), ordering: busy }, "delivery")).toBe(busy);
	});

	// C14, decision table: delivery's state read with the menu (a snapshot) x the store's state the version poll keeps
	// fresh (open, a hold) x delivery and the counter method still among the store's types and ways. The server's
	// app.ordering_state for 'delivery' differs from the store's only by the type, so the polled state decides.
	const CLOSED: OrderingState = {
		...OPEN,
		accepting: false,
		reason: "closed_now",
		opensAt: "2026-12-01T00:00:00.000Z",
	};
	it.each([
		["read at 06:55, the store opened at 07:00", CLOSED, OPEN, OPEN],
		["read during a pause, the pause ended", PAUSED, OPEN, OPEN],
		["read open, the store paused since", OPEN, PAUSED, PAUSED],
		["read open, the store closed since", OPEN, CLOSED, CLOSED],
		["read closed, still closed", CLOSED, CLOSED, CLOSED],
	] as const)("%s", (_case, snapshot, polled, expected) => {
		const read = { ...menu({ ordering: snapshot }), ordering: polled };
		expect(orderingFor(read, "delivery")).toEqual(expected);
		expect(deliveryOpen(read)).toBe(expected.accepting);
	});

	it("reads delivery as off once the store took delivery or the counter method off its types (the polled state)", () => {
		const noDelivery = { ...OPEN, orderTypes: ["table" as const] };
		expect(
			orderingFor({ ...menu(), ordering: noDelivery }, "delivery"),
		).toMatchObject({ accepting: false, reason: "ordering_off" });
		const noCounter = {
			...OPEN,
			paymentMethods: ["zalo_checkout" as const],
		};
		expect(
			orderingFor({ ...menu(), ordering: noCounter }, "delivery"),
		).toMatchObject({ accepting: false, reason: "ordering_off" });
		// the other types follow the store's state as before
		expect(orderingFor({ ...menu(), ordering: noDelivery }, "table")).toBe(
			noDelivery,
		);
	});

	it("words why no delivery is taken now, and nothing where none is offered", () => {
		expect(deliveryHoldKey(OPEN, true)).toBeNull();
		expect(deliveryHoldKey(PAUSED, false)).toBeNull();
		expect(deliveryHoldKey(PAUSED, true)).toBe("delivery.reason.paused");
		expect(deliveryHoldKey({ ...PAUSED, reason: "weather" }, true)).toBe(
			"delivery.reason.ordering_off",
		);
		expect(deliveryReasonKey(null)).toBe("delivery.reason.ordering_off");
	});

	it.each([
		// chosen, at a table, a table's link, takeaway, delivery → fulfilment
		[null, false, false, false, false, "table"],
		[null, false, false, false, true, "delivery"],
		[null, false, false, true, true, "takeaway"],
		[null, true, true, true, true, "table"],
		["delivery", false, false, true, true, "delivery"],
		["delivery", true, true, true, true, "table"],
		["delivery", false, false, true, false, "takeaway"],
		["delivery", false, false, false, false, "table"],
		["takeaway", false, false, false, true, "delivery"],
		["takeaway", true, true, true, true, "takeaway"],
		["table", false, false, true, true, "table"],
		// a table's link the server refused (or could not check): its problem stays on show, never delivery
		[null, false, true, false, true, "table"],
		["delivery", false, true, false, true, "table"],
		[null, false, true, true, true, "takeaway"],
	] as const)(
		"chosen %s, at a table %s, a table's link %s, takeaway %s, delivery %s → %s",
		(chosen, atTable, tableLink, takeaway, delivery, expected) => {
			expect(
				fulfilmentOf(chosen, { atTable, tableLink, takeaway, delivery }),
			).toBe(expected);
		},
	);

	it("offers delivery only where the store takes the counter method (paid at the door)", () => {
		expect(deliveryAvailable(menu())).toBe(true);
		const online = { ...OPEN, paymentMethods: ["zalo_checkout" as const] };
		const noCounter = menu({ ordering: online });
		expect(deliveryAvailable(noCounter)).toBe(false);
		expect(orderingFor(noCounter, "delivery")).toMatchObject({
			accepting: false,
		});
		expect(deliveryAvailable(menu({ offered: false }))).toBe(false);
	});
});

describe("a check asked again", () => {
	it("keeps only the last question's answer, whatever order the answers come back in", () => {
		const checks = latestOnly();
		const first = checks.next();
		const second = checks.next();
		// the second zone's answer comes back first, then the first zone's late one
		expect(checks.latest(second)).toBe(true);
		expect(checks.latest(first)).toBe(false);
		const third = checks.next();
		expect(checks.latest(second)).toBe(false);
		expect(checks.latest(third)).toBe(true);
	});
});

describe("a refusal lifted by the store's newer state (C14)", () => {
	const BACK: OrderingState = { ...OPEN, paymentMethods: ["counter"] };
	const NO_COUNTER: OrderingState = { ...OPEN, paymentMethods: ["vietqr"] };
	it.each([
		// refusal, the check's state, the refused way to pay → lifted
		["paused, the store takes orders again", "paused", BACK, "counter", true],
		["closed_now, the store opened", "closed_now", BACK, "counter", true],
		[
			"ordering_off, the store switched it on",
			"ordering_off",
			BACK,
			null,
			true,
		],
		["busy, still held", "busy", PAUSED, "counter", false],
		["closed_now, still paused", "closed_now", PAUSED, "counter", false],
		[
			"payment_not_allowed, the way is back",
			"payment_not_allowed",
			BACK,
			"counter",
			true,
		],
		[
			"payment_not_allowed, the way is still off",
			"payment_not_allowed",
			NO_COUNTER,
			"counter",
			false,
		],
		[
			"payment_not_allowed, the way unknown (a check's refusal)",
			"payment_not_allowed",
			BACK,
			null,
			false,
		],
		[
			"payment_not_allowed while the store is held",
			"payment_not_allowed",
			PAUSED,
			"counter",
			false,
		],
		[
			"a zone switched off (about the basket)",
			"zone_not_served",
			BACK,
			"counter",
			false,
		],
		[
			"below the minimum (about the basket)",
			"below_minimum",
			BACK,
			"counter",
			false,
		],
		["a field refused", "receiver_phone_invalid", BACK, "counter", false],
		["a price that changed", "price_changed", BACK, "counter", false],
		["no refusal", null, BACK, "counter", false],
		[
			"a refusal named like an object's property",
			"constructor",
			BACK,
			"counter",
			false,
		],
	] as const)("%s", (_case, refusal, ordering, payment, lifted) => {
		expect(refusalLifted(refusal, ordering, payment)).toBe(lifted);
	});
});

describe("a refusal's field and a failure's words", () => {
	it("names the field of a field refusal only", () => {
		expect(refusalField("zone_not_served")).toBe("zone");
		expect(refusalField("receiver_phone_invalid")).toBe("receiverPhone");
		expect(refusalField("paused")).toBeNull();
		expect(refusalField("constructor")).toBeNull();
		expect(refusalField("toString")).toBeNull();
		expect(refusalField(null)).toBeNull();
	});

	it("words each failure, and one this app does not know as other", () => {
		for (const reason of ["not_reachable", "refused", "address_wrong"])
			expect(failureKey(reason)).toBe(`order.deliveryFailed.${reason}`);
		expect(failureKey("weather")).toBe("order.deliveryFailed.other");
		expect(failureKey(null)).toBe("order.deliveryFailed.other");
	});

	it("words each field's problem, and every key exists in both languages", () => {
		const keys = [
			fieldProblemKey("zone", "required"),
			fieldProblemKey("address", "required"),
			fieldProblemKey("address", "too_long"),
			fieldProblemKey("receiverName", "required"),
			fieldProblemKey("receiverName", "too_long"),
			fieldProblemKey("receiverPhone", "required"),
			fieldProblemKey("receiverPhone", "invalid"),
			fieldProblemKey("note", "too_long"),
			fieldProblemKey("address", "control"),
		];
		expect(new Set(keys).size).toBe(keys.length);
		for (const key of keys) {
			expect(orderingCatalogs.vi, key).toHaveProperty([key]);
			expect(orderingCatalogs.en, key).toHaveProperty([key]);
		}
	});
});

describe("a delivery order's stages and steps", () => {
	it.each([
		["accepted", "delivery_accepted", false],
		["preparing", "preparing", false],
		["ready", "delivery_ready", false],
		["out_for_delivery", "out_for_delivery", false],
		["completed", "delivered", true],
		["delivery_failed", "delivery_failed", true],
		["cancelled", "cancelled", true],
	] as const)("%s reads as %s (ended: %s)", (status, stage, ended) => {
		const shown = order({ status });
		expect(orderStage(shown)).toBe(stage);
		expect(isTerminal(shown)).toBe(ended);
		expect(orderingCatalogs.vi).toHaveProperty([`order.stage.${stage}`]);
	});

	it("steps through ready and on its way to delivered, the first step not done being current", () => {
		const out = order({
			status: "out_for_delivery",
			preparingAt: T0,
			doneAt: T0,
			delivery: {
				...(order().delivery as NonNullable<Order["delivery"]>),
				outForDeliveryAt: T0,
			},
		});
		expect(timelineSteps(out).map((step) => [step.key, step.state])).toEqual([
			["placed", "done"],
			["preparing", "done"],
			["ready", "done"],
			["out_for_delivery", "done"],
			["delivered", "current"],
		]);
	});

	it("ends a failed delivery on its failure, with no current step", () => {
		const failed = order({
			status: "delivery_failed",
			preparingAt: T0,
			doneAt: T0,
			delivery: {
				...(order().delivery as NonNullable<Order["delivery"]>),
				outForDeliveryAt: T0,
				failedAt: T0,
				failedReason: "not_reachable",
			},
		});
		const steps = timelineSteps(failed);
		expect(steps.at(-1)).toMatchObject({
			key: "delivery_failed",
			state: "failed",
		});
		expect(steps.some((step) => step.state === "current")).toBe(false);
	});

	it("says when it should arrive before the estimate, that it is nearly there at and after it, and nothing once ended", () => {
		const at = Date.parse("2026-11-30T03:30:00.000Z");
		const out = order({ status: "out_for_delivery" });
		expect(deliveryEtaLine(out, at - 1)).toEqual({
			kind: "at",
			at: "2026-11-30T03:30:00.000Z",
		});
		expect(deliveryEtaLine(out, at)).toEqual({ kind: "soon" });
		expect(deliveryEtaLine(order({ status: "completed" }), at - 1)).toBeNull();
		expect(
			deliveryEtaLine(
				order({
					delivery: {
						...(order().delivery as NonNullable<Order["delivery"]>),
						etaAt: null,
					},
				}),
				at,
			),
		).toBeNull();
	});
});

describe("the inbox words of a delivery", () => {
	const t = createTranslator(orderingCatalogs.vi, (key) => {
		throw new Error(`no message ${key}`);
	});
	const item = (
		kind: InboxItem["kind"],
		params: Partial<InboxItem["params"]>,
	): InboxItem => ({
		id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000001",
		cursor: 1,
		kind,
		topic: "orders",
		createdAt: T0,
		readAt: null,
		target: "order",
		orderId: "99999999-0000-4000-8000-000000000002",
		order: {
			displayNo: "#012",
			type: "delivery",
			tableLabel: null,
			status: "out_for_delivery",
			paymentStatus: "unpaid",
			total: 44000,
			pickupAt: null,
			cancelReason: null,
			firstItem: "Cà phê đen",
			items: 1,
		},
		rewardName: null,
		params: {
			orderType: "delivery",
			amount: null,
			method: null,
			reason: null,
			refundDue: null,
			refundedOn: null,
			by: null,
			added: null,
			stamps: null,
			left: null,
			per: null,
			rewards: null,
			offer: null,
			inactiveDays: null,
			etaMinutes: null,
			...params,
		},
		title: null,
		line: null,
	});

	it("says it is on its way with the minutes, delivered, or failed with the reason", () => {
		expect(
			inboxText(item("order_out_for_delivery", { etaMinutes: 25 }), t),
		).toEqual({
			title: "Đơn #012 đang được giao",
			line: "Dự kiến tới trong khoảng 25 phút.",
			price: null,
		});
		expect(inboxText(item("order_out_for_delivery", {}), t).line).toBe(
			"Đơn đang trên đường tới bạn.",
		);
		expect(inboxText(item("order_delivered", {}), t).title).toBe(
			"Đơn #012 đã giao",
		);
		expect(
			inboxText(item("order_delivery_failed", { reason: "address_wrong" }), t),
		).toMatchObject({
			title: "Đơn #012 giao không thành công",
			line: "Người giao không tìm được địa chỉ.",
		});
		expect(
			inboxText(item("order_delivery_failed", { reason: "weather" }), t).line,
		).toBe("Đơn chưa giao được. Bạn liên hệ quán để biết thêm.");
	});

	it("says what a failed paid delivery owes back, with the amount for a PriceText, and nothing when nothing is owed", () => {
		const owed = inboxText(
			item("order_delivery_failed", {
				reason: "not_reachable",
				refundDue: 40000,
			}),
			t,
		);
		expect(owed.price).toBe(40000);
		expect(owed.line).toBe(
			`Người giao không liên lạc được với người nhận. Quán hoàn ${PRICE_MARK} cho bạn theo cách bạn đã trả.`,
		);
		expect(owed.line).not.toMatch(/40[.,]?000/);
		expect(
			inboxText(item("order_delivery_failed", { reason: "refused" }), t).price,
		).toBeNull();
	});

	it("words a cancellation because the address is outside the delivery area", () => {
		expect(
			inboxText(
				item("order_cancelled", {
					reason: "outside_delivery_area",
					by: "staff",
				}),
				t,
			).line,
		).toBe("Địa chỉ nằm ngoài khu vực giao của quán.");
	});
});

describe("the last delivery's details on this phone", () => {
	beforeEach(() => {
		nativeStorage.clear();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("keeps nothing by default; keeps the details for a login and gives them back, and forgets them", () => {
		expect(deliveryRemembered()).toBe(false);
		expect(rememberedDelivery()).toEqual(EMPTY_DELIVERY);
		expect(rememberedLogin()).toBeNull();
		const details = {
			zone: ZONE,
			address: "Tòa Mẫu A, căn 12.05",
			receiverName: "Khách Mẫu",
			receiverPhone: "0912 345 678",
			note: "gọi trước",
		};
		rememberDelivery(details, "login-a");
		expect(deliveryRemembered()).toBe(true);
		expect(rememberedDelivery()).toEqual(details);
		expect(rememberedLogin()).toBe("login-a");
		forgetDelivery();
		expect(deliveryRemembered()).toBe(false);
		expect(rememberedDelivery()).toEqual(EMPTY_DELIVERY);
	});

	it.each([
		// the session's login before, now, the login that kept the details → another login's
		[null, "a", null, false],
		[null, "a", "a", false],
		["a", "a", "a", false],
		[null, "a", "b", true],
		["a", "b", null, true],
		["a", "b", "b", true],
	] as const)(
		"before %s, now %s, kept by %s → another login's: %s",
		(previous, login, owner, expected) => {
			expect(detailsOfAnotherLogin(previous, login, owner)).toBe(expected);
		},
	);

	it("reads the login a session's token names, and none from a token that is no JWT", () => {
		const claims = btoa(
			JSON.stringify({ sub: "login-b", role: "authenticated" }),
		)
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		expect(sessionLogin(`header.${claims}.signature`)).toBe("login-b");
		expect(sessionLogin("demo-visitor-1")).toBeNull();
		expect(sessionLogin("a.%%%.c")).toBeNull();
		expect(sessionLogin(`a.${btoa("{}")}.c`)).toBeNull();
	});

	it("gives an empty form for a malformed memory, fields beyond their limits, or a storage that throws", () => {
		nativeStorage.setItem(DELIVERY_MEMORY_KEY, "{not json");
		expect(rememberedDelivery()).toEqual(EMPTY_DELIVERY);
		nativeStorage.setItem(
			DELIVERY_MEMORY_KEY,
			JSON.stringify({
				zone: "1; drop",
				address: "a".repeat(201),
				receiverName: 7,
				receiverPhone: "0912 345 678",
				note: "ok",
			}),
		);
		expect(rememberedDelivery()).toEqual({
			...EMPTY_DELIVERY,
			receiverPhone: "0912 345 678",
			note: "ok",
		});
		vi.spyOn(nativeStorage, "getItem").mockImplementation(() => {
			throw new Error("storage unavailable");
		});
		vi.spyOn(nativeStorage, "setItem").mockImplementation(() => {
			throw new Error("storage full");
		});
		expect(rememberedDelivery()).toEqual(EMPTY_DELIVERY);
		expect(() => rememberDelivery(EMPTY_DELIVERY)).not.toThrow();
	});
});
