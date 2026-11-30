import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import {
	orderOf,
	savedBillOf,
	tillBillOf,
	tillOrderOf,
} from "../test/board-fixture";
import { PaymentDialog } from "./payment-dialog";
import type { Order } from "./types";

// counter:component/till-payment (ADR-079, Design 1 screens 10 and 11): "Thu tiền" for an order of the iPOS bill step.
// - equivalence partitions of the way to pay: cash and a transfer at the door; cash, a card and a transfer at the
//   counter for a takeaway; never the app's VietQR (it refuses these orders);
// - the money belongs to the iPOS bill: the dialog names the bill (or says it has no number yet), says it is not in the
//   app's drawer and how to pay the bill on iPOS with the same method; no shift is asked for (the shift's context is
//   never read: a person off shift takes it);
// - boundary values of cash: nothing typed or less than the total keeps the button off, the exact total and more give
//   the change; a transfer is confirmed as it is;
// - decision table of the answers: paid (the toast, the order handed back), a refusal in words, a conflict handed back,
//   no network; the full total recorded with the method and the version seen;
// - regression: an order without the step still opens the native dialog (with its shift rule).

const state = vi.hoisted(() => ({
	answers: [] as unknown[],
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
	shiftRead: 0,
}));

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				const next = state.answers.shift() ?? null;
				if (next !== null && typeof next === "object" && "__error" in next)
					return { data: null, error: { message: "Failed to fetch" } };
				return { data: next, error: null };
			},
		},
	}),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));
vi.mock("../shift/shift-context", () => ({
	useShift: () => {
		state.shiftRead += 1;
		return { current: null, refresh: async () => undefined };
	},
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s", name: "Cửa hàng mẫu A" } }),
}));
vi.mock("./board-context", () => ({ useBoardOffersVietQr: () => true }));

beforeEach(() => {
	state.answers = [];
	state.calls = [];
	state.toasts = [];
	state.shiftRead = 0;
});
afterEach(cleanup);

function open(order: Order) {
	const paid: Order[] = [];
	const closed: number[] = [];
	render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<MemoryRouter>
				<PaymentDialog
					order={order}
					onClose={() => closed.push(1)}
					onPaid={(next) => paid.push(next)}
				/>
			</MemoryRouter>
		</I18nProvider>,
	);
	return { paid, closed };
}

const atTheDoor = () =>
	tillOrderOf("o", "out_for_delivery", {
		till_bill: savedBillOf(),
		version: 5,
	});

describe("the door money of an order of the step", () => {
	it("takes cash or a transfer at the door, never the VietQR, and needs no shift", () => {
		open(atTheDoor());
		const dialog = screen.getByTestId("till-payment-dialog");
		expect(within(dialog).getByRole("heading").textContent).toBe(
			"Thu tiền 29.000đ · #027",
		);
		expect(
			within(dialog)
				.getAllByRole("tab")
				.map((tab) => tab.textContent),
		).toEqual(["Tiền mặt", "Chuyển khoản"]);
		expect(screen.queryByTestId("pay-need-shift")).toBeNull();
		expect(screen.queryByTestId("pay-vietqr")).toBeNull();
		expect(state.shiftRead).toBe(0);
		// the owner's flow: the bill was closed on iPOS at once with "Thu khi giao"; the dialog says only where the money
		// goes, never to pay the bill again (review fix 4)
		expect(screen.getByTestId("till-pay-belongs").textContent).toBe(
			"Tiền này thuộc bill iPOS #001234• Không cộng vào két của ca trong ứng dụng.• Về quán: đưa tiền mặt cho thu ngân bỏ vào két iPOS.• Bill #001234 đã đóng trên iPOS bằng “Thu khi giao”: không thanh toán lại trên iPOS.",
		);
		expect(screen.getByTestId("till-pay-belongs").textContent).not.toMatch(
			/thanh toán bill/i,
		);
	});

	it("takes cash, a card or a transfer at the counter for a takeaway, said for the till", () => {
		open(
			tillOrderOf("o", "ready", { type: "takeaway", till_bill: savedBillOf() }),
		);
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"Tiền mặt",
			"Thẻ",
			"Chuyển khoản",
		]);
		fireEvent.click(screen.getByTestId("till-pay-card"));
		expect(screen.getByTestId("till-pay-at-shop").textContent).toBe(
			"• Tiền thẻ về tài khoản của quán qua máy POS.",
		);
		fireEvent.click(screen.getByTestId("till-pay-cash"));
		expect(screen.getByTestId("till-pay-at-shop").textContent).toBe(
			"• Tiền mặt bỏ vào két iPOS.",
		);
		fireEvent.click(screen.getByTestId("till-pay-transfer"));
		expect(screen.getByTestId("till-pay-at-shop").textContent).toBe(
			"• Tiền đã vào tài khoản của quán.",
		);
		expect(screen.getByTestId("till-pay-closed").textContent).toBe(
			"• Bill #001234 đã đóng trên iPOS bằng “Thu khi giao”: không thanh toán lại trên iPOS.",
		);
	});

	it("says a released order's bill has no number yet", () => {
		open(
			tillOrderOf("o", "out_for_delivery", {
				till_bill: tillBillOf({ state: "later" }),
			}),
		);
		expect(screen.getByTestId("till-pay-belongs").textContent).toContain(
			"Tiền này thuộc bill iPOS của đơn (chưa nhập số)",
		);
		// no number yet: when the bill is rung up, it is closed at once with "Thu khi giao"
		expect(screen.getByTestId("till-pay-closed").textContent).toBe(
			"• Khi bấm bill trên iPOS, đóng bill ngay bằng “Thu khi giao”, rồi nhập số bill vào đơn.",
		);
	});

	it.each([
		["", false, "Nhập số tiền khách đưa."],
		["28999", false, "Khách đưa chưa đủ."],
		["29000", true, "Tiền thừa trả khách0đ"],
		["50000", true, "Tiền thừa trả khách21.000đ"],
	])("with %j handed over the button is %s", (given, ready, words) => {
		open(atTheDoor());
		fireEvent.change(screen.getByTestId("till-pay-given"), {
			target: { value: given },
		});
		expect(
			(screen.getByTestId("till-pay-submit") as HTMLButtonElement).disabled,
		).toBe(!ready);
		// the amount is read with its word for screen readers ("21.000 đồng")
		expect(screen.getByTestId("till-pay-change").textContent).toContain(words);
	});

	it("records a transfer for the full total with the version seen, then hands the order back", async () => {
		const done = tillOrderOf("o", "out_for_delivery", {
			payment_status: "paid",
			till_bill: savedBillOf(),
		});
		state.answers = [
			{ state: "paid", refusal: null, replayed: false, order: done },
		];
		const { paid } = open(atTheDoor());
		fireEvent.click(screen.getByTestId("till-pay-transfer"));
		expect(screen.getByTestId("till-pay-at-shop").textContent).toBe(
			"• Tiền đã vào tài khoản của quán: không phải đưa tiền mặt.",
		);
		const submit = screen.getByTestId("till-pay-submit");
		expect(submit.textContent).toBe("Đã nhận chuyển khoản · 29.000đ");
		fireEvent.click(submit);
		await waitFor(() => expect(paid).toEqual([done]));
		expect(state.calls).toEqual([
			{
				fn: "counter_record_payment",
				args: {
					p_order: "o",
					p_method: "transfer",
					p_amount: 29_000,
					p_expected_version: 5,
				},
			},
		]);
		expect(state.toasts).toEqual(["Đã ghi thu 29.000đ cho bill iPOS."]);
	});

	it("words a refusal, hands a conflict's order back and keeps the dialog without a network", async () => {
		state.answers = [
			{
				state: "refused",
				refusal: "already_paid",
				replayed: false,
				order: atTheDoor(),
			},
		];
		open(atTheDoor());
		fireEvent.click(screen.getByTestId("till-pay-quick-29000"));
		fireEvent.click(screen.getByTestId("till-pay-submit"));
		expect((await screen.findByTestId("till-pay-message")).textContent).toBe(
			"Đơn đã được thu tiền.",
		);
		cleanup();
		const current = atTheDoor();
		state.answers = [
			{ state: "conflict", refusal: null, replayed: false, order: current },
		];
		const { paid } = open(atTheDoor());
		fireEvent.click(screen.getByTestId("till-pay-transfer"));
		fireEvent.click(screen.getByTestId("till-pay-submit"));
		await waitFor(() => expect(paid).toEqual([current]));
		cleanup();
		state.answers = [{ __error: true }];
		open(atTheDoor());
		fireEvent.click(screen.getByTestId("till-pay-transfer"));
		fireEvent.click(screen.getByTestId("till-pay-submit"));
		expect((await screen.findByTestId("till-pay-message")).textContent).toBe(
			catalogs.vi["common.network"],
		);
	});

	it("leaves any other order to the native dialog (regression)", () => {
		open(orderOf("n", "ready", { payment_status: "unpaid" }));
		expect(screen.getByTestId("payment-dialog")).toBeTruthy();
		expect(screen.queryByTestId("till-payment-dialog")).toBeNull();
		expect(state.shiftRead).toBeGreaterThan(0);
	});
});
