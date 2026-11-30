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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { DAY_END_TOLERANCE_MS, soldOutState } from "./menu-api";
import { SoldOutPage } from "./sold-out-page";

// counter:component/sold-out-page (the Món tab's wording of the design for the owner's approval of 2026-11-30, screen
// 27: "Hết hôm nay" / "Bán lại"; copy only, the server is the same counter_set_sold_out) with the server faked at
// client.rpc:
// - equivalence partitions of an item: on sale, sold out for the rest of the business day, sold out until a later time,
//   not offered at the store; each with its line and its action ("Hết hôm nay", "Bán lại", none);
// - boundary values of soldOutState: "Hết hôm nay" only for the day's end itself (within a second either side: 999 ms
//   is today, 1 s is not), an hour before it or 14:00 of the same day "Tạm hết đến {time}" (an earlier time set
//   through the API must not promise "sáng mai"), days later; an unreadable time;
// - state transitions: "Hết hôm nay" sends sold out (true), the toast says the app hides it, the menu is read again and
//   the row shows "Bán lại"; "Bán lại" sends false; a double tap while it runs sends once; a failure says so in words;
// - accessibility: each action is a button named by its words and the item ("Hết hôm nay: Trà đào": the visible words
//   inside the name), 48 px high; the hint names the action in bold; English;
// - security (error guessing): an item name with markup is drawn as text in the row and in the button's name.

const STORE = "11111111-0000-4000-8000-00000000000a";
const DAY_ENDS = "2026-11-30T00:00:00+07:00";
const MARKUP = '<img src=x onerror="alert(1)">';

const state = vi.hoisted(() => ({
	menu: null as unknown,
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
	fail: false,
	hold: null as Promise<void> | null,
}));

vi.mock("../lib/session", async () => {
	const actual =
		await vi.importActual<typeof import("../lib/session")>("../lib/session");
	return {
		...actual,
		useSession: () => ({
			client: {
				rpc: async (fn: string, args: Record<string, unknown>) => {
					state.calls.push({ fn, args });
					if (fn === "counter_menu") return { data: state.menu, error: null };
					if (fn === "counter_set_sold_out") {
						if (state.hold !== null) await state.hold;
						if (state.fail)
							return {
								data: null,
								error: { code: "XX000", message: "the server's own words" },
							};
						return {
							data: {
								item_id: args.p_item,
								sold_out: args.p_sold_out,
								sold_out_until: args.p_sold_out ? DAY_ENDS : null,
							},
							error: null,
						};
					}
					return { data: null, error: null };
				},
			},
		}),
		useMember: () => ({
			member: {
				display_name: "Người mẫu",
				role: "staff",
				stores: ["Cửa hàng mẫu A"],
				store_ids: [STORE],
				tenant_id: "00000000-0000-4000-8000-000000000001",
			},
			userId: "88888888-0000-4000-8000-0000000000aa",
		}),
	};
});
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));
vi.mock("../orders/board-context", () => ({
	useBoard: () => ({
		state: { ordering: null },
		refresh: async () => undefined,
	}),
}));

// one id per name, so a row keeps its item across reads
const ids = new Map<string, string>();
function idOf(name: string): string {
	const known = ids.get(name);
	if (known !== undefined) return known;
	const id = `33333333-0000-4000-8000-${String(ids.size + 1).padStart(12, "0")}`;
	ids.set(name, id);
	return id;
}

function item(
	name: string,
	overrides: { available?: boolean; sold_out_until?: string | null } = {},
) {
	return {
		id: idOf(name),
		brand_id: "22222222-0000-4000-8000-0000000000b1",
		category: "Trà",
		name,
		order_types: ["table"],
		available: true,
		sold_out_until: null,
		sizes: [{ id: "s1", label: null, price: 45_000, is_default: true }],
		option_group_ids: [],
		counts_for_stamps: true,
		...overrides,
	};
}

function menuOf(items: readonly ReturnType<typeof item>[]) {
	return {
		store_id: STORE,
		business_date: "2026-11-29",
		day_ends_at: DAY_ENDS,
		ordering: { accepting: true, reason: null },
		items,
		option_groups: [],
		stamp_cards: [],
	};
}

function wrap(language: "vi" | "en" = "vi") {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider language={language} catalogs={catalogs} copy={null}>
				<SoldOutPage />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

async function row(name: string) {
	const rows = await screen.findAllByTestId("menu-row");
	const found = rows.find((node) => node.getAttribute("data-item") === name);
	if (found === undefined) throw new Error(`no row ${name}`);
	return found;
}

const soldOutCalls = () =>
	state.calls.filter((call) => call.fn === "counter_set_sold_out");

beforeEach(() => {
	state.menu = menuOf([
		item("Trà đào"),
		item("Trà bưởi hồng", { available: false, sold_out_until: DAY_ENDS }),
		item("Trà vải ướp", {
			available: false,
			sold_out_until: "2026-12-02T10:30:00+07:00",
		}),
		item("Trà sen kem", { available: false, sold_out_until: null }),
	]);
	state.calls = [];
	state.toasts = [];
	state.fail = false;
	state.hold = null;
});

afterEach(cleanup);

describe("soldOutState: partitions and boundaries", () => {
	const at = (iso: string) => ({ available: false, sold_out_until: iso });
	it.each([
		["on sale", { available: true, sold_out_until: null }, "available"],
		[
			"on sale with a stale time",
			{ available: true, sold_out_until: DAY_ENDS },
			"available",
		],
		["not offered", { available: false, sold_out_until: null }, "not_offered"],
		// "today" is the day's end itself (what counter_set_sold_out writes by default), give or take a rounding of
		// the fraction of a second (DAY_END_TOLERANCE_MS); any other time is shown as its time
		["exactly when the day ends", at("2026-11-29T17:00:00.000Z"), "today"],
		[
			"the day's end as the server writes it",
			at("2026-11-29T17:00:00.000000+00:00"),
			"today",
		],
		["one ms before the day ends", at("2026-11-29T16:59:59.999Z"), "today"],
		["999 ms before the day ends", at("2026-11-29T16:59:59.001Z"), "today"],
		["one second before the day ends", at("2026-11-29T16:59:59.000Z"), "until"],
		["one hour before the day ends", at("2026-11-29T16:00:00.000Z"), "until"],
		["14:00 of the same day", at("2026-11-29T14:00:00+07:00"), "until"],
		["one ms after the day ends", at("2026-11-29T17:00:00.001Z"), "today"],
		["999 ms after the day ends", at("2026-11-29T17:00:00.999Z"), "today"],
		["one second after the day ends", at("2026-11-29T17:00:01.000Z"), "until"],
		["days later", at("2026-12-05T08:00:00+07:00"), "until"],
		["an unreadable time", at("soon"), "until"],
	] as const)("%s", (_label, value, expected) => {
		expect(soldOutState(value, DAY_ENDS)).toBe(expected);
	});

	it("the tolerance is under a second", () => {
		expect(DAY_END_TOLERANCE_MS).toBe(1000);
	});

	it("an unreadable day end never reads as today", () => {
		expect(soldOutState(at(DAY_ENDS), "")).toBe("until");
	});
});

describe("the Món tab's sold-out actions", () => {
	it("shows each item's line and action as the design draws them", async () => {
		wrap();
		const onSale = await row("Trà đào");
		expect(onSale.getAttribute("data-state")).toBe("available");
		expect(onSale).toHaveTextContent("45.000");
		expect(
			within(onSale).getByRole("button", { name: "Hết hôm nay: Trà đào" }),
		).toHaveTextContent("Hết hôm nay");

		const today = await row("Trà bưởi hồng");
		expect(today.getAttribute("data-state")).toBe("today");
		expect(within(today).getByTestId("sold-out-today")).toHaveTextContent(
			"Hết hôm nay · sáng mai tự bán lại",
		);
		expect(
			within(today).getByRole("button", { name: "Bán lại: Trà bưởi hồng" }),
		).toHaveTextContent("Bán lại");

		const later = await row("Trà vải ướp");
		expect(later.getAttribute("data-state")).toBe("until");
		expect(later).toHaveTextContent("Tạm hết đến");
		expect(within(later).getByTestId("sold-out-action")).toHaveTextContent(
			"Bán lại",
		);

		const notOffered = await row("Trà sen kem");
		expect(notOffered).toHaveTextContent("Quán không bán món này");
		expect(within(notOffered).queryByRole("button")).toBeNull();

		// the old switch and its words are gone
		expect(screen.queryByRole("switch")).toBeNull();
		expect(screen.queryByText("Còn", { exact: true })).toBeNull();
	});

	it("an item sold out until 14:00 of the same day (set through the API) reads 'Tạm hết đến 14:00', never 'sáng mai'", async () => {
		state.menu = menuOf([
			item("Trà gừng", {
				available: false,
				sold_out_until: "2026-11-29T14:00:00+07:00",
			}),
			item("Trà quế", {
				available: false,
				sold_out_until: "2026-11-29T23:00:00+07:00",
			}),
		]);
		wrap();
		for (const [name, time] of [
			["Trà gừng", "14:00"],
			["Trà quế", "23:00"],
		] as const) {
			const earlier = await row(name);
			expect(earlier.getAttribute("data-state")).toBe("until");
			expect(earlier).toHaveTextContent(`Tạm hết đến ${time}`);
			expect(earlier).not.toHaveTextContent("sáng mai");
			expect(within(earlier).queryByTestId("sold-out-today")).toBeNull();
			expect(
				within(earlier).getByRole("button", { name: `Bán lại: ${name}` }),
			).toBeInTheDocument();
		}
	});

	it("says what the action does, with its word in bold", async () => {
		wrap();
		const hint = await screen.findByTestId("sold-out-hint");
		expect(hint).toHaveTextContent(
			"Bấm Hết hôm nay: ứng dụng ẩn món trong vài giây, sáng mai tự bán lại.",
		);
		expect(within(hint).getByText("Hết hôm nay").className).toContain(
			"font-bold",
		);
	});

	it("'Hết hôm nay' sends sold out, says the app hides it, and the row reads 'Bán lại' after the menu is read again", async () => {
		wrap();
		const onSale = await row("Trà đào");
		state.menu = menuOf([
			item("Trà đào", { available: false, sold_out_until: DAY_ENDS }),
		]);
		fireEvent.click(within(onSale).getByTestId("sold-out-action"));
		await waitFor(() => expect(soldOutCalls()).toHaveLength(1));
		// no time: the server's default, the end of the business day
		expect(soldOutCalls()[0]?.args).toEqual({
			p_store: STORE,
			p_item: item("Trà đào").id,
			p_sold_out: true,
			p_until: null,
		});
		await waitFor(() =>
			expect(state.toasts).toEqual([
				"Đã báo hết Trà đào. Ứng dụng khách ẩn món trong vài giây.",
			]),
		);
		const after = await screen.findByRole("button", {
			name: "Bán lại: Trà đào",
		});
		expect(after.getAttribute("data-action")).toBe("on");
	});

	it("'Bán lại' sends on sale", async () => {
		wrap();
		fireEvent.click(
			await screen.findByRole("button", { name: "Bán lại: Trà bưởi hồng" }),
		);
		await waitFor(() => expect(soldOutCalls()).toHaveLength(1));
		expect(soldOutCalls()[0]?.args.p_sold_out).toBe(false);
		await waitFor(() =>
			expect(state.toasts).toEqual(["Trà bưởi hồng bán lại."]),
		);
	});

	it("sends once for a double tap while the first runs", async () => {
		let release: () => void = () => undefined;
		state.hold = new Promise<void>((resolve) => {
			release = resolve;
		});
		wrap();
		const button = await screen.findByRole("button", {
			name: "Hết hôm nay: Trà đào",
		});
		fireEvent.click(button);
		await waitFor(() => expect(button).toBeDisabled());
		fireEvent.click(button);
		release();
		await waitFor(() => expect(button).not.toBeDisabled());
		expect(soldOutCalls()).toHaveLength(1);
	});

	it("says a failure in words, never the server's", async () => {
		state.fail = true;
		wrap();
		fireEvent.click(
			await screen.findByRole("button", { name: "Hết hôm nay: Trà đào" }),
		);
		await waitFor(() => expect(state.toasts).toHaveLength(1));
		expect(state.toasts[0]).not.toContain("the server's own words");
	});

	it("keeps the buttons 48 px high", async () => {
		wrap();
		for (const button of await screen.findAllByTestId("sold-out-action"))
			expect(button.className).toMatch(/\bmin-h-12\b/);
	});

	it("draws a name with markup as text, in the row and in the button's name", async () => {
		state.menu = menuOf([item(MARKUP)]);
		const { container } = wrap();
		const button = await screen.findByRole("button", {
			name: `Hết hôm nay: ${MARKUP}`,
		});
		expect(button).toBeInTheDocument();
		expect(container.querySelector("img")).toBeNull();
	});

	it("speaks English", async () => {
		wrap("en");
		expect(
			await screen.findByRole("button", { name: "Sold out today: Trà đào" }),
		).toHaveTextContent("Sold out today");
		expect(
			screen.getByRole("button", { name: "Back on sale: Trà bưởi hồng" }),
		).toBeInTheDocument();
		expect(screen.getByTestId("sold-out-today")).toHaveTextContent(
			"Sold out today · back on sale tomorrow morning",
		);
	});
});
