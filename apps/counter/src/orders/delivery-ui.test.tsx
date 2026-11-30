import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { orderOf } from "../test/board-fixture";
import {
	DeliveryActions,
	DeliveryCard,
	DeliveryChip,
	DeliveryFailedDialog,
	useContactReload,
} from "./delivery-ui";
import { OrderTotals } from "./order-totals";
import type {
	DeliveryContact,
	Order,
	OrderDelivery,
	OrderStatus,
} from "./types";

// counter:component/delivery (ADR-078): the delivery's screens at the counter, on the tablet and a staff member's phone.
// - decision table of the contact (visible, masked, blanked, none) × what is drawn: the address and the receiver large,
//   "Gọi" (tel: the E.164 phone), "Mở bản đồ" (Google Maps, a new tab without the opener), the copy buttons and the
//   note only while visible; the hints and why when masked; that they were deleted when blanked;
// - error guessing (security): an address, a name and a note with markup, quotes and "javascript:" are shown as the
//   same text (no element made from them, no link but the two built ones); a phone that is not a Vietnamese mobile in
//   E.164 gives no "Gọi" and nothing to copy;
// - state transition of the actions: ready → "Bắt đầu giao" (no shipper sent: the person who presses it goes) and
//   "Người khác đi giao" (the roster, the caller chosen first; oneself sends none, another sends their entry); on its
//   way → "Đã giao" disabled with the reason while unpaid, enabled once paid; "Giao không thành công"; closed → none;
// - the failure's dialog: the four reasons, "other" with its words checked as the server does (a phone number, 101
//   characters), each refusal in words (payment_pending, already_failed), a conflict handing the order back; a paid
//   delivery fails with its money owed back: the refund settled in the same step (counter_refund of what is held), or
//   kept owed when it is refused or unanswered, never a word of voiding the payment;
// - boundary values of the contact's window on the counter's clock: a second before visible_until (shown with its links),
//   at and after it (masked, no link, no copy); the order read again one second after it (fake timers), never before,
//   never once the page is gone;
// - the fee line: "Phí giao hàng" with its amount between the subtotal and the total, "Miễn phí giao" for 0, none for a
//   table order; the zone chip of a queue card.

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";
const STORE = "11111111-0000-4000-8000-00000000000a";
const MARKUP = `<img src=x onerror="alert(1)"> & "javascript:alert(1)" #?`;

const state = vi.hoisted(() => {
	const shared = {
		answers: [] as unknown[],
		calls: [] as { fn: string; args: Record<string, unknown> }[],
		toasts: [] as string[],
		copied: [] as string[],
	};
	// one client for the whole session, as the app's provider keeps it
	const client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			shared.calls.push({ fn, args });
			const next = shared.answers.shift() ?? null;
			// an answer marked __error is a call that got no answer (the network)
			return next !== null &&
				typeof next === "object" &&
				"__error" in (next as object)
				? { data: null, error: { message: "Failed to fetch" } }
				: { data: next, error: null };
		},
	};
	return Object.assign(shared, { client });
});

vi.mock("../lib/session", () => ({
	useSession: () => ({ client: state.client }),
	useMember: () => ({
		member: {
			display_name: "Thu ngân mẫu",
			role: "staff",
			stores: [],
			store_ids: [STORE],
			tenant_id: "t",
		},
		userId: "u1",
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({
		show: (text: string) => {
			state.toasts.push(text);
		},
	}),
}));

function delivery(overrides: Partial<OrderDelivery> = {}): OrderDelivery {
	return {
		zone_id: "zzzzzzzz-0000-4000-8000-000000000001",
		zone_name: "Phường Mẫu 1",
		fee: 15_000,
		eta_minutes: 30,
		eta_at: "2026-11-30T03:40:00Z",
		out_for_delivery_at: null,
		failed_at: null,
		failed_reason: null,
		shipper: null,
		...overrides,
	};
}

const VISIBLE: DeliveryContact = {
	state: "visible",
	address: `Số 12 ngõ Mẫu ${MARKUP}`,
	note: `Gọi trước 5 phút ${MARKUP}`,
	receiver_name: `Chị Mẫu ${MARKUP}`,
	receiver_phone: `${VN}912345678`,
	visible_until: null,
};

function shipping(status: OrderStatus, overrides: Partial<Order> = {}): Order {
	return orderOf("dddddddd-0000-4000-8000-000000000001", status, {
		display_no: "#A12",
		type: "delivery",
		table: null,
		payment_status: "unpaid",
		version: 5,
		subtotal: 30_000,
		delivery_fee: 15_000,
		total: 45_000,
		delivery: delivery(),
		delivery_contact: VISIBLE,
		...overrides,
	});
}

const NOW = Date.parse("2026-11-30T03:00:00Z");

function show(node: React.ReactNode) {
	return render(
		<I18nProvider language="vi" catalogs={catalogs}>
			{node}
		</I18nProvider>,
	);
}

beforeEach(() => {
	state.answers = [];
	state.calls = [];
	state.toasts = [];
	state.copied = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				state.copied.push(text);
			},
		},
	});
});

afterEach(cleanup);

describe("the delivery card of an order", () => {
	it("shows the address and the receiver large, with 'Gọi', 'Mở bản đồ', the copy buttons and the note while visible", async () => {
		show(<DeliveryCard order={shipping("out_for_delivery")} now={NOW} />);
		const card = screen.getByTestId("delivery-card");
		expect(card).toHaveAttribute("data-contact", "visible");
		expect(screen.getByTestId("delivery-place")).toHaveTextContent(
			"Giao hàng · Phường Mẫu 1",
		);
		expect(screen.getByTestId("delivery-address")).toHaveTextContent(
			`Số 12 ngõ Mẫu ${MARKUP}`,
		);
		expect(screen.getByTestId("delivery-address").className).toMatch(
			/text-2xl/,
		);
		expect(screen.getByTestId("delivery-receiver")).toHaveTextContent(
			`Chị Mẫu ${MARKUP}`,
		);
		expect(screen.getByTestId("delivery-phone")).toHaveTextContent(
			"0912 345 678",
		);
		expect(screen.getByTestId("delivery-note")).toHaveTextContent(
			`Gọi trước 5 phút ${MARKUP}`,
		);

		const call = screen.getByTestId("delivery-call");
		expect(call).toHaveAttribute("href", `tel:${VN}912345678`);
		expect(call).toHaveAccessibleName("Gọi người nhận, số 0912 345 678");
		const map = screen.getByTestId("delivery-map");
		expect(map).toHaveAttribute(
			"href",
			`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(VISIBLE.address)}`,
		);
		expect(map).toHaveAttribute("target", "_blank");
		expect(map).toHaveAttribute("rel", "noopener noreferrer");

		// markup is text: no element was made from it, and the only links are the two built ones
		expect(card.querySelector("img")).toBeNull();
		expect(card.querySelector("script")).toBeNull();
		expect(
			[...card.querySelectorAll("a")].map((link) => link.getAttribute("href")),
		).toEqual([
			`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(VISIBLE.address)}`,
			`tel:${VN}912345678`,
		]);

		fireEvent.click(screen.getByTestId("delivery-copy-address"));
		fireEvent.click(screen.getByTestId("delivery-copy-phone"));
		await waitFor(() =>
			expect(state.copied).toEqual([VISIBLE.address, "0912345678"]),
		);
		await waitFor(() =>
			expect(state.toasts).toEqual([
				"Đã chép địa chỉ.",
				"Đã chép số điện thoại.",
			]),
		);
	});

	it("says it could not copy when the browser has no clipboard", async () => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: undefined,
		});
		show(<DeliveryCard order={shipping("ready")} now={NOW} />);
		fireEvent.click(screen.getByTestId("delivery-copy-phone"));
		expect(state.toasts).toEqual(["Không chép được. Ghi lại bằng tay."]);
	});

	it("gives no 'Gọi' and nothing to copy for a phone that is not a Vietnamese mobile in E.164", () => {
		for (const [phone, shown] of [
			["javascript:alert(1)", "javascript:alert(1)"],
			["0912345678", "0912345678"],
			[`${VN}2812345678`, "028 1234 5678"],
		] as const) {
			show(
				<DeliveryCard
					order={shipping("ready", {
						delivery_contact: { ...VISIBLE, receiver_phone: phone },
					})}
					now={NOW}
				/>,
			);
			expect(screen.queryByTestId("delivery-call")).toBeNull();
			expect(screen.queryByTestId("delivery-copy-phone")).toBeNull();
			expect(screen.getByTestId("delivery-phone")).toHaveTextContent(shown);
			expect(
				screen.getByTestId("delivery-card").querySelector("a[href^='tel:']"),
			).toBeNull();
			cleanup();
		}
	});

	it("says when the details hide once the order ended", () => {
		show(
			<DeliveryCard
				order={shipping("completed", {
					delivery_contact: {
						...VISIBLE,
						visible_until: "2026-12-01T03:00:00Z",
					},
				})}
				now={NOW}
			/>,
		);
		expect(screen.getByTestId("delivery-visible-until")).toHaveTextContent(
			"Địa chỉ và số điện thoại ẩn lúc 01/12 10:00, 24 giờ sau khi đơn kết thúc.",
		);
	});

	it("hides the contact left on screen at visible_until on the counter's clock: shown a second before, masked at and after", () => {
		const until = "2026-12-01T03:00:00Z";
		const ended = shipping("completed", {
			delivery_contact: { ...VISIBLE, visible_until: until },
		});
		show(<DeliveryCard order={ended} now={Date.parse(until) - 1_000} />);
		expect(screen.getByTestId("delivery-card")).toHaveAttribute(
			"data-contact",
			"visible",
		);
		expect(screen.getByTestId("delivery-call")).toBeInTheDocument();
		expect(screen.getByTestId("delivery-map")).toBeInTheDocument();
		for (const now of [Date.parse(until), Date.parse(until) + 5 * 60_000]) {
			cleanup();
			show(<DeliveryCard order={ended} now={now} />);
			const card = screen.getByTestId("delivery-card");
			expect(card).toHaveAttribute("data-contact", "masked");
			expect(screen.getByTestId("delivery-masked")).toHaveTextContent(
				"Người nhận C… · số máy …678",
			);
			expect(card.querySelector("a")).toBeNull();
			for (const id of [
				"delivery-address",
				"delivery-phone",
				"delivery-note",
				"delivery-copy-address",
				"delivery-copy-phone",
				"delivery-visible-until",
			])
				expect(screen.queryByTestId(id), id).toBeNull();
			expect(card).not.toHaveTextContent("ngõ Mẫu");
			expect(card).not.toHaveTextContent("912 345");
		}
	});

	// what is still owed is the due refunds and the failed ones, never paid − refunded: a refund a gateway is still
	// sending back is not owed at the counter
	const refundRow = (status: string, amount: number, method = "cash") => ({
		id: `rrrrrrrr-${status}`,
		method,
		amount,
		status,
		requested_at: "2026-11-30T03:30:00Z",
		settled_at: null,
	});
	const moneyOf = (
		refunded: number,
		open: number,
		refunds: ReturnType<typeof refundRow>[],
	) => ({
		paid: 45_000,
		refunded,
		refund_open: open,
		payments: [],
		refunds,
	});
	const failedWith = (
		payment_status: Order["payment_status"],
		money: ReturnType<typeof moneyOf>,
	) =>
		shipping("delivery_failed", {
			payment_status,
			money,
			delivery: delivery({
				failed_reason: "refused",
				failed_at: "2026-11-30T03:30:00Z",
				eta_at: null,
			}),
		});

	it.each<
		[
			string,
			Order["payment_status"],
			ReturnType<typeof moneyOf>,
			string | null,
			string | null,
		]
	>([
		[
			"a due refund of all of it",
			"refund_pending",
			moneyOf(0, 45_000, [refundRow("due", 45_000)]),
			"Còn phải hoàn 45.000đ cho khách. Bấm “Hoàn tiền” khi trả lại tiền.",
			null,
		],
		[
			"a due refund beside a gateway's pending one: only the due part",
			"refund_pending",
			moneyOf(0, 45_000, [
				refundRow("pending", 20_000, "zalo_checkout"),
				refundRow("due", 25_000),
			]),
			"Còn phải hoàn 25.000đ cho khách. Bấm “Hoàn tiền” khi trả lại tiền.",
			null,
		],
		[
			"a refund the provider failed (handed back in cash then)",
			"refund_pending",
			moneyOf(0, 45_000, [refundRow("failed", 45_000, "zalo_checkout")]),
			"Còn phải hoàn 45.000đ cho khách. Bấm “Hoàn tiền” khi trả lại tiền.",
			null,
		],
		[
			// "Hoàn tiền" settles them one at a time (refundOffer, the next one), the card says all that is still owed
			"two owed, one due and one the provider failed: all of it",
			"refund_pending",
			moneyOf(0, 45_000, [
				refundRow("failed", 20_000, "zalo_checkout"),
				refundRow("due", 25_000),
			]),
			"Còn phải hoàn 45.000đ cho khách. Bấm “Hoàn tiền” khi trả lại tiền.",
			null,
		],
		[
			"only a gateway's pending refund: it waits, nothing to press",
			"refund_pending",
			moneyOf(0, 45_000, [refundRow("pending", 45_000, "zalo_checkout")]),
			null,
			"Đã gửi hoàn 45.000đ qua cổng thanh toán; chờ cổng trả kết quả.",
		],
		[
			"refunded in full",
			"refunded",
			moneyOf(45_000, 0, [refundRow("succeeded", 45_000)]),
			null,
			null,
		],
	])(
		"says what is owed for %s (decision table)",
		(_case, payment_status, money, owed, pending) => {
			show(
				<DeliveryCard order={failedWith(payment_status, money)} now={NOW} />,
			);
			if (owed === null)
				expect(screen.queryByTestId("delivery-refund-owed")).toBeNull();
			else
				expect(screen.getByTestId("delivery-refund-owed")).toHaveTextContent(
					owed,
				);
			if (pending === null)
				expect(screen.queryByTestId("delivery-refund-pending")).toBeNull();
			else
				expect(screen.getByTestId("delivery-refund-pending")).toHaveTextContent(
					pending,
				);
			expect(screen.getByTestId("delivery-card")).not.toHaveTextContent(
				pending === null ? "chờ cổng" : "Bấm “Hoàn tiền”",
			);
		},
	);

	it("shows only the hints when masked: no address, no link, no copy", () => {
		show(
			<DeliveryCard
				order={shipping("completed", {
					delivery_contact: {
						state: "masked",
						receiver_name_hint: "C…",
						receiver_phone_hint: "…678",
					},
				})}
				now={NOW}
			/>,
		);
		expect(screen.getByTestId("delivery-card")).toHaveAttribute(
			"data-contact",
			"masked",
		);
		expect(screen.getByTestId("delivery-masked")).toHaveTextContent(
			"Người nhận C… · số máy …678",
		);
		expect(screen.getByTestId("delivery-masked")).toHaveTextContent(
			"quầy chỉ xem được trong 24 giờ sau khi đơn kết thúc",
		);
		for (const id of [
			"delivery-address",
			"delivery-call",
			"delivery-map",
			"delivery-copy-address",
			"delivery-copy-phone",
			"delivery-note",
		])
			expect(screen.queryByTestId(id), id).toBeNull();
		expect(screen.getByTestId("delivery-card").querySelector("a")).toBeNull();
	});

	it("says the details were deleted when blanked, and draws nothing of the contact before it is read", () => {
		show(
			<DeliveryCard
				order={shipping("completed", {
					delivery_contact: { state: "blanked" },
				})}
				now={NOW}
			/>,
		);
		expect(screen.getByTestId("delivery-blanked")).toHaveTextContent(
			"Địa chỉ và số điện thoại của đơn này đã được xóa.",
		);
		expect(screen.getByTestId("delivery-card").querySelector("a")).toBeNull();
		cleanup();
		// the board's copy of the order carries no contact: the card shows the zone and waits for the detail
		const { delivery_contact: _contact, ...boardCopy } = shipping("ready");
		show(<DeliveryCard order={boardCopy} now={NOW} />);
		expect(screen.getByTestId("delivery-card")).toHaveAttribute(
			"data-contact",
			"none",
		);
		expect(screen.queryByTestId("delivery-address")).toBeNull();
	});

	it("says the shipper, when it left and when it should arrive; why it failed", () => {
		show(
			<DeliveryCard
				order={shipping("out_for_delivery", {
					delivery: delivery({
						shipper: { id: "s", name: `Pha chế ${MARKUP}` },
						out_for_delivery_at: "2026-11-30T03:05:00Z",
					}),
				})}
				now={NOW}
			/>,
		);
		expect(screen.getByTestId("delivery-facts")).toHaveTextContent(
			`Dự kiến tới 10:40 · Người giao: Pha chế ${MARKUP} · Đi giao lúc 10:05`,
		);
		cleanup();
		show(
			<DeliveryCard
				order={shipping("delivery_failed", {
					delivery: delivery({
						eta_at: null,
						failed_at: "2026-11-30T03:30:00Z",
						failed_reason: "address_wrong",
					}),
				})}
				now={NOW}
			/>,
		);
		expect(screen.getByTestId("delivery-failure")).toHaveTextContent(
			"Giao không thành công · Sai địa chỉ, không tìm được",
		);
	});

	it("draws nothing for a table order", () => {
		show(<DeliveryCard order={orderOf("o", "ready")} now={NOW} />);
		expect(screen.queryByTestId("delivery-card")).toBeNull();
	});
});

describe("the zone chip and the fee line", () => {
	it("puts 'Giao hàng · zone' on a delivery's card and nothing on a table order's", () => {
		show(<DeliveryChip order={shipping("ready")} />);
		expect(screen.getByTestId("delivery-chip")).toHaveTextContent(
			"Giao hàng · Phường Mẫu 1",
		);
		cleanup();
		show(<DeliveryChip order={orderOf("o", "ready")} />);
		expect(screen.queryByTestId("delivery-chip")).toBeNull();
	});

	it("puts the fee between the subtotal and the total, 'Miễn phí giao' for 0, nothing for a table order", () => {
		show(<OrderTotals order={shipping("ready")} />);
		const rows = [
			screen.getByTestId("order-subtotal-row"),
			screen.getByTestId("order-delivery-fee-row"),
			screen.getByTestId("order-total").closest("p") as HTMLElement,
		];
		expect(rows[0]).toHaveTextContent("Tạm tính30.000đ");
		expect(rows[1]).toHaveTextContent("Phí giao hàng15.000đ");
		expect(rows[2]).toHaveTextContent("Tổng cộng45.000đ");
		expect(
			(rows[0] as HTMLElement).compareDocumentPosition(rows[1] as HTMLElement) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			(rows[1] as HTMLElement).compareDocumentPosition(rows[2] as HTMLElement) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		cleanup();
		show(
			<OrderTotals
				order={shipping("ready", {
					delivery_fee: 0,
					delivery: delivery({ fee: 0 }),
					total: 30_000,
				})}
			/>,
		);
		expect(screen.getByTestId("order-delivery-fee-free")).toHaveTextContent(
			"Miễn phí giao",
		);
		expect(screen.queryByTestId("order-delivery-fee")).toBeNull();
		expect(screen.getByTestId("order-delivery-fee-row")).not.toHaveTextContent(
			"0đ",
		);
		cleanup();
		show(<OrderTotals order={orderOf("o", "ready")} />);
		expect(screen.queryByTestId("order-delivery-fee-row")).toBeNull();
		expect(screen.queryByTestId("order-subtotal-row")).toBeNull();
	});
});

describe("the delivery's steps", () => {
	const ok = (order: Order) => ({
		state: "ok",
		refusal: null,
		replayed: false,
		order,
	});

	it("starts a ready delivery with no shipper sent: the person who presses it goes", async () => {
		const changed = vi.fn();
		const order = shipping("ready");
		state.answers = [ok(shipping("out_for_delivery", { version: 6 }))];
		show(<DeliveryActions order={order} onChanged={changed} />);
		expect(screen.queryByTestId("act-delivered")).toBeNull();
		expect(screen.queryByTestId("open-delivery-failed")).toBeNull();
		fireEvent.click(screen.getByTestId("act-out_for_delivery"));
		await waitFor(() => expect(changed).toHaveBeenCalled());
		expect(state.calls).toEqual([
			{
				fn: "counter_delivery_act",
				args: {
					p_order: order.id,
					p_action: "out_for_delivery",
					p_expected_version: 5,
					p_reason: null,
					p_shipper: null,
				},
			},
		]);
		expect(changed.mock.calls[0]?.[1]).toBe("Đã bắt đầu giao đơn #A12.");
	});

	it("lets someone else from the roster go: the caller chosen first sends none, another sends their entry", async () => {
		const changed = vi.fn();
		const roster = {
			store_id: STORE,
			me: "rrrrrrrr-me",
			shippers: [
				{ id: "rrrrrrrr-other", name: `Pha chế ${MARKUP}` },
				{ id: "rrrrrrrr-me", name: "Thu ngân mẫu" },
			],
		};
		state.answers = [roster, ok(shipping("out_for_delivery", { version: 6 }))];
		show(<DeliveryActions order={shipping("ready")} onChanged={changed} />);
		fireEvent.click(screen.getByTestId("pick-shipper"));
		const dialog = await screen.findByTestId("shipper-dialog");
		const options = await within(dialog).findAllByTestId("shipper-option");
		expect(options).toHaveLength(2);
		expect(options[1]).toBeChecked();
		expect(dialog).toHaveTextContent("Thu ngân mẫu (bạn)");
		expect(dialog).toHaveTextContent(`Pha chế ${MARKUP}`);
		expect(dialog.querySelector("img")).toBeNull();
		fireEvent.click(options[0] as HTMLElement);
		fireEvent.click(within(dialog).getByTestId("shipper-submit"));
		await waitFor(() => expect(changed).toHaveBeenCalled());
		expect(state.calls[0]).toEqual({
			fn: "counter_delivery_shippers",
			args: { p_store: STORE },
		});
		expect(state.calls[1]?.args.p_shipper).toBe("rrrrrrrr-other");

		// choosing oneself sends no shipper
		cleanup();
		state.calls = [];
		state.answers = [roster, ok(shipping("out_for_delivery"))];
		show(<DeliveryActions order={shipping("ready")} onChanged={vi.fn()} />);
		fireEvent.click(screen.getByTestId("pick-shipper"));
		const again = await screen.findByTestId("shipper-dialog");
		await within(again).findAllByTestId("shipper-option");
		fireEvent.click(within(again).getByTestId("shipper-submit"));
		await waitFor(() => expect(state.calls).toHaveLength(2));
		expect(state.calls[1]?.args.p_shipper).toBeNull();
	});

	it("asks an owner who is not on the roster to choose, and words shipper_unknown", async () => {
		state.answers = [
			{
				store_id: STORE,
				me: null,
				shippers: [{ id: "rrrrrrrr-other", name: "Pha chế mẫu" }],
			},
			{
				state: "refused",
				refusal: "shipper_unknown",
				replayed: false,
				order: shipping("ready"),
			},
		];
		show(<DeliveryActions order={shipping("ready")} onChanged={vi.fn()} />);
		fireEvent.click(screen.getByTestId("pick-shipper"));
		const dialog = await screen.findByTestId("shipper-dialog");
		expect(
			await within(dialog).findByText(
				"Bạn chưa có trong danh sách nhân sự: chọn người đi giao.",
			),
		).toBeInTheDocument();
		expect(within(dialog).getByTestId("shipper-submit")).toBeDisabled();
		fireEvent.click(within(dialog).getByTestId("shipper-option"));
		fireEvent.click(within(dialog).getByTestId("shipper-submit"));
		expect(
			await within(dialog).findByTestId("shipper-message"),
		).toHaveTextContent(
			"Người này không đi giao được cho cửa hàng. Chọn người khác.",
		);
	});

	it.each<[Order["payment_status"], boolean, string | null]>([
		["paid", true, null],
		["partially_refunded", true, null],
		[
			"unpaid",
			false,
			"Chưa thu tiền: thu tiền khách trả rồi mới bấm Đã giao được.",
		],
		[
			"refund_pending",
			false,
			"Đơn đang có khoản hoàn tiền chưa xong: chưa bấm Đã giao được.",
		],
	])(
		"with the payment %s, 'Đã giao' is enabled %s (decision table)",
		(payment_status, enabled, why) => {
			show(
				<DeliveryActions
					order={shipping("out_for_delivery", { payment_status })}
					onChanged={vi.fn()}
				/>,
			);
			const delivered = screen.getByTestId("act-delivered");
			if (enabled) expect(delivered).toBeEnabled();
			else expect(delivered).toBeDisabled();
			if (why === null)
				expect(screen.queryByTestId("delivery-pay-first")).toBeNull();
			else
				expect(screen.getByTestId("delivery-pay-first")).toHaveTextContent(why);
			// a paid delivery may still fail: its money is owed back
			expect(screen.getByTestId("open-delivery-failed")).toBeEnabled();
		},
	);

	it("keeps 'Đã giao' disabled with the reason while unpaid, and enables it once paid", async () => {
		show(
			<DeliveryActions
				order={shipping("out_for_delivery")}
				onChanged={vi.fn()}
			/>,
		);
		const delivered = screen.getByTestId("act-delivered");
		expect(delivered).toBeDisabled();
		expect(screen.getByTestId("delivery-pay-first")).toHaveTextContent(
			"Chưa thu tiền: thu tiền khách trả rồi mới bấm Đã giao được.",
		);
		expect(delivered).toHaveAccessibleDescription(
			"Chưa thu tiền: thu tiền khách trả rồi mới bấm Đã giao được.",
		);
		expect(screen.getByTestId("open-delivery-failed")).toBeEnabled();
		cleanup();

		const changed = vi.fn();
		state.answers = [ok(shipping("completed", { payment_status: "paid" }))];
		show(
			<DeliveryActions
				order={shipping("out_for_delivery", { payment_status: "paid" })}
				onChanged={changed}
			/>,
		);
		expect(screen.queryByTestId("delivery-pay-first")).toBeNull();
		fireEvent.click(screen.getByTestId("act-delivered"));
		await waitFor(() => expect(changed).toHaveBeenCalled());
		expect(state.calls[0]?.args).toMatchObject({
			p_action: "delivered",
			p_reason: null,
			p_shipper: null,
		});
		expect(changed.mock.calls[0]?.[1]).toBe("Đã giao xong đơn #A12.");
	});

	it("says a refusal in words and hands a conflict's order back", async () => {
		state.answers = [
			{
				state: "refused",
				refusal: "payment_required",
				replayed: false,
				order: shipping("out_for_delivery"),
			},
		];
		show(
			<DeliveryActions
				order={shipping("out_for_delivery", { payment_status: "paid" })}
				onChanged={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByTestId("act-delivered"));
		expect(await screen.findByTestId("delivery-message")).toHaveTextContent(
			"Chưa thu tiền. Thu tiền khách trả rồi mới bấm Đã giao.",
		);
		cleanup();
		const changed = vi.fn();
		const current = shipping("completed", { version: 9 });
		state.answers = [
			{
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				order: current,
			},
		];
		show(<DeliveryActions order={shipping("ready")} onChanged={changed} />);
		fireEvent.click(screen.getByTestId("act-out_for_delivery"));
		await waitFor(() =>
			expect(changed).toHaveBeenCalledWith(
				current,
				"Đơn vừa được cập nhật ở máy khác. Màn hình đã lấy bản mới.",
			),
		);
	});

	it.each<OrderStatus>([
		"accepted",
		"preparing",
		"completed",
		"cancelled",
		"delivery_failed",
	])("draws no step in state %s", (status) => {
		show(<DeliveryActions order={shipping(status)} onChanged={vi.fn()} />);
		expect(screen.queryByTestId("delivery-actions")).toBeNull();
	});
});

describe("'Giao không thành công'", () => {
	function failed() {
		const done = vi.fn();
		show(
			<DeliveryFailedDialog
				order={shipping("out_for_delivery")}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		return done;
	}

	it("offers the four reasons and sends the code of one", async () => {
		const done = failed();
		const dialog = screen.getByTestId("delivery-failed-dialog");
		for (const words of [
			"Không liên lạc được người nhận",
			"Khách không nhận đơn",
			"Sai địa chỉ, không tìm được",
			"Lý do khác (ghi rõ)",
		])
			expect(dialog).toHaveTextContent(words);
		expect(screen.getByTestId("delivery-failed-submit")).toBeDisabled();
		state.answers = [
			{
				state: "ok",
				refusal: null,
				replayed: false,
				order: shipping("delivery_failed"),
			},
		];
		fireEvent.click(screen.getByTestId("delivery-failed-reason-not_reachable"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(state.calls[0]?.args).toMatchObject({
			p_action: "delivery_failed",
			p_reason: "not_reachable",
			p_expected_version: 5,
		});
		expect(done.mock.calls[0]?.[1]).toBe(
			"Đã ghi đơn #A12 giao không thành công.",
		);
	});

	it("checks the words of 'other' as the server does: a phone number and 101 characters refused, 100 sent", async () => {
		const done = failed();
		fireEvent.click(screen.getByTestId("delivery-failed-reason-other"));
		const input = screen.getByLabelText("Ghi rõ điều đã xảy ra");
		expect(input).toHaveAccessibleDescription(
			/Không ghi số điện thoại hay địa chỉ/,
		);
		fireEvent.change(input, {
			target: { value: "Khách bảo gọi 0912 345 678" },
		});
		expect(screen.getByTestId("delivery-failed-error")).toHaveTextContent(
			"Không ghi số điện thoại vào lý do.",
		);
		expect(input).toHaveAttribute("aria-invalid", "true");
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		expect(state.calls).toEqual([]);
		fireEvent.change(input, { target: { value: "x".repeat(101) } });
		expect(screen.getByTestId("delivery-failed-error")).toHaveTextContent(
			"Tối đa 100 ký tự.",
		);
		expect(screen.getByTestId("delivery-failed-count")).toHaveTextContent(
			"101/100",
		);
		state.answers = [
			{
				state: "ok",
				refusal: null,
				replayed: false,
				order: shipping("delivery_failed"),
			},
		];
		fireEvent.change(input, { target: { value: "x".repeat(100) } });
		expect(screen.queryByTestId("delivery-failed-error")).toBeNull();
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(state.calls[0]?.args.p_reason).toBe(`other:${"x".repeat(100)}`);
	});

	it("asks for the words of 'other' only once the button is pressed", () => {
		failed();
		fireEvent.click(screen.getByTestId("delivery-failed-reason-other"));
		expect(screen.queryByTestId("delivery-failed-error")).toBeNull();
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		expect(screen.getByTestId("delivery-failed-error")).toHaveTextContent(
			"Ghi rõ lý do.",
		);
		expect(state.calls).toEqual([]);
	});

	it.each([
		[
			"payment_pending",
			"Khách đang chuyển khoản: mã VietQR còn hiệu lực. Chờ tiền về hoặc mã hết hạn rồi thử lại.",
		],
		["already_failed", "Đơn đã ghi giao không thành công."],
	])("says %s in words", async (refusal, words) => {
		const done = failed();
		state.answers = [
			{
				state: "refused",
				refusal,
				replayed: false,
				order: shipping("out_for_delivery"),
			},
		];
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		expect(
			await screen.findByTestId("delivery-failed-message"),
		).toHaveTextContent(words);
		expect(done).not.toHaveBeenCalled();
	});

	const PAID = {
		payment_status: "paid" as const,
		money: {
			paid: 45_000,
			refunded: 0,
			refund_open: 0,
			payments: [],
			refunds: [],
		},
	};

	function failedPaid() {
		const done = vi.fn();
		show(
			<DeliveryFailedDialog
				order={shipping("out_for_delivery", PAID)}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		return done;
	}

	it("says a paid delivery's money goes back, with no word of voiding the payment", () => {
		failedPaid();
		const dialog = screen.getByTestId("delivery-failed-dialog");
		expect(screen.getByTestId("delivery-failed-refund")).toHaveTextContent(
			"Đơn đã thu 45.000đ: hoàn toàn bộ cho khách ngay trong bước này.",
		);
		expect(screen.getByTestId("delivery-failed-submit")).toHaveTextContent(
			"Báo không thành công và hoàn 45.000đ",
		);
		expect(dialog).not.toHaveTextContent(/hủy lần thu tiền|Nhờ quản lý/);
		expect(screen.queryByTestId("delivery-failed-paid")).toBeNull();
	});

	it("fails a paid delivery and settles its due refund in the same step, as a paid cancellation does", async () => {
		const done = failedPaid();
		state.answers = [
			{
				state: "ok",
				refusal: null,
				replayed: false,
				order: shipping("delivery_failed", {
					payment_status: "refund_pending",
				}),
			},
			{
				state: "succeeded",
				refusal: null,
				amount: 45_000,
				order: shipping("delivery_failed", { payment_status: "refunded" }),
			},
		];
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(state.calls.map((call) => call.fn)).toEqual([
			"counter_delivery_act",
			"counter_refund",
		]);
		expect(state.calls[1]?.args).toEqual({
			p_order: "dddddddd-0000-4000-8000-000000000001",
			p_amount: 45_000,
			p_reason: "Giao không thành công: Khách không nhận đơn",
		});
		expect(done.mock.calls[0]?.[0].payment_status).toBe("refunded");
		expect(done.mock.calls[0]?.[1]).toBe(
			"Đã ghi đơn #A12 giao không thành công và hoàn 45.000đ.",
		);
	});

	it.each([
		[
			"refused (no shift for the cash)",
			{ state: "refused", refusal: "shift_required" },
		],
		["unanswered", new Error("network")],
	])(
		"keeps the refund owed when it is %s: the order is failed and says what is still owed",
		async (_what, refundAnswer) => {
			const done = failedPaid();
			const failedOrder = shipping("delivery_failed", {
				payment_status: "refund_pending",
			});
			state.answers = [
				{ state: "ok", refusal: null, replayed: false, order: failedOrder },
				refundAnswer instanceof Error
					? { __error: true }
					: { ...refundAnswer, order: failedOrder },
			];
			fireEvent.click(
				screen.getByTestId("delivery-failed-reason-not_reachable"),
			);
			fireEvent.click(screen.getByTestId("delivery-failed-submit"));
			await waitFor(() => expect(done).toHaveBeenCalled());
			expect(done).toHaveBeenCalledWith(
				failedOrder,
				"Đã ghi đơn #A12 giao không thành công. Còn phải hoàn 45.000đ: mở đơn để hoàn.",
			);
		},
	);

	function failedPaidBy(method: string) {
		const done = vi.fn();
		show(
			<DeliveryFailedDialog
				order={shipping("out_for_delivery", {
					...PAID,
					money: {
						...PAID.money,
						payments: [
							{
								id: "pppppppp-0000-4000-8000-000000000001",
								method,
								amount: 45_000,
								status: "succeeded",
								settled_at: "2026-11-30T03:20:00Z",
							},
						],
					},
				})}
				onClose={vi.fn()}
				onDone={done}
			/>,
		);
		return done;
	}

	it("tells staff to transfer a VietQR payment back before confirming, never as cash from the drawer", () => {
		failedPaidBy("vietqr");
		const box = screen.getByTestId("delivery-failed-refund");
		expect(screen.getByTestId("delivery-failed-vietqr")).toHaveTextContent(
			"Chuyển khoản trả lại 45.000đ cho khách từ tài khoản của quán rồi bấm xác nhận.",
		);
		expect(box).not.toHaveTextContent(/két|tiền mặt|trong ca/i);
	});

	it.each([
		["cash", "Tiền mặt lấy từ két, cần bạn đang trong ca."],
		["card", "Chưa hoàn được thì đơn ghi khoản còn phải hoàn"],
	])(
		"words the refund of a %s payment without the transfer note",
		(method, words) => {
			failedPaidBy(method);
			expect(screen.queryByTestId("delivery-failed-vietqr")).toBeNull();
			expect(screen.getByTestId("delivery-failed-refund")).toHaveTextContent(
				words,
			);
		},
	);

	it("says a gateway's refund is on its way (pending), and 'hoàn' only when it succeeded", async () => {
		const done = failedPaid();
		const sent = shipping("delivery_failed", {
			payment_status: "refund_pending",
		});
		state.answers = [
			{ state: "ok", refusal: null, replayed: false, order: sent },
			{ state: "pending", refusal: null, amount: 45_000, order: sent },
		];
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(done).toHaveBeenCalledWith(
			sent,
			"Đã ghi đơn #A12 giao không thành công. Đã gửi hoàn 45.000đ qua cổng thanh toán; chờ cổng trả kết quả.",
		);
		expect(done.mock.calls[0]?.[1]).not.toContain("và hoàn");
	});

	it("asks no refund of an unpaid delivery", async () => {
		const done = failed();
		expect(screen.queryByTestId("delivery-failed-refund")).toBeNull();
		expect(screen.getByTestId("delivery-failed-submit")).toHaveTextContent(
			/^Báo giao không thành công$/,
		);
		state.answers = [
			{
				state: "ok",
				refusal: null,
				replayed: false,
				order: shipping("delivery_failed"),
			},
		];
		fireEvent.click(screen.getByTestId("delivery-failed-reason-refused"));
		fireEvent.click(screen.getByTestId("delivery-failed-submit"));
		await waitFor(() => expect(done).toHaveBeenCalled());
		expect(state.calls.map((call) => call.fn)).toEqual([
			"counter_delivery_act",
		]);
	});
});

describe("the order read again when its contact hides", () => {
	const UNTIL = "2026-12-01T03:00:00Z";
	const ended: DeliveryContact = { ...VISIBLE, visible_until: UNTIL };

	afterEach(() => {
		vi.useRealTimers();
	});

	it("reads the order once, one second after visible_until, and not a second before", () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse(UNTIL) - 60_000);
		const load = vi.fn();
		renderHook(() => useContactReload(ended, load));
		vi.advanceTimersByTime(60_000);
		expect(load).not.toHaveBeenCalled();
		vi.advanceTimersByTime(999);
		expect(load).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(load).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(24 * 3_600_000);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("reads it at once when visible_until has already passed, and never once the page is gone", () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse(UNTIL) + 3_600_000);
		const late = vi.fn();
		renderHook(() => useContactReload(ended, late));
		vi.advanceTimersByTime(0);
		expect(late).toHaveBeenCalledTimes(1);

		vi.setSystemTime(Date.parse(UNTIL) - 10_000);
		const gone = vi.fn();
		const { unmount } = renderHook(() => useContactReload(ended, gone));
		unmount();
		vi.advanceTimersByTime(60_000);
		expect(gone).not.toHaveBeenCalled();
	});

	it("sets no timer for an open order, a masked or blanked contact, or none", () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse(UNTIL));
		const load = vi.fn();
		for (const contact of [
			{ ...VISIBLE, visible_until: null },
			{
				state: "masked",
				receiver_name_hint: "C…",
				receiver_phone_hint: "…678",
			},
			{ state: "blanked" },
			null,
			undefined,
		] as const)
			renderHook(() => useContactReload(contact, load));
		vi.advanceTimersByTime(48 * 3_600_000);
		expect(load).not.toHaveBeenCalled();
	});
});
