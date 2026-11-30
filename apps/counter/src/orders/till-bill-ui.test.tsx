import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { savedBillOf, tillBillOf, tillOrderOf } from "../test/board-fixture";
import type { TillBill, TillBillStamps } from "./till-bill";
import {
	DoorMoneyLine,
	TillBillCard,
	TillBillChip,
	TillGate,
} from "./till-bill-ui";
import type { Order } from "./types";

// counter:component/till-bill (ADR-079, the owner's Design 1 screens 01 to 08): the "Hóa đơn iPOS" card, the chips,
// the gate and "Nhập sau".
// - state transitions of the card: the form (how-to, the number, the total prefilled, the photo, "Lưu hóa đơn", the
//   member's line) → saved ("HĐ iPOS #001234 · 29.000đ", who and when, the stamps, "Sửa" in the window) → the form
//   again with "Sửa" → saved; a released order ("Nhập sau") keeps the form with who let it go and why;
// - equivalence partitions and boundary values of the form (checked before any call): the number empty, with a
//   letter, zeros only, 20 digits with leading zeros kept; the total empty or not a number; the tolerance at 0,
//   −1.000, +1.000 (no reason, none sent), −1.001 and +1.001 (a reason, a note and the confirmation, each refused under
//   its field first, the focus on it); the note at 120 and 121 characters and with a phone number;
// - decision table of the server's answers: saved (the toast), bill_no_taken (with and without the order holding it),
//   manager_required, note_required, conflict (handed back), no network (the values kept), 22023;
// - boundary values of the edit window: a millisecond before its end staff see "Sửa", at its end only a manager does,
//   and the line says which; an order that ended unsold shows its bill read-only;
// - decision table of the stamps' line: waiting, credited, pending, held, reversed, none, a visitor;
// - the photo: taken, uploaded and shown as a thumbnail only to the person who took it, sent as path and hash; a
//   failed upload or an unreadable picture said in words, saved without it; a kept photo removed on save, or kept;
// - roles of the gate: staff read the line only; an owner or manager has "Nhập sau" with a reason (required, 200 and
//   201 characters, a phone number refused), the refusals in words; the board's line is the line only;
// - error guessing (security): markup in a reason or a note is shown as text, never as an element.

const STORE = "11111111-0000-4000-8000-00000000000a";
const MARKUP = `<img src=x onerror="alert(1)">`;

const state = vi.hoisted(() => {
	const shared = {
		answers: [] as unknown[],
		calls: [] as { fn: string; args: Record<string, unknown> }[],
		role: "staff" as "staff" | "manager" | "owner",
		now: Date.parse("2026-11-28T08:00:00Z"),
		prepared: null as unknown,
		uploaded: null as unknown,
	};
	const client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			shared.calls.push({ fn, args });
			const next = shared.answers.shift() ?? null;
			if (next !== null && typeof next === "object" && "__error" in next)
				return {
					data: null,
					error: (next as { __error: { code?: string; message: string } })
						.__error,
				};
			return { data: next, error: null };
		},
	};
	return Object.assign(shared, { client });
});

vi.mock("../lib/session", () => ({
	useSession: () => ({ client: state.client }),
	useMember: () => ({
		member: {
			display_name: "Quản lý mẫu",
			role: state.role,
			stores: [],
			store_ids: [STORE],
			tenant_id: "t",
		},
		userId: "u1",
	}),
	isManager: (member: { role: string }) =>
		member.role === "owner" || member.role === "manager",
}));
vi.mock("./order-bits", async (original) => ({
	...(await original<typeof import("./order-bits")>()),
	useNow: () => state.now,
}));
vi.mock("./till-photo", () => ({
	preparePhoto: async () => state.prepared,
	uploadBillPhoto: async () => state.uploaded,
}));

beforeEach(() => {
	state.answers = [];
	state.calls = [];
	state.role = "staff";
	state.now = Date.parse("2026-11-28T08:00:00Z");
	state.prepared = {
		ok: true,
		blob: new Blob(["jpeg"], { type: "image/jpeg" }),
	};
	state.uploaded = {
		ok: true,
		path: "t/s/till-bill/o/0123456789abcdef0123456789abcdef.jpg",
		hash: "a".repeat(64),
	};
	URL.createObjectURL = vi.fn(() => "blob:thumb");
	URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

function wrap(node: ReactNode) {
	return render(
		<I18nProvider language="vi" catalogs={catalogs}>
			{node}
		</I18nProvider>,
	);
}

function card(order: Order) {
	const changed: { order: Order; message?: string | undefined }[] = [];
	wrap(
		<TillBillCard
			order={order}
			onChanged={(next, message) => changed.push({ order: next, message })}
		/>,
	);
	return changed;
}

const saveCalls = () =>
	state.calls.filter((call) => call.fn === "counter_save_till_bill");

function savedAnswer(bill: TillBill = savedBillOf()) {
	return {
		state: "saved",
		refusal: null,
		replayed: false,
		bill,
		order: tillOrderOf("o", "ready", { till_bill: bill, version: 3 }),
	};
}

function type(testId: string, value: string) {
	fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe("the board's chip", () => {
	it("says 'Chưa nhập iPOS' from Đang pha until a number is saved, then the number", () => {
		wrap(<TillBillChip order={tillOrderOf("a", "preparing")} />);
		expect(screen.getByTestId("till-chip").textContent).toBe("Chưa nhập iPOS");
		cleanup();
		wrap(
			<TillBillChip
				order={tillOrderOf("b", "preparing", { till_bill: savedBillOf() })}
			/>,
		);
		expect(screen.getByTestId("till-chip").textContent).toBe(
			"Đã nhập HĐ #001234",
		);
		cleanup();
		// on the order's head the saved bill is the card's: no chip
		wrap(
			<TillBillChip
				order={tillOrderOf("c", "ready", { till_bill: savedBillOf() })}
				savedToo={false}
			/>,
		);
		expect(screen.queryByTestId("till-chip")).toBeNull();
		cleanup();
		wrap(<TillBillChip order={tillOrderOf("d", "accepted")} />);
		expect(screen.queryByTestId("till-chip")).toBeNull();
	});
});

describe("the form", () => {
	it("tells how to ring it up, prefills the order's total and tells a member when the stamps come", () => {
		card(tillOrderOf("o", "preparing"));
		const form = screen.getByTestId("till-bill-card");
		expect(form.getAttribute("data-state")).toBe("form");
		expect(screen.getByTestId("till-how-to").textContent).toBe(
			"Bấm đơn này trên iPOS, chọn nguồn đơn “Mini App”, đóng bill ngay bằng “Thu khi giao”, in bill rồi nhập số in trên bill.",
		);
		expect(within(form).getByText("“Mini App”").className).toContain(
			"font-bold",
		);
		expect((screen.getByTestId("till-total") as HTMLInputElement).value).toBe(
			"29.000",
		);
		expect(screen.getByTestId("till-unsaved").textContent).toBe("Chưa lưu");
		expect(screen.getByTestId("till-member-line").textContent).toBe(
			"Khách là thành viên: quán tích dấu cho khách sau khi giao xong và hóa đơn khớp.",
		);
		expect(screen.getByLabelText("Số hóa đơn trên iPOS")).toBe(
			screen.getByTestId("till-bill-no"),
		);
		expect(screen.getByTestId("till-bill-no").getAttribute("inputmode")).toBe(
			"numeric",
		);
	});

	it("words the member's line for a takeaway, and says nothing to a visitor", () => {
		card(tillOrderOf("o", "preparing", { type: "takeaway" }));
		expect(screen.getByTestId("till-member-line").textContent).toContain(
			"sau khi khách nhận đơn",
		);
		cleanup();
		card(
			tillOrderOf("o", "preparing", {
				till_bill: tillBillOf({
					stamps: {
						card: "phone",
						member: false,
						state: "not_member",
						stamps: 0,
					},
				}),
			}),
		);
		expect(screen.queryByTestId("till-member-line")).toBeNull();
	});

	it.each([
		["", "Nhập số hóa đơn in trên bill."],
		["12a4", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
		["0000", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
		["1".repeat(21), "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
		["12 34", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
		["１２３", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
	])("refuses the number %j before any call", async (value, words) => {
		card(tillOrderOf("o", "ready"));
		type("till-bill-no", value);
		fireEvent.click(screen.getByTestId("till-save"));
		expect(screen.getByTestId("till-error-billNo").textContent).toBe(words);
		expect(
			screen.getByTestId("till-bill-no").getAttribute("aria-invalid"),
		).toBe("true");
		expect(document.activeElement).toBe(screen.getByTestId("till-bill-no"));
		expect(saveCalls()).toEqual([]);
	});

	it.each(["", "abc", "-29.000", "29.5"])(
		"refuses the total %j before any call",
		(value) => {
			card(tillOrderOf("o", "ready"));
			type("till-bill-no", "001234");
			type("till-total", value);
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-total").textContent).toBe(
				"Nhập tổng trên bill bằng số đồng, từ 0 đến 100.000.000.",
			);
			expect(saveCalls()).toEqual([]);
		},
	);

	it.each([
		["29.000", 29_000],
		["28.000", 28_000],
		["30.000", 30_000],
	])(
		"saves %s (within 1.000đ of 29.000đ) without a reason, the number with its leading zeros",
		async (typed, total) => {
			state.answers = [savedAnswer()];
			const changed = card(tillOrderOf("o", "ready"));
			type("till-bill-no", " 00012345678901234567 ");
			type("till-total", typed);
			expect(screen.queryByTestId("till-differs")).toBeNull();
			expect(screen.getByTestId("till-save").textContent).toBe("Lưu hóa đơn");
			fireEvent.click(screen.getByTestId("till-save"));
			await waitFor(() => expect(changed).toHaveLength(1));
			expect(saveCalls()[0]?.args).toEqual({
				p_order: "o",
				p_bill_no: "00012345678901234567",
				p_total: total,
				p_reason: null,
				p_note: null,
				p_photo: null,
				p_expected_version: 0,
			});
			expect(changed[0]?.message).toBe(
				"Đã lưu hóa đơn iPOS #00012345678901234567 cho đơn #027.",
			);
		},
	);

	it.each([
		["27.999", "Bill 27.999đ, đơn 29.000đ: chênh −1.001đ."],
		["30.001", "Bill 30.001đ, đơn 29.000đ: chênh +1.001đ."],
		["0", "Bill 0đ, đơn 29.000đ: chênh −29.000đ."],
	])(
		"asks for a reason, a short note and the confirmation at %s, each under its field first",
		async (typed, title) => {
			state.answers = [savedAnswer()];
			const changed = card(tillOrderOf("o", "ready"));
			type("till-bill-no", "001234");
			type("till-total", typed);
			const differs = screen.getByTestId("till-differs");
			expect(within(differs).getByRole("status").textContent).toBe(title);
			expect(differs.textContent).toContain("Khách vẫn trả 29.000đ.");
			expect(screen.getByTestId("till-save").textContent).toBe(
				`Lưu với tổng ${typed}đ`,
			);
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-reason").textContent).toBe(
				"Chọn lý do tổng khác.",
			);
			fireEvent.click(screen.getByTestId("till-reason-wrong_items"));
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-note").textContent).toBe(
				"Ghi ngắn vì sao tổng khác.",
			);
			expect(document.activeElement).toBe(screen.getByTestId("till-note"));
			type("till-note", "x".repeat(121));
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-note").textContent).toBe(
				"Tối đa 120 ký tự.",
			);
			type("till-note", "Gọi 0912.345.678");
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-note").textContent).toBe(
				"Không ghi số điện thoại vào ghi chú.",
			);
			type("till-note", `  ${"y".repeat(120)}  `);
			fireEvent.click(screen.getByTestId("till-save"));
			expect(screen.getByTestId("till-error-confirm").textContent).toBe(
				"Xem lại bill rồi đánh dấu nếu bill in đúng số này.",
			);
			expect(document.activeElement).toBe(screen.getByTestId("till-confirm"));
			expect(saveCalls()).toEqual([]);
			fireEvent.click(screen.getByTestId("till-confirm"));
			fireEvent.click(screen.getByTestId("till-save"));
			await waitFor(() => expect(changed).toHaveLength(1));
			expect(saveCalls()[0]?.args).toMatchObject({
				p_reason: "wrong_items",
				p_note: "y".repeat(120),
			});
		},
	);

	it("asks for the confirmation again once the total changes", () => {
		card(tillOrderOf("o", "ready"));
		type("till-total", "20.000");
		fireEvent.click(screen.getByTestId("till-confirm"));
		expect(
			(screen.getByTestId("till-confirm") as HTMLInputElement).checked,
		).toBe(true);
		type("till-total", "21.000");
		expect(
			(screen.getByTestId("till-confirm") as HTMLInputElement).checked,
		).toBe(false);
	});

	it("reformats a total typed without dots when the field is left", () => {
		card(tillOrderOf("o", "ready"));
		type("till-total", "75000");
		fireEvent.blur(screen.getByTestId("till-total"));
		expect((screen.getByTestId("till-total") as HTMLInputElement).value).toBe(
			"75.000",
		);
	});
});

describe("the server's answers", () => {
	async function submit(answer: unknown) {
		state.answers = [answer];
		const changed = card(tillOrderOf("o", "ready"));
		type("till-bill-no", "001234");
		fireEvent.click(screen.getByTestId("till-save"));
		await waitFor(() => expect(saveCalls()).toHaveLength(1));
		return changed;
	}

	it("names the order holding a number already, or says another order does", async () => {
		await submit({
			state: "refused",
			refusal: "bill_no_taken",
			replayed: false,
			taken_by: { order_id: "x", display_no: "#025", type: "delivery" },
			bill: tillBillOf(),
			order: tillOrderOf("o", "ready"),
		});
		expect((await screen.findByTestId("till-message")).textContent).toBe(
			"Số 001234 đã gắn với đơn #025 hôm nay. Kiểm tra lại số trên bill.",
		);
		expect(
			screen.getByTestId("till-bill-no").getAttribute("aria-invalid"),
		).toBe("true");
		cleanup();
		state.calls = [];
		await submit({
			state: "refused",
			refusal: "bill_no_taken",
			replayed: false,
			bill: tillBillOf(),
			order: tillOrderOf("o", "ready"),
		});
		expect((await screen.findByTestId("till-message")).textContent).toBe(
			"Số 001234 đã gắn với một đơn khác hôm nay. Kiểm tra lại số trên bill.",
		);
	});

	it.each([
		["manager_required", "Đã hết ngày: chỉ quản lý sửa được hóa đơn này."],
		[
			"order_closed",
			"Đơn đã hủy hoặc giao không thành công: không lưu hóa đơn được.",
		],
		["photo_missing", "Ảnh bill chưa tải lên xong. Chụp lại rồi lưu."],
		["note_required", "Tổng khác hơn 1.000đ: ghi ngắn vì sao."],
		["not_till_bill", "Đơn này không cần hóa đơn iPOS."],
	])("words the refusal %s", async (refusal, words) => {
		await submit({
			state: "refused",
			refusal,
			replayed: false,
			bill: tillBillOf(),
			order: tillOrderOf("o", "ready"),
		});
		expect((await screen.findByTestId("till-message")).textContent).toBe(words);
	});

	it("hands a conflict's current order back with the words", async () => {
		const changed = await submit({
			state: "conflict",
			refusal: "conflict",
			replayed: false,
			bill: savedBillOf({ bill_no: "009999" }),
			order: tillOrderOf("o", "ready", {
				till_bill: savedBillOf({ bill_no: "009999" }),
			}),
		});
		await waitFor(() => expect(changed).toHaveLength(1));
		expect(changed[0]?.message).toBe(
			"Hóa đơn vừa được lưu ở máy khác. Xem lại rồi lưu lại nếu cần.",
		);
	});

	it("keeps what was typed when nothing answers, and words a malformed value", async () => {
		await submit({ __error: { message: "Failed to fetch" } });
		expect((await screen.findByTestId("till-message")).textContent).toBe(
			catalogs.vi["common.network"],
		);
		expect((screen.getByTestId("till-bill-no") as HTMLInputElement).value).toBe(
			"001234",
		);
		cleanup();
		state.calls = [];
		await submit({ __error: { code: "22023", message: "bad" } });
		expect((await screen.findByTestId("till-message")).textContent).toBe(
			"Máy chủ không nhận số liệu này. Kiểm tra số hóa đơn và tổng.",
		);
	});
});

describe("the saved bill", () => {
	const end = Date.parse("2026-11-28T17:00:00Z");

	it("says the number, the total, who typed it and with a photo; a staff member may change it until the day ends", () => {
		state.now = end - 1;
		card(
			tillOrderOf("o", "ready", { till_bill: savedBillOf({ photo: true }) }),
		);
		expect(
			screen.getByTestId("till-bill-card").getAttribute("data-state"),
		).toBe("saved");
		expect(screen.getByTestId("till-saved-title").textContent).toBe(
			"Đã lưu HĐ iPOS #001234 · 29.000đ",
		);
		expect(screen.getByTestId("till-saved-by").textContent).toBe(
			"Thu ngân mẫu nhập lúc 14:12 · có ảnh bill",
		);
		expect(screen.getByTestId("till-edit-window").textContent).toBe(
			"Sửa được đến hết ngày 28/11. Sau đó chỉ quản lý sửa.",
		);
		expect(screen.getByTestId("till-edit").getAttribute("aria-label")).toBe(
			"Sửa hóa đơn iPOS",
		);
	});

	it("at the end of the day offers 'Sửa' to managers only", () => {
		state.now = end;
		card(tillOrderOf("o", "ready", { till_bill: savedBillOf() }));
		expect(screen.queryByTestId("till-edit")).toBeNull();
		expect(screen.getByTestId("till-edit-window").textContent).toBe(
			"Đã hết ngày 28/11: chỉ quản lý sửa được.",
		);
		cleanup();
		state.role = "manager";
		card(tillOrderOf("o", "ready", { till_bill: savedBillOf() }));
		expect(screen.getByTestId("till-edit")).toBeTruthy();
		expect(screen.getByTestId("till-edit-window").textContent).toBe(
			"Đã hết ngày 28/11. Quản lý vẫn sửa được.",
		);
	});

	it("changes a saved bill through the form, sending its version, or leaves it as it is", async () => {
		state.answers = [
			savedAnswer(savedBillOf({ bill_no: "001240", version: 2 })),
		];
		const changed = card(
			tillOrderOf("o", "ready", {
				till_bill: savedBillOf({
					bill_total: 20_000,
					difference_reason: "other",
					difference_note: "Bánh tặng",
				}),
			}),
		);
		fireEvent.click(screen.getByTestId("till-edit"));
		expect((screen.getByTestId("till-bill-no") as HTMLInputElement).value).toBe(
			"001234",
		);
		expect((screen.getByTestId("till-total") as HTMLInputElement).value).toBe(
			"20.000",
		);
		expect((screen.getByTestId("till-note") as HTMLInputElement).value).toBe(
			"Bánh tặng",
		);
		fireEvent.click(screen.getByTestId("till-cancel-edit"));
		expect(
			screen.getByTestId("till-bill-card").getAttribute("data-state"),
		).toBe("saved");
		fireEvent.click(screen.getByTestId("till-edit"));
		type("till-bill-no", "001240");
		type("till-total", "29.000");
		fireEvent.click(screen.getByTestId("till-save"));
		await waitFor(() => expect(changed).toHaveLength(1));
		expect(saveCalls()[0]?.args).toMatchObject({
			p_bill_no: "001240",
			p_total: 29_000,
			p_reason: null,
			p_note: null,
			p_expected_version: 1,
		});
	});

	it("shows a difference kept with the bill as text, markup included", () => {
		card(
			tillOrderOf("o", "ready", {
				till_bill: savedBillOf({
					bill_total: 27_000,
					difference_reason: "other",
					difference_note: MARKUP,
				}),
			}),
		);
		expect(screen.getByTestId("till-saved-differs").textContent).toBe(
			`Tổng bill 27.000đ, đơn 29.000đ · Lý do khác: “${MARKUP}”`,
		);
		expect(document.querySelector("img")).toBeNull();
	});

	it.each([
		[
			{ member: true, state: "waiting", stamps: 0 },
			"Tích dấu cho khách sau khi hóa đơn khớp. Quán không cần nhập số điện thoại.",
		],
		[
			{ member: true, state: "credited", stamps: 2 },
			"Đã tích 2 dấu cho khách.",
		],
		[
			{ member: true, state: "pending", stamps: 0 },
			"Tổng bill khác tổng đơn: quản lý xem rồi mới tích dấu.",
		],
		[
			{ member: true, state: "held", stamps: 0 },
			"Hóa đơn cần đối chiếu: dấu của khách chờ quản lý.",
		],
		[
			{ member: true, state: "reversed", stamps: 1 },
			"Dấu của đơn này đã được thu hồi.",
		],
		[{ member: true, state: "none", stamps: 0 }, "Đơn này không tích dấu."],
		[
			{ member: false, state: "not_member", stamps: 0 },
			"Khách chưa là thành viên: đơn này không tích dấu.",
		],
	] as const)("words the stamps %j", (stamps, words) => {
		card(
			tillOrderOf("o", "completed", {
				till_bill: savedBillOf({
					stamps: { card: "phone", ...stamps } as TillBillStamps,
				}),
			}),
		);
		expect(screen.getByTestId("till-stamps").textContent).toBe(words);
	});

	it("shows a cancelled order's bill read-only, without stamps or 'Sửa'", () => {
		state.role = "owner";
		card(tillOrderOf("o", "cancelled", { till_bill: savedBillOf() }));
		expect(screen.getByTestId("till-saved-title")).toBeTruthy();
		expect(screen.queryByTestId("till-edit")).toBeNull();
		expect(screen.queryByTestId("till-stamps")).toBeNull();
		cleanup();
		card(tillOrderOf("o", "delivery_failed"));
		expect(screen.queryByTestId("till-bill-card")).toBeNull();
	});

	it("says the door money belongs to iPOS once taken", () => {
		const paid = tillOrderOf("o", "out_for_delivery", {
			payment_status: "paid",
			till_bill: savedBillOf(),
			money: {
				paid: 29_000,
				refunded: 0,
				refund_open: 0,
				payments: [
					{
						id: "p",
						method: "cash",
						amount: 29_000,
						status: "succeeded",
						settled_at: "2026-11-28T08:00:00Z",
					},
				],
				refunds: [],
			},
		});
		card(paid);
		expect(screen.getByTestId("till-door-paid").textContent).toBe(
			"Đã thu tiền mặt 29.000đ · tiền vào két iPOS",
		);
		cleanup();
		wrap(<DoorMoneyLine order={{ ...paid, payment_status: "unpaid" }} />);
		expect(screen.queryByTestId("till-door-paid")).toBeNull();
	});

	it("tells who let a released order go first and why, as text, with the form to type the number", () => {
		card(
			tillOrderOf("o", "out_for_delivery", {
				till_bill: tillBillOf({
					state: "later",
					later: {
						by: "m",
						by_name: "Quản lý mẫu",
						at: "2026-11-28T07:30:00Z",
						reason: MARKUP,
					},
				}),
			}),
		);
		expect(screen.getByTestId("till-later-line").textContent).toContain(
			`Quản lý mẫu cho đi trước lúc 14:30 (Nhập sau): “${MARKUP}”`,
		);
		expect(document.querySelector("img")).toBeNull();
		expect(screen.getByTestId("till-bill-no")).toBeTruthy();
	});
});

describe("the bill's photo", () => {
	async function take() {
		fireEvent.change(screen.getByTestId("till-photo-input"), {
			target: { files: [new File(["x"], "bill.jpg", { type: "image/jpeg" })] },
		});
	}

	it("shows the photo just taken to the person who took it and sends its path and hash", async () => {
		state.answers = [savedAnswer()];
		const changed = card(tillOrderOf("o", "ready"));
		await take();
		await waitFor(() =>
			expect(screen.getByTestId("till-photo").getAttribute("data-state")).toBe(
				"ready",
			),
		);
		expect(
			(await screen.findByAltText("Ảnh bill vừa chụp")).getAttribute("src"),
		).toBe("blob:thumb");
		expect(screen.getByTestId("till-photo").textContent).toContain(
			"Ảnh bill · chụp lúc",
		);
		type("till-bill-no", "001234");
		fireEvent.click(screen.getByTestId("till-save"));
		await waitFor(() => expect(changed).toHaveLength(1));
		expect(saveCalls()[0]?.args.p_photo).toEqual({
			path: "t/s/till-bill/o/0123456789abcdef0123456789abcdef.jpg",
			hash: "a".repeat(64),
		});
	});

	it("drops a photo taken by mistake", async () => {
		card(tillOrderOf("o", "ready"));
		await take();
		await screen.findByTestId("till-photo-thumb");
		fireEvent.click(screen.getByTestId("till-photo-remove"));
		expect(screen.queryByTestId("till-photo-thumb")).toBeNull();
		expect(screen.getByTestId("till-photo-take")).toBeTruthy();
	});

	it.each([
		[
			{ ok: false, problem: "upload" },
			"Chưa tải được ảnh lên. Chụp lại khi có mạng, hoặc lưu không cần ảnh.",
		],
		[{ ok: false, problem: "closed" }, "Đơn này không còn nhận ảnh bill."],
	])(
		"says a failed upload %j and saves without it",
		async (uploaded, words) => {
			state.uploaded = uploaded;
			state.answers = [savedAnswer()];
			const changed = card(tillOrderOf("o", "ready"));
			await take();
			expect((await screen.findByTestId("till-photo-error")).textContent).toBe(
				words,
			);
			type("till-bill-no", "001234");
			fireEvent.click(screen.getByTestId("till-save"));
			await waitFor(() => expect(changed).toHaveLength(1));
			expect(saveCalls()[0]?.args.p_photo).toBeNull();
		},
	);

	it("says a picture that could not be read", async () => {
		state.prepared = { ok: false, problem: "unreadable" };
		card(tillOrderOf("o", "ready"));
		await take();
		expect((await screen.findByTestId("till-photo-error")).textContent).toBe(
			"Không đọc được ảnh. Chụp lại.",
		);
	});

	it("removes a kept photo when saved, or keeps it", async () => {
		state.answers = [savedAnswer()];
		const changed = card(
			tillOrderOf("o", "ready", { till_bill: savedBillOf({ photo: true }) }),
		);
		fireEvent.click(screen.getByTestId("till-edit"));
		expect(screen.getByTestId("till-photo").getAttribute("data-state")).toBe(
			"kept",
		);
		fireEvent.click(screen.getByTestId("till-photo-remove"));
		expect(screen.getByTestId("till-photo").textContent).toContain(
			"Ảnh bill sẽ bị xóa khi lưu.",
		);
		fireEvent.click(screen.getByTestId("till-photo-keep"));
		expect(screen.getByTestId("till-photo").getAttribute("data-state")).toBe(
			"kept",
		);
		fireEvent.click(screen.getByTestId("till-photo-remove"));
		fireEvent.click(screen.getByTestId("till-save"));
		await waitFor(() => expect(changed).toHaveLength(1));
		expect(saveCalls()[0]?.args.p_photo).toEqual({ remove: true });
	});
});

describe("the gate and 'Nhập sau'", () => {
	function gate(order: Order, compact = false) {
		const changed: { order: Order; message?: string | undefined }[] = [];
		wrap(
			<TillGate
				order={order}
				kind="delivery"
				id="g"
				compact={compact}
				onChanged={(next, message) => changed.push({ order: next, message })}
			/>,
		);
		return changed;
	}

	it("gives staff the line only", () => {
		gate(tillOrderOf("o", "ready"));
		expect(screen.getByTestId("till-gate").textContent).toBe(
			"Nhập hóa đơn iPOS trước khi đi giao.",
		);
		expect(screen.getByTestId("till-gate").id).toBe("g");
		expect(screen.queryByTestId("till-later-open")).toBeNull();
	});

	it("gives the board the line only, whoever looks", () => {
		state.role = "manager";
		gate(tillOrderOf("o", "ready"), true);
		expect(screen.getByTestId("till-gate").textContent).toBe(
			"Nhập hóa đơn iPOS trước khi đi giao.",
		);
		expect(screen.queryByTestId("till-later-open")).toBeNull();
	});

	it.each(["owner", "manager"] as const)(
		"lets an %s release the order with a reason checked as the server checks it",
		async (role) => {
			state.role = role;
			state.answers = [
				{
					state: "released",
					refusal: null,
					replayed: false,
					bill: tillBillOf({ state: "later" }),
					order: tillOrderOf("o", "ready", {
						till_bill: tillBillOf({ state: "later" }),
					}),
				},
			];
			const changed = gate(tillOrderOf("o", "ready"));
			fireEvent.click(screen.getByTestId("till-later-open"));
			const dialog = screen.getByTestId("till-later-dialog");
			expect(dialog.getAttribute("role")).toBe("dialog");
			fireEvent.click(screen.getByTestId("till-later-submit"));
			expect(screen.getByTestId("till-later-error").textContent).toBe(
				"Ghi lý do cho đơn đi trước.",
			);
			type("till-later-reason", "x".repeat(201));
			expect(screen.getByTestId("till-later-error").textContent).toBe(
				"Tối đa 200 ký tự.",
			);
			type("till-later-reason", "Gọi 0912345678");
			expect(screen.getByTestId("till-later-error").textContent).toBe(
				"Không ghi số điện thoại vào lý do.",
			);
			expect(state.calls).toEqual([]);
			type("till-later-reason", ` ${"z".repeat(200)} `);
			fireEvent.click(screen.getByTestId("till-later-submit"));
			await waitFor(() => expect(changed).toHaveLength(1));
			expect(state.calls[0]).toEqual({
				fn: "counter_till_bill_later",
				args: { p_order: "o", p_reason: "z".repeat(200) },
			});
			expect(changed[0]?.message).toBe(
				"Đơn #027 được đi trước. Nhớ nhập hóa đơn iPOS.",
			);
		},
	);

	it.each([
		["manager_required", "Chỉ quản lý cho đơn đi trước được."],
		["bill_saved", "Đơn đã có hóa đơn: không cần Nhập sau."],
		["order_closed", "Đơn đã đi hoặc đã kết thúc."],
	])("words the refusal %s", async (refusal, words) => {
		state.role = "manager";
		state.answers = [
			{
				state: "refused",
				refusal,
				replayed: false,
				bill: tillBillOf(),
				order: tillOrderOf("o", "ready"),
			},
		];
		gate(tillOrderOf("o", "ready"));
		fireEvent.click(screen.getByTestId("till-later-open"));
		type("till-later-reason", "iPOS lỗi");
		fireEvent.click(screen.getByTestId("till-later-submit"));
		expect((await screen.findByTestId("till-later-message")).textContent).toBe(
			words,
		);
	});
});
