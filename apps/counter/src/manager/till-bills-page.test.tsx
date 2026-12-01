import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { TillBillItem } from "../orders/till-bill";
import { tillBillItemOf as itemOf } from "../test/board-fixture";
import { CheckDialog, FixDialog, TillBillsPage } from "./till-bills-page";

// counter:component/till-bills (ADR-079, Design 1 screens 12 to 14): Quản lý → "Hóa đơn cần đối chiếu".
// - use case: the open bills after the nightly sync, as cards on a phone and a table on a tablet (both drawn, one shown
//   by the width), each with its state, the number typed, the totals, who typed it and the actions; the filters with
//   their counts ask the server again; the empty states; the last sync's time or that there was none; after a missed
//   night the bills still waiting for the sync are on no filter and in no count (operations.md);
// - roles: the database's 42501 for someone who is not a manager of the store is said, never a list;
// - "Sửa số hóa đơn": what was typed and why it did not match, the bill's photo (a 60-second signed link, enlarged on a
//   tap; removed after 30 days said), the suggestions of the synced data (the first chosen and its number filled, any
//   other number typed by hand), the number checked before the call (empty, letters, zeros only), the answers (matched
//   or another state, bill_no_taken, a conflict reloads), the call with the bill's version;
// - "Đã kiểm tra": the note (required, 200 and 201 characters, a phone number), the stamps' choices by state (left,
//   credited, taken back), the answers (checked, own_bill, already_checked);
// - error guessing (security): a note or a name with markup is shown as text.

const MARKUP = `<img src=x onerror="alert(1)">`;

const state = vi.hoisted(() => {
	const shared = {
		answers: new Map<string, unknown[]>(),
		calls: [] as { fn: string; args: Record<string, unknown> }[],
		toasts: [] as string[],
		signed: [] as { bucket: string; path: string; seconds: number }[],
	};
	const client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			shared.calls.push({ fn, args });
			const queue = shared.answers.get(fn) ?? [];
			const next = queue.length > 1 ? queue.shift() : queue[0];
			if (
				next !== undefined &&
				next !== null &&
				typeof next === "object" &&
				"__error" in next
			)
				return {
					data: null,
					error: (next as { __error: { code?: string; message: string } })
						.__error,
				};
			return { data: next ?? null, error: null };
		},
		storage: {
			from: (bucket: string) => ({
				createSignedUrl: async (path: string, seconds: number) => {
					shared.signed.push({ bucket, path, seconds });
					return {
						data: { signedUrl: "https://storage.example.com/signed" },
						error: null,
					};
				},
			}),
		},
	};
	return Object.assign(shared, { client });
});

vi.mock("../lib/session", () => ({
	// one client for the whole session, as the app's provider keeps it
	useSession: () => ({ client: state.client }),
	useMember: () => ({
		member: {
			display_name: "Quản lý mẫu",
			role: "manager",
			stores: [],
			store_ids: ["s"],
			tenant_id: "t",
		},
		userId: "m1",
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s", name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));

const COUNTS = { open: 2, checked: 5, matched: 41, pending: 0 };

function queueOf(
	items: readonly TillBillItem[],
	counts = COUNTS,
	lastSync: string | null = "2026-11-30T19:10:00Z",
) {
	return {
		store_id: "s",
		state: "open",
		counts,
		last_sync_at: lastSync,
		items,
	};
}

const differing = itemOf({
	id: "bbbbbbbb-0000-4000-8000-000000000031",
	order: { ...itemOf().order, id: "o31", display_no: "#031", type: "takeaway" },
	bill_no: "001241",
	match_state: "amount_differs",
	difference_reason: "ipos_price_stale",
	stamps: { card: "phone", member: false, state: "not_member", stamps: 0 },
	invoice: {
		id: "i1",
		receipt_no: "1241",
		net_amount: 85_000,
		status: "completed",
		sold_at: "2026-11-30T08:40:00Z",
		difference: -10_000,
	},
});

function wrap(node: ReactNode) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>{node}</MemoryRouter>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	state.answers = new Map();
	state.calls = [];
	state.toasts = [];
	state.signed = [];
});
afterEach(cleanup);

describe("the list", () => {
	it("shows the open bills as cards and as a table, with the last sync and the counts", async () => {
		state.answers.set("manager_till_bill_queue", [
			queueOf([itemOf(), differing]),
		]);
		wrap(<TillBillsPage />);
		expect((await screen.findByTestId("till-bills-lead")).textContent).toBe(
			"So với dữ liệu iPOS đồng bộ lúc 01/12 02:10. Sửa số nếu gõ nhầm; nếu đã xem và không cần sửa, bấm Đã kiểm tra.",
		);
		expect(
			within(screen.getByTestId("till-bills-filter"))
				.getAllByRole("button")
				.map((chip) => chip.textContent),
		).toEqual(["Cần xem · 2", "Đã kiểm tra · 5", "Khớp · 41"]);
		const cards = screen.getAllByTestId("till-bill-row");
		const rows = screen.getAllByTestId("till-bill-tr");
		expect(cards).toHaveLength(2);
		expect(rows).toHaveLength(2);
		expect(screen.getByTestId("till-bills-list").className).toContain(
			"md:hidden",
		);
		expect(screen.getByTestId("till-bills-table").className).toContain(
			"md:block",
		);
		const first = cards[0] as HTMLElement;
		expect(within(first).getByTestId("till-bill-order").textContent).toBe(
			"Giao hàng #027",
		);
		expect(
			within(first).getByTestId("till-bill-order").getAttribute("href"),
		).toBe("/don/oooooooo-0000-4000-8000-000000000027");
		expect(within(first).getByTestId("till-bill-state").textContent).toBe(
			"Không thấy trên iPOS",
		);
		expect(within(first).getByTestId("till-bill-typed").textContent).toBe(
			"#001234",
		);
		expect(within(first).getByTestId("till-bill-ipos").textContent).toBe("—");
		expect(first.textContent).toContain(
			"Có ảnh bill · khách thành viên: dấu chờ đối chiếu",
		);
		const second = cards[1] as HTMLElement;
		expect(within(second).getByTestId("till-bill-ipos").textContent).toBe(
			"85.000đ (−10.000đ)",
		);
		expect(
			within(second).getByTestId("till-bill-fix").getAttribute("aria-label"),
		).toBe("Sửa số hóa đơn của Mang đi #031");
		expect(
			within(second).getByTestId("till-bill-check").getAttribute("aria-label"),
		).toBe("Đã kiểm tra · Mang đi #031");
		const header = screen
			.getAllByRole("columnheader")
			.map((cell) => cell.textContent);
		expect(header).toEqual([
			"Đơn",
			"Số HĐ đã nhập",
			"Tổng đơn",
			"Tổng trên iPOS",
			"Người nhập",
			"Việc cần làm",
		]);
		expect(state.calls[0]).toEqual({
			fn: "manager_till_bill_queue",
			args: { p_store: "s", p_state: "open" },
		});
	});

	it("asks the server again for another filter and says when it holds none", async () => {
		state.answers.set("manager_till_bill_queue", [
			queueOf([itemOf()]),
			queueOf([], COUNTS, null),
		]);
		wrap(<TillBillsPage />);
		await screen.findByTestId("till-bills-list");
		fireEvent.click(screen.getByRole("button", { name: "Khớp · 41" }));
		expect((await screen.findByTestId("till-bills-empty")).textContent).toBe(
			"Chưa có hóa đơn nào khớp.",
		);
		expect(state.calls.at(-1)?.args).toEqual({
			p_store: "s",
			p_state: "matched",
		});
		expect(screen.getByTestId("till-bills-lead").textContent).toContain(
			"Chưa có lần đồng bộ iPOS nào.",
		);
	});

	it("after a missed night shows no waiting bill and no count of them, only the store's last sync (operations.md)", async () => {
		state.answers.set("manager_till_bill_queue", [
			queueOf([], { open: 0, checked: 0, matched: 0, pending: 2 }),
		]);
		wrap(<TillBillsPage />);
		expect((await screen.findByTestId("till-bills-empty")).textContent).toBe(
			"Không có hóa đơn nào cần xem.",
		);
		expect(
			within(screen.getByTestId("till-bills-filter"))
				.getAllByRole("button")
				.map((chip) => chip.textContent),
		).toEqual(["Cần xem · 0", "Đã kiểm tra · 0", "Khớp · 0"]);
		expect(screen.queryByText(/Chờ đồng bộ/)).toBeNull();
		expect(screen.queryByTestId("till-bill-row")).toBeNull();
		expect(screen.getByTestId("till-bills-lead").textContent).toContain(
			"So với dữ liệu iPOS đồng bộ lúc 01/12 02:10.",
		);
		expect(
			state.calls.map((call) => call.args.p_state as string),
		).not.toContain("pending");
	});

	it("offers only 'Sửa số hóa đơn' on a matched or checked bill", async () => {
		state.answers.set("manager_till_bill_queue", [
			queueOf([
				itemOf({
					match_state: "checked",
					checked_state: "voided",
					checked: {
						by: "m",
						name: MARKUP,
						at: "2026-12-01T01:30:00Z",
						note: MARKUP,
					},
				}),
				itemOf({ id: "b2", match_state: "matched" }),
			]),
		]);
		wrap(<TillBillsPage />);
		const cards = await screen.findAllByTestId("till-bill-row");
		expect(
			within(cards[0] as HTMLElement).getByTestId("till-bill-state")
				.textContent,
		).toBe("Bill đã hủy trên iPOS");
		expect(
			within(cards[0] as HTMLElement).queryByTestId("till-bill-check"),
		).toBeNull();
		expect(
			within(cards[0] as HTMLElement).getByTestId("till-bill-fix"),
		).toBeTruthy();
		expect(cards[0]?.textContent).toContain(`Đã kiểm tra: ${MARKUP}`);
		expect(document.querySelector("img")).toBeNull();
		expect(
			within(cards[1] as HTMLElement).queryByTestId("till-bill-fix"),
		).toBeNull();
	});

	it.each([
		[{ code: "42501", message: "denied" }, catalogs.vi["manager.only"]],
		[{ message: "Failed to fetch" }, catalogs.vi["common.network"]],
	])(
		"says a refusal or a lost answer %j instead of a list",
		async (error, words) => {
			state.answers.set("manager_till_bill_queue", [{ __error: error }]);
			wrap(<TillBillsPage />);
			expect((await screen.findByTestId("till-bills-failed")).textContent).toBe(
				words,
			);
			expect(screen.queryByTestId("till-bill-row")).toBeNull();
		},
	);
});

describe("Sửa số hóa đơn", () => {
	const candidates = {
		bill: itemOf(),
		window: { from: "2026-11-30T06:57:00Z", to: "2026-11-30T07:42:00Z" },
		source: "Mini App",
		candidates: [
			{
				invoice_id: "i43",
				receipt_no: "001243",
				sold_at: "2026-11-30T07:10:00Z",
				net_amount: 75_000,
				source_name: "Mini App",
				linked_here: false,
			},
		],
	};

	function fix(item: TillBillItem = itemOf()) {
		const done: { message: string; asMessage?: boolean | undefined }[] = [];
		wrap(
			<FixDialog
				item={item}
				onClose={() => undefined}
				onDone={(message, asMessage) => done.push({ message, asMessage })}
			/>,
		);
		return done;
	}

	it("says what was typed and why, shows the photo, and fills the first suggestion", async () => {
		state.answers.set("manager_till_bill_candidates", [candidates]);
		state.answers.set("manager_till_bill_photo", [
			{
				state: "ok",
				refusal: null,
				photo: {
					bucket: "ops-brand-1",
					path: "t/s/till-bill/o/x.jpg",
					hash: "h",
					signed_seconds: 60,
				},
			},
		]);
		fix();
		expect(screen.getByTestId("till-fix-lead").textContent).toBe(
			"Đã nhập #001234 · tổng đơn 75.000đ · Thu ngân mẫu, 30/11 14:12. Số này không có trong dữ liệu iPOS của ngày 30/11.",
		);
		const candidate = await screen.findByTestId("till-fix-candidate");
		expect((candidate as HTMLInputElement).checked).toBe(true);
		expect(candidate.closest("label")?.textContent).toBe(
			"#001243 · 14:10 · 75.000đMini App",
		);
		expect(
			(screen.getByTestId("till-fix-number") as HTMLInputElement).value,
		).toBe("001243");
		expect(screen.getByTestId("till-fix-candidates").textContent).toContain(
			"Bill cùng tổng, nguồn Mini App, từ 13:57 đến 14:42 ngày 30/11, chưa gắn đơn nào.",
		);
		const photo = await screen.findByAltText("Ảnh bill của đơn Giao hàng #027");
		expect(photo.getAttribute("src")).toBe(
			"https://storage.example.com/signed",
		);
		expect(state.signed).toEqual([
			{ bucket: "ops-brand-1", path: "t/s/till-bill/o/x.jpg", seconds: 60 },
		]);
		fireEvent.click(screen.getByTestId("till-bill-photo-toggle"));
		expect(screen.getByTestId("till-bill-photo-large")).toBeTruthy();
		expect(
			screen
				.getByTestId("till-bill-photo-toggle")
				.getAttribute("aria-expanded"),
		).toBe("true");
	});

	it("says a bill another earn holds, and marks a suggestion that already earned (review fix 8)", async () => {
		state.answers.set("manager_till_bill_candidates", [
			{
				...candidates,
				candidates: [
					{ ...candidates.candidates[0], earned_elsewhere: true },
					{
						invoice_id: "i44",
						receipt_no: "001244",
						sold_at: "2026-11-30T07:12:00Z",
						net_amount: 75_000,
						source_name: "Mini App",
						linked_here: false,
						earned_elsewhere: false,
					},
				],
			},
		]);
		fix(itemOf({ photo: false, match_state: "earned_elsewhere" }));
		expect(screen.getByTestId("till-fix-lead").textContent).toBe(
			"Đã nhập #001234 · tổng đơn 75.000đ · Thu ngân mẫu, 30/11 14:12. Đơn đã tích dấu, và bill này cũng đã tích dấu theo cách khác (quét mã thành viên hoặc hóa đơn có số điện thoại). Thu hồi dấu của đơn nếu trùng.",
		);
		const [first, second] = await screen.findAllByTestId("till-fix-candidate");
		expect(first?.closest("label")?.textContent).toBe(
			"#001243 · 14:10 · 75.000đđã tích dấu theo cách khácMini App",
		);
		expect(second?.closest("label")?.textContent).toBe(
			"#001244 · 14:12 · 75.000đMini App",
		);
		expect(screen.getAllByTestId("till-fix-candidate-earned")).toHaveLength(1);
	});

	it("says a photo deleted after 30 days, and suggestions that did not load", async () => {
		state.answers.set("manager_till_bill_candidates", [
			{ __error: { message: "Failed to fetch" } },
		]);
		fix(itemOf({ photo: false, photo_removed: true }));
		expect(screen.getByTestId("till-bill-photo").textContent).toBe(
			"Ảnh bill đã tự xóa sau 30 ngày.",
		);
		expect(
			(await screen.findByTestId("till-fix-candidates")).textContent,
		).toContain("Chưa tải được gợi ý. Nhập số bên dưới.");
		await waitFor(() =>
			expect(screen.getByTestId("till-fix-candidates").textContent).toContain(
				"Chưa tải được gợi ý",
			),
		);
	});

	it.each([
		["", "Nhập số hóa đơn đúng."],
		["12a", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
		["000", "Chỉ nhập chữ số (1 đến 20 số), không phải toàn số 0."],
	])("refuses the number %j before any call", async (value, words) => {
		state.answers.set("manager_till_bill_candidates", [
			{ ...candidates, candidates: [] },
		]);
		fix();
		expect(
			(await screen.findByTestId("till-fix-candidates")).textContent,
		).toContain("Không có bill nào cùng tổng trong khoảng giờ này.");
		fireEvent.change(screen.getByTestId("till-fix-number"), {
			target: { value },
		});
		fireEvent.click(screen.getByTestId("till-fix-submit"));
		expect(screen.getByTestId("till-fix-error").textContent).toBe(words);
		expect(
			state.calls.some((call) => call.fn === "manager_fix_till_bill"),
		).toBe(false);
	});

	it("sends the number with the bill's version and says the match", async () => {
		state.answers.set("manager_till_bill_candidates", [candidates]);
		state.answers.set("manager_fix_till_bill", [
			{
				state: "fixed",
				refusal: null,
				replayed: false,
				bill: itemOf({ match_state: "matched", bill_no: "001243" }),
			},
		]);
		const done = fix(itemOf({ photo: false }));
		await screen.findByTestId("till-fix-candidate");
		// typing another number chooses "Nhập số khác"
		fireEvent.change(screen.getByTestId("till-fix-number"), {
			target: { value: "001299" },
		});
		expect(
			(screen.getByTestId("till-fix-other") as HTMLInputElement).checked,
		).toBe(true);
		fireEvent.change(screen.getByTestId("till-fix-number"), {
			target: { value: "001243" },
		});
		expect(
			(screen.getByTestId("till-fix-candidate") as HTMLInputElement).checked,
		).toBe(true);
		fireEvent.click(screen.getByTestId("till-fix-submit"));
		await waitFor(() => expect(done).toHaveLength(1));
		expect(
			state.calls.find((call) => call.fn === "manager_fix_till_bill")?.args,
		).toEqual({
			p_bill: "bbbbbbbb-0000-4000-8000-000000000001",
			p_bill_no: "001243",
			p_expected_version: 2,
		});
		expect(done[0]).toEqual({
			message: "Đã sửa số của Giao hàng #027: khớp với iPOS.",
			asMessage: undefined,
		});
	});

	it.each([
		[
			{
				state: "fixed",
				refusal: null,
				replayed: false,
				bill: itemOf({ match_state: "amount_differs" }),
			},
			"done",
			"Đã sửa số của Giao hàng #027: Tổng khác.",
		],
		[
			{
				state: "refused",
				refusal: "bill_no_taken",
				replayed: false,
				taken_by: { order_id: "x", display_no: "#030", type: "delivery" },
				bill: itemOf(),
			},
			"message",
			"Số 001243 đã gắn với đơn #030.",
		],
		[
			{
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				bill: itemOf(),
			},
			"page",
			"Hóa đơn vừa được sửa ở máy khác. Danh sách đã tải lại.",
		],
		// review fix 8: one sale, one earn
		[
			{
				state: "refused",
				refusal: "bill_earned_elsewhere",
				replayed: false,
				bill: itemOf(),
			},
			"message",
			"Bill 001243 đã tích dấu theo cách khác. Bấm Đã kiểm tra và thu hồi dấu của đơn trước, rồi mới sửa sang số này.",
		],
	])("answers %j", async (answer, where, words) => {
		state.answers.set("manager_till_bill_candidates", [candidates]);
		state.answers.set("manager_fix_till_bill", [answer]);
		const done = fix(itemOf({ photo: false }));
		await screen.findByTestId("till-fix-candidate");
		fireEvent.click(screen.getByTestId("till-fix-submit"));
		if (where === "message") {
			expect((await screen.findByTestId("till-fix-message")).textContent).toBe(
				words,
			);
			expect(done).toEqual([]);
		} else {
			await waitFor(() => expect(done).toHaveLength(1));
			expect(done[0]?.message).toBe(words);
			expect(done[0]?.asMessage).toBe(where === "page" ? true : undefined);
		}
	});
});

describe("Đã kiểm tra", () => {
	function check(item: TillBillItem = itemOf()) {
		const done: { message: string; asMessage?: boolean | undefined }[] = [];
		wrap(
			<CheckDialog
				item={item}
				onClose={() => undefined}
				onDone={(message, asMessage) => done.push({ message, asMessage })}
			/>,
		);
		return done;
	}

	it.each([
		["", "Ghi ngắn điều đã kiểm tra."],
		["x".repeat(201), "Tối đa 200 ký tự."],
		["Gọi 0912 345 678", "Không ghi số điện thoại vào ghi chú."],
	])("refuses the note %j before any call", (note, words) => {
		check();
		fireEvent.change(screen.getByTestId("till-check-note"), {
			target: { value: note },
		});
		fireEvent.click(screen.getByTestId("till-check-submit"));
		expect(screen.getByTestId("till-check-error").textContent).toBe(words);
		expect(state.calls).toEqual([]);
	});

	it("leaves a member's held stamps by default, credits them when chosen, and sends a note of 200", async () => {
		state.answers.set("manager_check_till_bill", [
			{
				state: "checked",
				refusal: null,
				replayed: false,
				bill: itemOf({ match_state: "checked" }),
			},
		]);
		const done = check();
		const stamps = screen.getByTestId("till-check-stamps");
		expect(within(stamps).getAllByRole("radio")).toHaveLength(3);
		expect(
			(screen.getByTestId("till-check-stamps-keep") as HTMLInputElement)
				.checked,
		).toBe(true);
		fireEvent.click(screen.getByTestId("till-check-stamps-confirm"));
		fireEvent.change(screen.getByTestId("till-check-note"), {
			target: { value: "n".repeat(200) },
		});
		fireEvent.click(screen.getByTestId("till-check-submit"));
		await waitFor(() => expect(done).toHaveLength(1));
		expect(state.calls[0]).toEqual({
			fn: "manager_check_till_bill",
			args: {
				p_bill: "bbbbbbbb-0000-4000-8000-000000000001",
				p_note: "n".repeat(200),
				p_stamps: "confirm",
				p_expected_version: 2,
			},
		});
		expect(done[0]?.message).toBe("Đã đánh dấu Giao hàng #027 đã kiểm tra.");
	});

	it("offers no stamps' choice for a visitor, and sends none", async () => {
		state.answers.set("manager_check_till_bill", [
			{ state: "checked", refusal: null, replayed: false, bill: differing },
		]);
		const done = check(differing);
		expect(screen.queryByTestId("till-check-stamps")).toBeNull();
		fireEvent.change(screen.getByTestId("till-check-note"), {
			target: { value: "Đã sửa giá iPOS" },
		});
		fireEvent.click(screen.getByTestId("till-check-submit"));
		await waitFor(() => expect(done).toHaveLength(1));
		expect(state.calls[0]?.args.p_stamps).toBeNull();
	});

	it.each([
		[
			"own_bill",
			"message",
			"Bạn đã nhập hóa đơn này: nhờ quản lý khác hoặc chủ quán cộng dấu.",
		],
		[
			"stamps_reversed",
			"message",
			"Dấu đã thu hồi trước đó, không cộng lại được.",
		],
		["already_checked", "page", "Hóa đơn này đã được kiểm tra."],
		["nothing_to_check", "page", "Hóa đơn này không còn cần kiểm tra."],
	])("words the refusal %s", async (refusal, where, words) => {
		state.answers.set("manager_check_till_bill", [
			{ state: "refused", refusal, replayed: false, bill: itemOf() },
		]);
		const done = check();
		fireEvent.change(screen.getByTestId("till-check-note"), {
			target: { value: "Đã xem" },
		});
		fireEvent.click(screen.getByTestId("till-check-submit"));
		if (where === "message") {
			expect(
				(await screen.findByTestId("till-check-message")).textContent,
			).toBe(words);
		} else {
			await waitFor(() =>
				expect(done).toEqual([{ message: words, asMessage: true }]),
			);
		}
	});
});
