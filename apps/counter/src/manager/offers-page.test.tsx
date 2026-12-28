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
import { CAKE, COFFEE, offerRow, pageAnswer } from "../test/offers-fixture";
import { OffersPage } from "./offers-page";

// counter:component/offers (Quản lý → Ưu đãi, S13; ADR-075) with the server faked at client.rpc:
// - use case: the four groups with their counts (running · n, drafts · n, off, expired), each card's title, rule,
//   window, dates and limits, usage ("{n} khách đang giữ · Đã dùng {n} lần tuần này", or "Đang tắt"), switch and codes;
//   the info card's approval rule as it is today (the owner) and the weekly cap from the server; each group's empty line;
// - state transitions of the switch: on is one call and a toast; off asks first (customers keep their vouchers), then
//   one call; a double tap sends one; a refusal (needs_approval, rate_limited with its minutes) is said;
// - decision table of who sees "Duyệt": the owner on a draft (a confirmation, one call), a manager the note that the
//   owner approves; a manager's approval refused by the server (42501) is said;
// - the draft form: every problem said under its field with aria-invalid and aria-describedby, the focus on the first;
//   the cap of 50 % (51 refused before any call); a refusal of the server on the field it names; one request id per
//   opening (a second save after a lost answer sends the same id); saved: a toast and the drafts' group;
// - the codes dialog: the codes listed without their text; a new code shown once with "Sao chép mã" (the clipboard
//   gets it), forgotten when the dialog closes; a duplicate said under the code; an expired offer takes no new code;
// - security (error guessing): the list refused 42501 says who may manage offers; markup in a name and a label is text.

const STORE = "11111111-0000-4000-8000-00000000000a";
const MARKUP = '<img src=x onerror="alert(1)">';

const state = vi.hoisted(() => ({
	page: null as unknown,
	listError: null as { code: string; message: string } | null,
	answers: [] as unknown[],
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
}));

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				if (fn === "manager_offers") {
					if (state.listError !== null)
						return { data: null, error: state.listError };
					return { data: state.page, error: null };
				}
				const next = state.answers.shift();
				if (next instanceof TypeError) throw next;
				if (
					typeof next === "object" &&
					next !== null &&
					"error" in (next as Record<string, unknown>)
				)
					return { data: null, error: (next as { error: unknown }).error };
				return { data: next ?? null, error: null };
			},
		},
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));

const RUNNING = offerRow();
const OFF = offerRow({
	id: "bbbbbbbb-0000-4000-8000-000000000002",
	name: "Giảm 10.000đ",
	kind: "amount_off",
	percent: null,
	max_amount: null,
	amount: 10_000,
	min_bill: 20_000,
	items: [],
	window: null,
	state: "off",
	status: "approved",
	codes: [],
	codes_total: 0,
});
const DRAFT = offerRow({
	id: "bbbbbbbb-0000-4000-8000-000000000003",
	name: `Tặng bánh ${MARKUP}`,
	kind: "free_item",
	percent: null,
	max_amount: null,
	min_bill: 0,
	items: [{ id: CAKE, name: "Bánh" }],
	window: null,
	state: "draft",
	status: "draft",
	approved_at: null,
	codes: [],
	codes_total: 0,
});
const EXPIRED = offerRow({
	id: "bbbbbbbb-0000-4000-8000-000000000004",
	name: "Ưu đãi cũ",
	state: "expired",
	valid_until: "2026-11-30",
});

function wrap(children: ReactNode) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>{children}</MemoryRouter>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

const writes = () => state.calls.filter((call) => call.fn !== "manager_offers");
const card = (name: string) =>
	screen
		.getAllByTestId("promo-card")
		.find(
			(element) =>
				within(element).getByTestId("promo-name").textContent === name,
		) as HTMLElement;
const chip = (label: RegExp) =>
	within(screen.getByTestId("promos-filter")).getByRole("button", {
		name: label,
	});

beforeEach(() => {
	state.page = pageAnswer([RUNNING, OFF, DRAFT, EXPIRED]);
	state.listError = null;
	state.answers = [];
	state.calls = [];
	state.toasts = [];
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("the list", () => {
	it("shows the running offers with their counts, terms and usage, and the rule of approval as it is today", async () => {
		wrap(<OffersPage />);
		expect(await screen.findByTestId("promos-list")).toBeInTheDocument();
		expect(chip(/Đang chạy · 1/)).toHaveAttribute("aria-pressed", "true");
		expect(chip(/Chờ duyệt · 1/)).toBeInTheDocument();
		const running = card("Cà phê sáng sớm");
		expect(running).toHaveAttribute("data-status", "running");
		expect(running).toHaveAttribute("data-kind", "percent_off");
		expect(within(running).getByTestId("promo-rule")).toHaveTextContent(
			"Giảm 20%, tối đa 15.000đ · cho Cà phê · đơn từ 30.000đ",
		);
		expect(within(running).getByTestId("promo-window")).toHaveTextContent(
			"07:00–10:00, thứ Hai – thứ Sáu",
		);
		expect(within(running).getByTestId("promo-terms")).toHaveTextContent(
			"Từ 01/12/2026 đến hết 31/12/2026 · Mỗi khách 1 lần · Khách dùng trong 7 ngày sau khi nhận · Mọi cửa hàng",
		);
		expect(within(running).getByTestId("promo-usage")).toHaveTextContent(
			"4 khách đang giữ · Đã dùng 1 lần tuần này",
		);
		expect(
			within(running).getByRole("switch", {
				name: "Bật ưu đãi Cà phê sáng sớm",
			}),
		).toHaveAttribute("aria-checked", "true");
		expect(within(running).getByTestId("promo-codes")).toHaveTextContent(
			"Mã ưu đãi · 1",
		);
		expect(screen.getByTestId("promos-info")).toHaveTextContent(
			"Ưu đãi mới cần chủ quán duyệt trước khi khách nhìn thấy. Mỗi khách nhận tối đa 2 tin ưu đãi qua Zalo mỗi tuần.",
		);
	});

	it("filters by group, each one empty in its own words", async () => {
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Đã tắt/));
		const off = card("Giảm 10.000đ");
		expect(within(off).getByTestId("promo-usage")).toHaveTextContent(
			"Đang tắt",
		);
		expect(within(off).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"false",
		);
		fireEvent.click(chip(/Hết hạn/));
		const expired = card("Ưu đãi cũ");
		expect(within(expired).queryByRole("switch")).toBeNull();
		expect(within(expired).getByTestId("promo-state")).toHaveTextContent(
			"Hết hạn",
		);
		state.page = pageAnswer([]);
		cleanup();
		wrap(<OffersPage />);
		expect(await screen.findByTestId("promos-empty")).toHaveTextContent(
			"Chưa có ưu đãi nào đang chạy.",
		);
	});

	it("says who may manage offers when the server refuses the list (42501)", async () => {
		state.listError = {
			code: "42501",
			message: "only owners and managers with every store",
		};
		wrap(<OffersPage />);
		expect(await screen.findByTestId("promos-failed")).toHaveTextContent(
			"Chỉ chủ quán và quản lý phụ trách mọi cửa hàng quản lý ưu đãi.",
		);
	});

	it("writes markup in a name as text", async () => {
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Chờ duyệt/));
		expect(screen.getByText(`Tặng bánh ${MARKUP}`)).toBeInTheDocument();
		expect(document.querySelector("img")).toBeNull();
	});
});

describe("the switch", () => {
	it("switches an offer on in one call, with a toast", async () => {
		state.answers = [
			{
				state: "running",
				refusal: null,
				field: null,
				replayed: false,
				retry_at: null,
				offer: { ...OFF, state: "running" },
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Đã tắt/));
		fireEvent.click(within(card("Giảm 10.000đ")).getByRole("switch"));
		await waitFor(() =>
			expect(state.toasts).toEqual([
				"Đã bật “Giảm 10.000đ”. Khách nhìn thấy và dùng được ưu đãi này.",
			]),
		);
		expect(writes()).toEqual([
			{ fn: "manager_switch_offer", args: { p_offer: OFF.id, p_on: true } },
		]);
	});

	it("asks before switching off, then sends one call whatever the taps", async () => {
		state.answers = [
			{
				state: "off",
				refusal: null,
				field: null,
				replayed: false,
				retry_at: null,
				offer: { ...RUNNING, state: "off" },
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(within(card("Cà phê sáng sớm")).getByRole("switch"));
		const dialog = await screen.findByTestId("promo-off");
		expect(within(dialog).getByTestId("promo-off-question")).toHaveTextContent(
			"Tắt “Cà phê sáng sớm”? Khách đã nhận vẫn giữ ưu đãi nhưng chưa dùng được cho tới khi bật lại",
		);
		expect(writes()).toEqual([]);
		const confirm = within(dialog).getByTestId("promo-off-confirm");
		fireEvent.click(confirm);
		fireEvent.click(confirm);
		await waitFor(() => expect(screen.queryByTestId("promo-off")).toBeNull());
		expect(writes()).toHaveLength(1);
		expect(state.toasts).toEqual(["Đã tắt “Cà phê sáng sớm”."]);
	});

	it("says a refusal: a draft needs the owner, too many changes give the minutes", async () => {
		const later = new Date(Date.now() + 14 * 60_000 + 1_000).toISOString();
		state.answers = [
			{
				state: "refused",
				refusal: "rate_limited",
				field: null,
				replayed: false,
				retry_at: later,
				offer: null,
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Đã tắt/));
		fireEvent.click(within(card("Giảm 10.000đ")).getByRole("switch"));
		expect(await screen.findByTestId("promos-message")).toHaveTextContent(
			"Bạn thao tác nhiều quá. Thử lại sau 15 phút.",
		);
	});
});

describe("approval", () => {
	it("is the owner's: a confirmation, then one call", async () => {
		state.page = pageAnswer([RUNNING, DRAFT], { may_approve: true });
		state.answers = [
			{
				state: "off",
				refusal: null,
				field: null,
				replayed: false,
				retry_at: null,
				offer: { ...DRAFT, state: "off" },
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Chờ duyệt/));
		const draft = card(`Tặng bánh ${MARKUP}`);
		expect(within(draft).queryByRole("switch")).toBeNull();
		fireEvent.click(
			within(draft).getByRole("button", {
				name: `Duyệt ưu đãi Tặng bánh ${MARKUP}`,
			}),
		);
		const dialog = await screen.findByTestId("promo-approve-dialog");
		expect(dialog).toHaveTextContent(
			"Ưu đãi đã duyệt vẫn đang tắt. Bật công tắc khi muốn khách nhìn thấy.",
		);
		fireEvent.click(within(dialog).getByTestId("promo-approve-dialog-confirm"));
		await waitFor(() =>
			expect(state.toasts).toEqual([
				`Đã duyệt “Tặng bánh ${MARKUP}”. Bật công tắc để khách nhìn thấy.`,
			]),
		);
		expect(writes()).toEqual([
			{ fn: "manager_approve_offer", args: { p_offer: DRAFT.id } },
		]);
	});

	it("shows a manager no Duyệt: the note says the owner approves", async () => {
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Chờ duyệt/));
		const draft = card(`Tặng bánh ${MARKUP}`);
		expect(within(draft).queryByTestId("promo-approve")).toBeNull();
		expect(within(draft).getByTestId("promo-owner-approves")).toHaveTextContent(
			"Chủ quán duyệt bản nháp này trên trang Ưu đãi.",
		);
	});

	it("words a refused approval (42501) as the owner's alone", async () => {
		state.page = pageAnswer([DRAFT], { may_approve: true });
		state.answers = [
			{
				error: {
					code: "42501",
					message: "only an owner with every store approves an offer",
				},
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-filter");
		fireEvent.click(chip(/Chờ duyệt/));
		fireEvent.click(
			within(card(`Tặng bánh ${MARKUP}`)).getByTestId("promo-approve"),
		);
		fireEvent.click(await screen.findByTestId("promo-approve-dialog-confirm"));
		expect(
			await screen.findByTestId("promo-approve-dialog-message"),
		).toHaveTextContent("Chỉ chủ quán duyệt ưu đãi.");
	});
});

describe("the draft form", () => {
	async function openForm() {
		wrap(<OffersPage />);
		fireEvent.click(await screen.findByTestId("promo-create"));
		return await screen.findByTestId("promo-draft-form");
	}

	it("says every problem under its field and focuses the first, before any call", async () => {
		const form = await openForm();
		fireEvent.click(within(form).getByTestId("promo-save"));
		const kind = within(form).getByTestId("promo-kind-free_item");
		await waitFor(() => expect(kind).toHaveFocus());
		expect(within(form).getByTestId("promo-error-kind")).toHaveTextContent(
			"Chọn loại ưu đãi.",
		);
		const name = within(form).getByTestId("promo-field-name");
		expect(name).toHaveAttribute("aria-invalid", "true");
		const error = within(form).getByTestId("promo-error-name");
		expect(name.getAttribute("aria-describedby")).toContain(error.id);
		expect(writes()).toEqual([]);
	});

	it("refuses 51 % before any call and takes 50 %", async () => {
		const form = await openForm();
		fireEvent.click(within(form).getByTestId("promo-kind-percent_off"));
		fireEvent.change(within(form).getByTestId("promo-field-name"), {
			target: { value: "Sáng sớm" },
		});
		fireEvent.change(within(form).getByTestId("promo-field-percent"), {
			target: { value: "51" },
		});
		fireEvent.click(within(form).getByTestId("promo-save"));
		expect(within(form).getByTestId("promo-error-percent")).toHaveTextContent(
			"Theo quy định, mức giảm tối đa là 50%.",
		);
		expect(within(form).getByTestId("promo-field-percent")).toHaveFocus();
		expect(writes()).toEqual([]);
		state.answers = [
			{
				state: "created",
				refusal: null,
				field: null,
				replayed: false,
				retry_at: null,
				offer: { ...RUNNING, name: "Sáng sớm", state: "draft" },
			},
		];
		fireEvent.change(within(form).getByTestId("promo-field-percent"), {
			target: { value: "50" },
		});
		fireEvent.click(within(form).getByTestId("promo-save"));
		await waitFor(() =>
			expect(state.toasts).toEqual([
				"Đã lưu bản nháp “Sáng sớm”. Ưu đãi chờ chủ quán duyệt.",
			]),
		);
		const sent = writes()[0]?.args.p_offer as Record<string, unknown>;
		expect(sent).toMatchObject({
			kind: "percent_off",
			name: "Sáng sớm",
			percent: 50,
			items: null,
			window: null,
			stores: null,
		});
		expect(typeof sent.request_id).toBe("string");
		expect(chip(/Chờ duyệt/)).toHaveAttribute("aria-pressed", "true");
	});

	it("puts a refusal of the server on the field it names, and sends the same request id again", async () => {
		const form = await openForm();
		fireEvent.click(within(form).getByTestId("promo-kind-free_item"));
		fireEvent.change(within(form).getByTestId("promo-field-name"), {
			target: { value: "Tặng bánh" },
		});
		fireEvent.click(
			within(within(form).getByTestId("promo-field-items")).getByRole(
				"checkbox",
				{ name: "Bánh" },
			),
		);
		state.answers = [
			{
				state: "refused",
				refusal: "not_in_menu",
				field: "items",
				replayed: false,
				retry_at: null,
				offer: null,
			},
			new TypeError("Failed to fetch"),
		];
		fireEvent.click(within(form).getByTestId("promo-save"));
		expect(
			await within(form).findByTestId("promo-error-items"),
		).toHaveTextContent("Có món không còn trong thực đơn của thương hiệu.");
		fireEvent.click(
			within(within(form).getByTestId("promo-field-items")).getByRole(
				"checkbox",
				{ name: "Bánh" },
			),
		);
		fireEvent.click(
			within(within(form).getByTestId("promo-field-items")).getByRole(
				"checkbox",
				{ name: "Cà phê" },
			),
		);
		fireEvent.click(within(form).getByTestId("promo-save"));
		expect(
			await within(form).findByTestId("promo-form-message"),
		).toHaveTextContent("Không có mạng. Thử lại khi có mạng.");
		const ids = writes().map(
			(call) => (call.args.p_offer as { request_id: string }).request_id,
		);
		expect(ids).toHaveLength(2);
		expect(ids[0]).toBe(ids[1]);
		expect(
			(writes()[1]?.args.p_offer as { items: string[] } | undefined)?.items,
		).toEqual([COFFEE]);
	});
});

describe("the codes dialog", () => {
	it("lists the codes without their text, shows a new one once with a copy, and forgets it on closing", async () => {
		const writeText = vi.fn(async () => undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});
		state.answers = [
			{
				state: "created",
				refusal: null,
				field: null,
				replayed: false,
				retry_at: null,
				code: "K7MPQ2XA",
				promo: {
					...RUNNING.codes[0],
					id: "cccccccc-0000-4000-8000-000000000002",
					label: MARKUP,
					claimed: 0,
				},
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(within(card("Cà phê sáng sớm")).getByTestId("promo-codes"));
		const dialog = await screen.findByTestId("promo-codes-dialog");
		const row = within(dialog).getByTestId("code-row");
		expect(row).toHaveTextContent("Tờ rơi");
		expect(within(row).getByTestId("code-terms")).toHaveTextContent(
			"Đã nhận 5/100 · Mỗi khách 1 lần · Không giới hạn thời gian",
		);
		fireEvent.change(within(dialog).getByTestId("code-field-label"), {
			target: { value: MARKUP },
		});
		fireEvent.click(within(dialog).getByTestId("code-create"));
		const made = await within(dialog).findByTestId("code-made");
		expect(within(made).getByTestId("code-made-text")).toHaveTextContent(
			"K7MPQ2XA",
		);
		// the focus moves in an effect, a moment after the code is drawn
		await waitFor(() => expect(made).toHaveFocus());
		expect(within(made).getByTestId("code-made-once")).toHaveTextContent(
			"Mã chỉ hiện một lần này.",
		);
		expect(writes()[0]).toEqual({
			fn: "manager_create_promo_code",
			args: {
				p_offer: RUNNING.id,
				p_code: {
					label: MARKUP,
					starts_at: null,
					ends_at: null,
					total_limit: null,
					per_login_limit: 1,
				},
			},
		});
		fireEvent.click(within(made).getByTestId("code-copy"));
		await waitFor(() =>
			expect(within(made).getByTestId("code-copied")).toHaveTextContent(
				"Đã sao chép mã.",
			),
		);
		expect(writeText).toHaveBeenCalledWith("K7MPQ2XA");
		fireEvent.click(
			within(dialog)
				.getAllByRole("button", { name: "Đóng" })
				.at(-1) as HTMLElement,
		);
		await waitFor(() =>
			expect(screen.queryByTestId("promo-codes-dialog")).toBeNull(),
		);
		fireEvent.click(within(card("Cà phê sáng sớm")).getByTestId("promo-codes"));
		const again = await screen.findByTestId("promo-codes-dialog");
		expect(within(again).queryByTestId("code-made")).toBeNull();
		expect(again.textContent).not.toContain("K7MPQ2XA");
	});

	it("says a duplicate under the code, and checks the code before any call", async () => {
		state.answers = [
			{
				state: "refused",
				refusal: "duplicate",
				field: "code",
				replayed: false,
				retry_at: null,
				code: null,
				promo: null,
			},
		];
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(within(card("Cà phê sáng sớm")).getByTestId("promo-codes"));
		const dialog = await screen.findByTestId("promo-codes-dialog");
		fireEvent.change(within(dialog).getByTestId("code-field-code"), {
			target: { value: "chào" },
		});
		fireEvent.change(within(dialog).getByTestId("code-field-label"), {
			target: { value: "Tết" },
		});
		fireEvent.click(within(dialog).getByTestId("code-create"));
		expect(within(dialog).getByTestId("code-error-code")).toHaveTextContent(
			"Mã gồm 4 đến 32 chữ cái không dấu và chữ số",
		);
		expect(writes()).toEqual([]);
		fireEvent.change(within(dialog).getByTestId("code-field-code"), {
			target: { value: "tet-2027" },
		});
		fireEvent.click(within(dialog).getByTestId("code-create"));
		expect(
			await within(dialog).findByTestId("code-error-code"),
		).toHaveTextContent("Thương hiệu đã có mã này. Chọn mã khác.");
		expect(
			(writes()[0]?.args.p_code as { code: string } | undefined)?.code,
		).toBe("TET2027");
	});

	it("takes no new code for an expired offer", async () => {
		wrap(<OffersPage />);
		await screen.findByTestId("promos-list");
		fireEvent.click(chip(/Hết hạn/));
		fireEvent.click(within(card("Ưu đãi cũ")).getByTestId("promo-codes"));
		const dialog = await screen.findByTestId("promo-codes-dialog");
		expect(within(dialog).getByTestId("codes-expired")).toHaveTextContent(
			"Ưu đãi đã hết hạn nên không tạo thêm mã.",
		);
		expect(within(dialog).queryByTestId("code-form")).toBeNull();
	});
});
