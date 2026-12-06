import { describe, expect, it } from "vitest";
import type { RestClient } from "../../src/data/rest-client";
import {
	ORDER_TYPES,
	PLACE_REFUSALS,
	readCartCheck,
	readMenu,
	readOrder,
	readOrderList,
	readPlaceAnswer,
} from "../../src/ordering/contract";
import {
	DELIVERY_ADDRESS_MAX,
	DELIVERY_FIELD_REFUSALS,
	DELIVERY_NOTE_MAX,
	type DeliveryInput,
	deliveryPhone,
	deliveryProblems,
	deliveryRequest,
	firstProblemField,
	oneLine,
	RECEIVER_NAME_MAX,
} from "../../src/ordering/delivery-contract";
import { createRestOrderingClient } from "../../src/ordering/rest-ordering-client";

// the country code apart, so no full phone number sits in the repository (the public-safe scan)
const VN = "+84";

// Test design (ISTQB) for delivery's wire contract (ADR-078, online-ordering.md section 8 as built):
// - equivalence partitions of the receiver's phone, read as app.delivery_phone reads it: 0xxxxxxxxx, +84, 84 and 0084
//   forms, with spaces, dots, dashes and brackets, each mobile prefix (3, 5, 7, 8, 9) accepted; a landline (02x), an
//   old 01x number, another prefix, letters, 9 and 11 digits, another country and nothing refused;
// - boundary values of the fields as customer_place_order counts them (characters by code point, once on one line and
//   trimmed): the address 200 accepted and 201 refused, the receiver 60 and 61, the note 100 and 101; an empty address,
//   receiver or phone is required, an empty note is no note;
// - error guessing: a line break in the address (one line is sent), a control character and a bidirectional override
//   (refused), markup in a field (sent and read back as the text it is), a malformed privacy notice version;
// - the readers refuse what is malformed (a zone id that is not a UUID, a negative fee, no minutes, an area that is not
//   text, two zones with one id, an unknown cart state, a contact of an unknown state or with a phone that is not
//   E.164) and tolerate what an older or newer server sends (no delivery in the menu, offered without a zone, a failure
//   reason the app does not know yet);
// - the REST client's calls carry the delivery object and the type as the SQL declares them.

const ZONE = "aaaaaaaa-0000-4000-8000-0000000000d1";
const ZONE_2 = "aaaaaaaa-0000-4000-8000-0000000000d2";
const ORDER = "66666666-6666-4666-8666-666666666601";
const BIDI_OVERRIDE = String.fromCharCode(0x202e);
const BELL = String.fromCharCode(7);

const ORDERING = {
	accepting: true,
	reason: null,
	till_mode: "native",
	order_types: ["table", "delivery"],
	payment_methods: ["counter"],
	opens_at: null,
	closes_at: null,
	last_order_at: null,
	paused_until: null,
	closure_reason: null,
	closure_ends_on: null,
};

const ZONE_JSON = {
	id: ZONE,
	name: "Khu gần",
	area_names: ["Đường Số 1", "Tòa Mẫu A"],
	fee: 15000,
	free_from: 150000,
	min_order: 0,
	eta_minutes: 20,
};

const MENU = {
	store: {
		code: "mau-1",
		name: "Quán Mẫu Một",
		address: null,
		opening_hours: { mon: [["07:00", "22:00"]] },
	},
	order_type: null,
	ordering: ORDERING,
	delivery: { offered: true, ordering: ORDERING, zones: [ZONE_JSON] },
	menu_version: 3,
	categories: [],
	option_groups: [],
	unavailable_items: [],
};

const ORDER_JSON = {
	id: ORDER,
	order_no: 12,
	display_no: "#012",
	business_date: "2026-11-30",
	source: "app",
	type: "delivery",
	table: null,
	pickup_at: null,
	status: "out_for_delivery",
	payment_status: "unpaid",
	payment_method: "counter",
	version: 4,
	subtotal: 80000,
	delivery_fee: 15000,
	discount_amount: 0,
	total: 95000,
	note: null,
	placed_at: "2026-11-30T03:00:00+00:00",
	payment_due_at: null,
	accepted_at: "2026-11-30T03:00:00+00:00",
	preparing_at: "2026-11-30T03:02:00+00:00",
	done_at: "2026-11-30T03:10:00+00:00",
	completed_at: null,
	paid_at: null,
	cancelled_at: null,
	cancel_reason: null,
	ready_estimate_at: null,
	delivery: {
		zone_id: ZONE,
		zone_name: "Khu gần",
		fee: 15000,
		eta_minutes: 20,
		eta_at: "2026-11-30T03:32:00+00:00",
		out_for_delivery_at: "2026-11-30T03:12:00+00:00",
		failed_at: null,
		failed_reason: null,
	},
	delivery_contact: {
		state: "visible",
		address: "<img src=x onerror=alert(1)>",
		note: null,
		receiver_name: "Khách Mẫu",
		receiver_phone: `${VN}912345678`,
		visible_until: null,
	},
	lines: [],
	timeline: [],
};

const input = (overrides: Partial<DeliveryInput> = {}): DeliveryInput => ({
	zone: ZONE,
	address: "Tòa Mẫu A, căn 12.05",
	receiverName: "Khách Mẫu",
	receiverPhone: "0912 345 678",
	note: "",
	...overrides,
});

describe("the receiver's phone", () => {
	it("reads every Vietnamese mobile form as E.164", () => {
		for (const typed of [
			"0912345678",
			"0912 345 678",
			"091.234.5678",
			"(091) 234-5678",
			`${VN}912345678`,
			"+84 912 345 678",
			"84912345678",
			"0084912345678",
		])
			expect(deliveryPhone(typed), typed).toBe(`${VN}912345678`);
		for (const prefix of ["3", "5", "7", "8", "9"])
			expect(deliveryPhone(`0${prefix}12345678`)).toBe(`+84${prefix}12345678`);
	});

	it("refuses a landline, an old 01x number, another prefix, letters, 9 or 11 digits, another country and nothing", () => {
		for (const typed of [
			"02438000318",
			"0281234567",
			"01234567890",
			"0112345678",
			"0612345678",
			"0412345678",
			"09a2345678",
			"không có",
			"091234567",
			"09123456789",
			"+8491234567",
			"+12025550143",
			"",
			"   ",
		])
			expect(deliveryPhone(typed), typed).toBeNull();
	});
});

describe("the delivery fields", () => {
	it("accept a full form, and the first problem follows the screen's order", () => {
		expect(deliveryProblems(input())).toEqual({});
		expect(firstProblemField({})).toBeNull();
		expect(
			firstProblemField(
				deliveryProblems(input({ zone: null, receiverPhone: "", address: "" })),
			),
		).toBe("zone");
		expect(
			firstProblemField(deliveryProblems(input({ receiverPhone: "123" }))),
		).toBe("receiverPhone");
	});

	it("require a zone, the address, the receiver and the phone; the note is optional", () => {
		expect(
			deliveryProblems({
				zone: null,
				address: "  ",
				receiverName: "",
				receiverPhone: "",
				note: "   ",
			}),
		).toEqual({
			zone: "required",
			address: "required",
			receiverName: "required",
			receiverPhone: "required",
		});
		expect(deliveryProblems(input({ zone: "zone-1" })).zone).toBe("required");
		expect(deliveryProblems(input({ receiverPhone: "0281234567" }))).toEqual({
			receiverPhone: "invalid",
		});
	});

	it("bound the address at 200, the receiver at 60 and the note at 100 characters, counted once trimmed", () => {
		expect(DELIVERY_ADDRESS_MAX).toBe(200);
		expect(RECEIVER_NAME_MAX).toBe(60);
		expect(DELIVERY_NOTE_MAX).toBe(100);
		expect(deliveryProblems(input({ address: "a".repeat(200) }))).toEqual({});
		expect(
			deliveryProblems(input({ address: ` ${"ơ".repeat(200)} ` })),
		).toEqual({});
		expect(deliveryProblems(input({ address: "a".repeat(201) })).address).toBe(
			"too_long",
		);
		expect(deliveryProblems(input({ receiverName: "n".repeat(60) }))).toEqual(
			{},
		);
		expect(
			deliveryProblems(input({ receiverName: "n".repeat(61) })).receiverName,
		).toBe("too_long");
		expect(deliveryProblems(input({ note: "g".repeat(100) }))).toEqual({});
		expect(deliveryProblems(input({ note: "g".repeat(101) })).note).toBe(
			"too_long",
		);
		// an emoji is one character, as the database counts it
		expect(deliveryProblems(input({ note: "🛵".repeat(100) }))).toEqual({});
	});

	it("put the address on one line, and refuse a control character or a bidirectional override", () => {
		expect(oneLine("Tòa A\r\nCăn 12\tTầng 3\n")).toBe("Tòa A Căn 12 Tầng 3");
		expect(deliveryProblems(input({ address: "Tòa A\nCăn 12" }))).toEqual({});
		expect(deliveryProblems(input({ address: `Tòa A${BELL}` })).address).toBe(
			"control",
		);
		expect(
			deliveryProblems(input({ receiverName: `Khách${BIDI_OVERRIDE}` }))
				.receiverName,
		).toBe("control");
		expect(
			deliveryProblems(input({ note: `gọi trước${BIDI_OVERRIDE}` })).note,
		).toBe("control");
	});

	it("build the request's delivery: one line, the phone in E.164, no empty note, the notice's version", () => {
		expect(
			deliveryRequest(
				input({
					address: " Tòa Mẫu A\ncăn 12.05 ",
					receiverName: " Khách Mẫu ",
					receiverPhone: "+84 912.345.678",
					note: "  ",
				}),
				"privacy-demo-1",
			),
		).toEqual({
			zone: ZONE,
			address: "Tòa Mẫu A căn 12.05",
			receiver_name: "Khách Mẫu",
			receiver_phone: `${VN}912345678`,
			note: null,
			policy_version: "privacy-demo-1",
		});
		// markup is sent as the text it is: the server keeps it and the screens write it as text
		expect(
			deliveryRequest(input({ address: "<img src=x onerror=alert(1)>" }), "v2")
				.address,
		).toBe("<img src=x onerror=alert(1)>");
		expect(() => deliveryRequest(input({ address: "" }), "v2")).toThrow();
		expect(() => deliveryRequest(input(), "V 2")).toThrow(/version/);
	});

	it("name the field of each refusal that is about one", () => {
		expect(DELIVERY_FIELD_REFUSALS).toEqual({
			zone_not_served: "zone",
			delivery_address_invalid: "address",
			receiver_name_invalid: "receiverName",
			receiver_phone_invalid: "receiverPhone",
			delivery_note_invalid: "note",
		});
		for (const refusal of [
			...Object.keys(DELIVERY_FIELD_REFUSALS),
			"privacy_notice_missing",
			"policy_outdated",
			"below_minimum",
		])
			expect(PLACE_REFUSALS, refusal).toContain(refusal);
		expect(ORDER_TYPES).toContain("delivery");
	});
});

describe("the store's phone in the menu (ADR-086, for Gọi quán on the web)", () => {
	it("keeps a phone in E.164 and leaves out anything else", () => {
		const withPhone = (phone: unknown) =>
			readMenu({ ...MENU, store: { ...MENU.store, phone } }).store;
		expect(withPhone(VN + "901234567").phone).toBe(VN + "901234567");
		expect(readMenu(MENU).store).not.toHaveProperty("phone");
		for (const phone of [
			null,
			"",
			"0901234567",
			"+84 90",
			84901234567,
			"+0901",
		])
			expect(withPhone(phone), String(phone)).not.toHaveProperty("phone");
	});
});

describe("the menu's delivery", () => {
	it("reads offered delivery with its ordering state and its zones", () => {
		const menu = readMenu(MENU);
		expect(menu.delivery).toMatchObject({
			offered: true,
			ordering: { accepting: true, orderTypes: ["table", "delivery"] },
		});
		expect(menu.delivery.zones).toEqual([
			{
				id: ZONE,
				name: "Khu gần",
				areaNames: ["Đường Số 1", "Tòa Mẫu A"],
				fee: 15000,
				freeFrom: 150000,
				minOrder: 0,
				etaMinutes: 20,
			},
		]);
	});

	it("offers none without the key, offered without a zone, or not offered (its zones left out)", () => {
		const { delivery: _gone, ...older } = MENU;
		expect(readMenu(older).delivery).toMatchObject({
			offered: false,
			zones: [],
			ordering: { accepting: false, reason: "ordering_off" },
		});
		expect(
			readMenu({
				...MENU,
				delivery: { offered: true, ordering: ORDERING, zones: [] },
			}).delivery.offered,
		).toBe(false);
		expect(
			readMenu({
				...MENU,
				delivery: { offered: false, ordering: ORDERING, zones: [ZONE_JSON] },
			}).delivery,
		).toMatchObject({ offered: false, zones: [] });
	});

	it("refuses a malformed zone and two zones with one id", () => {
		const withZone = (zone: Record<string, unknown>) => ({
			...MENU,
			delivery: { offered: true, ordering: ORDERING, zones: [zone] },
		});
		expect(() =>
			readMenu(withZone({ ...ZONE_JSON, free_from: null })),
		).not.toThrow();
		expect(() => readMenu(withZone({ ...ZONE_JSON, fee: 0 }))).not.toThrow();
		expect(() => readMenu(withZone({ ...ZONE_JSON, id: "1; drop" }))).toThrow(
			/zone id/,
		);
		expect(() => readMenu(withZone({ ...ZONE_JSON, fee: -1 }))).toThrow(/fee/);
		expect(() => readMenu(withZone({ ...ZONE_JSON, fee: 1.5 }))).toThrow(/fee/);
		expect(() => readMenu(withZone({ ...ZONE_JSON, eta_minutes: 0 }))).toThrow(
			/minutes/,
		);
		expect(() =>
			readMenu(withZone({ ...ZONE_JSON, area_names: ["A", 3] })),
		).toThrow(/area/);
		expect(() =>
			readMenu({
				...MENU,
				delivery: {
					offered: true,
					ordering: ORDERING,
					zones: [ZONE_JSON, { ...ZONE_JSON, name: "Khu khác" }],
				},
			}),
		).toThrow(/zones/);
		expect(() =>
			readMenu({ ...MENU, delivery: { offered: "yes", zones: [] } }),
		).toThrow();
	});
});

describe("a delivery basket's check", () => {
	const check = (delivery: unknown, extra: Record<string, unknown> = {}) =>
		readCartCheck({
			state: "ok",
			refusal: null,
			unavailable_items: [],
			bad_lines: [],
			lines: [],
			subtotal: 80000,
			discount_amount: 0,
			delivery_fee: 15000,
			total: 95000,
			reward: null,
			delivery,
			menu_version: 3,
			ordering: ORDERING,
			...extra,
		});

	it("reads each state with the zone, the fee and the minimum", () => {
		expect(
			check({
				state: "ok",
				zone: ZONE_JSON,
				fee: 15000,
				min_order: 0,
				offered: true,
			}),
		).toMatchObject({
			deliveryFee: 15000,
			total: 95000,
			delivery: { state: "ok", fee: 15000, minOrder: 0, zone: { id: ZONE } },
		});
		expect(
			check({
				state: "no_zone",
				zone: null,
				fee: 0,
				min_order: null,
				offered: true,
			}).delivery,
		).toEqual({
			state: "no_zone",
			zone: null,
			fee: 0,
			minOrder: null,
			offered: true,
		});
		expect(
			check({
				state: "below_minimum",
				zone: { ...ZONE_JSON, id: ZONE_2, min_order: 100000 },
				fee: 15000,
				min_order: 100000,
				offered: true,
			}).delivery?.state,
		).toBe("below_minimum");
	});

	it("is null for another type, and refuses an unknown state", () => {
		const table = check(null, { delivery_fee: 0, total: 80000 });
		expect(table.delivery).toBeNull();
		expect(table.deliveryFee).toBe(0);
		const { delivery_fee: _fee, ...older } = {
			state: "ok",
			refusal: null,
			lines: [],
			subtotal: 1,
			delivery_fee: 0,
			total: 1,
			menu_version: 1,
			ordering: ORDERING,
		};
		expect(readCartCheck(older).deliveryFee).toBe(0);
		expect(() =>
			check({ state: "maybe", zone: null, fee: 0, offered: true }),
		).toThrow(/cart delivery state/);
	});
});

describe("a delivery order", () => {
	it("reads the zone, the fee, the times and the customer's own contact as the text it is", () => {
		const order = readOrder(ORDER_JSON);
		expect(order).toMatchObject({
			type: "delivery",
			status: "out_for_delivery",
			deliveryFee: 15000,
			total: 95000,
			delivery: {
				zoneId: ZONE,
				zoneName: "Khu gần",
				fee: 15000,
				etaMinutes: 20,
				etaAt: "2026-11-30T03:32:00+00:00",
				outForDeliveryAt: "2026-11-30T03:12:00+00:00",
				failedReason: null,
			},
			deliveryContact: {
				state: "visible",
				address: "<img src=x onerror=alert(1)>",
				receiverName: "Khách Mẫu",
				receiverPhone: `${VN}912345678`,
				note: null,
			},
		});
	});

	it("reads a failed delivery with its reason, a blanked contact, and a table order without either", () => {
		const failed = readOrder({
			...ORDER_JSON,
			status: "delivery_failed",
			delivery: {
				...ORDER_JSON.delivery,
				eta_at: null,
				failed_at: "2026-11-30T03:40:00+00:00",
				failed_reason: "address_wrong",
			},
			delivery_contact: { state: "blanked" },
		});
		expect(failed.status).toBe("delivery_failed");
		expect(failed.delivery?.failedReason).toBe("address_wrong");
		expect(failed.deliveryContact).toEqual({ state: "blanked" });
		// a reason a newer server writes is read, and the app words it as other
		expect(
			readOrder({
				...ORDER_JSON,
				delivery: { ...ORDER_JSON.delivery, failed_reason: "weather" },
			}).delivery?.failedReason,
		).toBe("weather");
		const table = readOrder({
			...ORDER_JSON,
			type: "table",
			table: { id: null, label: "Bàn 12" },
			status: "accepted",
			delivery_fee: 0,
			total: 80000,
			delivery: null,
			delivery_contact: null,
		});
		expect(table.delivery).toBeNull();
		expect(table.deliveryContact).toBeNull();
		expect(table.deliveryFee).toBe(0);
	});

	it("refuses a contact of an unknown state, a phone that is not E.164, a fee below 0 and a reason that is not a code", () => {
		const withContact = (contact: Record<string, unknown>) => ({
			...ORDER_JSON,
			delivery_contact: contact,
		});
		expect(() =>
			readOrder(withContact({ state: "shown", address: "x" })),
		).toThrow(/contact state/);
		expect(() =>
			readOrder(
				withContact({
					...ORDER_JSON.delivery_contact,
					receiver_phone: "0912345678",
				}),
			),
		).toThrow(/phone/);
		expect(() =>
			readOrder(withContact({ ...ORDER_JSON.delivery_contact, address: "" })),
		).toThrow(/address/);
		expect(() => readOrder({ ...ORDER_JSON, delivery_fee: -1 })).toThrow(/fee/);
		expect(() =>
			readOrder({
				...ORDER_JSON,
				delivery: { ...ORDER_JSON.delivery, failed_reason: "Bad Reason" },
			}),
		).toThrow(/reason/);
	});

	it("reads the refusals' details: the minimum and subtotal, the fee of a changed price", () => {
		expect(
			readPlaceAnswer({
				state: "refused",
				refusal: "below_minimum",
				replayed: false,
				order: null,
				min_order: 100000,
				subtotal: 80000,
			}),
		).toMatchObject({
			refusal: "below_minimum",
			minOrder: 100000,
			subtotal: 80000,
		});
		expect(
			readPlaceAnswer({
				state: "refused",
				refusal: "price_changed",
				replayed: false,
				order: null,
				total: 110000,
				discount_amount: 0,
				delivery_fee: 15000,
				menu_version: 4,
				lines: [],
			}),
		).toMatchObject({ total: 110000, deliveryFee: 15000 });
		const placed = readPlaceAnswer({
			state: "placed",
			refusal: null,
			replayed: false,
			order: { ...ORDER_JSON, status: "accepted" },
			subtotal: 5,
		});
		expect(placed).toMatchObject({
			state: "placed",
			minOrder: null,
			subtotal: null,
			deliveryFee: null,
		});
	});

	it("reads the history's zone and fee, never an address", () => {
		const list = readOrderList({
			orders: [
				{
					id: ORDER,
					display_no: "#012",
					store_name: "Quán Mẫu Một",
					type: "delivery",
					table_label: null,
					status: "completed",
					payment_status: "paid",
					total: 95000,
					placed_at: "2026-11-30T03:00:00+00:00",
					items: 2,
					delivery_zone: "Khu gần",
					delivery_fee: 15000,
					address: "never read",
				},
			],
			next_before: null,
		});
		expect(list.orders[0]).toMatchObject({
			type: "delivery",
			deliveryZone: "Khu gần",
			deliveryFee: 15000,
		});
		expect(JSON.stringify(list)).not.toContain("never read");
	});
});

describe("the REST client's delivery calls", () => {
	function recording(answer: unknown) {
		const calls: { fn: string; args: unknown }[] = [];
		const rest: RestClient = {
			select: async () => [],
			rpc: async (fn, args) => {
				calls.push({ fn, args });
				return answer;
			},
		};
		return { calls, client: createRestOrderingClient(rest) };
	}

	it("ask the menu for delivery, check a basket with its zone and place with the delivery object", async () => {
		const menu = recording(MENU);
		await menu.client.menu("mau-1", "delivery");
		expect(menu.calls[0]).toEqual({
			fn: "customer_menu",
			args: { p_store_code: "mau-1", p_order_type: "delivery" },
		});
		const check = recording({
			state: "ok",
			refusal: null,
			lines: [],
			subtotal: 1,
			total: 1,
			menu_version: 1,
			ordering: ORDERING,
		});
		await check.client.checkCart({
			store: "mau-1",
			type: "delivery",
			lines: [{ size: ZONE_2, qty: 1 }],
			delivery: { zone: ZONE },
		});
		expect(check.calls[0]).toEqual({
			fn: "customer_check_cart",
			args: {
				p_request: {
					store: "mau-1",
					type: "delivery",
					lines: [{ size: ZONE_2, qty: 1 }],
					delivery: { zone: ZONE },
				},
			},
		});
		const place = recording({
			state: "placed",
			refusal: null,
			replayed: false,
			order: { ...ORDER_JSON, status: "accepted" },
		});
		const delivery = deliveryRequest(input(), "privacy-demo-1");
		await place.client.placeOrder({
			request_id: ORDER,
			store: "mau-1",
			type: "delivery",
			lines: [{ size: ZONE_2, qty: 1 }],
			payment: "counter",
			expected_total: 95000,
			delivery,
		});
		expect(place.calls[0]?.fn).toBe("customer_place_order");
		expect(place.calls[0]?.args).toMatchObject({
			p_request: {
				type: "delivery",
				payment: "counter",
				expected_total: 95000,
				delivery: {
					zone: ZONE,
					receiver_phone: `${VN}912345678`,
					policy_version: "privacy-demo-1",
				},
			},
		});
		const sent = place.calls[0]?.args as
			| { p_request: { delivery: object } }
			| undefined;
		expect(Object.keys(sent?.p_request.delivery ?? {}).sort()).toEqual([
			"address",
			"note",
			"policy_version",
			"receiver_name",
			"receiver_phone",
			"zone",
		]);
	});
});
