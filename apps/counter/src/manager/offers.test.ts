import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import vi from "../i18n/vi.json";
import { RpcError } from "../lib/rpc";
import { CAKE, COFFEE, offerRow } from "../test/offers-fixture";
import {
	approvable,
	checkCodeDraft,
	checkOfferDraft,
	codable,
	codeProblemKey,
	type DraftContext,
	datesWords,
	daysWords,
	EMPTY_CODE,
	EMPTY_DRAFT,
	failureKey,
	minutesUntil,
	normalizeCode,
	type OfferDraftInput,
	offerProblemKey,
	readOffer,
	readOffersPage,
	readPromoCode,
	refusalKey,
	ruleWords,
	spaceTrim,
	switchable,
	tileTone,
	usageWords,
	vietnamInstant,
	wholeOf,
	windowWords,
} from "./offers";

// counter:unit/offers (Quản lý → Ưu đãi, S13; ADR-075): the model of the page, without the server.
// - boundary value analysis of the draft's checks, which mirror app.manager_create_offer field by field (pgtap:315 runs
//   the same values on the server): the percent at 0, 1, 50, 51, 100, 101 against the cap of 50; an amount at half its
//   minimum bill and one đồng above; the name at 0, 1, 120, 121 characters; the description at 500 and 501; the
//   voucher's days at 0, 1, 365, 366; per customer at 0, 1, 100, 101; the window's one minute and equal ends; the
//   last day before today; and of the code's checks (pgtap:317): the code at 3, 4, 32, 33 characters, the label at 0,
//   1, 80, 81, the total at 0, 1, 1,000,000, 1,000,001, per login at 0, 1, 100, 101, the end at now and a minute on;
// - equivalence partitioning of the kinds (only their own fields are sent), of the items (a gift needs them, another
//   brand's, excluded and given at once), of what a manager types for a number ("15.000đ", "1,5", "-1", "abc");
// - decision tables of what a card offers (the switch, the owner's approval, a new code) by state and role, and of the
//   refusals in words;
// - error guessing: the strict readers refuse a malformed answer, and a listed code that carries its code at all;
//   a tab or a line break in a name is refused as the server's btrim leaves it there.

const t = createTranslator(vi);
const OTHER = "aaaaaaaa-0000-4000-8000-000000000099";
const STORE_A = "11111111-0000-4000-8000-00000000000a";
const STORE_B = "11111111-0000-4000-8000-00000000000b";
const CONTEXT: DraftContext = {
	today: "2026-12-01",
	capPercent: 50,
	menu: new Set([COFFEE, CAKE]),
	brandStores: new Set([STORE_A, STORE_B]),
};

function draft(patch: Partial<OfferDraftInput>): OfferDraftInput {
	return { ...EMPTY_DRAFT, name: "Ưu đãi mẫu", ...patch };
}

function problemOf(patch: Partial<OfferDraftInput>, field: string) {
	return (
		(checkOfferDraft(draft(patch), CONTEXT).problems as Record<string, string>)[
			field
		] ?? "ok"
	);
}

describe("the readers", () => {
	it("read the page and its offers", () => {
		const page = readOffersPage({
			now: "2026-12-01T02:00:00+00:00",
			today: "2026-12-01",
			brand: { id: "b", name: "Thương hiệu mẫu" },
			may_approve: true,
			cap_percent: 50,
			weekly_cap: 2,
			counts: { running: 1, draft: 0, off: 0, expired: 0 },
			stores: [{ id: STORE_A, name: "A" }],
			menu: [{ id: COFFEE, name: "Cà phê", category: "Đồ uống" }],
			offers: [offerRow()],
		});
		expect(page.offers[0]?.usage.holders).toBe(4);
		expect(page.offers[0]?.window?.days).toEqual([1, 2, 3, 4, 5]);
		expect(page.weekly_cap).toBe(2);
	});

	it("refuse a malformed answer", () => {
		expect(() => readOffer(offerRow({ kind: "cash_back" }))).toThrow();
		expect(() => readOffer(offerRow({ state: "approved" }))).toThrow();
		expect(() => readOffer(offerRow({ usage: null }))).toThrow();
		expect(() =>
			readOffer(
				offerRow({ window: { days: [0], from: "07:00", to: "10:00" } }),
			),
		).toThrow();
		expect(() => readOffersPage({ offers: [] })).toThrow();
	});

	it("refuse a listed code that carries a code or a hash at all (it must never be read back)", () => {
		const code = offerRow().codes[0];
		expect(readPromoCode(code).label).toBe("Tờ rơi");
		expect(() => readPromoCode({ ...code, code: "CHAOBAN" })).toThrow();
		expect(() =>
			readPromoCode({ ...code, code_hash: "ab".repeat(32) }),
		).toThrow();
		expect(() => readPromoCode({ ...code, state: "deleted" })).toThrow();
	});
});

describe("a number typed by a manager", () => {
	it("takes grouping dots and a trailing đồng sign, nothing else", () => {
		expect(wholeOf("15.000đ")).toBe(15_000);
		expect(wholeOf(" 30 000 ")).toBe(30_000);
		expect(wholeOf("")).toBeNull();
		expect(wholeOf("1,5")).toBeNaN();
		expect(wholeOf("-1")).toBeNaN();
		expect(wholeOf("abc")).toBeNaN();
	});

	it("trims spaces only, as PostgreSQL's btrim does", () => {
		expect(spaceTrim("  Giảm  ")).toBe("Giảm");
		expect(spaceTrim("\tGiảm")).toBe("\tGiảm");
	});
});

describe("the draft's checks mirror the server's", () => {
	it("needs a kind and a name", () => {
		expect(checkOfferDraft(EMPTY_DRAFT, CONTEXT).problems).toMatchObject({
			kind: "invalid",
			name: "invalid",
		});
	});

	it.each([
		["0", "invalid"],
		["1", "ok"],
		["50", "ok"],
		["51", "cap"],
		["100", "cap"],
		["101", "invalid"],
		["12,5", "invalid"],
		["", "invalid"],
	])("percent %s: %s (the legal cap is 50)", (percent, expected) => {
		expect(problemOf({ kind: "percent_off", percent }, "percent")).toBe(
			expected,
		);
	});

	it.each([
		["0", "invalid"],
		["1", "ok"],
		["100.000.000", "ok"],
		["100.000.001", "invalid"],
		["", "ok"],
	])("the percent's own cap %s: %s", (maxAmount, expected) => {
		expect(
			problemOf(
				{ kind: "percent_off", percent: "20", maxAmount },
				"max_amount",
			),
		).toBe(expected);
	});

	it.each([
		["10.000", "20.000", "amount", "ok"],
		["10.001", "20.000", "amount", "cap"],
		["5.000", "", "min_bill", "min_bill_required"],
		["5.000", "0", "min_bill", "min_bill_required"],
		["0", "20.000", "amount", "invalid"],
		["5.000", "100.000.001", "min_bill", "invalid"],
	])(
		"amount %s on a minimum of %s: %s is %s",
		(amount, minBill, field, expected) => {
			expect(problemOf({ kind: "amount_off", amount, minBill }, field)).toBe(
				expected,
			);
		},
	);

	it.each([
		["", "invalid"],
		["   ", "invalid"],
		["A", "ok"],
		["ư".repeat(120), "ok"],
		["ư".repeat(121), "invalid"],
		["Giảm\tgiá", "invalid"],
		["\tGiảm", "invalid"],
	])("a name %j: %s", (name, expected) => {
		expect(problemOf({ kind: "amount_off", name }, "name")).toBe(expected);
	});

	it.each([
		["a".repeat(500), "ok"],
		["a".repeat(501), "invalid"],
		["Dòng một\nDòng hai", "ok"],
		["Một\tHai", "invalid"],
	])("a description of %#: %s", (description, expected) => {
		expect(problemOf({ kind: "amount_off", description }, "description")).toBe(
			expected,
		);
	});

	it("needs the items of a gift and an upgrade, from the brand's menu, and never one both discounted and excluded", () => {
		expect(problemOf({ kind: "free_item" }, "items")).toBe("items_required");
		expect(problemOf({ kind: "free_upgrade" }, "items")).toBe("items_required");
		expect(problemOf({ kind: "free_item", items: [OTHER] }, "items")).toBe(
			"not_in_menu",
		);
		expect(problemOf({ kind: "percent_off", percent: "10" }, "items")).toBe(
			"ok",
		);
		expect(
			problemOf(
				{
					kind: "percent_off",
					percent: "10",
					items: [COFFEE],
					excluded: [COFFEE],
				},
				"excluded",
			),
		).toBe("overlap");
		expect(
			problemOf(
				{ kind: "percent_off", percent: "10", excluded: [OTHER] },
				"excluded",
			),
		).toBe("not_in_menu");
		expect(
			problemOf(
				{
					kind: "percent_off",
					percent: "10",
					items: Array.from({ length: 51 }, (_, n) => `${n}`),
				},
				"items",
			),
		).toBe("invalid");
	});

	it.each([
		["", "2026-11-30", "valid_until", "dates"],
		["", "2026-12-01", "valid_until", "ok"],
		["2026-12-10", "2026-12-09", "valid_until", "dates"],
		["2026-12-10", "2026-12-10", "valid_until", "ok"],
		["2026-02-30", "", "valid_from", "invalid"],
	])("from %j until %j: %s is %s", (validFrom, validUntil, field, expected) => {
		expect(
			problemOf(
				{
					kind: "amount_off",
					amount: "5000",
					minBill: "20000",
					validFrom,
					validUntil,
				},
				field,
			),
		).toBe(expected);
	});

	it.each([
		["0", "invalid"],
		["1", "ok"],
		["365", "ok"],
		["366", "invalid"],
		["", "invalid"],
	])("a voucher of %s days: %s", (validDays, expected) => {
		expect(
			problemOf({ kind: "free_item", items: [CAKE], validDays }, "valid_days"),
		).toBe(expected);
	});

	it.each([
		["0", "invalid"],
		["1", "ok"],
		["100", "ok"],
		["101", "invalid"],
		["", "ok"],
	])("%s per customer: %s", (perCustomer, expected) => {
		expect(
			problemOf(
				{ kind: "free_item", items: [CAKE], perCustomer },
				"per_customer",
			),
		).toBe(expected);
	});

	it.each([
		[[1, 2, 3, 4, 5], "07:00", "10:00", "ok"],
		[[1, 2, 3, 4, 5, 6, 7], "09:59", "10:00", "ok"],
		[[6], "22:00", "24:00", "ok"],
		[[1], "10:00", "10:00", "invalid"],
		[[1], "11:00", "10:00", "invalid"],
		[[], "07:00", "10:00", "invalid"],
		[[1], "7:00", "10:00", "invalid"],
	])(
		"the window %j %s–%s: %s",
		(windowDays, windowFrom, windowTo, expected) => {
			expect(
				problemOf(
					{
						kind: "free_item",
						items: [CAKE],
						windowOn: true,
						windowDays,
						windowFrom,
						windowTo,
					},
					"window",
				),
			).toBe(expected);
		},
	);

	it("takes every store, or some of the brand's", () => {
		expect(
			problemOf(
				{ kind: "free_item", items: [CAKE], allStores: false },
				"stores",
			),
		).toBe("invalid");
		expect(
			problemOf(
				{ kind: "free_item", items: [CAKE], allStores: false, stores: [OTHER] },
				"stores",
			),
		).toBe("not_in_brand");
		expect(
			problemOf(
				{
					kind: "free_item",
					items: [CAKE],
					allStores: false,
					stores: [STORE_B],
				},
				"stores",
			),
		).toBe("ok");
	});

	it("sends only the fields of the chosen kind, trimmed and typed", () => {
		const percent = checkOfferDraft(
			draft({
				kind: "percent_off",
				name: "  Sáng sớm  ",
				percent: "20",
				maxAmount: "15.000",
				amount: "9999",
				minBill: "30.000",
				items: [COFFEE],
				windowOn: true,
				windowDays: [5, 1, 3],
			}),
			CONTEXT,
		).request;
		expect(percent).toEqual({
			kind: "percent_off",
			name: "Sáng sớm",
			description: null,
			percent: 20,
			max_amount: 15_000,
			min_bill: 30_000,
			items: [COFFEE],
			excluded: [],
			valid_from: null,
			valid_until: null,
			valid_days: 30,
			per_customer: 1,
			window: { days: [1, 3, 5], from: "07:00", to: "10:00" },
			stores: null,
		});
		const gift = checkOfferDraft(
			draft({
				kind: "free_item",
				items: [CAKE],
				excluded: [COFFEE],
				percent: "20",
				perCustomer: "",
			}),
			CONTEXT,
		).request;
		expect(gift).not.toHaveProperty("percent");
		expect(gift).not.toHaveProperty("excluded");
		expect(gift?.per_customer).toBeNull();
	});

	it("words each problem: the field's rule, else the refusal's own words, the cap by its field", () => {
		expect(offerProblemKey("name", "invalid")).toBe("promos.problem.name");
		expect(offerProblemKey("percent", "cap")).toBe(
			"promos.problem.cap.percent",
		);
		expect(offerProblemKey("amount", "cap")).toBe("promos.problem.cap.amount");
		expect(offerProblemKey("items", "items_required")).toBe(
			"promos.problem.items_required",
		);
		expect(t(offerProblemKey("percent", "cap"), { cap: 50 })).toBe(
			"Theo quy định, mức giảm tối đa là 50%.",
		);
	});
});

describe("the code's checks mirror the server's", () => {
	const now = Date.parse("2026-12-01T02:00:00Z"); // 09:00 in Vietnam

	it("reads a code as customers type it", () => {
		expect(normalizeCode(" chao-ban ")).toBe("CHAOBAN");
		expect(normalizeCode("ABC")).toBeNull();
		expect(normalizeCode("ABCD")).toBe("ABCD");
		expect(normalizeCode("Z".repeat(32))).toBe("Z".repeat(32));
		expect(normalizeCode("Y".repeat(33))).toBeNull();
		expect(normalizeCode("chào")).toBeNull();
		expect(normalizeCode("CHAO_BAN")).toBeNull();
	});

	it("reads a datetime-local value as Vietnam time", () => {
		expect(vietnamInstant("2026-12-01T09:00")).toBe(
			"2026-12-01T09:00:00+07:00",
		);
		expect(vietnamInstant("2026-02-30T09:00")).toBeNull();
		expect(vietnamInstant("2026-12-01 09:00")).toBeNull();
	});

	it.each([
		[{ code: "ABC" }, "code", "invalid"],
		[{ code: "ABCD" }, "code", "ok"],
		[{ code: "" }, "code", "ok"],
		[{ label: "" }, "label", "invalid"],
		[{ label: "A" }, "label", "ok"],
		[{ label: "ơ".repeat(80) }, "label", "ok"],
		[{ label: "ơ".repeat(81) }, "label", "invalid"],
		[{ label: "Một\nhai" }, "label", "invalid"],
		[{ totalLimit: "0" }, "total_limit", "invalid"],
		[{ totalLimit: "1" }, "total_limit", "ok"],
		[{ totalLimit: "1.000.000" }, "total_limit", "ok"],
		[{ totalLimit: "1.000.001" }, "total_limit", "invalid"],
		[{ perLoginLimit: "0" }, "per_login_limit", "invalid"],
		[{ perLoginLimit: "1" }, "per_login_limit", "ok"],
		[{ perLoginLimit: "100" }, "per_login_limit", "ok"],
		[{ perLoginLimit: "101" }, "per_login_limit", "invalid"],
		[{ endsAt: "2026-12-01T09:00" }, "ends_at", "dates"],
		[{ endsAt: "2026-12-01T09:01" }, "ends_at", "ok"],
		[
			{ startsAt: "2026-12-05T00:00", endsAt: "2026-12-05T00:00" },
			"ends_at",
			"dates",
		],
	])("%j: %s is %s", (patch, field, expected) => {
		const result = checkCodeDraft(
			{ ...EMPTY_CODE, label: "Mẫu", ...patch },
			now,
		);
		expect((result.problems as Record<string, string>)[field] ?? "ok").toBe(
			expected,
		);
	});

	it("sends a typed code normalised, and no code at all for the server to make one", () => {
		expect(
			checkCodeDraft({ ...EMPTY_CODE, code: "tet-2027", label: " Tết " }, now)
				.request,
		).toEqual({
			code: "TET2027",
			label: "Tết",
			starts_at: null,
			ends_at: null,
			total_limit: null,
			per_login_limit: 1,
		});
		expect(
			checkCodeDraft({ ...EMPTY_CODE, label: "Tết" }, now).request,
		).not.toHaveProperty("code");
		expect(codeProblemKey("code", "duplicate")).toBe(
			"promos.codeProblem.duplicate",
		);
		expect(codeProblemKey("label", "invalid")).toBe("promos.codeProblem.label");
	});
});

describe("the words of a card", () => {
	it("says what each kind gives, on what and from which bill", () => {
		const offer = readOffer(offerRow());
		expect(ruleWords(offer, t)).toBe(
			"Giảm 20%, tối đa 15.000đ · cho Cà phê · đơn từ 30.000đ",
		);
		expect(
			ruleWords(
				readOffer(
					offerRow({
						kind: "amount_off",
						percent: null,
						max_amount: null,
						amount: 10_000,
						items: [],
						excluded: [{ id: CAKE, name: "Bánh" }],
					}),
				),
				t,
			),
		).toBe("Giảm 10.000đ · cả đơn · trừ Bánh · đơn từ 30.000đ");
		expect(
			ruleWords(
				readOffer(
					offerRow({
						kind: "free_item",
						percent: null,
						max_amount: null,
						min_bill: 0,
					}),
				),
				t,
			),
		).toBe("Tặng Cà phê");
		expect(
			ruleWords(
				readOffer(
					offerRow({
						kind: "free_upgrade",
						percent: null,
						max_amount: null,
						min_bill: 0,
					}),
				),
				t,
			),
		).toBe("Lên cỡ miễn phí: Cà phê");
	});

	it("says the window and the days in words", () => {
		expect(
			windowWords({ days: [1, 2, 3, 4, 5], from: "07:00", to: "10:00" }, t),
		).toBe("07:00–10:00, thứ Hai – thứ Sáu");
		expect(daysWords([6, 7], t)).toBe("thứ Bảy, Chủ nhật");
		expect(daysWords([1, 2, 3, 4, 5, 6, 7], t)).toBe("mỗi ngày");
	});

	it("says the dates", () => {
		expect(
			datesWords({ valid_from: "2026-12-01", valid_until: "2026-12-31" }, t),
		).toBe("Từ 01/12/2026 đến hết 31/12/2026");
		expect(datesWords({ valid_from: null, valid_until: "2026-12-31" }, t)).toBe(
			"Đến hết 31/12/2026",
		);
		expect(datesWords({ valid_from: null, valid_until: null }, t)).toBe(
			"Không giới hạn ngày",
		);
	});

	it("says the usage of a running offer, and 'Đang tắt' for one off (decision table by state)", () => {
		const usage = {
			issued: 5,
			available: 3,
			held: 1,
			used: 9,
			used_week: 2,
			holders: 4,
		};
		expect(usageWords({ state: "running", usage }, t)).toEqual({
			text: "4 khách đang giữ · Đã dùng 2 lần tuần này",
			tone: "positive",
		});
		expect(usageWords({ state: "off", usage }, t)).toEqual({
			text: "Đang tắt",
			tone: "muted",
		});
		expect(usageWords({ state: "draft", usage }, t)).toEqual({
			text: "Chờ chủ quán duyệt",
			tone: "muted",
		});
		expect(usageWords({ state: "expired", usage }, t)).toEqual({
			text: "4 khách đang giữ · Đã dùng 9 lần",
			tone: "muted",
		});
	});

	it("draws a tile by kind while running, on the sunken ground otherwise", () => {
		expect(tileTone({ state: "running", kind: "free_item" })).toBe(
			"bg-tone-1 text-tone-1-ink",
		);
		expect(tileTone({ state: "running", kind: "amount_off" })).toBe(
			"bg-tone-4 text-tone-4-ink",
		);
		for (const state of ["draft", "off", "expired"] as const)
			expect(tileTone({ state, kind: "percent_off" })).toBe(
				"bg-surface-sunken text-ink-muted",
			);
	});
});

describe("what a card offers (decision table: state × role)", () => {
	it.each([
		["running", true, true, false, true],
		["running", false, true, false, true],
		["off", true, true, false, true],
		["draft", true, false, true, true],
		["draft", false, false, false, true],
		["expired", true, false, false, false],
	] as const)(
		"%s, owner %s: switch %s, approve %s, new code %s",
		(state, owner, canSwitch, canApprove, canCode) => {
			expect(switchable({ state })).toBe(canSwitch);
			expect(approvable({ state }, owner)).toBe(canApprove);
			expect(codable({ state })).toBe(canCode);
		},
	);
});

describe("the refusals in words", () => {
	it("words the server's refusals and errors", () => {
		expect(refusalKey("rate_limited")).toBe("promos.refusal.rate_limited");
		expect(refusalKey("needs_approval")).toBe("promos.refusal.needs_approval");
		expect(refusalKey("expired")).toBe("promos.refusal.expired");
		expect(refusalKey("something_new")).toBe("common.failed");
		expect(failureKey(new RpcError("42501", "no"))).toBe(
			"promos.refusal.forbidden",
		);
		expect(failureKey(new RpcError("22023", "bad"))).toBe(
			"promos.refusal.invalid",
		);
		expect(failureKey(new RpcError("network", "down"))).toBe("common.network");
		expect(failureKey(new Error("x"))).toBe("common.failed");
	});

	it("counts the whole minutes of a lock, at least one (boundaries)", () => {
		const now = Date.parse("2026-12-01T02:00:00Z");
		expect(minutesUntil("2026-12-01T02:15:00Z", now)).toBe(15);
		expect(minutesUntil("2026-12-01T02:14:00.001Z", now)).toBe(15);
		expect(minutesUntil("2026-12-01T02:00:00Z", now)).toBe(1);
		expect(minutesUntil(null, now)).toBe(1);
	});
});
