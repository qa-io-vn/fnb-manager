import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DemoSettingsStore } from "@fnb/demo-analytics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, type Language } from "../../i18n";
import { MenuImportAnswerError } from "../../settings/brands/menu-import";
import { createDemoSettingsSource } from "../../settings/demo-settings-source";
import {
	type BrandEntry,
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	type Membership,
	type MenuImportAnswer,
	type SettingsSource,
	SettingsWriteError,
} from "../../settings/source";
import ThuongHieuPage, {
	brandNameErrorKey,
	withSavedBrandName,
} from "./thuong-hieu-page";

// Test design (ISTQB) of Cài đặt → Thương hiệu, rendered with the demo source (synthetic brand-1 over the two demo
// stores) and the server faked at the source's calls:
// - decision table, role x scope -> what is shown: an owner with every store renames and imports; an owner limited to
//   the brand's stores imports but reads the name; an owner limited to fewer stores and every manager read the name
//   and are told the owner imports; staff, viewers and non-members see the reason and no brand at all (the brands are
//   never read for them);
// - state transitions of the import: idle (the action waits for a store and its count) -> confirming (nothing sent;
//   it names the store and says once; the focus on Cancel) -> cancel or Esc -> idle (no call, the focus back on the
//   action); confirming -> running (busy) -> done with the counts | refused | failed -> try again -> done;
// - a double click and two clicks in one frame send one call;
// - the answers in plain words: already_imported, menu_not_empty, 42501, 22023, no network, a malformed answer, an
//   import of nothing; a catalogue with nothing to import blocks the action; a count that fails to load blocks it too;
// - the name: equivalence partitions and boundary values in the field (empty, spaces only, 80 and 81 characters, a
//   control character), the save of a trimmed name, the server's refusals (forbidden, the column check, no network);
// - security (error guessing): a name with markup is written as text, nothing is written to the console during the
//   flows, and no source file of the page writes to the console at all.

const TENANT = {
	id: "33333333-3333-4333-8333-333333333333",
	name: "Quán mẫu",
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
};

const OWNER: Membership = { role: "owner", storeIds: null };
const MARKUP = '<img src=x onerror="alert(1)">';
const COUNTS = {
	categories: 3,
	items: 12,
	sizes: 17,
	restricted: 2,
	optionGroups: 4,
	options: 9,
};

const current = vi.hoisted(() => ({
	state: { status: "loading" } as unknown,
}));

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({ tenant: TENANT, stores: [] }),
}));

vi.mock("../../settings/settings-source-context", () => ({
	useSettingsSourceState: () => current.state,
	useRetrySettingsSource: () => () => undefined,
}));

vi.mock("../../settings/catch-up/catch-up-context", () => ({
	useCatchUpRunner: () => ({
		running: false,
		problem: null,
		completed: false,
		start: () => undefined,
		abort: () => undefined,
		dismiss: () => undefined,
	}),
}));

type Overrides = Partial<SettingsSource>;

function renderPage({
	membership = OWNER,
	overrides = {},
	language = "vi",
}: {
	readonly membership?: Membership | null;
	readonly overrides?: Overrides;
	readonly language?: Language;
} = {}) {
	const demo = createDemoSettingsSource(new DemoSettingsStore());
	const calls = {
		brands: vi.fn(demo.brands),
		importBrandMenu: vi.fn(demo.importBrandMenu),
		updateBrandName: vi.fn(demo.updateBrandName),
		menuImportPreview: vi.fn(demo.menuImportPreview),
	};
	const source: SettingsSource = {
		...demo,
		...calls,
		membership: async () => membership,
		...overrides,
	};
	current.state = { status: "ready", source };
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<MemoryRouter>
			<I18nProvider language={language} onLanguageChange={() => undefined}>
				<QueryClientProvider client={client}>
					<ThuongHieuPage />
				</QueryClientProvider>
			</I18nProvider>
		</MemoryRouter>,
	);
	return { source, calls };
}

async function card() {
	return screen.findByTestId("brand-card");
}

async function chooseStore(name = "Cửa hàng mẫu 1") {
	const user = userEvent.setup();
	const select = await screen.findByLabelText(
		"Lấy từ danh mục POS của cửa hàng",
	);
	await user.selectOptions(
		select,
		within(select as HTMLElement).getByRole("option", { name }),
	);
	await screen.findByTestId("brand-import-preview");
	return user;
}

async function openConfirm() {
	const user = await chooseStore();
	await user.click(screen.getByTestId("brand-import-action"));
	return user;
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

const imported: MenuImportAnswer = { state: "imported", counts: COUNTS };

describe("Cài đặt → Thương hiệu", () => {
	let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];

	beforeEach(() => {
		consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
			(method) => vi.spyOn(console, method),
		);
	});

	afterEach(() => {
		for (const spy of consoleSpies) {
			expect(spy, "nothing is written to the console").not.toHaveBeenCalled();
		}
		vi.restoreAllMocks();
	});

	describe("who sees what (decision table)", () => {
		it("lets an owner with every store rename the brand and import its menu", async () => {
			renderPage();
			const brand = await card();
			expect(within(brand).getByTestId("brand-name")).toHaveTextContent(
				"Thương hiệu mẫu",
			);
			expect(within(brand).getByTestId("brand-stores")).toHaveTextContent(
				"Cửa hàng: Cửa hàng mẫu 1, Cửa hàng mẫu 2",
			);
			expect(within(brand).getByLabelText("Tên hiển thị")).toHaveValue(
				"Thương hiệu mẫu",
			);
			expect(within(brand).getByTestId("settings-save-bar")).toBeVisible();
			expect(within(brand).getByTestId("brand-import")).toBeVisible();
			expect(within(brand).getByTestId("brand-import-action")).toHaveAttribute(
				"aria-disabled",
				"true",
			);
			expect(screen.queryByTestId("settings-read-only")).toBeNull();
		});

		it.each([
			[
				"an owner limited to the brand's stores",
				{ role: "owner", storeIds: ["MOCK-S1", "MOCK-S2"] },
				true,
			],
			[
				"an owner limited to one store of the brand",
				{ role: "owner", storeIds: ["MOCK-S1"] },
				false,
			],
			["a manager", { role: "manager", storeIds: null }, false],
			[
				"a store-limited manager",
				{ role: "manager", storeIds: ["MOCK-S1"] },
				false,
			],
		] as const)(
			"shows %s the name read-only, the import: %s",
			async (_name, membership, imports) => {
				const { calls } = renderPage({ membership });
				const brand = await card();
				expect(within(brand).getByTestId("brand-name")).toHaveTextContent(
					"Thương hiệu mẫu",
				);
				expect(
					within(brand).getByTestId("brand-name-read-only"),
				).toHaveTextContent(
					"Chỉ chủ quán có quyền với mọi cửa hàng mới đổi được tên thương hiệu.",
				);
				expect(within(brand).queryByLabelText("Tên hiển thị")).toBeNull();
				expect(within(brand).queryByTestId("settings-save-bar")).toBeNull();
				if (imports) {
					expect(within(brand).getByTestId("brand-import")).toBeVisible();
				} else {
					expect(within(brand).queryByTestId("brand-import")).toBeNull();
					expect(
						within(brand).getByTestId("brand-menu-owner-imports"),
					).toHaveTextContent(
						"Chủ quán có quyền với mọi cửa hàng của thương hiệu nhập được thực đơn từ POS ở trang này.",
					);
					expect(within(brand).queryAllByRole("button")).toEqual([]);
					expect(calls.menuImportPreview).not.toHaveBeenCalled();
				}
				expect(calls.updateBrandName).not.toHaveBeenCalled();
				expect(calls.importBrandMenu).not.toHaveBeenCalled();
			},
		);

		it.each([
			["staff", { role: "staff", storeIds: null }, "role"],
			["a viewer", { role: "viewer", storeIds: null }, "role"],
			["a publisher", { role: "publisher", storeIds: null }, "role"],
			["a login that is not a member", null, "notMember"],
		] as const)(
			"shows %s the reason and no brand, without reading the brands",
			async (_name, membership, reason) => {
				const { calls } = renderPage({ membership });
				const notice = await screen.findByTestId("settings-read-only");
				await waitFor(() =>
					expect(screen.getByTestId("settings-read-only")).toHaveAttribute(
						"data-reason",
						reason,
					),
				);
				if (reason === "role") {
					expect(notice).toHaveTextContent(
						"Chỉ chủ và quản lý xem được các thương hiệu.",
					);
				}
				expect(screen.queryByTestId("brand-card")).toBeNull();
				expect(screen.queryAllByRole("button")).toEqual([]);
				expect(calls.brands).not.toHaveBeenCalled();
			},
		);
	});

	describe("the menu state", () => {
		function withMenu(menu: BrandEntry["menu"]): Overrides {
			return {
				brands: async () => [
					{
						brandId: "brand-id-1",
						brandKey: "brand-1",
						displayName: "Brand One",
						storeIds: ["MOCK-S1"],
						menu,
						audit: null,
					},
				],
			};
		}

		it("says when and from which store the menu was imported, with no import", async () => {
			renderPage({
				overrides: withMenu({
					kind: "imported",
					storeId: "MOCK-S1",
					importedAt: "2026-11-28T03:00:00Z",
				}),
			});
			expect(
				await screen.findByTestId("brand-menu-imported"),
			).toHaveTextContent(
				"Thực đơn đã được nhập từ danh mục POS của Cửa hàng mẫu 1 ngày 28/11/2026.",
			);
			expect(screen.queryByTestId("brand-import")).toBeNull();
		});

		it("says a menu with items is edited at the counter, with no import", async () => {
			renderPage({ overrides: withMenu({ kind: "hasItems" }) });
			expect(
				await screen.findByTestId("brand-menu-has-items"),
			).toHaveTextContent("Thương hiệu đã có món trong thực đơn.");
			expect(screen.queryByTestId("brand-import")).toBeNull();
		});

		it("chooses the only store of a brand at once and counts its catalogue", async () => {
			renderPage({ overrides: withMenu({ kind: "empty" }) });
			expect(
				await screen.findByTestId("brand-import-preview"),
			).toHaveTextContent(
				/^Danh mục POS của Cửa hàng mẫu 1 có \d+ món với \d+ cỡ và giá, trong \d+ nhóm món\.$/,
			);
			expect(screen.getByTestId("brand-import-action")).not.toHaveAttribute(
				"aria-disabled",
			);
		});

		it("says when no brand exists", async () => {
			renderPage({ overrides: { brands: async () => [] } });
			expect(await screen.findByTestId("brands-empty")).toHaveTextContent(
				"Doanh nghiệp này chưa có thương hiệu nào.",
			);
		});

		it("offers to try again when the brands cannot be read", async () => {
			renderPage({
				overrides: { brands: () => Promise.reject(new Error("offline")) },
			});
			expect(await screen.findByTestId("brands-load-failed")).toBeVisible();
		});
	});

	describe("the import (state transitions)", () => {
		it("waits for a store and its count, then opens a confirmation that sends nothing", async () => {
			const { calls } = renderPage();
			await card();
			const action = screen.getByTestId("brand-import-action");
			await userEvent.setup().click(action);
			expect(screen.queryByTestId("brand-import-confirm")).toBeNull();
			const user = await chooseStore("Cửa hàng mẫu 2");
			expect(calls.menuImportPreview).toHaveBeenLastCalledWith(
				TENANT.id,
				"MOCK-S2",
			);
			await user.click(screen.getByTestId("brand-import-action"));
			const confirm = screen.getByTestId("brand-import-confirm");
			expect(confirm).toHaveTextContent(
				"Nhập thực đơn từ POS của Cửa hàng mẫu 2?",
			);
			expect(screen.getByTestId("brand-import-confirm-body")).toHaveTextContent(
				"Món, cỡ, giá và nhóm tùy chọn được lấy từ danh mục POS của Cửa hàng mẫu 2.",
			);
			expect(screen.getByTestId("brand-import-confirm-once")).toHaveTextContent(
				"Chỉ nhập được một lần và chỉ vào thực đơn đang trống.",
			);
			expect(screen.getByTestId("brand-import-cancel")).toHaveFocus();
			expect(calls.importBrandMenu).not.toHaveBeenCalled();
		});

		it("closes on Cancel and on Esc without a call, the focus back on the action", async () => {
			const { calls } = renderPage();
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-cancel"));
			expect(screen.queryByTestId("brand-import-confirm")).toBeNull();
			expect(screen.getByTestId("brand-import-action")).toHaveFocus();
			await user.click(screen.getByTestId("brand-import-action"));
			await user.keyboard("{Escape}");
			expect(screen.queryByTestId("brand-import-confirm")).toBeNull();
			expect(calls.importBrandMenu).not.toHaveBeenCalled();
		});

		it("runs one call with the buttons waiting, then shows the counts in words", async () => {
			const answer = deferred<MenuImportAnswer>();
			const importBrandMenu = vi.fn(() => answer.promise);
			renderPage({ overrides: { importBrandMenu } });
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			const busy = screen.getByTestId("brand-import-confirm-yes");
			expect(busy).toHaveTextContent("Đang nhập…");
			expect(busy).toHaveAttribute("aria-busy", "true");
			expect(busy).toHaveAttribute("aria-disabled", "true");
			expect(screen.getByTestId("brand-import-cancel")).toHaveAttribute(
				"aria-disabled",
				"true",
			);
			await user.click(screen.getByTestId("brand-import-cancel"));
			await user.keyboard("{Escape}");
			expect(screen.getByTestId("brand-import-confirm")).toHaveAttribute(
				"data-step",
				"running",
			);
			await act(async () => answer.resolve(imported));
			const result = await screen.findByTestId("brand-import-result");
			expect(result).toHaveTextContent(
				"Đã nhập thực đơn từ POS của Cửa hàng mẫu 1",
			);
			expect(
				within(result).getByTestId("brand-import-count-items"),
			).toHaveTextContent("12");
			expect(
				within(result).getByTestId("brand-import-count-sizes"),
			).toHaveTextContent("17");
			expect(within(result).getByText("Món rượu, bia để ẩn")).toBeVisible();
			expect(
				within(result).getByTestId("brand-import-count-restricted"),
			).toHaveTextContent("2");
			expect(importBrandMenu).toHaveBeenCalledTimes(1);
			expect(importBrandMenu).toHaveBeenCalledWith(
				TENANT.id,
				"demo-brand-1",
				"MOCK-S1",
			);
			expect(screen.queryByTestId("brand-import-action")).toBeNull();
		});

		it("imports in the demo, then shows the result and the brand's new state stays imported", async () => {
			const { calls } = renderPage();
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			expect(await screen.findByTestId("brand-import-result")).toBeVisible();
			await waitFor(() =>
				expect(screen.getByTestId("brand-menu")).toHaveAttribute(
					"data-menu",
					"imported",
				),
			);
			expect(calls.importBrandMenu).toHaveBeenCalledTimes(1);
		});

		it("sends one call for a double click", async () => {
			const answer = deferred<MenuImportAnswer>();
			const importBrandMenu = vi.fn(() => answer.promise);
			renderPage({ overrides: { importBrandMenu } });
			await card();
			const user = await openConfirm();
			await user.dblClick(screen.getByTestId("brand-import-confirm-yes"));
			await act(async () => answer.resolve(imported));
			await screen.findByTestId("brand-import-result");
			expect(importBrandMenu).toHaveBeenCalledTimes(1);
		});

		it("sends one call for two clicks in the same frame, before the page renders again", async () => {
			const answer = deferred<MenuImportAnswer>();
			const importBrandMenu = vi.fn(() => answer.promise);
			renderPage({ overrides: { importBrandMenu } });
			await card();
			await openConfirm();
			const yes = screen.getByTestId("brand-import-confirm-yes");
			act(() => {
				fireEvent.click(yes);
				fireEvent.click(yes);
			});
			await act(async () => answer.resolve(imported));
			await screen.findByTestId("brand-import-result");
			expect(importBrandMenu).toHaveBeenCalledTimes(1);
		});

		it("keeps the confirmation open after a lost connection, and a second try imports", async () => {
			const importBrandMenu = vi
				.fn<SettingsSource["importBrandMenu"]>()
				.mockRejectedValueOnce(new SettingsWriteError("network"))
				.mockResolvedValueOnce(imported);
			renderPage({ overrides: { importBrandMenu } });
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			const error = await screen.findByTestId("brand-import-error");
			expect(error).toHaveTextContent(
				"Chưa nhập được vì mất kết nối; kiểm tra mạng rồi thử lại.",
			);
			expect(error).toHaveAttribute("role", "alert");
			const retry = screen.getByTestId("brand-import-confirm-yes");
			expect(retry).toHaveTextContent("Thử lại");
			await user.click(retry);
			expect(await screen.findByTestId("brand-import-result")).toBeVisible();
			expect(importBrandMenu).toHaveBeenCalledTimes(2);
		});

		it("closes a failure on Cancel without another call", async () => {
			const importBrandMenu = vi
				.fn<SettingsSource["importBrandMenu"]>()
				.mockRejectedValue(new SettingsWriteError("network"));
			renderPage({ overrides: { importBrandMenu } });
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			await screen.findByTestId("brand-import-error");
			await user.click(screen.getByTestId("brand-import-cancel"));
			expect(screen.queryByTestId("brand-import-confirm")).toBeNull();
			expect(screen.getByTestId("brand-import-action")).toBeVisible();
			expect(importBrandMenu).toHaveBeenCalledTimes(1);
		});
	});

	describe("the import's answers in plain words", () => {
		it.each([
			[
				"already_imported",
				async () =>
					({ state: "refused", refusal: "already_imported" }) as const,
				"Thực đơn của thương hiệu đã được nhập từ POS một lần rồi, không nhập lại được.",
			],
			[
				"menu_not_empty",
				async () => ({ state: "refused", refusal: "menu_not_empty" }) as const,
				"Thương hiệu đã có món trong thực đơn nên không nhập được từ POS.",
			],
			[
				"42501",
				() => Promise.reject(new SettingsWriteError("forbidden")),
				"Chỉ chủ quán có quyền với mọi cửa hàng của thương hiệu mới nhập được thực đơn từ POS.",
			],
			[
				"22023",
				() =>
					Promise.reject(
						new SettingsWriteError("invalid", MENU_IMPORT_STORE_NOT_IN_BRAND),
					),
				"Cửa hàng này không thuộc thương hiệu nên không lấy được thực đơn từ POS của nó.",
			],
		] as const)(
			"says the refusal %s for good, with no button left",
			async (_name, answer, words) => {
				renderPage({
					overrides: {
						importBrandMenu: answer as SettingsSource["importBrandMenu"],
					},
				});
				await card();
				const user = await openConfirm();
				await user.click(screen.getByTestId("brand-import-confirm-yes"));
				const refusal = await screen.findByTestId("brand-import-refusal");
				expect(refusal).toHaveTextContent(words);
				expect(refusal).toHaveAttribute("role", "alert");
				expect(
					within(screen.getByTestId("brand-import")).queryAllByRole("button"),
				).toEqual([]);
			},
		);

		it("says a malformed answer failed, never numbers", async () => {
			renderPage({
				overrides: {
					importBrandMenu: () => Promise.reject(new MenuImportAnswerError()),
				},
			});
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			expect(await screen.findByTestId("brand-import-error")).toHaveTextContent(
				"Chưa nhập được do có lỗi.",
			);
			expect(screen.queryByTestId("brand-import-result")).toBeNull();
		});

		it("says an import of nothing used up the one import", async () => {
			renderPage({
				overrides: {
					importBrandMenu: async () => ({
						state: "imported",
						counts: {
							categories: 0,
							items: 0,
							sizes: 0,
							restricted: 0,
							optionGroups: 0,
							options: 0,
						},
					}),
				},
			});
			await card();
			const user = await openConfirm();
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			expect(
				await screen.findByTestId("brand-import-done-empty"),
			).toHaveTextContent("lần nhập duy nhất đã dùng");
			expect(screen.queryByTestId("brand-import-count-items")).toBeNull();
		});

		it("blocks the import from a catalogue with nothing to take", async () => {
			const { calls } = renderPage({
				overrides: {
					menuImportPreview: async () => ({
						categories: 0,
						items: 0,
						sizes: 0,
					}),
				},
			});
			await card();
			const user = userEvent.setup();
			await user.selectOptions(
				screen.getByLabelText("Lấy từ danh mục POS của cửa hàng"),
				"MOCK-S1",
			);
			expect(
				await screen.findByTestId("brand-import-preview-none"),
			).toHaveTextContent(
				"Danh mục POS của Cửa hàng mẫu 1 chưa có món nào bán được, nên chưa nhập được",
			);
			const action = screen.getByTestId("brand-import-action");
			expect(action).toHaveAttribute("aria-disabled", "true");
			await user.click(action);
			expect(screen.queryByTestId("brand-import-confirm")).toBeNull();
			expect(calls.importBrandMenu).not.toHaveBeenCalled();
		});

		it("blocks the import while the count cannot be read, and offers to read it again", async () => {
			const menuImportPreview = vi
				.fn<SettingsSource["menuImportPreview"]>()
				.mockRejectedValueOnce(new Error("offline"))
				.mockResolvedValue({ categories: 1, items: 2, sizes: 3 });
			renderPage({ overrides: { menuImportPreview } });
			await card();
			const user = userEvent.setup();
			await user.selectOptions(
				screen.getByLabelText("Lấy từ danh mục POS của cửa hàng"),
				"MOCK-S1",
			);
			const failed = await screen.findByTestId("brand-import-preview-failed");
			expect(screen.getByTestId("brand-import-action")).toHaveAttribute(
				"aria-disabled",
				"true",
			);
			await user.click(within(failed).getByRole("button", { name: "Thử lại" }));
			expect(
				await screen.findByTestId("brand-import-preview"),
			).toHaveTextContent("có 2 món với 3 cỡ và giá, trong 1 nhóm món.");
			expect(screen.getByTestId("brand-import-action")).not.toHaveAttribute(
				"aria-disabled",
			);
		});

		it("reads the flow in English too", async () => {
			renderPage({
				language: "en",
				overrides: {
					importBrandMenu: async () => ({
						state: "refused",
						refusal: "already_imported",
					}),
				},
			});
			await card();
			const user = userEvent.setup();
			await user.selectOptions(
				screen.getByLabelText("From the POS catalogue of"),
				"MOCK-S1",
			);
			await screen.findByTestId("brand-import-preview");
			await user.click(screen.getByTestId("brand-import-action"));
			expect(screen.getByTestId("brand-import-confirm-once")).toHaveTextContent(
				"This can be done once, and only into an empty menu.",
			);
			await user.click(screen.getByTestId("brand-import-confirm-yes"));
			expect(
				await screen.findByTestId("brand-import-refusal"),
			).toHaveTextContent(
				"The brand's menu was already imported from the POS once and cannot be imported again.",
			);
		});
	});

	describe("the name", () => {
		async function nameField() {
			const brand = await card();
			return within(brand).getByLabelText("Tên hiển thị");
		}

		it("saves the trimmed name and shows it as the card's heading", async () => {
			const { calls } = renderPage();
			const field = await nameField();
			const user = userEvent.setup();
			await user.clear(field);
			await user.type(field, "  Brand One  ");
			await user.click(screen.getByTestId("settings-save"));
			await waitFor(() =>
				expect(screen.getByTestId("brand-name")).toHaveTextContent("Brand One"),
			);
			expect(calls.updateBrandName).toHaveBeenCalledWith(
				TENANT.id,
				"demo-brand-1",
				"Brand One",
			);
			expect(screen.getByTestId("settings-save-bar-status")).toHaveTextContent(
				"Đã lưu.",
			);
			expect(screen.getByTestId("settings-audit-line")).toHaveTextContent(
				"Bạn sửa lần cuối",
			);
		});

		it.each([
			["", "Nhập tên thương hiệu."],
			["     ", "Nhập tên thương hiệu."],
			["a".repeat(81), "Tối đa 80 ký tự."],
		])("refuses %j before the server, with its words", async (typed, words) => {
			const { calls } = renderPage();
			const field = await nameField();
			fireEvent.change(field, { target: { value: typed } });
			expect(screen.getByTestId("settings-field-error")).toHaveTextContent(
				words,
			);
			expect(field).toHaveAttribute("aria-invalid", "true");
			const save = screen.getByTestId("settings-save");
			expect(save).toHaveAttribute("aria-disabled", "true");
			await userEvent.setup().click(save);
			expect(calls.updateBrandName).not.toHaveBeenCalled();
		});

		it("refuses a control character before the server", async () => {
			renderPage();
			const field = await nameField();
			fireEvent.change(field, { target: { value: "Brand\u0007One" } });
			expect(screen.getByTestId("settings-field-error")).toHaveTextContent(
				"Tên chỉ có một dòng: không dùng dấu xuống dòng, ký tự điều khiển hay ký tự đổi chiều chữ.",
			);
		});

		it("lets 80 characters through", async () => {
			const { calls } = renderPage();
			const field = await nameField();
			fireEvent.change(field, { target: { value: "a".repeat(80) } });
			expect(screen.queryByTestId("settings-field-error")).toBeNull();
			await userEvent.setup().click(screen.getByTestId("settings-save"));
			await waitFor(() =>
				expect(calls.updateBrandName).toHaveBeenCalledWith(
					TENANT.id,
					"demo-brand-1",
					"a".repeat(80),
				),
			);
		});

		it.each([
			[
				"forbidden",
				new SettingsWriteError("forbidden"),
				"Không lưu được: chỉ chủ quán có quyền với mọi cửa hàng mới đổi được tên thương hiệu.",
			],
			[
				"the column check",
				new SettingsWriteError("invalid", "brands_display_name_check"),
				"Không lưu được: tên cần từ 1 đến 80 ký tự trên một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
			],
			[
				"no network",
				new SettingsWriteError("network"),
				"Không lưu được vì mất kết nối; kiểm tra mạng rồi thử lại.",
			],
		])(
			"says the server's refusal (%s) and keeps the name typed",
			async (_name, error, words) => {
				renderPage({
					overrides: { updateBrandName: () => Promise.reject(error) },
				});
				const field = await nameField();
				fireEvent.change(field, { target: { value: "Brand One" } });
				await userEvent.setup().click(screen.getByTestId("settings-save"));
				expect(await screen.findByText(words, { selector: "p" })).toBeVisible();
				expect(field).toHaveValue("Brand One");
				expect(screen.getByTestId("brand-name")).toHaveTextContent(
					"Thương hiệu mẫu",
				);
			},
		);

		it("maps forbidden to the name's own words and keeps every other key", () => {
			expect(brandNameErrorKey("forbidden", "settings.error.forbidden")).toBe(
				"settings.brands.name.forbidden",
			);
			expect(brandNameErrorKey("network", "settings.error.network")).toBe(
				"settings.error.network",
			);
			expect(brandNameErrorKey(null, null)).toBeNull();
		});

		it("puts a saved name into its brand only", () => {
			const brand = (id: string): BrandEntry => ({
				brandId: id,
				brandKey: id,
				displayName: id,
				storeIds: [],
				menu: { kind: "empty" },
				audit: null,
			});
			expect(
				withSavedBrandName([brand("a"), brand("b")], {
					brandId: "b",
					displayName: "Brand B",
					audit: null,
				})?.map((entry) => entry.displayName),
			).toEqual(["a", "Brand B"]);
			expect(
				withSavedBrandName(undefined, {
					brandId: "b",
					displayName: "x",
					audit: null,
				}),
			).toBeUndefined();
		});
	});

	describe("security (error guessing)", () => {
		it("writes a name with markup as text, in the heading, the field and the save bar", async () => {
			renderPage({
				overrides: {
					brands: async () => [
						{
							brandId: "brand-id-1",
							brandKey: "brand-1",
							displayName: MARKUP,
							storeIds: ["MOCK-S1"],
							menu: { kind: "empty" },
							audit: null,
						},
					],
				},
			});
			const brand = await card();
			expect(within(brand).getByTestId("brand-name").textContent).toBe(MARKUP);
			expect(within(brand).getByLabelText("Tên hiển thị")).toHaveValue(MARKUP);
			expect(document.querySelector("img")).toBeNull();
			expect(
				within(brand).getByRole("region", {
					name: `Lưu tên thương hiệu ${MARKUP}`,
				}),
			).toBeVisible();
		});

		it("has no source file that writes to the console", () => {
			const root = join(import.meta.dirname, "..", "..", "settings", "brands");
			const files = [
				join(import.meta.dirname, "thuong-hieu-page.tsx"),
				...readdirSync(root)
					.filter((name) => !name.includes(".test."))
					.map((name) => join(root, name)),
			];
			expect(files.length).toBeGreaterThan(5);
			for (const file of files) {
				expect(readFileSync(file, "utf8"), file).not.toMatch(/\bconsole\./);
			}
		});
	});
});

// Test design (ISTQB) of the brand name under ADR-081 (the review of 2026-12-01, #16): a reader sees the name itself
// beside the reason; a rename reads the tenant list again, so the business is named by the new name at once; the
// field refuses before the server each class app.display_name_valid refuses (a bidirectional override and isolate, a
// lone < and a lone >, a line separator).
describe("Cài đặt → Thương hiệu and ADR-081", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		window.localStorage.clear();
	});

	it.each([
		["a manager", { role: "manager", storeIds: null }],
		["an owner limited to one store", { role: "owner", storeIds: ["MOCK-S1"] }],
	] as const)(
		"shows %s the brand's name read-only",
		async (_who, membership) => {
			renderPage({ membership });
			const brand = await card();
			expect(within(brand).getByTestId("brand-name-value")).toHaveTextContent(
				"Tên hiển thịThương hiệu mẫu",
			);
		},
	);

	it("reads the tenant list again after a rename", async () => {
		const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
		renderPage();
		const brand = await card();
		const field = within(brand).getByLabelText("Tên hiển thị");
		const user = userEvent.setup();
		await user.clear(field);
		await user.type(field, "Brand One");
		await user.click(screen.getByTestId("settings-save"));
		await waitFor(() =>
			expect(invalidate).toHaveBeenCalledWith({
				queryKey: ["demo", "tenants"],
			}),
		);
	});

	it.each([
		["a right-to-left override", "Brand\u202eOne", "ký tự đổi chiều chữ"],
		["a first-strong isolate", "Brand\u2068One", "ký tự đổi chiều chữ"],
		["a line separator", "Brand\u2028One", "dấu xuống dòng"],
		["a lone <", "Brand < One", "Không dùng dấu < hoặc dấu >."],
		["a lone >", "Brand > One", "Không dùng dấu < hoặc dấu >."],
	])("refuses %s before the server", async (_case, typed, words) => {
		const { calls } = renderPage();
		const brand = await card();
		fireEvent.change(within(brand).getByLabelText("Tên hiển thị"), {
			target: { value: typed },
		});
		expect(screen.getByTestId("settings-field-error")).toHaveTextContent(words);
		await userEvent.setup().click(screen.getByTestId("settings-save"));
		expect(calls.updateBrandName).not.toHaveBeenCalled();
	});
});
