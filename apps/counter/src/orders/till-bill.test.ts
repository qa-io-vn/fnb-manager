import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { orderOf } from "../test/board-fixture";
import {
	BILL_NO_MAX,
	billChip,
	billKey,
	billLetsLeave,
	billNoValid,
	checkBillForm,
	checkTillBill,
	checkTillText,
	DIFFERENCE_NOTE_MAX,
	DIFFERENCE_REASONS,
	fixTillBill,
	mayEditBill,
	needsReason,
	PROBLEM_STATES,
	photoHash,
	recordTillPayment,
	releaseTillBill,
	saveTillBill,
	TILL_BILL_TOLERANCE,
	TILL_TEXT_MAX,
	type TillBill,
	tillBillQueue,
} from "./till-bill";

// ISTQB: equivalence partitions and boundary values of the inputs the server checks (counter_save_till_bill and its
// siblings, ADR-079), a decision table of the reason and note, the gate in each bill state, the edit window at its
// boundary, and the calls' arguments (what the server needs to be idempotent: the version the screen saw).

const bill = (overrides: Partial<TillBill> = {}): TillBill => ({
	required: true,
	state: "saved",
	id: "b1",
	version: 1,
	bill_no: "001234",
	bill_total: 60_000,
	order_total: 60_000,
	difference: 0,
	difference_reason: null,
	difference_note: null,
	photo: false,
	captured_by: "u1",
	captured_by_name: "Nhân viên Một",
	captured_at: "2026-12-01T03:20:00Z",
	edited_by: null,
	edited_by_name: null,
	edited_at: null,
	later: null,
	editable_until: "2026-12-01T17:00:00Z",
	staff_may_edit: true,
	match_state: "pending",
	stamps: { card: "phone", member: true, state: "waiting", stamps: 0 },
	...overrides,
});

describe("the bill number", () => {
	it.each([
		["1", true],
		["001234", true],
		["9".repeat(BILL_NO_MAX), true],
		["9".repeat(BILL_NO_MAX + 1), false],
		["", false],
		["0", false],
		["0000", false],
		["A123", false],
		["12 34", false],
		["-12", false],
		["12.3", false],
		["१२३", false],
		[" 123", false],
	])("%j is valid: %s", (value, valid) => {
		expect(billNoValid(value)).toBe(valid);
	});

	it("keeps its leading zeros as printed; its key drops them, as the server matches", () => {
		expect(billKey("001234")).toBe("1234");
		expect(billKey("1234")).toBe("1234");
		expect(billKey("000")).toBe("0");
	});
});

describe("the tolerance of 1.000đ", () => {
	it.each([
		[60_000, false],
		[60_000 + TILL_BILL_TOLERANCE, false],
		[60_000 - TILL_BILL_TOLERANCE, false],
		[60_000 + TILL_BILL_TOLERANCE + 1, true],
		[60_000 - TILL_BILL_TOLERANCE - 1, true],
		[0, true],
	])(
		"a bill of %i against an order of 60.000đ needs a reason: %s",
		(total, needed) => {
			expect(needsReason(total, 60_000)).toBe(needed);
		},
	);
});

describe("a note or reason of the step", () => {
	it("is trimmed and kept at 1 and at the most characters, counted as code points", () => {
		expect(checkTillText("  ạ  ", 10)).toEqual({ ok: true, text: "ạ" });
		expect(
			checkTillText("ạ".repeat(DIFFERENCE_NOTE_MAX), DIFFERENCE_NOTE_MAX).ok,
		).toBe(true);
		expect(checkTillText("😀".repeat(TILL_TEXT_MAX), TILL_TEXT_MAX).ok).toBe(
			true,
		);
	});

	it.each([
		["", "required"],
		["   ", "required"],
		["a".repeat(DIFFERENCE_NOTE_MAX + 1), "tooLong"],
		["hai\ndòng", "oneLine"],
		["tab\tở giữa", "oneLine"],
		["Khách 0912345678", "phone"],
		["Khách 0912 345 678", "phone"],
		["Khách 0912.345.678", "phone"],
	])("%j is refused: %s", (value, error) => {
		expect(checkTillText(value, DIFFERENCE_NOTE_MAX)).toEqual({
			ok: false,
			error,
		});
	});

	it("takes eight digits (not a phone number)", () => {
		expect(checkTillText("Bàn 12345678", DIFFERENCE_NOTE_MAX).ok).toBe(true);
	});
});

describe("the form of Lưu hóa đơn: a decision table", () => {
	const form = (overrides: Partial<Parameters<typeof checkBillForm>[0]>) => ({
		billNo: "001234",
		total: 60_000,
		reason: null,
		note: "",
		...overrides,
	});

	it("equal totals: saved without a reason, and a reason or note typed is not sent", () => {
		expect(checkBillForm(form({ reason: "other", note: "x" }), 60_000)).toEqual(
			{
				ok: true,
				billNo: "001234",
				total: 60_000,
				reason: null,
				note: null,
			},
		);
	});

	it("a bigger difference needs a reason, then a note", () => {
		expect(checkBillForm(form({ total: 50_000 }), 60_000)).toEqual({
			ok: false,
			field: "reason",
			error: "required",
		});
		expect(
			checkBillForm(
				form({ total: 50_000, reason: "ipos_price_stale" }),
				60_000,
			),
		).toEqual({
			ok: false,
			field: "note",
			error: "required",
		});
		expect(
			checkBillForm(
				form({ total: 50_000, reason: "ipos_price_stale", note: " Giá cũ " }),
				60_000,
			),
		).toEqual({
			ok: true,
			billNo: "001234",
			total: 50_000,
			reason: "ipos_price_stale",
			note: "Giá cũ",
		});
	});

	it("the number comes first, then the total", () => {
		expect(checkBillForm(form({ billNo: "", total: null }), 60_000)).toEqual({
			ok: false,
			field: "billNo",
			error: "required",
		});
		expect(checkBillForm(form({ billNo: "12a" }), 60_000)).toEqual({
			ok: false,
			field: "billNo",
			error: "digits",
		});
		expect(checkBillForm(form({ total: null }), 60_000)).toMatchObject({
			ok: false,
			field: "total",
		});
		expect(checkBillForm(form({ total: 60_000.5 }), 60_000)).toMatchObject({
			ok: false,
			field: "total",
		});
		expect(checkBillForm(form({ total: -1 }), 60_000)).toMatchObject({
			ok: false,
			field: "total",
		});
		expect(checkBillForm(form({ total: 100_000_001 }), 60_000)).toMatchObject({
			ok: false,
			field: "total",
		});
	});

	it("offers the server's three reasons", () => {
		expect(DIFFERENCE_REASONS).toEqual([
			"ipos_price_stale",
			"wrong_items",
			"other",
		]);
	});
});

describe("the gate and the chip", () => {
	const ofStep = (till: TillBill | null) =>
		orderOf("o1", "ready", {
			type: "delivery",
			till_bill_required: true,
			till_bill: till,
		});

	it.each([
		["missing", false],
		["later", true],
		["saved", true],
	] as const)("a bill %s lets the order leave: %s", (state, leaves) => {
		expect(
			billLetsLeave(
				ofStep(bill({ state, bill_no: state === "saved" ? "001234" : null })),
			),
		).toBe(leaves);
	});

	it("an order without the step is never held, nor chipped", () => {
		const native = orderOf("o2", "ready", { type: "delivery" });
		expect(billLetsLeave(native)).toBe(true);
		expect(billChip(native)).toBeNull();
	});

	it("the chip reads Chưa nhập iPOS until a number is saved, a released order included", () => {
		expect(billChip(ofStep(bill({ state: "missing", bill_no: null })))).toEqual(
			{ kind: "missing" },
		);
		expect(billChip(ofStep(bill({ state: "later", bill_no: null })))).toEqual({
			kind: "missing",
		});
		expect(billChip(ofStep(bill()))).toEqual({
			kind: "saved",
			billNo: "001234",
		});
	});
});

describe("the edit window", () => {
	const saved = bill();
	it("staff edit until the end of the business day, not at it", () => {
		expect(mayEditBill(saved, false, new Date("2026-12-01T16:59:59Z"))).toBe(
			true,
		);
		expect(mayEditBill(saved, false, new Date("2026-12-01T17:00:00Z"))).toBe(
			false,
		);
	});
	it("a manager edits after it", () => {
		expect(mayEditBill(saved, true, new Date("2026-12-03T00:00:00Z"))).toBe(
			true,
		);
	});
});

describe("the managers' list", () => {
	it("looks at six problem states, earned_elsewhere among them (one sale, one earn)", () => {
		expect(PROBLEM_STATES).toEqual([
			"not_found",
			"amount_differs",
			"voided",
			"missing",
			"not_voided",
			"earned_elsewhere",
		]);
	});
});

describe("the photo's hash", () => {
	it("is the SHA-256 in lower-case hex the server stores", async () => {
		const empty = await photoHash(new ArrayBuffer(0));
		expect(empty).toBe(
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		);
		expect(empty).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe("the calls", () => {
	const clientWith = () => {
		const rpcSpy = vi
			.fn()
			.mockResolvedValue({ data: { state: "saved" }, error: null });
		return { client: { rpc: rpcSpy } as unknown as SupabaseClient, rpcSpy };
	};

	it("a save sends the version the screen saw, 0 before the first", async () => {
		const { client, rpcSpy } = clientWith();
		await saveTillBill(
			client,
			{ id: "o1", till_bill: null },
			{
				billNo: "001234",
				total: 60_000,
				reason: null,
				note: null,
				photo: null,
			},
		);
		expect(rpcSpy).toHaveBeenCalledWith("counter_save_till_bill", {
			p_order: "o1",
			p_bill_no: "001234",
			p_total: 60_000,
			p_reason: null,
			p_note: null,
			p_photo: null,
			p_expected_version: 0,
		});
		await saveTillBill(
			client,
			{ id: "o1", till_bill: bill({ version: 3 }) },
			{
				billNo: "001234",
				total: 60_000,
				reason: null,
				note: null,
				photo: { remove: true },
			},
		);
		expect(rpcSpy).toHaveBeenLastCalledWith(
			"counter_save_till_bill",
			expect.objectContaining({
				p_expected_version: 3,
				p_photo: { remove: true },
			}),
		);
	});

	it("the manager's calls name the bill and its version", async () => {
		const { client, rpcSpy } = clientWith();
		await fixTillBill(client, { id: "b1", version: 4 }, "3999");
		expect(rpcSpy).toHaveBeenLastCalledWith("manager_fix_till_bill", {
			p_bill: "b1",
			p_bill_no: "3999",
			p_expected_version: 4,
		});
		await checkTillBill(client, { id: "b1", version: 5 }, "Đã xem", "reverse");
		expect(rpcSpy).toHaveBeenLastCalledWith("manager_check_till_bill", {
			p_bill: "b1",
			p_note: "Đã xem",
			p_stamps: "reverse",
			p_expected_version: 5,
		});
		await releaseTillBill(client, "o1", "iPOS mất mạng");
		expect(rpcSpy).toHaveBeenLastCalledWith("counter_till_bill_later", {
			p_order: "o1",
			p_reason: "iPOS mất mạng",
		});
		await tillBillQueue(client, "s1");
		expect(rpcSpy).toHaveBeenLastCalledWith("manager_till_bill_queue", {
			p_store: "s1",
			p_state: "open",
		});
	});

	it("money taken for iPOS is the order's total, in cash, by card or by transfer", async () => {
		const { client, rpcSpy } = clientWith();
		await recordTillPayment(
			client,
			orderOf("o1", "out_for_delivery", { total: 75_000, version: 6 }),
			"transfer",
		);
		expect(rpcSpy).toHaveBeenLastCalledWith("counter_record_payment", {
			p_order: "o1",
			p_method: "transfer",
			p_amount: 75_000,
			p_expected_version: 6,
		});
	});
});
