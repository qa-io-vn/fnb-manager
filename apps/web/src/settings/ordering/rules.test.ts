/**
 * Test design (ISTQB): equivalence partitions and boundary values of every CHECK the online-menu and table rows carry
 * (description 60/61, display name 60/61, section name 40/41, table label 20/21, area 40/41, closure 62/63 days,
 * each settings range at both ends and one past), and a decision table of the item draft (visible x restricted x
 * section). The rules mirror the database so the page refuses first; the database stays the authority.
 */
import { describe, expect, it } from "vitest";
import {
	CLOSURE_MAX_DAYS,
	chargeablePrice,
	closureDays,
	closureIssue,
	DEFAULT_STORE_SETTINGS,
	descriptionIssue,
	type ItemDraft,
	orderTypesIssue,
	parseWholeNumber,
	pauseMinutesValid,
	posPriceOf,
	readItemDraft,
	readSectionDraft,
	readSettingsDraft,
	readTableDraft,
	SETTINGS_RANGES,
	type SettingsNumberField,
	sectionHoldsVisibleItems,
	settingsDraftOf,
	shownNameOf,
	textIssue,
} from "./rules";
import type { MenuItem, PosItem, StoreTable } from "./source";

const SECTION = "11111111-1111-4111-8111-111111111111";

const POS: PosItem = {
	posAccountId: "44444444-4444-4444-8444-444444444444",
	externalId: "ITEM-1",
	name: "Trà sữa M",
	baseName: "Trà sữa",
	sizeLabel: "M",
	listPrice: 35000,
	takeawayPrice: null,
	active: true,
	isModifier: false,
};

function item(overrides: Partial<MenuItem> = {}): MenuItem {
	return {
		id: "22222222-2222-4222-8222-222222222222",
		brandId: "33333333-3333-4333-8333-333333333333",
		posAccountId: "44444444-4444-4444-8444-444444444444",
		itemExternalId: "ITEM-1",
		sectionId: SECTION,
		visible: true,
		displayName: null,
		description: null,
		photoPath: null,
		sortOrder: 10,
		variantGroup: null,
		orderTypes: ["table", "takeaway"],
		restricted: false,
		pos: POS,
		...overrides,
	};
}

function draft(overrides: Partial<ItemDraft> = {}): ItemDraft {
	return {
		sectionId: SECTION,
		visible: true,
		displayName: "",
		description: "",
		sortOrder: "10",
		variantGroup: "",
		orderTypes: ["table", "takeaway"],
		restricted: false,
		...overrides,
	};
}

describe("textIssue", () => {
	it.each([
		["a", 40, null],
		["a".repeat(40), 40, null],
		["a".repeat(41), 40, "long"],
		["", 40, "empty"],
		[" lead", 40, "space"],
		["trail ", 40, "space"],
		["hai\ndòng", 40, "control"],
		["tab\there", 40, "control"],
	] as const)(
		"reads %j with at most %i characters as %s",
		(text, max, issue) => {
			expect(textIssue(text, max)).toBe(issue);
		},
	);

	it("counts characters as Postgres does, not UTF-16 units, and in the NFC form", () => {
		const decomposed = "Trà".normalize("NFD");
		expect(decomposed.length).toBe(4);
		expect(textIssue(decomposed.repeat(20), 60)).toBeNull();
		expect(textIssue("😀".repeat(40), 40)).toBeNull();
		expect(textIssue("😀".repeat(41), 40)).toBe("long");
	});
});

describe("descriptionIssue", () => {
	it.each([
		["a".repeat(60), null],
		["a".repeat(61), "long"],
		["Giảm 20.000đ cho đơn 100.000đ", null],
		["hai\ndòng", "control"],
		["xem www.example.com", "link"],
		["https://example.com/menu", "link"],
		["đặt ở example.vn nhé", "link"],
		["gọi 0901 234 567", "phone"],
		["gọi " + "+84" + "900000001", "phone"],
		["gọi 090-123-456", "phone"],
		["mã 12345678", null],
	] as const)("reads %j as %s", (text, issue) => {
		expect(descriptionIssue(text)).toBe(issue);
	});
});

describe("orderTypesIssue", () => {
	it.each([
		[["table"], null],
		[["takeaway"], null],
		[["table", "takeaway"], null],
		[[], "empty"],
		[["table", "table"], "repeated"],
		[["delivery"], "unknown"],
	] as const)("reads %j as %s", (types, issue) => {
		expect(orderTypesIssue(types)).toBe(issue);
	});
});

describe("readItemDraft", () => {
	it("passes a clean draft through, with empty texts as null and the types in their fixed order", () => {
		expect(
			readItemDraft(draft({ orderTypes: ["takeaway", "table"] })).change,
		).toEqual({
			sectionId: SECTION,
			visible: true,
			displayName: null,
			description: null,
			sortOrder: 10,
			variantGroup: null,
			orderTypes: ["table", "takeaway"],
			restricted: false,
		});
	});

	it.each([
		[{ displayName: "b".repeat(60) }, []],
		[{ displayName: "b".repeat(61) }, ["displayName"]],
		[{ description: "a".repeat(61) }, ["description"]],
		[{ description: "gọi 0901 234 567" }, ["description"]],
		[{ variantGroup: "c".repeat(41) }, ["variantGroup"]],
		[{ sortOrder: "100001" }, ["sortOrder"]],
		[{ sortOrder: "-1" }, ["sortOrder"]],
		[{ sortOrder: "100000" }, []],
		[{ orderTypes: [] }, ["orderTypes"]],
	] as const)("refuses %j on %j", (overrides, fields) => {
		const reading = readItemDraft(draft(overrides));
		expect(reading.issues.map((issue) => issue.field)).toEqual(fields);
		expect(reading.change === null).toBe(fields.length > 0);
	});

	it.each([
		[true, false, SECTION, null],
		[true, true, SECTION, "restricted"],
		[true, false, null, "section"],
		[false, true, null, null],
		[false, false, null, null],
	] as const)(
		"decides visible %s x restricted %s x section %s: %s",
		(visible, restricted, sectionId, issue) => {
			const found = readItemDraft(
				draft({ visible, restricted, sectionId }),
			).issues.find((candidate) => candidate.field === "visible");
			expect(found?.issue ?? null).toBe(issue);
		},
	);
});

describe("readSectionDraft", () => {
	it.each([
		["Đồ uống", "0", true],
		["c".repeat(40), "10", true],
		["c".repeat(41), "10", false],
		["", "10", false],
		["Đồ uống", "100001", false],
		["Đồ uống", "abc", false],
	] as const)("reads %j with order %j as valid %s", (name, sort, valid) => {
		expect(
			readSectionDraft({ name, sortOrder: sort, visible: true }).change !==
				null,
		).toBe(valid);
	});
});

describe("store settings", () => {
	it("starts from the defaults of section 5.2", () => {
		expect(DEFAULT_STORE_SETTINGS).toEqual({
			enabled: false,
			orderTypes: ["table", "takeaway"],
			acceptTimeoutMinutes: 10,
			prepMinutes: 15,
			lastOrderMinutes: 30,
			maxOrderAmount: 2_000_000,
			maxWaitingOrders: 15,
			staffPresenceRequired: true,
		});
		expect(
			readSettingsDraft(settingsDraftOf(DEFAULT_STORE_SETTINGS)).change,
		).toEqual(DEFAULT_STORE_SETTINGS);
	});

	const cases = (Object.keys(SETTINGS_RANGES) as SettingsNumberField[]).flatMap(
		(field) => {
			const { min, max } = SETTINGS_RANGES[field];
			return [
				[field, min - 1, false],
				[field, min, true],
				[field, max, true],
				[field, max + 1, false],
			] as const;
		},
	);

	it.each(cases)("reads %s = %i as valid %s", (field, value, valid) => {
		const reading = readSettingsDraft({
			...settingsDraftOf(DEFAULT_STORE_SETTINGS),
			[field]: String(value),
		});
		expect(reading.invalid.includes(field)).toBe(!valid);
		expect(reading.change !== null).toBe(valid);
	});

	it("takes amounts written with separators and refuses fractions", () => {
		expect(parseWholeNumber("2.000.000")).toBe(2_000_000);
		expect(parseWholeNumber("2,000,000")).toBe(2_000_000);
		expect(parseWholeNumber("1 500")).toBe(1500);
		expect(parseWholeNumber("12.5a")).toBeNull();
		expect(parseWholeNumber("")).toBeNull();
		expect(parseWholeNumber("-5")).toBeNull();
	});

	it("needs at least one order type", () => {
		expect(
			readSettingsDraft({
				...settingsDraftOf(DEFAULT_STORE_SETTINGS),
				orderTypes: [],
			}).orderTypesIssue,
		).toBe("empty");
	});
});

describe("closures", () => {
	it("counts both ends", () => {
		expect(closureDays("2026-12-01", "2026-12-01")).toBe(1);
		expect(closureDays("2026-12-01", "2027-01-31")).toBe(62);
		expect(closureDays("2026-02-30", "2026-03-01")).toBeNull();
	});

	it.each([
		["2026-12-01", "2026-12-01", "Nghỉ lễ", null],
		["2026-12-01", "2027-01-31", "Nghỉ lễ", null],
		["2026-12-01", "2027-02-01", "Nghỉ lễ", "tooLong"],
		["2026-12-02", "2026-12-01", "Nghỉ lễ", "order"],
		["", "2026-12-01", "Nghỉ lễ", "date"],
		["2026-12-01", "2026-12-01", "", "empty"],
		["2026-12-01", "2026-12-01", "r".repeat(80), null],
		["2026-12-01", "2026-12-01", "r".repeat(81), "long"],
		["2026-12-01", "2026-12-01", "hai\ndòng", "control"],
	] as const)(
		"reads %s to %s (%j) as %s",
		(startsOn, endsOn, reason, issue) => {
			const found = closureIssue({ startsOn, endsOn, reason });
			const name =
				found === null
					? null
					: typeof found === "string"
						? found
						: found.reason;
			expect(name).toBe(issue);
		},
	);

	it("allows 62 days and no more", () => {
		expect(CLOSURE_MAX_DAYS).toBe(62);
	});
});

describe("tables", () => {
	const table = (label: string, active = true): StoreTable => ({
		id: `55555555-5555-4555-8555-55555555555${label.length % 10}`,
		storeId: "66666666-6666-4666-8666-666666666666",
		label,
		area: null,
		sortOrder: 0,
		active,
		qrVersion: 1,
		qrIssuedAt: null,
	});

	it.each([
		["Sofa 1", "", null, null],
		["t".repeat(20), "", null, null],
		["t".repeat(21), "", "long", null],
		["", "", "empty", null],
		["Cửa sổ 2", "a".repeat(40), null, null],
		["Cửa sổ 2", "a".repeat(41), null, "long"],
	] as const)(
		"reads label %j and area %j: %s, %s",
		(label, area, labelIssue, areaIssue) => {
			const reading = readTableDraft(
				{ label, area, sortOrder: "0", active: true },
				[],
			);
			expect(reading.labelIssue).toBe(labelIssue);
			expect(reading.areaIssue).toBe(areaIssue);
		},
	);

	it("refuses a label an active table already has, whatever its case, and allows it beside an inactive one", () => {
		expect(
			readTableDraft(
				{ label: "SOFA 1", area: "", sortOrder: "0", active: true },
				[table("Sofa 1")],
			).labelIssue,
		).toBe("duplicate");
		expect(
			readTableDraft(
				{ label: "Sofa 1", area: "", sortOrder: "0", active: true },
				[table("Sofa 1", false)],
			).labelIssue,
		).toBeNull();
		expect(
			readTableDraft(
				{ label: "Sofa 1", area: "", sortOrder: "0", active: false },
				[table("Sofa 1")],
			).labelIssue,
		).toBeNull();
	});
});

describe("display helpers", () => {
	it("names an item by its display name, else the POS base name, else the POS name", () => {
		expect(shownNameOf(item({ displayName: "Trà sữa đặc biệt" }))).toBe(
			"Trà sữa đặc biệt",
		);
		expect(shownNameOf(item())).toBe("Trà sữa");
		expect(shownNameOf(item({ pos: { ...POS, baseName: null } }))).toBe(
			"Trà sữa M",
		);
		expect(shownNameOf(item({ pos: null }))).toBe("ITEM-1");
	});

	it("shows the takeaway price, else the list price, as the catalogue holds it", () => {
		expect(posPriceOf(item(), "table")).toBe(35000);
		expect(posPriceOf(item(), "takeaway")).toBe(35000);
		expect(
			posPriceOf(item({ pos: { ...POS, takeawayPrice: 38000 } }), "takeaway"),
		).toBe(38000);
	});

	it("charges only positive whole prices", () => {
		expect(chargeablePrice(35000)).toBe(true);
		expect(chargeablePrice(0)).toBe(false);
		expect(chargeablePrice(null)).toBe(false);
		expect(chargeablePrice(35000.5)).toBe(false);
	});

	it("knows a section still holding a visible item", () => {
		expect(sectionHoldsVisibleItems(SECTION, [item()])).toBe(true);
		expect(sectionHoldsVisibleItems(SECTION, [item({ visible: false })])).toBe(
			false,
		);
	});

	it.each([
		[0, true],
		[1440, true],
		[1441, false],
		[-1, false],
		[null, false],
	] as const)("lets a manager pause %s minutes: %s", (minutes, valid) => {
		expect(pauseMinutesValid(minutes)).toBe(valid);
	});
});
