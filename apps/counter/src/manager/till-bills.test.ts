import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { describe, expect, it } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { TillBillMatchState } from "../orders/till-bill";
import { tillBillItemOf as itemOf } from "../test/board-fixture";
import {
	checkable,
	extraWords,
	fixable,
	iposWords,
	openBills,
	placeWords,
	shortDate,
	shownState,
	stampsChoices,
	stateTone,
	TILL_BILL_FILTERS,
	typedWords,
	whoWords,
} from "./till-bills";

// counter:unit/till-bills (ADR-079, Design 1 screens 12 to 14): the words of "Hóa đơn cần đối chiếu".
// - decision table of a bill's state → its pill (word and tone, never a colour alone) and its actions: "Sửa số hóa
//   đơn" while not matched, "Đã kiểm tra" only on a flagged bill (not_found, amount_differs, voided, missing,
//   not_voided); a checked bill shows the state that was checked;
// - the columns: the order's place and number, the number typed or "Chưa nhập", the iPOS total ("—" without an
//   invoice, the difference with its sign, "đã hủy" when voided), who typed it or let it go first;
// - the small print: the photo (not once removed), a member's stamps, the reason and note given, why it went first,
//   when it was delivered or completed, who checked it and their note (as text);
// - the stamps' choices by state: held or pending → keep, credit, take back; credited → keep, take back; else none;
// - the badge count: a whole positive number, else 0 (error guessing: missing, negative, fractional), never the bills
//   still waiting for the sync; the filters are the design's three, none of them pending (operations.md, after a
//   missed night).

const t = createTranslator(catalogs.vi);

describe("a bill's state", () => {
	const all: readonly TillBillMatchState[] = [
		"pending",
		"matched",
		"not_found",
		"amount_differs",
		"voided",
		"missing",
		"not_voided",
		"earned_elsewhere",
		"checked",
	];
	it.each(all)("%s has a word, a tone and its actions", (state) => {
		const item = itemOf({ match_state: state });
		expect(t(`tillBills.state.${state}`)).not.toMatch(/^tillBills/);
		expect(stateTone(state)).toMatch(/positive|negative|warning|neutral/);
		expect(fixable(item)).toBe(state !== "matched");
		expect(checkable(item)).toBe(
			[
				"not_found",
				"amount_differs",
				"voided",
				"missing",
				"not_voided",
				"earned_elsewhere",
			].includes(state),
		);
	});
	it("shows a checked bill as the problem that was checked", () => {
		expect(
			shownState(itemOf({ match_state: "checked", checked_state: "voided" })),
		).toBe("voided");
		expect(
			shownState(itemOf({ match_state: "checked", checked_state: null })),
		).toBe("checked");
		expect(shownState(itemOf({ match_state: "amount_differs" }))).toBe(
			"amount_differs",
		);
	});
	it("never colours a problem as fine", () => {
		expect(stateTone("not_found")).toBe("negative");
		expect(stateTone("voided")).toBe("negative");
		expect(stateTone("not_voided")).toBe("negative");
		expect(stateTone("amount_differs")).toBe("warning");
		expect(stateTone("missing")).toBe("warning");
		expect(stateTone("matched")).toBe("positive");
	});
});

describe("the columns", () => {
	it("names the order by its place and number", () => {
		expect(placeWords(itemOf(), t)).toBe("Giao hàng #027");
		expect(
			placeWords(
				itemOf({
					order: { ...itemOf().order, type: "takeaway", display_no: "#031" },
				}),
				t,
			),
		).toBe("Mang đi #031");
		expect(
			placeWords(itemOf({ order: { ...itemOf().order, display_no: null } }), t),
		).toBe("Giao hàng");
	});
	it("shows the number typed with its leading zeros, or that none was", () => {
		expect(typedWords(itemOf(), t)).toBe("#001234");
		expect(typedWords(itemOf({ bill_no: null }), t)).toBe("Chưa nhập");
	});
	it("shows the iPOS total: none, the same, a difference with its sign, voided", () => {
		expect(iposWords(itemOf(), t)).toEqual({ amount: "—", difference: null });
		const invoice = {
			id: "i",
			receipt_no: "1241",
			net_amount: 85_000,
			status: "completed" as const,
			sold_at: "2026-11-30T08:40:00Z",
			difference: -10_000,
		};
		expect(iposWords(itemOf({ invoice }), t)).toEqual({
			amount: "85.000đ",
			difference: "(−10.000đ)",
		});
		expect(
			iposWords(itemOf({ invoice: { ...invoice, difference: 0 } }), t),
		).toEqual({ amount: "85.000đ", difference: null });
		expect(
			iposWords(
				itemOf({
					invoice: { ...invoice, status: "voided", net_amount: 120_000 },
				}),
				t,
			),
		).toEqual({ amount: "120.000đ · đã hủy", difference: null });
	});
	it("says who typed it, or who let it go first", () => {
		expect(whoWords(itemOf(), t)).toBe("Thu ngân mẫu · 14:12");
		expect(
			whoWords(
				itemOf({
					captured: null,
					later: {
						by: "m",
						name: "Quản lý mẫu",
						at: "2026-11-30T07:15:00Z",
						reason: "iPOS lỗi",
					},
				}),
				t,
			),
		).toBe("Nhập sau · Quản lý mẫu · 14:15");
		expect(whoWords(itemOf({ captured: null }), t)).toBe("—");
	});
});

describe("the small print", () => {
	it("lists the photo, a member's stamps, the reason and note, and when it was delivered", () => {
		expect(
			extraWords(
				itemOf({
					difference_reason: "ipos_price_stale",
					difference_note: "<b>giá cũ</b>",
				}),
				t,
			),
		).toEqual([
			"Có ảnh bill",
			"khách thành viên: dấu chờ đối chiếu",
			"Lý do khi nhập: Giá trên iPOS chưa đổi theo app",
			"“<b>giá cũ</b>”",
			"Đơn đã giao lúc 14:45",
		]);
	});
	it("leaves out a removed photo and a visitor's stamps, and says a takeaway was completed", () => {
		expect(
			extraWords(
				itemOf({
					photo: true,
					photo_removed: true,
					stamps: {
						card: "phone",
						member: false,
						state: "not_member",
						stamps: 0,
					},
					order: { ...itemOf().order, type: "takeaway" },
				}),
				t,
			),
		).toEqual(["Đơn đã xong lúc 14:45"]);
	});
	it("says who checked it, when and their note", () => {
		expect(
			extraWords(
				itemOf({
					photo: false,
					stamps: { card: "phone", member: true, state: "credited", stamps: 2 },
					order: { ...itemOf().order, completed_at: null },
					checked: {
						by: "m",
						name: "Quản lý mẫu",
						at: "2026-12-01T01:30:00Z",
						note: "Đã gọi thu ngân",
					},
				}),
				t,
			),
		).toEqual([
			"đã tích 2 dấu",
			"Đã kiểm tra: Quản lý mẫu · 01/12 08:30 · “Đã gọi thu ngân”",
		]);
	});
});

describe("the stamps' choices", () => {
	it.each([
		["held", ["keep", "confirm", "reverse"]],
		["pending", ["keep", "confirm", "reverse"]],
		["credited", ["keep", "reverse"]],
		["reversed", []],
		["waiting", []],
		["none", []],
	] as const)("for %s: %j", (state, choices) => {
		expect(
			stampsChoices(
				itemOf({ stamps: { card: "phone", member: true, state, stamps: 1 } }),
			),
		).toEqual(choices);
	});
	it("offers none for a visitor", () => {
		expect(
			stampsChoices(
				itemOf({
					stamps: { card: "phone", member: false, state: "held", stamps: 0 },
				}),
			),
		).toEqual([]);
	});
});

describe("the badge", () => {
	it.each([
		[undefined, 0],
		[{ counts: { open: 3, checked: 0, matched: 0, pending: 0 } }, 3],
		[{ counts: { open: 0, checked: 5, matched: 41, pending: 0 } }, 0],
		// after a missed night (operations.md): bills waiting for the store's sync count on no badge
		[{ counts: { open: 0, checked: 0, matched: 0, pending: 2 } }, 0],
		[{ counts: { open: 1, checked: 0, matched: 0, pending: 7 } }, 1],
		[{ counts: { open: -1, checked: 0, matched: 0, pending: 0 } }, 0],
		[{ counts: { open: 1.5, checked: 0, matched: 0, pending: 0 } }, 0],
		[{ counts: undefined as never }, 0],
	])("counts %j as %d", (queue, count) => {
		expect(openBills(queue)).toBe(count);
	});
	it("draws the design's three filters, none for a bill still waiting for the sync", () => {
		expect(TILL_BILL_FILTERS).toEqual(["open", "checked", "matched"]);
		expect(TILL_BILL_FILTERS).not.toContain("pending");
		expect(TILL_BILL_FILTERS).not.toContain("all");
	});
	it("writes an ISO date as day/month", () => {
		expect(shortDate("2026-11-30")).toBe("30/11");
	});
});
