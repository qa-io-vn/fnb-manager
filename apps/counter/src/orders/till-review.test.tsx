import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	act as reactAct,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import {
	boardOf,
	savedBillOf,
	tillBillOf,
	tillOrderOf,
} from "../test/board-fixture";
import type { BoardState } from "./board-model";
import { CancelDialog } from "./cancel-dialog";
import { OrderDetailPage } from "./order-detail";
import { DoorMoneyLine, TillBillCard } from "./till-bill-ui";
import type { Money, Order } from "./types";

// counter:component/till-review (the fixes of the iPOS bill step's review, ADR-079):
// - "Bỏ khoản đã thu" (fix 3): decision table of who sees it (the recorder before and at the 10th minute, another staff
//   member, a manager after it, a completed order, a line without onChanged); the reason checked before any call
//   (empty, a phone number), then counter_void_payment with the payment and the reason; the order handed back with the
//   reminder to void the bill on iPOS; the server's manager_required in words; markup in a reason shown as text;
// - a cancelled or failed order with a saved bill (fix 6): the bill card's reminder to void it on iPOS until the
//   match finds it voided; the cancellation's dialog holds while money for the bill stands, says so, offers no refund,
//   and reminds to void a saved bill;
// - a corrected number another earn holds (fix 8): the server's bill_earned_elsewhere in words, the form kept;
// - the order page (fix 2): read again when the board's copy of its bill changes on another device, with the order's
//   version unchanged, and not when nothing changed.

const ME = "u1";
const NOW = Date.parse("2026-11-28T08:00:00Z");
const MARKUP = `<img src=x onerror="alert(1)">`;

const state = vi.hoisted(() => {
	const shared = {
		answers: [] as unknown[],
		byFn: {} as Record<string, unknown>,
		calls: [] as { fn: string; args: Record<string, unknown> }[],
		role: "staff" as "staff" | "manager" | "owner",
		now: 0,
		board: null as unknown,
		updated: [] as unknown[],
	};
	const client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			shared.calls.push({ fn, args });
			if (fn in shared.byFn) return { data: shared.byFn[fn], error: null };
			return { data: shared.answers.shift() ?? null, error: null };
		},
	};
	return Object.assign(shared, { client });
});

vi.mock("../lib/session", () => ({
	useSession: () => ({ client: state.client }),
	useMember: () => ({
		member: {
			display_name: "Thu ngân mẫu",
			role: state.role,
			stores: [],
			store_ids: ["s"],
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
vi.mock("./board-context", () => ({
	useBoard: () => ({
		state: state.board,
		update: (order: unknown) => state.updated.push(order),
		dismissResynced: () => undefined,
	}),
	useBoardOffersVietQr: () => false,
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s", name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../print/printer", () => ({
	usePrinter: () => ({ print: async () => undefined }),
	usePrintTakenOn: () => () => undefined,
}));
vi.mock("../shift/shift-context", () => ({
	useShift: () => ({ shift: null, reload: () => undefined }),
}));

beforeEach(() => {
	state.answers = [];
	state.byFn = {};
	state.calls = [];
	state.role = "staff";
	state.now = NOW;
	state.board = null;
	state.updated = [];
});
afterEach(cleanup);

function wrap(node: ReactNode) {
	return render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<MemoryRouter>{node}</MemoryRouter>
		</I18nProvider>,
	);
}

/** The money taken for the bill: cash of 29.000đ recorded by `by` at `at`, succeeded unless said. */
function moneyOf(by = ME, at = NOW - 2 * 60_000, status = "succeeded"): Money {
	return {
		paid: status === "succeeded" ? 29_000 : 0,
		refunded: 0,
		refund_open: 0,
		payments: [
			{
				id: "pay-1",
				method: "cash",
				amount: 29_000,
				status,
				settled_at: new Date(at).toISOString(),
				recorded_by: by,
			},
		],
		refunds: [],
	};
}

/** A takeaway of the step paid at the counter while still Mới, its bill saved (cash recorded by `by` at `at`). */
function paidTakeaway(overrides: Partial<Order> = {}, by = ME, at?: number) {
	return tillOrderOf("o1", "accepted", {
		type: "takeaway",
		payment_status: "paid",
		till_bill: savedBillOf(),
		money: moneyOf(by, at),
		...overrides,
	});
}

describe("Bỏ khoản đã thu", () => {
	it.each([
		["the recorder after 2 minutes", "staff", ME, NOW - 2 * 60_000, "button"],
		[
			"the recorder at 9:59",
			"staff",
			ME,
			NOW - (10 * 60_000 - 1_000),
			"button",
		],
		["the recorder at 10:00", "staff", ME, NOW - 10 * 60_000, "manager"],
		["another staff member", "staff", "u2", NOW - 60_000, "manager"],
		["a manager after an hour", "manager", "u2", NOW - 3_600_000, "button"],
	] as const)("%s sees %s", (_case, role, by, at, expected) => {
		state.role = role;
		wrap(
			<DoorMoneyLine
				order={paidTakeaway({}, by, at)}
				onChanged={() => undefined}
			/>,
		);
		expect(screen.getByTestId("till-door-paid").textContent).toBe(
			"Đã thu tiền mặt 29.000đ · tiền vào két iPOS",
		);
		if (expected === "button") {
			expect(screen.getByTestId("till-undo-open").textContent).toBe(
				"Bỏ khoản đã thu",
			);
			expect(screen.queryByTestId("till-undo-manager")).toBeNull();
		} else {
			expect(screen.queryByTestId("till-undo-open")).toBeNull();
			expect(screen.getByTestId("till-undo-manager").textContent).toBe(
				"Bỏ khoản đã thu: nhờ quản lý (quá 10 phút, hoặc không phải người ghi).",
			);
		}
	});

	it("offers nothing on a completed order, or where the line is only read", () => {
		state.role = "manager";
		const { unmount } = wrap(
			<DoorMoneyLine
				order={paidTakeaway({ status: "completed" })}
				onChanged={() => undefined}
			/>,
		);
		expect(screen.getByTestId("till-door-paid")).toBeTruthy();
		expect(screen.queryByTestId("till-undo-open")).toBeNull();
		expect(screen.queryByTestId("till-undo-manager")).toBeNull();
		unmount();
		wrap(<DoorMoneyLine order={paidTakeaway()} />);
		expect(screen.queryByTestId("till-undo-open")).toBeNull();
	});

	it("checks the reason first, then undoes the money and hands the order back with the reminder to void the bill", async () => {
		const changed: [Order, string | undefined][] = [];
		const undone = paidTakeaway({
			payment_status: "unpaid",
			money: moneyOf(ME, NOW - 60_000, "voided"),
		});
		wrap(
			<DoorMoneyLine
				order={paidTakeaway()}
				onChanged={(order, words) => changed.push([order, words])}
			/>,
		);
		fireEvent.click(screen.getByTestId("till-undo-open"));
		expect(screen.getByTestId("till-undo-dialog")).toBeTruthy();
		expect(screen.getByTestId("till-undo-ipos").textContent).toBe(
			"Đơn không bán thì hủy bill #001234 trên iPOS và trả lại tiền cho khách.",
		);
		const submit = screen.getByTestId("till-undo-submit");
		expect(submit.textContent).toBe("Bỏ khoản 29.000đ");
		// an empty reason and a phone number are refused before any call
		fireEvent.click(submit);
		expect(screen.getByTestId("till-undo-error").textContent).toBe(
			"Ghi lý do bỏ khoản đã thu.",
		);
		fireEvent.change(screen.getByTestId("till-undo-reason"), {
			target: { value: "Khách 0912 345 678 không lấy" },
		});
		fireEvent.click(submit);
		expect(screen.getByTestId("till-undo-error").textContent).toBe(
			"Không ghi số điện thoại vào lý do.",
		);
		expect(state.calls).toEqual([]);
		state.answers = [
			{ state: "voided", refusal: null, replayed: false, order: undone },
		];
		fireEvent.change(screen.getByTestId("till-undo-reason"), {
			target: { value: "  Khách không lấy đơn  " },
		});
		fireEvent.click(submit);
		await waitFor(() => expect(changed).toHaveLength(1));
		expect(state.calls).toEqual([
			{
				fn: "counter_void_payment",
				args: { p_payment: "pay-1", p_reason: "Khách không lấy đơn" },
			},
		]);
		expect(changed[0]?.[0]).toBe(undone);
		expect(changed[0]?.[1]).toBe(
			"Đã bỏ khoản 29.000đ. Đơn không bán thì hủy bill #001234 trên iPOS.",
		);
	});

	it("words the server's manager_required and keeps the dialog open", async () => {
		state.answers = [
			{
				state: "refused",
				refusal: "manager_required",
				replayed: false,
				order: paidTakeaway(),
			},
		];
		wrap(<DoorMoneyLine order={paidTakeaway()} onChanged={() => undefined} />);
		fireEvent.click(screen.getByTestId("till-undo-open"));
		fireEvent.change(screen.getByTestId("till-undo-reason"), {
			target: { value: "Ghi nhầm" },
		});
		fireEvent.click(screen.getByTestId("till-undo-submit"));
		expect((await screen.findByTestId("till-undo-message")).textContent).toBe(
			"Quá 10 phút, hoặc không phải người ghi: nhờ quản lý bỏ khoản này.",
		);
		expect(screen.getByTestId("till-undo-dialog")).toBeTruthy();
	});

	it("says a bill without a number is voided too, if it was rung up", () => {
		wrap(
			<DoorMoneyLine
				order={paidTakeaway({ till_bill: tillBillOf() })}
				onChanged={() => undefined}
			/>,
		);
		fireEvent.click(screen.getByTestId("till-undo-open"));
		expect(screen.getByTestId("till-undo-ipos").textContent).toBe(
			"Đơn không bán thì hủy bill của đơn trên iPOS (nếu đã bấm) và trả lại tiền cho khách.",
		);
	});

	it("shows markup typed as a reason as text (security)", async () => {
		state.answers = [
			{ state: "refused", refusal: "not_voidable", order: paidTakeaway() },
		];
		wrap(<DoorMoneyLine order={paidTakeaway()} onChanged={() => undefined} />);
		fireEvent.click(screen.getByTestId("till-undo-open"));
		fireEvent.change(screen.getByTestId("till-undo-reason"), {
			target: { value: MARKUP },
		});
		fireEvent.click(screen.getByTestId("till-undo-submit"));
		await screen.findByTestId("till-undo-message");
		expect(state.calls[0]?.args.p_reason).toBe(MARKUP);
		expect(document.querySelector("img")).toBeNull();
	});
});

describe("an order that ended unsold with its bill saved", () => {
	it.each([
		["cancelled", "pending", "Đơn đã hủy: hủy bill #001234 trên iPOS."],
		["cancelled", "not_voided", "Đơn đã hủy: hủy bill #001234 trên iPOS."],
		[
			"delivery_failed",
			"pending",
			"Giao không thành công: hủy bill #001234 trên iPOS.",
		],
		["cancelled", "matched", null],
	] as const)("%s, matched %s: %s", (status, match, words) => {
		wrap(
			<TillBillCard
				order={tillOrderOf("o2", status, {
					till_bill: savedBillOf({ match_state: match }),
				})}
				onChanged={() => undefined}
			/>,
		);
		const reminder = screen.queryByTestId("till-void-reminder");
		if (words === null) expect(reminder).toBeNull();
		else expect(reminder?.textContent).toBe(words);
		// the saved bill stays read-only on an order that ended unsold
		expect(screen.queryByTestId("till-edit")).toBeNull();
	});
});

describe("cancelling an order of the step", () => {
	it("holds while money for the bill stands, says why, and offers no refund", () => {
		wrap(
			<CancelDialog
				order={paidTakeaway()}
				onClose={() => undefined}
				onDone={() => undefined}
			/>,
		);
		fireEvent.click(screen.getByTestId("cancel-reason-store_busy"));
		const submit = screen.getByTestId("cancel-submit");
		expect(submit).toHaveProperty("disabled", true);
		expect(submit.textContent).toBe("Xác nhận hủy");
		const note = screen.getByTestId("cancel-till-paid");
		expect(note.textContent).toBe(
			"Đơn đã ghi thu 29.000đ cho bill iPOS: bấm “Bỏ khoản đã thu” trên đơn trước rồi mới hủy.",
		);
		expect(submit.getAttribute("aria-describedby")).toBe(note.id);
		expect(screen.getByTestId("cancel-till-bill").textContent).toBe(
			"Đơn có bill iPOS #001234: hủy đơn xong, hủy bill này trên iPOS.",
		);
		fireEvent.click(submit);
		expect(state.calls).toEqual([]);
	});

	it("cancels once the money is undone, reminding to void the saved bill", async () => {
		const unpaid = paidTakeaway({
			payment_status: "unpaid",
			money: moneyOf(ME, NOW - 60_000, "voided"),
		});
		const done: string[] = [];
		state.answers = [
			{
				state: "ok",
				refusal: null,
				replayed: false,
				order: { ...unpaid, status: "cancelled" },
			},
		];
		wrap(
			<CancelDialog
				order={unpaid}
				onClose={() => undefined}
				onDone={(_order, words) => done.push(words)}
			/>,
		);
		expect(screen.queryByTestId("cancel-till-paid")).toBeNull();
		expect(screen.getByTestId("cancel-till-bill")).toBeTruthy();
		fireEvent.click(screen.getByTestId("cancel-reason-store_busy"));
		fireEvent.click(screen.getByTestId("cancel-submit"));
		await waitFor(() => expect(done).toEqual(["Đã hủy đơn."]));
		// the app never refunds iPOS's money
		expect(state.calls.map((call) => call.fn)).toEqual(["counter_order_act"]);
	});
});

describe("a corrected number another earn holds", () => {
	it("words the server's bill_earned_elsewhere and keeps the form", async () => {
		state.answers = [
			{
				state: "refused",
				refusal: "bill_earned_elsewhere",
				replayed: false,
				bill: savedBillOf(),
				order: tillOrderOf("o3", "completed"),
			},
		];
		wrap(
			<TillBillCard
				order={tillOrderOf("o3", "completed", {
					payment_status: "paid",
					till_bill: savedBillOf(),
				})}
				onChanged={() => undefined}
			/>,
		);
		fireEvent.click(screen.getByTestId("till-edit"));
		fireEvent.change(screen.getByTestId("till-bill-no"), {
			target: { value: "006234" },
		});
		fireEvent.click(screen.getByTestId("till-save"));
		expect((await screen.findByTestId("till-message")).textContent).toBe(
			"Bill 006234 đã được tích dấu cho khách theo cách khác (quét mã thành viên hoặc hóa đơn có số điện thoại). Không đổi sang số này được: nhờ quản lý xem ở Hóa đơn cần đối chiếu.",
		);
		expect(
			screen.getByTestId("till-bill-card").getAttribute("data-state"),
		).toBe("form");
	});
});

describe("the order page when its bill changes on another device", () => {
	function page(board: BoardState) {
		state.board = board;
		return render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter initialEntries={["/don/o4"]}>
					<Routes>
						<Route path="/don/:id" element={<OrderDetailPage />} />
					</Routes>
				</MemoryRouter>
			</I18nProvider>,
		);
	}
	const reads = () =>
		state.calls.filter((call) => call.fn === "counter_order").length;

	it("reads the order again when the board's bill moves, its version unchanged", async () => {
		const before = tillOrderOf("o4", "ready");
		const after = tillOrderOf("o4", "ready", { till_bill: savedBillOf() });
		state.byFn = { counter_order: before, counter_roster_names: [] };
		const view = page(boardOf([before]));
		await screen.findByTestId("order-detail");
		await waitFor(() => expect(reads()).toBe(1));
		expect(
			screen.getByTestId("till-bill-card").getAttribute("data-state"),
		).toBe("form");
		// the board polls again with nothing new for the order: no new read
		state.board = boardOf([before]);
		view.rerender(
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter initialEntries={["/don/o4"]}>
					<Routes>
						<Route path="/don/:id" element={<OrderDetailPage />} />
					</Routes>
				</MemoryRouter>
			</I18nProvider>,
		);
		expect(reads()).toBe(1);
		// another device saved the bill: the board brings the order with the same version and a saved bill
		state.byFn = { counter_order: after, counter_roster_names: [] };
		await reactAct(async () => {
			state.board = boardOf([after]);
			view.rerender(
				<I18nProvider language="vi" catalogs={catalogs}>
					<MemoryRouter initialEntries={["/don/o4"]}>
						<Routes>
							<Route path="/don/:id" element={<OrderDetailPage />} />
						</Routes>
					</MemoryRouter>
				</I18nProvider>,
			);
		});
		await waitFor(() => expect(reads()).toBe(2));
		await waitFor(() =>
			expect(
				screen.getByTestId("till-bill-card").getAttribute("data-state"),
			).toBe("saved"),
		);
		expect(after.version).toBe(before.version);
	});
});
