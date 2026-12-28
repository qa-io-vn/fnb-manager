import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { CustomerPreview } from "../orders/customer-preview";
import { ticketOf } from "../print/ticket";
import { StatusChip, TopBar } from "../shell/top-bar";
import { line, orderOf } from "../test/board-fixture";
import { BrandNameProvider, builtInTitle } from "./brand-name";
import {
	BRAND_NAME_MAX,
	brandInitials,
	brandNameOf,
	counterBrandName,
} from "./counter-brand";
import type { Member, MemberRole } from "./zalo-login";

// counter:component/brand-name (the brand's name on the counter's screens when the build has no title: the public
// deploy never has a brand file, and a brand's name is never in the repository):
// - state transitions of the name: asking (nothing is drawn), known (the name), failed or empty (nothing again, the rest
//   of the counter as before), a failed first call asked again after a minute, another store asked again;
// - equivalence partitions of the answer: a display name, a null (a store of no brand), a refusal (42501), a network
//   failure, every other shape of answer (a text, a number, a list, an object without a name, a name that is not text,
//   a blank one);
// - boundary values of the name: one character, 80 (the longest the table holds), 200 (cut at 80), control characters
//   and runs of spaces, markup and quotes;
// - decision table of the source: the build has a title (a brand file or the synthetic configuration: used, no call is
//   made) or none (the database's name) x every role of the counter x vi or en;
// - security (OWASP A03): the name is drawn as text on the top bar, the customer preview and the ticket, never as markup;
//   the call sends the store's id and nothing else, and nothing is logged;
// - regression: the pills, the account and the kicker of the bar are where they were with and without a name.

const STORE_A = "11111111-0000-4000-8000-00000000000a";
const STORE_B = "11111111-0000-4000-8000-00000000000b";
const NO_TITLE = { vi: "", en: "" };

interface Answer {
	readonly data: unknown;
	readonly error: { code?: string; message: string } | null;
}

const state = vi.hoisted(() => ({
	title: { vi: "", en: "" },
	store: "11111111-0000-4000-8000-00000000000a",
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	answer: (() => Promise.resolve({ data: null, error: null })) as (
		store: string,
	) => Promise<unknown>,
}));

vi.mock("virtual:counter-config", () => ({
	default: {
		brand: "brand-1",
		get title() {
			return state.title;
		},
		theme: null,
		copy: null,
	},
}));
vi.mock("./session", () => ({
	useSession: () => ({
		client: {
			rpc: (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				return state.answer(String(args.p_store));
			},
		},
	}),
}));
vi.mock("./store", () => ({
	useStore: () => ({ store: { id: state.store, name: "Cửa hàng mẫu" } }),
}));

function named(display_name: unknown): Answer {
	return { data: { display_name }, error: null };
}

function member(role: MemberRole = "staff"): Member {
	return {
		display_name: "Lan Mẫu",
		role,
		stores: [],
		store_ids: null,
		tenant_id: "00000000-0000-4000-8000-000000000001",
	};
}

let queries: QueryClient;

function tree(options: { role?: MemberRole; language?: Language } = {}) {
	return (
		<QueryClientProvider client={queries}>
			<I18nProvider language={options.language ?? "vi"} catalogs={catalogs}>
				<BrandNameProvider>
					<TopBar
						member={member(options.role)}
						pills={
							<StatusChip tone="positive" testId="a-pill">
								Đã kết nối
							</StatusChip>
						}
						onSignOut={vi.fn()}
					/>
				</BrandNameProvider>
			</I18nProvider>
		</QueryClientProvider>
	);
}

function bar(options: { role?: MemberRole; language?: Language } = {}) {
	return render(tree(options));
}

const brandName = () => screen.queryByTestId("brand-name");

beforeEach(() => {
	state.title = NO_TITLE;
	state.store = STORE_A;
	state.calls = [];
	state.answer = () => Promise.resolve(named("Thương hiệu mẫu"));
	queries = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("the name is read from the database", () => {
	it("draws the display name in the top bar once it is known, asking once with the store's id", async () => {
		bar();
		expect(await screen.findByTestId("brand-name")).toHaveTextContent(
			"Thương hiệu mẫu",
		);
		expect(state.calls).toEqual([
			{ fn: "counter_brand", args: { p_store: STORE_A } },
		]);
		// the word for the counter stays beside it
		expect(screen.getByRole("banner")).toHaveTextContent("Quầy");
	});

	it.each(["owner", "manager", "staff"] as const)(
		"is the same for a %s: the call does not depend on the role",
		async (role) => {
			bar({ role });
			expect(await screen.findByTestId("brand-name")).toHaveTextContent(
				"Thương hiệu mẫu",
			);
			expect(state.calls).toHaveLength(1);
		},
	);

	it.each(["vi", "en"] as const)(
		"is not translated: the same name in %s",
		async (language) => {
			bar({ language });
			expect(await screen.findByTestId("brand-name")).toHaveTextContent(
				"Thương hiệu mẫu",
			);
		},
	);

	it("asks again for another store, and shows that store's name", async () => {
		state.answer = (store) =>
			Promise.resolve(
				named(store === STORE_A ? "Thương hiệu A" : "Thương hiệu B"),
			);
		const view = bar();
		expect(await screen.findByTestId("brand-name")).toHaveTextContent(
			"Thương hiệu A",
		);
		state.store = STORE_B;
		view.rerender(tree());
		await waitFor(() =>
			expect(screen.getByTestId("brand-name")).toHaveTextContent(
				"Thương hiệu B",
			),
		);
		expect(state.calls.map((call) => call.args.p_store)).toEqual([
			STORE_A,
			STORE_B,
		]);
	});

	it("does not ask again on its own once it has the name", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		bar();
		await screen.findByTestId("brand-name");
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
		});
		expect(state.calls).toHaveLength(1);
	});
});

describe("while it loads, and when it cannot be read", () => {
	it("draws nothing in the name's place while the call is out, and the rest of the bar is there", async () => {
		let release: (value: Answer) => void = () => undefined;
		state.answer = () =>
			new Promise<Answer>((resolve) => {
				release = resolve;
			});
		bar();
		await waitFor(() => expect(state.calls).toHaveLength(1));
		expect(brandName()).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText(/Đang tải/)).toBeNull();
		expect(screen.getByTestId("a-pill")).toHaveTextContent("Đã kết nối");
		expect(screen.getByTestId("account")).toHaveTextContent("Lan Mẫu");
		expect(screen.getByRole("banner")).toHaveTextContent("Quầy");
		await act(async () => release(named("Thương hiệu mẫu")));
		expect(await screen.findByTestId("brand-name")).toHaveTextContent(
			"Thương hiệu mẫu",
		);
	});

	it.each([
		["a refusal", { code: "42501", message: "only a member of the store" }],
		["no network", { message: "TypeError: Failed to fetch" }],
		["an unknown failure", { code: "XX000", message: "boom" }],
	])(
		"shows nothing for %s: no name, no banner, no toast, the bar as before",
		async (_name, error) => {
			state.answer = () => Promise.resolve({ data: null, error });
			bar();
			await waitFor(() => expect(state.calls).toHaveLength(1));
			await act(async () => undefined);
			expect(brandName()).toBeNull();
			expect(screen.queryByRole("alert")).toBeNull();
			expect(screen.queryByRole("status")).toBeNull();
			expect(screen.getByTestId("a-pill")).toBeInTheDocument();
			expect(screen.getByTestId("account")).toHaveTextContent("Lan Mẫu");
		},
	);

	it("shows nothing when the call itself throws", async () => {
		state.answer = () => Promise.reject(new Error("offline"));
		bar();
		await waitFor(() => expect(state.calls).toHaveLength(1));
		await act(async () => undefined);
		expect(brandName()).toBeNull();
		expect(screen.getByTestId("account")).toBeInTheDocument();
	});

	it("shows nothing for a store of no brand (a null answer) and does not keep asking", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		state.answer = () => Promise.resolve({ data: null, error: null });
		bar();
		await waitFor(() => expect(state.calls).toHaveLength(1));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(3 * 60_000);
		});
		expect(brandName()).toBeNull();
		expect(state.calls).toHaveLength(1);
	});

	it.each([
		["a text", "Thương hiệu mẫu"],
		["a number", 5],
		["a list", [{ display_name: "Thương hiệu mẫu" }]],
		["an object without a name", {}],
		["a name that is not text", { display_name: 5 }],
		["a null name", { display_name: null }],
		["an empty name", { display_name: "" }],
		["a blank name", { display_name: " \t " }],
		["a key of another name", { name: "Thương hiệu mẫu" }],
	])("shows nothing for %s", async (_name, data) => {
		state.answer = () => Promise.resolve({ data, error: null });
		bar();
		await waitFor(() => expect(state.calls).toHaveLength(1));
		await act(async () => undefined);
		expect(brandName()).toBeNull();
	});

	it("asks again a minute after a failed call and shows the name when it comes", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		state.answer = () =>
			Promise.resolve({ data: null, error: { message: "Failed to fetch" } });
		bar();
		await waitFor(() => expect(state.calls).toHaveLength(1));
		expect(brandName()).toBeNull();
		state.answer = () => Promise.resolve(named("Thương hiệu mẫu"));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(60_000);
		});
		await waitFor(() =>
			expect(screen.getByTestId("brand-name")).toHaveTextContent(
				"Thương hiệu mẫu",
			),
		);
		expect(state.calls).toHaveLength(2);
	});
});

describe("what the name may be", () => {
	it("draws a name that looks like markup as text", async () => {
		const markup = '<img src=x onerror="alert(1)"> & <b>quote</b>';
		state.answer = () => Promise.resolve(named(markup));
		bar();
		const name = await screen.findByTestId("brand-name");
		expect(name.textContent).toBe(markup);
		expect(name.querySelector("img, b")).toBeNull();
		expect(screen.getByRole("banner").querySelector("img")).toBeNull();
	});

	it("draws an 80-character name whole, and cuts a longer one at 80", async () => {
		const longest = "Đ".repeat(BRAND_NAME_MAX);
		state.answer = () => Promise.resolve(named(longest));
		bar();
		expect((await screen.findByTestId("brand-name")).textContent).toBe(longest);
		cleanup();
		queries.clear();
		state.answer = () => Promise.resolve(named("Ê".repeat(200)));
		bar();
		expect((await screen.findByTestId("brand-name")).textContent).toBe(
			"Ê".repeat(BRAND_NAME_MAX),
		);
	});

	it("keeps a one-character name", async () => {
		state.answer = () => Promise.resolve(named("Q"));
		bar();
		expect(await screen.findByTestId("brand-name")).toHaveTextContent("Q");
	});

	it("is truncated by the layout, not wrapped over the pills", async () => {
		state.answer = () => Promise.resolve(named("Đ".repeat(80)));
		bar();
		expect((await screen.findByTestId("brand-name")).className).toContain(
			"truncate",
		);
	});
});

describe("a build that has a title", () => {
	it.each([
		["vi", "Quán Thử Chín"],
		["en", "Test Shop Nine"],
	] as const)(
		"uses its own title in %s and makes no call",
		async (language, title) => {
			state.title = { vi: "Quán Thử Chín", en: "Test Shop Nine" };
			bar({ language });
			expect(screen.getByTestId("brand-name")).toHaveTextContent(title);
			await act(async () => undefined);
			expect(state.calls).toEqual([]);
			expect(screen.getByTestId("brand-name")).toHaveTextContent(title);
		},
	);

	it("keeps its title even when the database would say another name", async () => {
		state.title = { vi: "Quán Thử Chín", en: "Test Shop Nine" };
		state.answer = () => Promise.resolve(named("Thương hiệu khác"));
		bar();
		await act(async () => undefined);
		expect(screen.getByTestId("brand-name")).toHaveTextContent("Quán Thử Chín");
		expect(screen.queryByText("Thương hiệu khác")).toBeNull();
	});

	it("treats a title of spaces as none and asks the database", async () => {
		state.title = { vi: "  ", en: " " };
		bar();
		expect(await screen.findByTestId("brand-name")).toHaveTextContent(
			"Thương hiệu mẫu",
		);
	});
});

describe("outside the provider", () => {
	it("draws the build's own title or nothing, and asks nothing", async () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<TopBar member={member()} pills={null} onSignOut={vi.fn()} />
			</I18nProvider>,
		);
		expect(brandName()).toBeNull();
		cleanup();
		state.title = { vi: "Quán Thử Chín", en: "x" };
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<TopBar member={member()} pills={null} onSignOut={vi.fn()} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("brand-name")).toHaveTextContent("Quán Thử Chín");
		expect(state.calls).toEqual([]);
	});
});

// regression (a 390 px phone showed the name as one lower-case letter, cut by the pills): below sm the brand is drawn
// as its letters in capitals and the name is kept for screen readers; from sm up the name is drawn as before.
describe("on a phone", () => {
	it("draws the name's initials in capitals as the mark on phones only, keeping the name for screen readers", async () => {
		state.answer = () => Promise.resolve(named("đồ uống mẫu"));
		bar();
		const name = await screen.findByTestId("brand-name");
		expect(name).toHaveTextContent("đồ uống mẫu");
		expect(name.className).toContain("max-sm:sr-only");
		expect(name.className).toContain("truncate");
		const mark = screen.getByTestId("brand-mark");
		expect(mark.textContent).toBe("ĐU");
		expect(mark).toHaveAttribute("aria-hidden", "true");
		expect(mark.className).toContain("sm:hidden");
	});

	it("keeps a name with no letter to draw, cut by the layout, and draws no mark", async () => {
		state.answer = () => Promise.resolve(named("— · —"));
		bar();
		const name = await screen.findByTestId("brand-name");
		expect(name.className).not.toContain("sr-only");
		expect(screen.queryByTestId("brand-mark")).not.toBeInTheDocument();
	});

	it("draws neither a mark nor a name while the neutral build's name is unknown", () => {
		state.answer = () => new Promise(() => undefined);
		bar();
		expect(brandName()).not.toBeInTheDocument();
		expect(screen.queryByTestId("brand-mark")).not.toBeInTheDocument();
	});

	it("uses the build's own title for the mark too", () => {
		state.title = { vi: "Quán Thử Chín", en: "Test Shop Nine" };
		bar();
		expect(screen.getByTestId("brand-mark").textContent).toBe("QT");
		cleanup();
		bar({ language: "en" });
		expect(screen.getByTestId("brand-mark").textContent).toBe("TS");
	});
});

describe("the brand's initials (unit)", () => {
	it.each([
		["Quán Mẫu Một", "QM"],
		["đồ uống mẫu", "ĐU"],
		["quán", "Q"],
		["  ấm   trà  ", "ẤT"],
		["ô thử", "ÔT"],
		["3 Sao", "3S"],
		["(nhà) & bếp", "NB"],
		["😀 ăn", "Ă"],
		["", null],
		["— · —", null],
	])("reads %j as %j", (name, expected) => {
		expect(brandInitials(name)).toBe(expected);
	});
});

describe("the answer, cleaned (unit)", () => {
	it.each([
		[{ display_name: "Thương hiệu mẫu" }, "Thương hiệu mẫu"],
		[{ display_name: "  Thương   hiệu\tmẫu  " }, "Thương hiệu mẫu"],
		[{ display_name: "A\u0000B\u001fC\u007fD\u0085E" }, "A B C D E"],
		[{ display_name: "a\nb" }, "a b"],
		[{ display_name: "x", brand_key: "brand-1", store_ids: [] }, "x"],
		[{ display_name: "Q".repeat(81) }, "Q".repeat(80)],
		[{ display_name: "😀".repeat(81) }, "😀".repeat(80)],
		[{ display_name: "" }, null],
		[{ display_name: "\u0000\u0001" }, null],
		[{ display_name: 5 }, null],
		[{}, null],
		[null, null],
		[undefined, null],
		["text", null],
		[5, null],
		[true, null],
		[[], null],
	])("reads %j as %j", (answer, expected) => {
		expect(brandNameOf(answer)).toBe(expected);
	});

	it("never grows a name past the table's own limit", () => {
		expect(BRAND_NAME_MAX).toBe(80);
	});

	it("reads the build's title for the language, trimmed", () => {
		state.title = { vi: " Quán Thử Chín ", en: "" };
		expect(builtInTitle("vi")).toBe("Quán Thử Chín");
		expect(builtInTitle("en")).toBe("");
		state.title = NO_TITLE;
		expect(builtInTitle("vi")).toBe("");
	});

	it("calls counter_brand with the store and nothing else", async () => {
		const rpc = vi.fn().mockResolvedValue({
			data: { display_name: "Thương hiệu mẫu" },
			error: null,
		});
		await expect(counterBrandName({ rpc } as never, STORE_A)).resolves.toBe(
			"Thương hiệu mẫu",
		);
		expect(rpc).toHaveBeenCalledExactlyOnceWith("counter_brand", {
			p_store: STORE_A,
		});
	});
});

describe("the other screens that carry the name", () => {
	function preview() {
		render(
			<QueryClientProvider client={queries}>
				<I18nProvider language="vi" catalogs={catalogs}>
					<BrandNameProvider>
						<CustomerPreview
							order={orderOf("a", "preparing", {
								lines: [line("Phin nâu đá")],
							})}
						/>
					</BrandNameProvider>
				</I18nProvider>
			</QueryClientProvider>,
		);
	}

	it("tells the customer preview the name once it is known, and draws no empty line before", async () => {
		preview();
		const card = screen.getByTestId("customer-preview");
		expect(within(card).queryByTestId("customer-preview-title")).toBeNull();
		expect(
			within(card).getByTestId("customer-preview-body"),
		).toBeInTheDocument();
		expect(
			await screen.findByTestId("customer-preview-title"),
		).toHaveTextContent("Thương hiệu mẫu");
	});

	it("draws the preview's name as text", async () => {
		state.answer = () => Promise.resolve(named("<b>Mẫu</b>"));
		preview();
		const title = await screen.findByTestId("customer-preview-title");
		expect(title.textContent).toBe("<b>Mẫu</b>");
		expect(title.querySelector("b")).toBeNull();
	});

	const t = (key: string) => key;
	const context = {
		store: "Cửa hàng mẫu",
		printedAt: new Date("2026-11-30T02:00:00Z"),
	};

	it("prints the name on the first line of the ticket when it is known", () => {
		const ticket = ticketOf(
			orderOf("a", "accepted", { lines: [line("Phin nâu đá")] }),
			{ ...context, brand: "Thương hiệu mẫu" },
			t,
		);
		expect(ticket.lines[0]).toEqual({
			text: "Thương hiệu mẫu",
			size: "normal",
			align: "center",
		});
		expect(ticket.lines[1]?.text).toBe("Cửa hàng mẫu");
	});

	it("leaves the name's line out of the ticket when it is not known, and prints no empty line", () => {
		const ticket = ticketOf(
			orderOf("a", "accepted", { lines: [line("Phin nâu đá")] }),
			{ ...context, brand: "" },
			t,
		);
		expect(ticket.lines[0]?.text).toBe("Cửa hàng mẫu");
		expect(ticket.lines.filter((entry) => entry.text === "")).toEqual([]);
	});

	it("says the name once when the store carries the brand's own name, whatever the spaces around it", () => {
		for (const store of ["Thương hiệu mẫu", "  Thương hiệu mẫu "]) {
			const ticket = ticketOf(
				orderOf("a", "accepted", { lines: [line("Phin nâu đá")] }),
				{ ...context, brand: "Thương hiệu mẫu", store },
				t,
			);
			const text = ticket.lines.map((entry) => entry.text.trim());
			expect(text.filter((entry) => entry === "Thương hiệu mẫu")).toEqual([
				"Thương hiệu mẫu",
			]);
			expect(ticket.lines[0]?.size).toBe("normal");
		}
	});

	it("keeps both lines when the store's name only starts like the brand's", () => {
		const ticket = ticketOf(
			orderOf("a", "accepted", { lines: [line("Phin nâu đá")] }),
			{ ...context, brand: "Thương hiệu mẫu", store: "Thương hiệu mẫu 2" },
			t,
		);
		expect(ticket.lines[0]?.text).toBe("Thương hiệu mẫu");
		expect(ticket.lines[1]?.text).toBe("Thương hiệu mẫu 2");
	});
});
