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
import {
	isPlainKey,
	plainWordingProblems,
	SIGN_OFF_WORD,
} from "../i18n/plain-wording";
import { REFUSAL_KEYS } from "./menu-import";
import { SoldOutPage } from "./sold-out-page";

// counter:component/menu-import (Món, the owner's one-time import of the menu from the POS, ADR-060) with the server
// faked at client.rpc:
// - decision table, role x menu: an owner with an empty menu sees the action; a manager or staff member with an empty
//   menu sees a plain sentence that the owner can import it and no button; any role with a menu sees the list and
//   never the action; an owner at a store with no single brand to fill sees why and no button;
// - state transitions: the action opens a confirmation (nothing is sent before it) that names the store and says it
//   is done once and only into an empty menu; Cancel and Esc close it without a call; Import makes one call, the
//   buttons wait while it runs, a double tap makes one call; the answer shows its counts and the menu is read again
//   and shows the items;
// - decision table of the answer: imported, imported with nothing, refused already_imported, refused menu_not_empty,
//   42501, 22023, no network, an unknown error, no usable answer: each in plain words by its code; a refusal that
//   trying again cannot change leaves no button, a failure that may pass keeps the confirmation open to try again;
// - security (error guessing): markup in a POS item name or a store name is written as text; the server's own error
//   text and ids are never shown; nothing is written to the console; the call carries the brand and the store only;
// - quality: the confirmation is a labelled modal dialog with the focus on Cancel, the action and the buttons are at
//   least 44 px, the words are plain keys in both languages without the sign-off word, in English too, and a brand's
//   pack words the lead but never a refusal's sign-off.

const STORE = "11111111-0000-4000-8000-00000000000a";
const BRAND = "22222222-0000-4000-8000-0000000000b1";
const OTHER_BRAND = "22222222-0000-4000-8000-0000000000b2";
const MARKUP = '<img src=x onerror="alert(1)">';
const COUNTS = {
	categories: 3,
	items: 12,
	sizes: 17,
	restricted: 2,
	option_groups: 4,
	options: 9,
};

type Role = "owner" | "manager" | "staff";
type Answer = unknown | (() => unknown | Promise<unknown>);

const state = vi.hoisted(() => ({
	role: "owner" as Role,
	storeName: "Cửa hàng mẫu A",
	menu: null as unknown,
	afterImport: null as unknown,
	imports: [] as Answer[],
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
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
					if (fn === "import_menu_from_pos") {
						const next = state.imports.shift() as Answer;
						const value = typeof next === "function" ? await next() : next;
						if (value instanceof TypeError) throw value;
						if (
							typeof value === "object" &&
							value !== null &&
							"error" in (value as Record<string, unknown>)
						)
							return { data: null, error: (value as { error: unknown }).error };
						// the import filled the menu: the next read answers it
						if (
							(value as { state?: string } | undefined)?.state === "imported" &&
							state.afterImport !== null
						)
							state.menu = state.afterImport;
						return { data: value, error: null };
					}
					return { data: null, error: null };
				},
			},
		}),
		useMember: () => ({
			member: {
				display_name: "Người mẫu",
				role: state.role,
				stores: [state.storeName],
				store_ids: [STORE],
				tenant_id: "00000000-0000-4000-8000-000000000001",
			},
			userId: "88888888-0000-4000-8000-0000000000aa",
		}),
	};
});
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: state.storeName } }),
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

function counterMenu(
	items: readonly Record<string, unknown>[],
	brands: readonly string[] = [BRAND],
) {
	return {
		store_id: STORE,
		business_date: "2026-11-29",
		day_ends_at: "2026-11-30T00:00:00+07:00",
		ordering: { accepting: true, reason: null },
		items,
		option_groups: [],
		stamp_cards: brands.map((brand) => ({
			brand_id: brand,
			enabled: true,
			stamps_per_reward: 9,
		})),
	};
}

function menuItem(name: string, category = "Đồ uống") {
	return {
		id: `33333333-0000-4000-8000-${name.length.toString().padStart(12, "0")}`,
		brand_id: BRAND,
		category,
		name,
		order_types: ["table"],
		available: true,
		sold_out_until: null,
		sizes: [{ id: "s1", label: null, price: 29_000, is_default: true }],
		option_group_ids: [],
		counts_for_stamps: true,
	};
}

const EMPTY = counterMenu([]);
const FILLED = counterMenu([
	menuItem("Cà phê sữa"),
	menuItem("Trà đào", "Trà"),
]);

function wrap(
	language: "vi" | "en" = "vi",
	copy?: { vi: Record<string, string>; en: Record<string, string> },
) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider language={language} catalogs={catalogs} copy={copy ?? null}>
				<SoldOutPage />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

const importCalls = () =>
	state.calls.filter((call) => call.fn === "import_menu_from_pos");
const menuCalls = () =>
	state.calls.filter((call) => call.fn === "counter_menu");
const action = () =>
	screen.findByRole("button", { name: "Nhập thực đơn từ POS" });
const confirmButton = () => screen.getByTestId("menu-import-confirm");

async function openConfirmation() {
	fireEvent.click(await action());
	return await screen.findByRole("dialog");
}

beforeEach(() => {
	state.role = "owner";
	state.storeName = "Cửa hàng mẫu A";
	state.menu = EMPTY;
	state.afterImport = FILLED;
	state.imports = [];
	state.calls = [];
	state.toasts = [];
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("decision table: role x menu", () => {
	it("owner, empty menu: says the menu is empty and offers the one action", async () => {
		wrap();
		const panel = await screen.findByTestId("menu-empty");
		expect(within(panel).getByRole("heading")).toHaveTextContent(
			"Thực đơn chưa có món nào",
		);
		expect(panel).toHaveTextContent("danh mục POS của Cửa hàng mẫu A");
		expect(within(panel).getAllByRole("button")).toHaveLength(1);
		expect(await action()).toBeEnabled();
		// the search of an empty list is not offered
		expect(screen.queryByTestId("menu-search")).toBeNull();
		expect(importCalls()).toHaveLength(0);
	});

	it.each(["manager", "staff"] as const)(
		"%s, empty menu: a plain sentence that the owner can import it, no button, no call",
		async (role) => {
			state.role = role;
			wrap();
			const panel = await screen.findByTestId("menu-empty");
			expect(panel).toHaveTextContent(
				"Chủ quán có thể nhập thực đơn từ POS ở màn hình này.",
			);
			expect(within(panel).queryByRole("button")).toBeNull();
			expect(screen.queryByTestId("menu-import")).toBeNull();
			expect(importCalls()).toHaveLength(0);
		},
	);

	it.each(["owner", "manager", "staff"] as const)(
		"%s, a menu with items: the list and never the action",
		async (role) => {
			state.role = role;
			state.menu = FILLED;
			wrap();
			expect(await screen.findAllByTestId("menu-row")).toHaveLength(2);
			expect(screen.queryByTestId("menu-empty")).toBeNull();
			expect(screen.queryByTestId("menu-import")).toBeNull();
			expect(screen.queryByText("Nhập thực đơn từ POS")).toBeNull();
			expect(screen.getByTestId("menu-search")).toBeVisible();
		},
	);

	it.each([
		["no brand covers the store", []],
		["several brands cover the store", [BRAND, OTHER_BRAND]],
	])("owner, empty menu, %s: told why, no button", async (_name, brands) => {
		state.menu = counterMenu([], brands);
		wrap();
		const panel = await screen.findByTestId("menu-empty");
		expect(panel).toHaveTextContent("chưa thuộc đúng một thương hiệu");
		expect(within(panel).queryByRole("button")).toBeNull();
	});
});

describe("the confirmation", () => {
	it("opens with the store's name and says it is done once and only into an empty menu; nothing is sent yet", async () => {
		wrap();
		const dialog = await openConfirmation();
		expect(dialog).toHaveAttribute("aria-modal", "true");
		expect(dialog).toHaveAccessibleName("Nhập thực đơn từ POS?");
		expect(screen.getByTestId("menu-import-store")).toHaveTextContent(
			"danh mục POS của Cửa hàng mẫu A",
		);
		expect(dialog).toHaveTextContent("Chỉ nhập được một lần");
		expect(dialog).toHaveTextContent("chỉ vào thực đơn đang trống");
		expect(importCalls()).toHaveLength(0);
	});

	it("puts the focus on Cancel (nothing is one Enter away) and gives it back to the action on closing", async () => {
		wrap();
		const opener = await action();
		opener.focus();
		fireEvent.click(opener);
		await screen.findByRole("dialog");
		expect(screen.getByTestId("menu-import-cancel")).toHaveFocus();
		fireEvent.click(screen.getByTestId("menu-import-cancel"));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(opener).toHaveFocus();
		expect(importCalls()).toHaveLength(0);
	});

	it("closes with Esc and with the corner button, each without a call", async () => {
		wrap();
		await openConfirmation();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		await openConfirmation();
		fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(importCalls()).toHaveLength(0);
		// and it opens again
		await openConfirmation();
	});

	it("keeps 44 px or more for the action and every button of the confirmation", async () => {
		wrap();
		expect(await action()).toHaveClass("min-h-14");
		await openConfirmation();
		expect(screen.getByTestId("menu-import-cancel")).toHaveClass("min-h-14");
		expect(confirmButton()).toHaveClass("min-h-14");
		expect(screen.getByRole("button", { name: "Đóng" })).toHaveClass("size-11");
	});
});

describe("the call", () => {
	it("makes one call with the brand and the store, reads the menu again and shows the counts and the items", async () => {
		state.imports = [{ state: "imported", counts: COUNTS, menu_version: "5" }];
		wrap();
		await openConfirmation();
		const before = menuCalls().length;
		fireEvent.click(confirmButton());
		const result = await screen.findByTestId("menu-import-result");
		expect(importCalls()).toHaveLength(1);
		expect(importCalls()[0]).toEqual({
			fn: "import_menu_from_pos",
			args: { p_brand: BRAND, p_store: STORE },
		});
		expect(result).toHaveTextContent("Đã nhập thực đơn từ POS");
		for (const [key, value] of Object.entries(COUNTS))
			expect(screen.getByTestId(`menu-import-count-${key}`)).toHaveTextContent(
				String(value),
			);
		expect(result).toHaveTextContent("Món rượu, bia để ẩn");
		// the menu is read again and its items are on the screen; the action is gone
		await waitFor(() => expect(menuCalls().length).toBeGreaterThan(before));
		expect(await screen.findAllByTestId("menu-row")).toHaveLength(2);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByTestId("menu-import")).toBeNull();
		expect(screen.queryByTestId("menu-empty")).toBeNull();
	});

	it("keeps the button busy and disabled while it runs, and a double tap sends one call", async () => {
		let release: (value: unknown) => void = () => undefined;
		state.imports = [
			() =>
				new Promise((resolve) => {
					release = resolve;
				}),
		];
		wrap();
		const dialog = await openConfirmation();
		fireEvent.click(confirmButton());
		fireEvent.click(confirmButton());
		expect(confirmButton()).toBeDisabled();
		expect(confirmButton()).toHaveAttribute("aria-busy", "true");
		expect(confirmButton()).toHaveTextContent("Đang nhập…");
		expect(screen.getByTestId("menu-import-cancel")).toBeDisabled();
		expect(screen.getByRole("button", { name: "Đóng" })).toBeDisabled();
		// Esc does not close a dialog that is working
		fireEvent.keyDown(document, { key: "Escape" });
		expect(dialog).toBeVisible();
		await waitFor(() => expect(importCalls()).toHaveLength(1));
		await act(async () => {
			release({ state: "imported", counts: COUNTS });
		});
		await screen.findByTestId("menu-import-result");
		expect(importCalls()).toHaveLength(1);
	});

	it("answers two taps that land before the first render with one call", async () => {
		let release: (value: unknown) => void = () => undefined;
		state.imports = [
			() =>
				new Promise((resolve) => {
					release = resolve;
				}),
		];
		wrap();
		await openConfirmation();
		const button = confirmButton();
		// both clicks inside one act: the button is not disabled between them
		act(() => {
			button.click();
			button.click();
		});
		await waitFor(() => expect(importCalls()).toHaveLength(1));
		await act(async () => {
			release({ state: "imported", counts: COUNTS });
		});
		await screen.findByTestId("menu-import-result");
		expect(importCalls()).toHaveLength(1);
	});

	it("says in words that a POS with nothing to sell imported nothing, and does not offer the import again", async () => {
		state.imports = [
			{
				state: "imported",
				counts: { ...COUNTS, categories: 0, items: 0, sizes: 0, options: 0 },
			},
		];
		state.afterImport = EMPTY;
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		const result = await screen.findByTestId("menu-import-result");
		expect(result).toHaveTextContent("chưa có món nào bán được");
		expect(result).toHaveTextContent("Cửa hàng mẫu A");
		expect(screen.queryByTestId("menu-import-count-items")).toBeNull();
		await waitFor(() => expect(menuCalls().length).toBeGreaterThan(1));
		expect(screen.queryByTestId("menu-import")).toBeNull();
		expect(screen.queryByTestId("menu-empty")).toBeNull();
	});

	it("keeps the result when every imported item is hidden and the menu still shows none", async () => {
		state.imports = [
			{ state: "imported", counts: { ...COUNTS, items: 2, restricted: 2 } },
		];
		state.afterImport = EMPTY;
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-result");
		expect(
			screen.getByTestId("menu-import-count-restricted"),
		).toHaveTextContent("2");
		expect(await screen.findByText("Không có món nào.")).toBeVisible();
		expect(screen.queryByTestId("menu-import")).toBeNull();
	});
});

describe("decision table of the answer", () => {
	it.each([
		[
			"refused already_imported",
			{ state: "refused", refusal: "already_imported" },
			"đã được nhập từ POS một lần rồi",
		],
		[
			"refused menu_not_empty",
			{ state: "refused", refusal: "menu_not_empty" },
			"đã có món trong thực đơn",
		],
		[
			"42501",
			{ error: { code: "42501", message: "only an owner with every store" } },
			"Chỉ chủ quán có quyền với mọi cửa hàng",
		],
		[
			"22023",
			{ error: { code: "22023", message: "the store is not a store" } },
			"không thuộc thương hiệu",
		],
	])(
		"%s: said in plain words in place of the button; the confirmation closes",
		async (_name, answer, words) => {
			state.imports = [answer];
			wrap();
			await openConfirmation();
			fireEvent.click(confirmButton());
			const refusal = await screen.findByTestId("menu-import-refusal");
			expect(refusal).toHaveTextContent(words);
			expect(refusal).toHaveAttribute("role", "alert");
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(screen.queryByTestId("menu-import")).toBeNull();
			expect(screen.queryByTestId("menu-import-result")).toBeNull();
			expect(importCalls()).toHaveLength(1);
			// the sign-off word is not in an error
			expect(refusal.textContent ?? "").not.toMatch(SIGN_OFF_WORD);
		},
	);

	it("reads the menu again after a refusal as data (another device may have changed it)", async () => {
		state.imports = [{ state: "refused", refusal: "menu_not_empty" }];
		wrap();
		await openConfirmation();
		const before = menuCalls().length;
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-refusal");
		await waitFor(() => expect(menuCalls().length).toBeGreaterThan(before));
	});

	it.each([
		[
			"no network",
			new TypeError("Failed to fetch"),
			"Không có mạng. Thử lại khi có mạng.",
		],
		[
			"an unknown error",
			{ error: { code: "XX000", message: "boom" } },
			"Chưa làm được. Thử lại.",
		],
		["no answer", null, "Chưa làm được. Thử lại."],
		[
			"an answer that is not one",
			{ state: "queued" },
			"Chưa làm được. Thử lại.",
		],
	])(
		"%s: said in the confirmation, which stays open and tries again",
		async (_name, answer, words) => {
			state.imports = [
				answer,
				{ state: "imported", counts: COUNTS, menu_version: "6" },
			];
			wrap();
			await openConfirmation();
			fireEvent.click(confirmButton());
			const error = await screen.findByTestId("menu-import-error");
			expect(error).toHaveTextContent(words);
			expect(screen.getByRole("dialog")).toBeVisible();
			expect(confirmButton()).toBeEnabled();
			expect(importCalls()).toHaveLength(1);
			// trying again is one more call, and it works
			fireEvent.click(confirmButton());
			await screen.findByTestId("menu-import-result");
			expect(importCalls()).toHaveLength(2);
			expect(screen.queryByTestId("menu-import-error")).toBeNull();
		},
	);

	it("clears an earlier failure when the confirmation is opened again", async () => {
		state.imports = [new TypeError("Failed to fetch")];
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-error");
		fireEvent.click(screen.getByTestId("menu-import-cancel"));
		await openConfirmation();
		expect(screen.queryByTestId("menu-import-error")).toBeNull();
	});
});

describe("security", () => {
	it("writes markup in a POS item name and a store name as text", async () => {
		state.storeName = `Quán ${MARKUP}`;
		state.afterImport = counterMenu([menuItem(MARKUP, `Nhóm ${MARKUP}`)]);
		state.imports = [{ state: "imported", counts: COUNTS }];
		const { container } = wrap();
		const dialog = await openConfirmation();
		expect(dialog).toHaveTextContent(`Quán ${MARKUP}`);
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-result");
		const row = await screen.findByTestId("menu-row");
		expect(row).toHaveTextContent(MARKUP);
		expect(container.querySelector("img")).toBeNull();
		expect(document.body.querySelector("img")).toBeNull();
	});

	it("never shows the server's own error text or ids", async () => {
		state.imports = [
			{
				error: {
					code: "42501",
					message: `only an owner with every store of the brand ${BRAND} <b>secret</b>`,
				},
			},
		];
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-refusal");
		expect(document.body.textContent).not.toContain(BRAND);
		expect(document.body.textContent).not.toContain("secret");
		expect(document.body.textContent).not.toContain("only an owner");
	});

	it("writes nothing to the console on any answer", async () => {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map(
			(level) => vi.spyOn(console, level).mockImplementation(() => undefined),
		);
		state.imports = [
			{ error: { code: "XX000", message: "boom Người mẫu" } },
			{ state: "refused", refusal: "already_imported" },
		];
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-error");
		fireEvent.click(confirmButton());
		await screen.findByTestId("menu-import-refusal");
		for (const spy of spies) expect(spy).not.toHaveBeenCalled();
	});

	it.each(["manager", "staff"] as const)(
		"a %s has no way to open the confirmation or send the call from the screen",
		async (role) => {
			state.role = role;
			wrap();
			await screen.findByTestId("menu-empty");
			fireEvent.keyDown(document, { key: "Enter" });
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(importCalls()).toHaveLength(0);
		},
	);

	it("an owner whose scope the server knows better: the server's refusal of the call is what is told", async () => {
		state.imports = [{ error: { code: "42501", message: "refused" } }];
		wrap();
		await openConfirmation();
		fireEvent.click(confirmButton());
		expect(await screen.findByTestId("menu-import-refusal")).toHaveTextContent(
			"Chỉ chủ quán",
		);
	});
});

describe("words", () => {
	it("holds every word of the import in both languages, with the refusals among the plain messages", () => {
		const keys = Object.keys(catalogs.vi).filter((key) =>
			key.startsWith("menuImport."),
		);
		expect(keys.length).toBeGreaterThanOrEqual(20);
		for (const language of ["vi", "en"] as const)
			for (const key of keys) {
				expect(catalogs[language][key], `${language} ${key}`).toBeTruthy();
			}
		for (const key of Object.values(REFUSAL_KEYS)) {
			expect(isPlainKey(key), key).toBe(true);
			expect(catalogs.vi[key] ?? "", key).not.toMatch(SIGN_OFF_WORD);
			expect(catalogs.en[key] ?? "", key).not.toMatch(SIGN_OFF_WORD);
		}
		// the failures the confirmation says are the shared plain ones
		expect(isPlainKey("common.failed")).toBe(true);
		expect(isPlainKey("common.network")).toBe(true);
	});

	it("tells each refusal by its code, and the codes are the server's", () => {
		expect(Object.keys(REFUSAL_KEYS).sort()).toEqual([
			"22023",
			"42501",
			"already_imported",
			"menu_not_empty",
		]);
	});

	it("says the same in English, with the store named", async () => {
		state.imports = [{ state: "refused", refusal: "already_imported" }];
		wrap("en");
		const panel = await screen.findByTestId("menu-empty");
		expect(panel).toHaveTextContent("The menu has no items yet");
		expect(panel).toHaveTextContent("Cửa hàng mẫu A");
		fireEvent.click(
			screen.getByRole("button", { name: "Import the menu from the POS" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveAccessibleName("Import the menu from the POS?");
		expect(dialog).toHaveTextContent("This can be done once");
		fireEvent.click(screen.getByRole("button", { name: "Import the menu" }));
		expect(await screen.findByTestId("menu-import-refusal")).toHaveTextContent(
			"already imported from the POS once",
		);
	});

	it("lets a brand's pack word the lead, and catches a pack that signs off a refusal", async () => {
		wrap("vi", {
			vi: { "menuImport.title": "Quầy còn trống thực đơn" },
			en: {},
		});
		expect(await screen.findByTestId("menu-empty")).toHaveTextContent(
			"Quầy còn trống thực đơn",
		);
		const key = REFUSAL_KEYS.already_imported;
		expect(
			plainWordingProblems(catalogs.vi, { [key]: "Nhập rồi đây nhé" }),
		).toEqual([
			`${key} is a plain message: its text must not carry the sign-off word`,
		]);
		expect(
			plainWordingProblems(catalogs.vi, { "menuImport.title": "Trống đây" }),
		).toEqual([]);
	});
});
