import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import type { DeliveryZone } from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import {
	deliveryTileLine,
	type HomeOffer,
	heroLineKey,
	homeTiles,
	type OfferSource,
	offerPending,
} from "./home-tiles";
import { orderingCatalogs } from "./i18n/catalog";

// Unit tests of C01's tiles and hero line by what the store offers (C9):
// - decision table: a table's link x the store's order types (unknown, loading, with or without table) x takeaway x
//   delivery → the tiles in order and the hero line;
// - equivalence partitions of the delivery line: one free zone, one zone with a fee, several zones all free, several
//   with a fee; no amount is ever written (C01 shows no price);
// - error guessing: a store that offers nothing in the app still has the menu tile; a menu that could not be read
//   promises nothing (no table's tile, the menu's line), except that a table's link keeps its tile, its scan and problem;
// - decision table of the wait (offerPending): the menu's read x home's read x a store known → whether the tiles and the
//   hero line wait; a failed read or a brand without a store never waits for ever.

const t = createTranslator(orderingCatalogs.vi);

function offer(overrides: Partial<HomeOffer> = {}): HomeOffer {
	return {
		tableLink: false,
		orderTypes: ["table"],
		takeaway: false,
		delivery: false,
		...overrides,
	};
}

function zone(overrides: Partial<DeliveryZone> = {}): DeliveryZone {
	return {
		id: "dddddddd-0000-4000-8000-0000000000d4",
		name: "Trong khu",
		areaNames: ["Khu Mẫu"],
		fee: 0,
		freeFrom: null,
		minOrder: 0,
		etaMinutes: 20,
		...overrides,
	};
}

describe("C01's tiles (C9)", () => {
	it.each([
		// table's link, order types, takeaway, delivery → tiles, hero line
		[
			"a table store, no takeaway, no delivery",
			false,
			["table"],
			false,
			false,
			["table", "menu"],
			"ordering.heroLine",
		],
		[
			"a delivery-only store (the owner's first brand)",
			false,
			["delivery"],
			false,
			true,
			["delivery", "menu"],
			"ordering.heroLineDelivery",
		],
		[
			"delivery and takeaway, no tables",
			false,
			["takeaway", "delivery"],
			true,
			true,
			["delivery", "takeaway"],
			"ordering.heroLineDelivery",
		],
		[
			"every type",
			false,
			["table", "takeaway", "delivery"],
			true,
			true,
			["delivery", "table", "takeaway"],
			"ordering.heroLineDelivery",
		],
		[
			"a table's link: never delivery, the table first",
			true,
			["table", "delivery"],
			false,
			true,
			["table", "menu"],
			"ordering.heroLine",
		],
		[
			"a table's link at a store without table orders keeps its tile (its problem and scan)",
			true,
			["delivery"],
			false,
			true,
			["table", "menu"],
			"ordering.heroLine",
		],
		[
			"takeaway only",
			false,
			["takeaway"],
			true,
			false,
			["takeaway"],
			"ordering.heroLineTakeaway",
		],
		[
			"nothing in the app: the menu still opens",
			false,
			[],
			false,
			false,
			["menu"],
			"ordering.heroLineMenu",
		],
		[
			"the menu could not be read: no table is promised (a delivery-only store has none)",
			false,
			null,
			false,
			false,
			["menu"],
			"ordering.heroLineMenu",
		],
		[
			"the menu could not be read with a table's link: the table's tile stays (its scan and problem)",
			true,
			null,
			false,
			false,
			["table", "menu"],
			"ordering.heroLine",
		],
	] as const)(
		"%s",
		(_case, tableLink, orderTypes, takeaway, delivery, tiles, hero) => {
			const offered = offer({ tableLink, orderTypes, takeaway, delivery });
			expect(homeTiles(offered)).toEqual(tiles);
			expect(heroLineKey(offered)).toBe(hero);
			expect(t(hero)).not.toBe(hero);
		},
	);

	it("promises no table where the store takes none", () => {
		const deliveryOnly = offer({ orderTypes: ["delivery"], delivery: true });
		expect(homeTiles(deliveryOnly)).not.toContain("table");
		expect(t(heroLineKey(deliveryOnly))).not.toMatch(/bàn/i);
		expect(t(heroLineKey(offer({ orderTypes: [] })))).not.toMatch(/bàn/i);
		// a menu that could not be read promises no table either
		const unread = offer({ orderTypes: null });
		expect(homeTiles(unread)).not.toContain("table");
		expect(t(heroLineKey(unread))).not.toMatch(/bàn/i);
	});
});

describe("C01 waits for the store's offer (offerPending)", () => {
	it.each([
		// menu, home, store known → waits
		["the first menu read of a known store", "loading", "ready", true, true],
		["home still naming the store", "loading", "loading", false, true],
		["a table's store while home loads", "loading", "loading", true, true],
		["the menu read", "ready", "ready", true, false],
		["the menu could not be read", "failed", "ready", true, false],
		["home failed (no store to read)", "loading", "failed", false, false],
		["home failed with a linked store", "loading", "failed", true, false],
		["a brand without a store", "loading", "ready", false, false],
		["a menu read again after it was ready", "ready", "loading", true, false],
	] as const)("%s", (_case, menu, home, store, waits) => {
		const source: OfferSource = { menu, home, store };
		expect(offerPending(source)).toBe(waits);
	});
});

describe("the delivery tile's line", () => {
	it.each([
		["one free zone", [zone()], "Trong khu · Miễn phí giao"],
		[
			"one zone with a fee",
			[zone({ name: "Khu gần", fee: 15000, freeFrom: 150000 })],
			"Khu gần · Có phí giao",
		],
		[
			"several free zones",
			[zone(), zone({ id: "z2", name: "Khu hai" })],
			"2 khu vực · Miễn phí giao",
		],
		[
			"several zones, one with a fee",
			[zone(), zone({ id: "z2", name: "Khu xa", fee: 25000 })],
			"2 khu vực · Có phí giao",
		],
	] as const)("%s", (_case, zones, line) => {
		const text = deliveryTileLine(zones, t);
		expect(text).toBe(line);
		// C01 shows no price: no amount, no currency
		expect(text).not.toMatch(/\d{3}|đ\b|₫/);
	});
});
