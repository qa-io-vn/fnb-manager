import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import { catalogs } from "../i18n/catalog";
import { RpcError } from "../lib/rpc";
import {
	AREA_MAX,
	AREAS_MAX,
	areasOf,
	checkZone,
	checkZoneValues,
	type DeliveryZone,
	deliveryOn,
	deliveryWarnings,
	deliveryWriteError,
	dongOf,
	EMPTY_ZONE_FORM,
	ETA_MAX,
	ETA_MIN,
	FEE_MAX,
	FREE_FROM_MAX,
	MIN_ORDER_MAX,
	NAME_MAX,
	textValid,
	withDelivery,
	type ZoneForm,
	type ZoneValues,
	zoneFormOf,
	zoneTerms,
} from "./delivery-settings";

// counter:unit/delivery-settings (Quản lý → Giao hàng, ADR-078): the zone form against the table's CHECK constraints
// and its unique index, the delivery switch and the owner's wording.
// - boundary values of every column: the name 60/61 characters (code points), the areas 0/1/50/51 and an area 60/61,
//   the fee -1/0/1,000,000/1,000,001 and 1.5, free_from empty (never)/0/100,000,000/100,000,001, the minimum empty (0)
//   and 100,000,000/100,000,001, the minutes 4/5/240/241;
// - equivalence partitions of a typed amount: digits, groups of three with dots, commas or spaces, a trailing "đ",
//   and refused: a fraction, a sign, letters, groups that are not threes, mixed separators;
// - error guessing: spaces at both ends taken off, a tab or another control character refused (one line), the same
//   area twice in another case, an empty line between areas, a name taken by another active zone (and not by a
//   switched-off one, nor by the zone being edited);
// - decision table of the warnings: delivery on or off × an active zone or not × the counter among the store's ways to
//   pay or not → "Khách chưa thấy giao hàng" when on without an active zone, "Khách chưa đặt được đơn giao hàng" when on
//   without the counter method (a delivery is paid at the door), both, or none while off; the switch keeps the other
//   order types in the table's order;
// - the owner's wording: a fee of 0 is "Miễn phí giao" and then no "Miễn phí giao từ"; a minimum of 0 shows none;
// - the server's refusals in words: 42501 and RLS, 23514, 23505, the network, anything else.

const t = createTranslator(catalogs.vi);

const VALID: ZoneValues = {
	name: "Phường Mẫu 1",
	area_names: ["Phố Mẫu"],
	fee: 15_000,
	free_from: null,
	min_order: 0,
	eta_minutes: 30,
	sort_order: 0,
};

function fields(change: Partial<ZoneValues>): string[] {
	return Object.keys(checkZoneValues({ ...VALID, ...change })).sort();
}

function zone(overrides: Partial<DeliveryZone> = {}): DeliveryZone {
	return {
		id: "zone-1",
		name: "Phường Mẫu 1",
		area_names: ["Phố Mẫu"],
		fee: 15_000,
		free_from: null,
		min_order: 0,
		eta_minutes: 30,
		active: true,
		sort_order: 0,
		...overrides,
	};
}

describe("the bounds of a zone, as the table checks them", () => {
	it("takes a valid zone", () => {
		expect(checkZoneValues(VALID)).toEqual({});
	});

	it("takes a name of 60 characters and refuses 61, counted as code points", () => {
		expect(NAME_MAX).toBe(60);
		expect(fields({ name: "N".repeat(60) })).toEqual([]);
		expect(fields({ name: "N".repeat(61) })).toEqual(["name"]);
		expect(fields({ name: "Ầ".repeat(60) })).toEqual([]);
		expect(fields({ name: "😀".repeat(60) })).toEqual([]);
		expect(fields({ name: "😀".repeat(61) })).toEqual(["name"]);
		expect(fields({ name: "" })).toEqual(["name"]);
		expect(fields({ name: " Khu" })).toEqual(["name"]);
		expect(fields({ name: "Khu\tA" })).toEqual(["name"]);
		expect(fields({ name: "Khu\nA" })).toEqual(["name"]);
	});

	it("takes 1 to 50 areas of at most 60 characters, none twice whatever the case", () => {
		expect(AREAS_MAX).toBe(50);
		expect(AREA_MAX).toBe(60);
		const many = (count: number) =>
			Array.from({ length: count }, (_, index) => `Nơi ${index + 1}`);
		expect(fields({ area_names: [] })).toEqual(["areas"]);
		expect(fields({ area_names: many(1) })).toEqual([]);
		expect(fields({ area_names: many(50) })).toEqual([]);
		expect(fields({ area_names: many(51) })).toEqual(["areas"]);
		expect(fields({ area_names: ["A".repeat(60)] })).toEqual([]);
		const long = checkZoneValues({
			...VALID,
			area_names: ["Nơi 1", "A".repeat(61)],
		});
		expect(long.areas).toEqual({
			key: "deliverySettings.error.areaLength",
			params: { line: 2 },
		});
		const twice = checkZoneValues({
			...VALID,
			area_names: ["Phố Mẫu", "PHỐ MẪU"],
		});
		expect(twice.areas).toEqual({
			key: "deliverySettings.error.areaDuplicate",
			params: { name: "PHỐ MẪU" },
		});
		expect(
			checkZoneValues({ ...VALID, area_names: ["Nơi\u0007 1"] }).areas?.key,
		).toBe("deliverySettings.error.areaLine");
	});

	it.each([
		[-1, ["fee"]],
		[0, []],
		[1, []],
		[FEE_MAX, []],
		[FEE_MAX + 1, ["fee"]],
		[1.5, ["fee"]],
		[Number.NaN, ["fee"]],
	])("a fee of %d: %j", (fee, refused) => {
		expect(fields({ fee })).toEqual(refused);
	});

	it.each([
		[null, []],
		[0, []],
		[FREE_FROM_MAX, []],
		[FREE_FROM_MAX + 1, ["freeFrom"]],
		[-1, ["freeFrom"]],
		[0.5, ["freeFrom"]],
	])("free from %j: %j", (free_from, refused) => {
		expect(fields({ free_from })).toEqual(refused);
	});

	it.each([
		[0, []],
		[MIN_ORDER_MAX, []],
		[MIN_ORDER_MAX + 1, ["minOrder"]],
		[-1, ["minOrder"]],
	])("a minimum of %d: %j", (min_order, refused) => {
		expect(fields({ min_order })).toEqual(refused);
	});

	it.each([
		[ETA_MIN - 1, ["eta"]],
		[ETA_MIN, []],
		[ETA_MAX, []],
		[ETA_MAX + 1, ["eta"]],
		[30.5, ["eta"]],
	])("%d minutes: %j", (eta_minutes, refused) => {
		expect(fields({ eta_minutes })).toEqual(refused);
	});

	it("refuses a name another active zone holds, whatever the case", () => {
		expect(checkZoneValues(VALID, new Set(["phường mẫu 1"])).name?.key).toBe(
			"deliverySettings.error.nameTaken",
		);
	});
});

describe("a typed amount of đồng", () => {
	it.each([
		["0", 0],
		["15000", 15_000],
		["15.000", 15_000],
		["15,000", 15_000],
		["15 000", 15_000],
		["1.000.000", 1_000_000],
		["15.000đ", 15_000],
		["15.000 đ", 15_000],
		[" 20000 ", 20_000],
		["", null],
		["   ", null],
	])("%j is %j", (text, value) => {
		expect(dongOf(text)).toBe(value);
	});

	it.each([
		["1.5"],
		["1,5"],
		["-1"],
		["+1"],
		["1e3"],
		["abc"],
		["15.00"],
		["1.000,000"],
		["15k"],
		["0x10"],
	])("%j is refused", (text) => {
		expect(Number.isNaN(dongOf(text))).toBe(true);
	});
});

describe("the zone form", () => {
	const context = { zones: [] as DeliveryZone[], editing: null };
	const form = (change: Partial<ZoneForm>): ZoneForm => ({
		...EMPTY_ZONE_FORM,
		name: "Phường Mẫu 2",
		areas: "Phố Mẫu Hai",
		...change,
	});

	it("sends what the owner meant: spaces off both ends, empty lines left out, an empty minimum as 0, an empty 'free from' as never", () => {
		const check = checkZone(
			form({
				name: "  Phường Mẫu 2 ",
				areas: " Phố Mẫu Hai \n\n Ngõ Mẫu 3\r\n",
				fee: "10.000",
				freeFrom: "",
				minOrder: "",
				eta: "45",
			}),
			context,
		);
		expect(check).toEqual({
			ok: true,
			value: {
				name: "Phường Mẫu 2",
				area_names: ["Phố Mẫu Hai", "Ngõ Mẫu 3"],
				fee: 10_000,
				free_from: null,
				min_order: 0,
				eta_minutes: 45,
				sort_order: 0,
			},
		});
		expect(areasOf("A\n\n  \nB")).toEqual(["A", "B"]);
	});

	it("refuses each field in words under it: an empty fee, 1.5, 4 minutes, no area", () => {
		const check = checkZone(
			form({ fee: "", areas: "\n", eta: "4", freeFrom: "1.5", minOrder: "-1" }),
			context,
		);
		expect(check.ok).toBe(false);
		if (check.ok) return;
		expect(Object.keys(check.errors).sort()).toEqual([
			"areas",
			"eta",
			"fee",
			"freeFrom",
			"minOrder",
		]);
		for (const error of Object.values(check.errors))
			expect(t(error.key, { line: 1, name: "x" })).not.toBe(error.key);
	});

	it("places a new zone after the others and keeps an edited zone's place", () => {
		const zones = [
			zone({ sort_order: 4 }),
			zone({ id: "z2", name: "B", sort_order: 9 }),
		];
		const added = checkZone(form({}), { zones, editing: null });
		expect(added.ok && added.value.sort_order).toBe(10);
		const edited = checkZone(form({ name: "Phường Mẫu 1" }), {
			zones,
			editing: "zone-1",
		});
		expect(edited.ok && edited.value.sort_order).toBe(4);
	});

	it("refuses the name of another active zone, not of a switched-off one nor of the zone being edited", () => {
		const zones = [zone(), zone({ id: "off", name: "Khu tắt", active: false })];
		const taken = checkZone(form({ name: "PHƯỜNG MẪU 1" }), {
			zones,
			editing: null,
		});
		expect(!taken.ok && taken.errors.name?.key).toBe(
			"deliverySettings.error.nameTaken",
		);
		expect(
			checkZone(form({ name: "khu tắt" }), { zones, editing: null }).ok,
		).toBe(true);
		expect(
			checkZone(form({ name: "Phường Mẫu 1" }), { zones, editing: "zone-1" })
				.ok,
		).toBe(true);
		// a switched-off zone being edited may take an active zone's name (the index holds the active ones only)
		expect(
			checkZone(form({ name: "Phường Mẫu 1" }), { zones, editing: "off" }).ok,
		).toBe(true);
	});

	it("shows a saved zone again as typed", () => {
		expect(
			zoneFormOf(
				zone({
					area_names: ["A", "B"],
					free_from: 200_000,
					min_order: 50_000,
				}),
			),
		).toEqual({
			name: "Phường Mẫu 1",
			areas: "A\nB",
			fee: "15000",
			freeFrom: "200000",
			minOrder: "50000",
			eta: "30",
		});
		expect(zoneFormOf(zone()).freeFrom).toBe("");
	});

	it("checks text as native_text_valid does", () => {
		expect(textValid("A", 1)).toBe(true);
		expect(textValid("AB", 1)).toBe(false);
		expect(textValid("", 60)).toBe(false);
		expect(textValid("A ", 60)).toBe(false);
		expect(textValid("A\u0085B", 60)).toBe(false);
	});
});

describe("the owner's wording of a zone", () => {
	it("says 'Miễn phí giao' for a fee of 0 and then no 'Miễn phí giao từ'; no minimum at 0", () => {
		expect(zoneTerms(zone({ fee: 0, free_from: 200_000 }), t)).toEqual([
			"Miễn phí giao",
			"~30 phút",
		]);
		expect(
			zoneTerms(zone({ fee: 0, free_from: null, min_order: 0 }), t).join(" · "),
		).not.toMatch(/0đ/);
	});

	it("says the fee, free from, the minimum and the minutes otherwise", () => {
		expect(
			zoneTerms(
				zone({
					fee: 15_000,
					free_from: 200_000,
					min_order: 50_000,
					eta_minutes: 45,
				}),
				t,
			),
		).toEqual([
			"Phí giao 15.000đ",
			"Miễn phí giao từ 200.000đ",
			"Đơn tối thiểu 50.000đ",
			"~45 phút",
		]);
		expect(zoneTerms(zone({ fee: 1, free_from: 1 }), t)).toEqual([
			"Phí giao 1đ",
			"Miễn phí giao từ 1đ",
			"~30 phút",
		]);
		// free from 0 is free for every order: "Miễn phí giao", never "từ 0đ"
		expect(zoneTerms(zone({ fee: 15_000, free_from: 0 }), t)).toEqual([
			"Miễn phí giao",
			"~30 phút",
		]);
	});
});

describe("the delivery switch", () => {
	// decision table: delivery on × an active zone × the counter among the ways to pay → the warnings shown
	it.each<[boolean, boolean, boolean, readonly string[]]>([
		[true, true, true, []],
		[true, false, true, ["noActiveZone"]],
		[true, true, false, ["noCounterPayment"]],
		[true, false, false, ["noActiveZone", "noCounterPayment"]],
		[false, true, true, []],
		[false, false, false, []],
	])(
		"delivery on %s, an active zone %s, the counter way to pay %s: %j",
		(on, active, counter, warnings) => {
			const settings = {
				orderTypes: on
					? ["table", "takeaway", "delivery"]
					: ["table", "takeaway"],
				paymentMethods: counter ? ["counter", "vietqr"] : ["vietqr"],
			};
			const zones = active
				? [zone(), zone({ id: "z2", active: false })]
				: [zone({ active: false })];
			expect(deliveryWarnings(settings, zones)).toEqual(warnings);
			// no zone at all is the same as none active
			if (!active) expect(deliveryWarnings(settings, [])).toEqual(warnings);
		},
	);

	it("words each warning", () => {
		expect(t("deliverySettings.noActiveZone")).toBe(
			"Khách chưa thấy giao hàng: thêm hoặc bật một khu vực.",
		);
		expect(t("deliverySettings.noCounterPayment")).toMatch(
			/^Khách chưa đặt được đơn giao hàng: cửa hàng chưa nhận trả tiền tại quầy/,
		);
	});

	it("adds or takes delivery away and keeps the other types in the table's order", () => {
		expect(withDelivery(["takeaway", "table"], true)).toEqual([
			"table",
			"takeaway",
			"delivery",
		]);
		expect(withDelivery(["table", "takeaway", "delivery"], false)).toEqual([
			"table",
			"takeaway",
		]);
		expect(withDelivery(["delivery"], true)).toEqual(["delivery"]);
		expect(withDelivery(["delivery"], false)).toEqual([]);
		expect(deliveryOn(["delivery"])).toBe(true);
		expect(deliveryOn(["table"])).toBe(false);
	});
});

describe("the server's refusals in words", () => {
	it.each([
		[new RpcError("42501", "no row written"), "deliverySettings.error.scope"],
		[
			new RpcError("PGRST", "new row violates row-level security policy"),
			"deliverySettings.error.scope",
		],
		[new RpcError("23514", "check"), "deliverySettings.error.invalid"],
		[new RpcError("23505", "unique"), "deliverySettings.error.duplicate"],
		[new RpcError("network", "fetch failed"), "common.network"],
		[new Error("boom"), "common.failed"],
	])("%s is %s", (error, key) => {
		expect(deliveryWriteError(error)).toBe(key);
		expect(t(key)).not.toBe(key);
	});
});
