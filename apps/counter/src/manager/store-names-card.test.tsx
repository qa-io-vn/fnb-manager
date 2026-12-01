import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { RpcError } from "../lib/rpc";
import {
	checkDisplayName,
	DISPLAY_NAME_MAX,
	nameSaveError,
	type StoreInfoPage as StoreInfoData,
} from "./store-info";
import { StoreInfoPage } from "./store-info-page";

// counter:component/store-names-card (Quản lý → Cửa hàng, "Tên hiển thị", ADR-081) with the server faked at client.rpc,
// through the store page that draws it:
// - decision table of who sees what: can_name_store × can_name_brand (an owner of every store: both forms; an owner of
//   some stores: the store's form and the brand's name read; neither, a manager: no card) and a store of no brand;
// - use case: the store's name saved trimmed and NFC (the page, the hint and "Dùng tên trên iPOS" follow), cleared back
//   to the iPOS name by the button or an empty field (null sent), the brand's name saved; "Tên không đổi." for the same
//   name; the stores' and the brand's names asked again (the top bar, the ticket and the picker follow at once);
// - boundary values: 1, 80 and 81 characters, counted as the database counts them (a decomposed Vietnamese letter is
//   one character once composed); an empty brand name is refused, an empty store name clears;
// - error guessing (security): < and >, control, bidirectional, line and paragraph separator characters refused before
//   any call; markup already stored is drawn as text;
// - the server's refusals in words under the field, focused: 42501 (not the owner), 22023, no network, anything else;
//   both buttons disabled while a name saves.

const STORE = "11111111-0000-4000-8000-00000000000a";
const BRAND = "22222222-0000-4000-8000-0000000000b1";

const state = vi.hoisted(() => ({
	page: null as unknown,
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	answers: new Map<string, unknown[]>(),
	toasts: [] as string[],
	invalidated: [] as unknown[],
}));

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				if (fn === "manager_store_info")
					return { data: state.page, error: null };
				const next = state.answers.get(fn)?.shift();
				if (next === "network") throw new TypeError("Failed to fetch");
				if (next instanceof Promise) return await next;
				if (next !== undefined) return next;
				if (fn === "owner_set_store_name") {
					const name = args.p_name as string | null;
					return {
						data: {
							state: "saved",
							store: {
								id: STORE,
								name: name ?? "Cửa hàng mẫu A",
								pos_name: "Cửa hàng mẫu A",
								display_name: name,
							},
						},
						error: null,
					};
				}
				if (fn === "owner_set_brand_name")
					return {
						data: {
							state: "saved",
							brand: { id: BRAND, display_name: args.p_name },
						},
						error: null,
					};
				return { data: null, error: null };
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

function page(overrides: Partial<StoreInfoData> = {}): StoreInfoData {
	return {
		store: {
			id: STORE,
			code: "mau-a",
			name: "Cửa hàng mẫu A",
			pos_name: "Cửa hàng mẫu A",
			display_name: null,
			address: null,
		},
		brand: { id: BRAND, display_name: "Thương hiệu mẫu" },
		can_name_store: true,
		can_name_brand: true,
		entity_name: "Hộ kinh doanh mẫu",
		info: {
			contact_phone: null,
			wifi_name: null,
			wifi_password: null,
			seller_name: null,
			seller_registration_no: null,
			seller_address: null,
			updated_at: null,
		},
		...overrides,
	};
}

function show() {
	const queries = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const invalidate = queries.invalidateQueries.bind(queries);
	queries.invalidateQueries = ((
		filters?: Parameters<typeof queries.invalidateQueries>[0],
	) => {
		state.invalidated.push(filters?.queryKey);
		return invalidate(filters);
	}) as typeof queries.invalidateQueries;
	render(
		<QueryClientProvider client={queries}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<StoreInfoPage />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

function answer(fn: string, ...values: unknown[]) {
	state.answers.set(fn, [...(state.answers.get(fn) ?? []), ...values]);
}

const nameCalls = () =>
	state.calls.filter((call) => call.fn !== "manager_store_info");

beforeEach(() => {
	state.page = page();
	state.calls = [];
	state.answers = new Map();
	state.toasts = [];
	state.invalidated = [];
});

afterEach(cleanup);

describe("who sees the names (decision table)", () => {
	it("gives an owner of every store both names to set", async () => {
		show();
		const card = await screen.findByTestId("store-names");
		expect(
			within(card).getByRole("heading", { name: "Tên hiển thị" }),
		).toBeInTheDocument();
		expect(within(card).getByLabelText("Tên thương hiệu")).toHaveValue(
			"Thương hiệu mẫu",
		);
		const store = within(card).getByLabelText("Tên cửa hàng");
		expect(store).toHaveValue("");
		expect(store).toHaveAttribute("placeholder", "Cửa hàng mẫu A");
		expect(store).toHaveAccessibleDescription(
			"Đang dùng tên trên iPOS: Cửa hàng mẫu A. Nhập tên khác để thay, một dòng, tối đa 80 ký tự.",
		);
		expect(within(card).queryByTestId("store-names-store-clear")).toBeNull();
		expect(within(card).queryByTestId("store-names-brand-read")).toBeNull();
	});

	it("gives an owner of some stores the store's name and reads the brand's", async () => {
		state.page = page({ can_name_brand: false });
		show();
		const card = await screen.findByTestId("store-names");
		expect(
			within(card).getByTestId("store-names-brand-read"),
		).toHaveTextContent(
			"Tên thương hiệu: Thương hiệu mẫu. Chỉ chủ quán quản lý mọi cửa hàng của thương hiệu đổi được tên này.",
		);
		expect(within(card).queryByLabelText("Tên thương hiệu")).toBeNull();
		expect(within(card).getByLabelText("Tên cửa hàng")).toBeInTheDocument();
	});

	it("gives the brand's form alone when the store's is not the caller's", async () => {
		state.page = page({ can_name_store: false });
		show();
		const card = await screen.findByTestId("store-names");
		expect(within(card).getByLabelText("Tên thương hiệu")).toBeInTheDocument();
		expect(within(card).queryByLabelText("Tên cửa hàng")).toBeNull();
	});

	it.each([
		["a manager (neither)", { can_name_store: false, can_name_brand: false }],
		[
			"an answer without the flags",
			{ can_name_store: undefined, can_name_brand: undefined },
		],
	])("draws no card for %s", async (_, flags) => {
		state.page = page(flags as Partial<StoreInfoData>);
		show();
		await screen.findByTestId("store-info-form");
		expect(screen.queryByTestId("store-names")).toBeNull();
	});

	it("leaves the brand out for a store of no brand", async () => {
		state.page = page({ brand: null });
		show();
		const card = await screen.findByTestId("store-names");
		expect(within(card).queryByLabelText("Tên thương hiệu")).toBeNull();
		expect(within(card).queryByTestId("store-names-brand-read")).toBeNull();
		expect(within(card).getByLabelText("Tên cửa hàng")).toBeInTheDocument();
	});

	it("draws markup already stored as text (security)", async () => {
		const markup = '<img src=x onerror="alert(1)">';
		state.page = page({
			brand: { id: BRAND, display_name: markup },
			can_name_brand: false,
			store: {
				id: STORE,
				code: "mau-a",
				name: markup,
				pos_name: markup,
				display_name: null,
				address: null,
			},
		});
		show();
		const card = await screen.findByTestId("store-names");
		expect(
			within(card).getByTestId("store-names-brand-read"),
		).toHaveTextContent(markup);
		expect(screen.getByLabelText("Tên cửa hàng")).toHaveAccessibleDescription(
			new RegExp(markup.replace(/[()]/g, "\\$&")),
		);
		expect(document.querySelector("img")).toBeNull();
	});
});

describe("the store's name", () => {
	it("saves the name trimmed and composed, then the page, the hint and the iPOS button follow", async () => {
		show();
		const field = await screen.findByLabelText("Tên cửa hàng");
		// "Xô" typed decomposed (O + combining circumflex), with spaces around
		fireEvent.change(field, { target: { value: "  Quán Xô Bến Thành " } });
		fireEvent.click(screen.getByTestId("store-names-store-save"));
		await waitFor(() =>
			expect(state.toasts).toContain(
				"Đã lưu tên. Các ứng dụng hiện tên mới từ lần mở tiếp theo.",
			),
		);
		expect(nameCalls()).toEqual([
			{
				fn: "owner_set_store_name",
				args: { p_store: STORE, p_name: "Quán Xô Bến Thành" },
			},
		]);
		expect(field).toHaveValue("Quán Xô Bến Thành");
		expect(field).toHaveAccessibleDescription(
			"Tên trên iPOS: Cửa hàng mẫu A. Để trống rồi lưu, hoặc bấm Dùng tên trên iPOS, để quay lại tên đó. Một dòng, tối đa 80 ký tự.",
		);
		expect(screen.getByTestId("store-info")).toHaveTextContent(
			"Khách của Quán Xô Bến Thành thấy các thông tin này",
		);
		expect(state.invalidated).toContainEqual(["store-names"]);
		// back to the iPOS name with the button
		fireEvent.click(screen.getByTestId("store-names-store-clear"));
		await waitFor(() => expect(nameCalls()).toHaveLength(2));
		expect(nameCalls()[1]?.args).toEqual({ p_store: STORE, p_name: null });
		await waitFor(() => expect(field).toHaveValue(""));
		expect(screen.queryByTestId("store-names-store-clear")).toBeNull();
	});

	it("clears the name with an empty field (spaces only)", async () => {
		state.page = page({
			store: {
				id: STORE,
				code: "mau-a",
				name: "Quán đã đặt tên",
				pos_name: "Cửa hàng mẫu A",
				display_name: "Quán đã đặt tên",
				address: null,
			},
		});
		show();
		const field = await screen.findByLabelText("Tên cửa hàng");
		expect(field).toHaveValue("Quán đã đặt tên");
		fireEvent.change(field, { target: { value: "   " } });
		fireEvent.submit(screen.getByTestId("store-names-store-form"));
		await waitFor(() => expect(nameCalls()).toHaveLength(1));
		expect(nameCalls()[0]?.args).toEqual({ p_store: STORE, p_name: null });
	});

	it("says 'Tên không đổi.' when the server kept the same name", async () => {
		answer("owner_set_store_name", {
			data: {
				state: "unchanged",
				store: {
					id: STORE,
					name: "Cửa hàng mẫu A",
					pos_name: "Cửa hàng mẫu A",
					display_name: null,
				},
			},
			error: null,
		});
		show();
		fireEvent.click(await screen.findByTestId("store-names-store-save"));
		await waitFor(() => expect(state.toasts).toContain("Tên không đổi."));
	});

	it.each([
		["one character", "A"],
		["80 characters", "a".repeat(DISPLAY_NAME_MAX)],
		["80 Vietnamese letters typed decomposed", "ê".repeat(80)],
		["quotes and words that look like script", `Quán "Mẫu" & 'alert(1)'`],
	])("takes %s", async (_, typed) => {
		show();
		fireEvent.change(await screen.findByLabelText("Tên cửa hàng"), {
			target: { value: typed },
		});
		fireEvent.click(screen.getByTestId("store-names-store-save"));
		await waitFor(() => expect(nameCalls()).toHaveLength(1));
		expect(nameCalls()[0]?.args.p_name).toBe(typed.normalize("NFC"));
	});

	it.each([
		["81 characters", "a".repeat(81), "Tên tối đa 80 ký tự."],
		[
			"< and >",
			"Quán <b>đậm</b>",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a lone >",
			"Quán > Bến",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a tab",
			"Quán\tA",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a NUL",
			"Quán\u0000A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a right-to-left override",
			"Quán‮A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a first-strong isolate",
			"Quán⁨A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a line separator",
			"Quán A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a paragraph separator",
			"Quán A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		[
			"a C1 control",
			"Quán\u0085A",
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
	])(
		"refuses %s under the field before any call, and focuses it",
		async (_, typed, words) => {
			show();
			const field = await screen.findByLabelText("Tên cửa hàng");
			fireEvent.change(field, { target: { value: typed } });
			fireEvent.click(screen.getByTestId("store-names-store-save"));
			expect(
				await screen.findByTestId("store-names-error-store"),
			).toHaveTextContent(words);
			expect(field).toHaveFocus();
			expect(field).toHaveAttribute("aria-invalid", "true");
			expect(field).toHaveAccessibleDescription(
				new RegExp(words.replace(/[.<>]/g, "\\$&")),
			);
			expect(nameCalls()).toEqual([]);
		},
	);

	it.each([
		[
			"42501 (not the owner)",
			{ data: null, error: { code: "42501", message: "not allowed" } },
			"Chỉ chủ quán đổi được tên này.",
		],
		[
			"22023 (a name the database refuses)",
			{ data: null, error: { code: "22023", message: "invalid" } },
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		],
		["no network", "network", "Không có mạng. Thử lại khi có mạng."],
		[
			"anything else",
			{ data: null, error: { code: "XX000", message: "boom" } },
			"Chưa làm được. Thử lại.",
		],
	])(
		"says a refusal (%s) under the field and keeps what was typed",
		async (_, reply, words) => {
			answer("owner_set_store_name", reply);
			show();
			const field = await screen.findByLabelText("Tên cửa hàng");
			fireEvent.change(field, { target: { value: "Quán mới" } });
			fireEvent.click(screen.getByTestId("store-names-store-save"));
			expect(
				await screen.findByTestId("store-names-error-store"),
			).toHaveTextContent(words);
			expect(field).toHaveValue("Quán mới");
			expect(field).toHaveFocus();
			expect(state.toasts).toEqual([]);
			// a new try clears the line first
			fireEvent.click(screen.getByTestId("store-names-store-save"));
			await waitFor(() =>
				expect(screen.queryByTestId("store-names-error-store")).toBeNull(),
			);
		},
	);

	it("disables both names' buttons while one saves", async () => {
		let release: (value: unknown) => void = () => undefined;
		answer(
			"owner_set_store_name",
			new Promise((resolve) => {
				release = resolve;
			}),
		);
		show();
		fireEvent.change(await screen.findByLabelText("Tên cửa hàng"), {
			target: { value: "Quán mới" },
		});
		fireEvent.click(screen.getByTestId("store-names-store-save"));
		await waitFor(() =>
			expect(screen.getByTestId("store-names-store-save")).toBeDisabled(),
		);
		expect(screen.getByTestId("store-names-brand-save")).toBeDisabled();
		await act(async () =>
			release({
				data: {
					state: "saved",
					store: {
						id: STORE,
						name: "Quán mới",
						pos_name: "Cửa hàng mẫu A",
						display_name: "Quán mới",
					},
				},
				error: null,
			}),
		);
		await waitFor(() =>
			expect(screen.getByTestId("store-names-store-save")).toBeEnabled(),
		);
		expect(nameCalls()).toHaveLength(1);
	});
});

describe("the brand's name", () => {
	it("saves it and asks the top bar's name again", async () => {
		show();
		const field = await screen.findByLabelText("Tên thương hiệu");
		expect(field).toHaveAccessibleDescription(
			"Một dòng, tối đa 80 ký tự. Thương hiệu luôn có tên nên không để trống được.",
		);
		fireEvent.change(field, { target: { value: " Thương hiệu mới " } });
		fireEvent.click(screen.getByTestId("store-names-brand-save"));
		await waitFor(() =>
			expect(state.toasts).toContain(
				"Đã lưu tên. Các ứng dụng hiện tên mới từ lần mở tiếp theo.",
			),
		);
		expect(nameCalls()).toEqual([
			{
				fn: "owner_set_brand_name",
				args: { p_brand: BRAND, p_name: "Thương hiệu mới" },
			},
		]);
		expect(field).toHaveValue("Thương hiệu mới");
		expect(state.invalidated).toContainEqual(["counter-brand"]);
	});

	it.each([
		["empty", ""],
		["spaces only", "   "],
	])("refuses an %s brand name: a brand keeps a name", async (_, typed) => {
		show();
		const field = await screen.findByLabelText("Tên thương hiệu");
		fireEvent.change(field, { target: { value: typed } });
		fireEvent.click(screen.getByTestId("store-names-brand-save"));
		expect(
			await screen.findByTestId("store-names-error-brand"),
		).toHaveTextContent("Nhập tên thương hiệu.");
		expect(field).toHaveFocus();
		expect(nameCalls()).toEqual([]);
	});

	it("says a refusal under the brand's field only", async () => {
		answer("owner_set_brand_name", {
			data: null,
			error: { code: "42501", message: "not allowed" },
		});
		show();
		fireEvent.change(await screen.findByLabelText("Tên thương hiệu"), {
			target: { value: "Thương hiệu khác" },
		});
		fireEvent.click(screen.getByTestId("store-names-brand-save"));
		expect(
			await screen.findByTestId("store-names-error-brand"),
		).toHaveTextContent("Chỉ chủ quán đổi được tên này.");
		expect(screen.queryByTestId("store-names-error-store")).toBeNull();
	});
});

describe("checkDisplayName and nameSaveError (the rules apart from the screen)", () => {
	it.each([
		["", true, { ok: true, value: null }],
		["", false, { ok: false, key: "storeInfo.names.error.brandEmpty" }],
		["   ", true, { ok: true, value: null }],
		["a".repeat(80), false, { ok: true, value: "a".repeat(80) }],
		["a".repeat(81), true, { ok: false, key: "storeInfo.names.error.long" }],
		["😀".repeat(80), false, { ok: true, value: "😀".repeat(80) }],
		["Quán‎A", true, { ok: false, key: "storeInfo.names.error.characters" }],
		// a line break never reaches the field (a text field drops it), but the rule refuses it
		["Quán\nA", true, { ok: false, key: "storeInfo.names.error.characters" }],
		[
			"Quán\r\nA",
			false,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		[
			"Quán\u007fA",
			true,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		// what app.display_name_valid refuses by code point besides: the Arabic letter mark and invisible characters
		[
			"Quán\u{61c}A",
			true,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		[
			"Quán\u{200b}A",
			true,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		[
			"Quán\u{2060}A",
			false,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		[
			"Quán\u{feff}A",
			true,
			{ ok: false, key: "storeInfo.names.error.characters" },
		],
		[
			"Quán \u{1f468}\u{200d}\u{1f373}",
			true,
			{ ok: true, value: "Quán \u{1f468}\u{200d}\u{1f373}" },
		],
	] as const)("reads %j (clearable %s)", (text, clearable, expected) => {
		expect(checkDisplayName(text, clearable)).toEqual(expected);
	});

	it("words each failure of a save", () => {
		expect(nameSaveError(new RpcError("42501", "x"))).toBe(
			"storeInfo.names.error.owner",
		);
		expect(nameSaveError(new RpcError("22023", "x"))).toBe(
			"storeInfo.names.error.characters",
		);
		expect(nameSaveError(new RpcError("network", "x"))).toBe("common.network");
		expect(nameSaveError(new Error("x"))).toBe("common.failed");
	});
});
