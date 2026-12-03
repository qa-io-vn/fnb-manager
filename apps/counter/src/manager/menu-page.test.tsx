import {
	act,
	cleanup,
	createEvent,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	FakeMenuServer,
	G,
	I,
	MARKUP,
	sampleMenu,
	screenWidth,
} from "../test/menu-editor-fixture";
import {
	groupCard,
	groupNames,
	itemRow,
	namesIn,
	renderEditor,
	where,
} from "../test/menu-editor-harness";

// counter:component/menu-page (Quản lý → "Thực đơn và giá", ADR-080, Design 2 screens 16 and 17) with the menu
// editor's functions faked at client.rpc (test/menu-editor-fixture.ts):
// - the list (screen 16): groups and items in the order customers see them, the marks ★ ✦ MỚI from the catalogue keys
//   (a brand's copy pack words them), the prices per size in thousands, "Ẩn trên ứng dụng", a hidden group, alcohol,
//   an empty group, the archived items; markup in a name is text (error guessing, security);
// - decision table of the roles: an editor (can_edit) gets the handles, the add buttons, "Sửa nhóm" and the switches;
//   a manager of one store reads it with the scope note and nothing to press; staff are refused (42501) in words;
// - state transitions of "Đang bán": on → off saved with the version read; a conflict, a refusal, 22023 and a lost
//   network each said in words and the menu read again; the line goes when the page's place changes;
// - the order (WCAG 2.1.1, 2.5.7): Space lifts, the arrows move (kept within the list: boundary values), Space drops
//   with the order seen and the new one, Escape puts it back (no call), a drop in place calls nothing, each step
//   announced; a tap gives Lên / Xuống / Xong / Hủy (Lên disabled at the top); a drag moves the row; a conflict reads
//   the order again;
// - the places: the split view of a tablet (the list stays, the row of the open item is current, "Chưa lưu" on an item
//   left with an edit, which is kept), a phone's item page and its way back, an unknown or archived item, "Thêm món"
//   without a group, the tabs' addresses and the delivery tab's entry; the loading, a failed read and its retry; a store
//   of no brand.

const state = vi.hoisted(() => ({
	server: null as unknown as InstanceType<
		typeof import("../test/menu-editor-fixture").FakeMenuServer
	>,
	role: "manager" as "owner" | "manager" | "staff",
	toasts: [] as string[],
}));

vi.mock("../lib/session", async () => {
	const harness = await import("../test/menu-editor-harness");
	return {
		useSession: () =>
			harness.sessionOf(state.server.client, harness.memberOf(state.role)),
		useMember: () =>
			harness.sessionOf(state.server.client, harness.memberOf(state.role)),
	};
});
vi.mock("../lib/store", () => ({
	useStore: () => ({
		store: {
			id: "11111111-0000-4000-8000-00000000000a",
			name: "Cửa hàng mẫu A",
		},
	}),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));
vi.mock("./takeaway-settings-card", () => ({
	TakeawaySettingsCard: () => <p data-testid="takeaway-card">takeaway</p>,
}));

let restoreWidth: () => void = () => undefined;

beforeEach(() => {
	state.server = new FakeMenuServer();
	state.role = "manager";
	state.toasts = [];
	restoreWidth = screenWidth(false);
});

afterEach(() => {
	cleanup();
	restoreWidth();
});

const saves = () => state.server.callsOf("manager_save_menu_item");
const reorders = () => state.server.callsOf("manager_reorder_menu");
const voice = () => screen.getByTestId("reorder-voice").textContent?.trim();

async function ready() {
	await screen.findByTestId("menu-list");
}

describe("the list (screen 16)", () => {
	it("draws the groups and items in the order customers see them, with marks, prices in thousands and the states", async () => {
		renderEditor();
		await ready();
		expect(groupNames()).toEqual(["Cà phê", "Trà", "Bánh"]);
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		expect(namesIn("Trà")).toEqual(["Trà đào", "Bia lon"]);
		// the marks: ★ and ✦ as symbols named for assistive technology, MỚI as a badge
		const milk = within(itemRow("Cà phê sữa")).getByTestId("menu-item-open");
		expect(milk).toHaveTextContent("Cà phê sữa★ · Bán chạy");
		expect(
			within(itemRow("Bạc xỉu")).getByTestId("menu-item-open"),
		).toHaveTextContent("Bạc xỉu✦ · Nên thử");
		expect(
			within(itemRow("Cà phê muối")).getByTestId("menu-item-open"),
		).toHaveTextContent("Cà phê muốiMới");
		// prices per size in thousands (35.500 is 35,5), the unit said once for assistive technology
		expect(milk).toHaveTextContent("Vừa 29 · Lớn 35 nghìn đồng");
		expect(
			within(itemRow("Bạc xỉu")).getByTestId("menu-item-open"),
		).toHaveTextContent("32,5");
		// "Đang bán": on, off; alcohol has no switch
		expect(
			within(itemRow("Cà phê sữa")).getByRole("switch", {
				name: "Cà phê sữa đang bán",
			}),
		).toHaveAttribute("aria-checked", "true");
		expect(within(itemRow("Cà phê muối")).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"false",
		);
		expect(within(itemRow("Bia lon")).queryByRole("switch")).toBeNull();
		expect(itemRow("Bia lon")).toHaveTextContent("Rượu, bia: không bán");
		// hidden from the app: the item and the group
		expect(itemRow("Trà đào")).toHaveTextContent("Ẩn trên ứng dụng");
		expect(itemRow("Cà phê sữa")).not.toHaveTextContent("Ẩn trên ứng dụng");
		expect(groupCard("Trà")).toHaveTextContent("Đang ẩn");
		expect(groupCard("Cà phê")).not.toHaveTextContent("Đang ẩn");
		expect(groupCard("Cà phê")).toHaveTextContent("Rang mộc · Light roast");
		expect(groupCard("Cà phê")).toHaveTextContent("· 3 món");
		// an empty group offers "Thêm món" in it
		expect(groupCard("Bánh")).toHaveTextContent("Nhóm này chưa có món.");
		expect(
			within(groupCard("Bánh")).getByRole("link", { name: "Thêm món" }),
		).toHaveAttribute("href", `/quan-ly/thuc-don/mon/moi?nhom=${G.cake}`);
		// the archived items, with who and when
		const archived = screen.getByTestId("menu-archived");
		expect(archived).toHaveTextContent("Món đã xóa · 1");
		expect(archived).toHaveTextContent("Trà vải");
		expect(archived).toHaveTextContent("Chủ quán mẫu");
		// the tabs count the items and the toppings
		const tabs = screen.getByTestId("menu-tabs");
		expect(
			within(tabs).getByRole("button", { name: "Món · 5" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(
			within(tabs).getByRole("button", { name: "Topping · 3" }),
		).toHaveAttribute("aria-pressed", "false");
		expect(state.server.calls[0]).toEqual({
			fn: "manager_menu",
			args: { p_store: "11111111-0000-4000-8000-00000000000a" },
		});
	});

	it("words the marks from the brand's copy pack (★ 'Ngả khuyên dùng'), never another name", async () => {
		renderEditor("/quan-ly/thuc-don", {
			copy: {
				vi: { "menu.mark.best_seller": "Ngả khuyên dùng" },
				en: { "menu.mark.best_seller": "Ngả recommends" },
			},
		});
		await ready();
		expect(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-open"),
		).toHaveTextContent("★ · Ngả khuyên dùng");
		expect(screen.getByTestId("menu-editor")).not.toHaveTextContent("Bán chạy");
		expect(document.body.textContent).not.toMatch(/Ngơ/);
	});

	it("draws markup in an item's, a group's and an archived item's name as text (security)", async () => {
		const menu = sampleMenu();
		state.server = new FakeMenuServer({
			...menu,
			groups: menu.groups.map((each) =>
				each.id === G.cake ? { ...each, name: MARKUP } : each,
			),
			items: menu.items.map((each) =>
				each.id === I.bacXiu ? { ...each, name: MARKUP } : each,
			),
			archived_items: menu.archived_items.map((each) => ({
				...each,
				name: MARKUP,
				archived_by_name: MARKUP,
			})),
		});
		renderEditor();
		await ready();
		expect(itemRow(MARKUP)).toHaveTextContent(MARKUP);
		expect(groupCard(MARKUP)).toHaveTextContent(MARKUP);
		expect(screen.getByTestId("menu-archived")).toHaveTextContent(MARKUP);
		expect(document.querySelector("img")).toBeNull();
	});

	it("says a store of no brand has no menu", async () => {
		state.server = new FakeMenuServer({
			...sampleMenu(),
			brand_id: null,
			groups: [],
			items: [],
			option_groups: [],
			archived_items: [],
		});
		renderEditor();
		expect(
			await screen.findByText("Quán này chưa thuộc thương hiệu nào."),
		).toBeInTheDocument();
		expect(screen.queryByTestId("menu-list")).toBeNull();
	});

	it("says an empty menu starts with a group, and 'Thêm món' waits for one", async () => {
		state.server = new FakeMenuServer({
			...sampleMenu(),
			groups: [],
			items: [],
			archived_items: [],
		});
		renderEditor();
		await ready();
		expect(
			screen.getByText("Chưa có nhóm món nào. Bấm Thêm nhóm để bắt đầu."),
		).toBeInTheDocument();
		expect(screen.getByTestId("menu-add-item")).toHaveAttribute(
			"aria-disabled",
			"true",
		);
		expect(screen.queryByTestId("menu-archived")).toBeNull();
	});
});

describe("the read: loading, failing and trying again", () => {
	it("shows the loading line, then the menu", async () => {
		let release: () => void = () => undefined;
		state.server.script("manager_menu", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		renderEditor();
		expect(screen.getByRole("status")).toHaveTextContent("Đang tải…");
		await act(async () => release());
		await ready();
	});

	it.each([
		[
			"42501 (staff, or a member of another tenant)",
			{ error: { code: "42501", message: "not allowed" } },
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		],
		[
			"no network",
			{ network: true as const },
			"Không có mạng. Những gì bạn đã nhập vẫn còn: lưu lại khi có mạng.",
		],
		[
			"an answer that is not the shape",
			{ data: { groups: "nope" } },
			"Chưa lưu được. Thử lại.",
		],
	])(
		"says a failed read in words (%s) and reads again on Tải lại",
		async (_, answer, words) => {
			state.server.script("manager_menu", answer);
			renderEditor();
			expect(await screen.findByTestId("menu-edit-failed")).toHaveTextContent(
				words,
			);
			expect(screen.queryByTestId("menu-list")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
			await ready();
			expect(state.server.callsOf("manager_menu")).toHaveLength(2);
		},
	);
});

describe("the roles (decision table)", () => {
	it.each(["owner", "manager"] as const)(
		"gives a %s who may edit the handles, the add buttons, 'Sửa nhóm' and the switches",
		async (role) => {
			state.role = role;
			renderEditor();
			await ready();
			expect(screen.queryByTestId("menu-edit-readonly")).toBeNull();
			expect(screen.getAllByTestId("menu-item-handle")).toHaveLength(5);
			expect(screen.getAllByTestId("menu-group-handle")).toHaveLength(3);
			expect(screen.getAllByTestId("menu-group-edit")).toHaveLength(3);
			expect(screen.getByTestId("menu-add-item")).toBeInTheDocument();
			expect(screen.getByTestId("menu-add-group")).toBeInTheDocument();
			for (const toggle of screen.getAllByTestId("menu-item-on-sale"))
				expect(toggle).toBeEnabled();
		},
	);

	it("lets a manager of one store (can_edit false) read the menu with the scope note and nothing to press", async () => {
		state.server = new FakeMenuServer(sampleMenu(false));
		renderEditor();
		await ready();
		expect(screen.getByTestId("menu-edit-readonly")).toHaveTextContent(
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		);
		expect(screen.queryAllByTestId("menu-item-handle")).toHaveLength(0);
		expect(screen.queryAllByTestId("menu-group-handle")).toHaveLength(0);
		expect(screen.queryAllByTestId("menu-group-edit")).toHaveLength(0);
		expect(screen.queryByTestId("menu-add-item")).toBeNull();
		expect(screen.queryByTestId("menu-add-group")).toBeNull();
		expect(
			within(groupCard("Bánh")).queryByRole("link", { name: "Thêm món" }),
		).toBeNull();
		for (const toggle of screen.getAllByTestId("menu-item-on-sale"))
			expect(toggle).toBeDisabled();
		// the keys do nothing on a row either: there is no handle to lift
		expect(
			screen.getByTestId("menu-list").querySelector("[data-reorder-id]"),
		).toBeNull();
	});

	it("opens an item read-only for a manager of one store: every field disabled, no save, no delete", async () => {
		state.server = new FakeMenuServer(sampleMenu(false));
		renderEditor(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
		const editor = await screen.findByTestId("menu-item-editor");
		expect(within(editor).getByTestId("menu-item-name")).toBeDisabled();
		expect(within(editor).getByTestId("menu-item-name-en")).toBeDisabled();
		for (const price of within(editor).getAllByTestId("menu-size-price"))
			expect(price).toBeDisabled();
		expect(within(editor).getByTestId("menu-size-add")).toBeDisabled();
		expect(within(editor).getByTestId("menu-item-delete")).toBeDisabled();
		expect(within(editor).getByTestId("menu-item-in-app")).toBeDisabled();
		expect(within(editor).queryByTestId("menu-item-save")).toBeNull();
		expect(within(editor).queryByTestId("menu-item-save-top")).toBeNull();
		expect(within(editor).queryByTestId("menu-item-cancel")).toBeNull();
	});

	it.each([
		[
			"read-only (nothing inside to focus): the pane takes the focus",
			false,
			"0",
		],
		["editable (its fields take the focus)", true, null],
	])(
		"names the tablet's pane beside the list, %s (WCAG 2.1.1)",
		async (_, canEdit, tabIndex) => {
			restoreWidth();
			restoreWidth = screenWidth(true);
			state.server = new FakeMenuServer(sampleMenu(canEdit));
			renderEditor(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
			await screen.findByTestId("menu-item-editor");
			const pane = screen.getByRole("region", { name: "Món đang xem" });
			expect(pane).toContainElement(screen.getByTestId("menu-item-editor"));
			if (tabIndex === null) expect(pane).not.toHaveAttribute("tabindex");
			else expect(pane).toHaveAttribute("tabindex", tabIndex);
		},
	);
});

describe("'Đang bán' in the list (state transitions)", () => {
	it("turns an item off with the item as read and its version, says so and reads the menu again", async () => {
		renderEditor();
		await ready();
		const before = state.server.callsOf("manager_menu").length;
		fireEvent.click(
			within(itemRow("Cà phê sữa")).getByRole("switch", {
				name: "Cà phê sữa đang bán",
			}),
		);
		await waitFor(() =>
			expect(state.toasts).toContain(
				"Cà phê sữa: ngừng bán. Quầy và ứng dụng không còn bán món này.",
			),
		);
		expect(saves()).toHaveLength(1);
		const sent = saves()[0]?.args as {
			p_item: Record<string, unknown>;
			p_expected_version: number;
		};
		expect(sent.p_expected_version).toBe(3);
		expect(sent.p_item.visible).toBe(false);
		expect(sent.p_item.name).toBe("Cà phê sữa");
		expect(sent.p_item.labels).toEqual(["best_seller"]);
		expect(Object.keys(sent.p_item).sort()).toEqual(
			[
				"id",
				"brand_id",
				"category_id",
				"name",
				"name_en",
				"description",
				"description_en",
				"labels",
				"photo_path",
				"visible",
				"in_app",
				"counts_for_stamps",
				"order_types",
				"sizes",
				"option_group_ids",
			].sort(),
		);
		await waitFor(() =>
			expect(within(itemRow("Cà phê sữa")).getByRole("switch")).toHaveAttribute(
				"aria-checked",
				"false",
			),
		);
		await waitFor(() =>
			expect(state.server.callsOf("manager_menu").length).toBeGreaterThan(
				before,
			),
		);
	});

	it("turns an item back on", async () => {
		renderEditor();
		await ready();
		fireEvent.click(within(itemRow("Cà phê muối")).getByRole("switch"));
		await waitFor(() =>
			expect(state.toasts).toContain("Cà phê muối: đang bán."),
		);
		const sent = saves()[0]?.args.p_item as { visible: boolean } | undefined;
		expect(sent?.visible).toBe(true);
	});

	it.each([
		[
			"a conflict",
			{
				data: {
					state: "conflict",
					refusal: "conflict",
					replayed: false,
					item: null,
					menu_version: 11,
				},
			},
			"Thực đơn vừa được sửa ở máy khác. Đã tải lại, hãy sửa lại nếu cần.",
		],
		[
			"a refusal (restricted)",
			{
				data: {
					state: "refused",
					refusal: "restricted",
					replayed: false,
					item: null,
					menu_version: 11,
				},
			},
			"Món có cồn không bật Đang bán được.",
		],
		[
			"a refusal the counter does not know",
			{
				data: {
					state: "refused",
					refusal: "something_new",
					replayed: false,
					item: null,
					menu_version: 11,
				},
			},
			"Không lưu được thay đổi này. Đã tải lại thực đơn.",
		],
		[
			"22023",
			{ error: { code: "22023", message: "invalid" } },
			"Giá trị không hợp lệ (giá từ 1đ, tên ngắn gọn, một dòng).",
		],
		[
			"42501",
			{ error: { code: "42501", message: "not allowed" } },
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		],
		[
			"no network",
			{ network: true as const },
			"Không có mạng. Những gì bạn đã nhập vẫn còn: lưu lại khi có mạng.",
		],
	])(
		"says %s in words, keeps the switch as read and reads the menu again",
		async (_, answer, words) => {
			renderEditor();
			await ready();
			state.server.script("manager_save_menu_item", answer);
			fireEvent.click(within(itemRow("Cà phê sữa")).getByRole("switch"));
			expect(await screen.findByTestId("menu-edit-message")).toHaveTextContent(
				words,
			);
			expect(state.toasts).toEqual([]);
			await waitFor(() =>
				expect(state.server.callsOf("manager_menu")).toHaveLength(2),
			);
			expect(within(itemRow("Cà phê sữa")).getByRole("switch")).toHaveAttribute(
				"aria-checked",
				"true",
			);
			// the line goes when the page's place changes
			fireEvent.click(screen.getByRole("button", { name: "Nhật ký giá" }));
			await waitFor(() =>
				expect(screen.queryByTestId("menu-edit-message")).toBeNull(),
			);
		},
	);
});

describe("the order of the list (keyboard, tap and drag)", () => {
	const handle = (name: string) =>
		screen.getByRole("button", { name: `Kéo để đổi chỗ: ${name}` });

	it("lifts with Space, moves with an arrow, drops with Space and saves the order seen and the new one", async () => {
		renderEditor();
		await ready();
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		expect(voice()).toBe(
			"Đã nhấc Bạc xỉu, vị trí 2 trên 3. Mũi tên lên xuống để chuyển, Space để thả, Esc để hủy.",
		);
		expect(handle("Bạc xỉu")).toHaveAttribute("aria-pressed", "true");
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowUp" });
		expect(voice()).toBe("Bạc xỉu: vị trí 1 trên 3.");
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		// the focus stays on the moved row's handle
		expect(handle("Bạc xỉu")).toHaveFocus();
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		expect(voice()).toBe("Đã thả Bạc xỉu ở vị trí 1 trên 3. Đang lưu.");
		await waitFor(() => expect(state.toasts).toContain("Đã đổi thứ tự."));
		expect(reorders()).toHaveLength(1);
		expect(reorders()[0]?.args).toEqual({
			p_brand: "22222222-0000-4000-8000-0000000000b1",
			p_kind: "items",
			p_parent: G.coffee,
			p_seen: [I.milkCoffee, I.bacXiu, I.saltCoffee],
			p_order: [I.bacXiu, I.milkCoffee, I.saltCoffee],
		});
		await waitFor(() =>
			expect(namesIn("Cà phê")).toEqual([
				"Bạc xỉu",
				"Cà phê sữa",
				"Cà phê muối",
			]),
		);
	});

	it("keeps a row within its list at both ends (Home, End and arrows past the ends) and Enter lifts too", async () => {
		renderEditor();
		await ready();
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "Enter" });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "End" });
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Cà phê muối", "Bạc xỉu"]);
		expect(voice()).toBe("Bạc xỉu: vị trí 3 trên 3.");
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowDown" });
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Cà phê muối", "Bạc xỉu"]);
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "Home" });
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowUp" });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowLeft" });
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowRight" });
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		// back in its place: dropped without a call
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		expect(voice()).toBe("Đã thả Bạc xỉu, vẫn ở vị trí 2.");
		expect(reorders()).toHaveLength(0);
	});

	it("puts the row back with Escape and calls nothing", async () => {
		renderEditor();
		await ready();
		fireEvent.keyDown(handle("Cà phê muối"), { key: " " });
		fireEvent.keyDown(handle("Cà phê muối"), { key: "ArrowUp" });
		fireEvent.keyDown(handle("Cà phê muối"), { key: "ArrowUp" });
		expect(namesIn("Cà phê")[0]).toBe("Cà phê muối");
		fireEvent.keyDown(handle("Cà phê muối"), { key: "Escape" });
		expect(voice()).toBe("Đã hủy. Cà phê muối về vị trí 3.");
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		expect(handle("Cà phê muối")).toHaveAttribute("aria-pressed", "false");
		expect(reorders()).toHaveLength(0);
	});

	it("ignores the arrows on a row that is not lifted", async () => {
		renderEditor();
		await ready();
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowUp" });
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		expect(voice()).toBe("");
	});

	it("moves a group with the keys: the groups' order, no parent", async () => {
		renderEditor();
		await ready();
		const tea = handle("nhóm Trà");
		fireEvent.keyDown(tea, { key: " " });
		fireEvent.keyDown(tea, { key: "ArrowUp" });
		expect(groupNames()).toEqual(["Trà", "Cà phê", "Bánh"]);
		fireEvent.keyDown(handle("nhóm Trà"), { key: " " });
		await waitFor(() => expect(reorders()).toHaveLength(1));
		expect(reorders()[0]?.args).toMatchObject({
			p_kind: "groups",
			p_parent: null,
			p_seen: [G.coffee, G.tea, G.cake],
			p_order: [G.tea, G.coffee, G.cake],
		});
		await waitFor(() => expect(state.toasts).toContain("Đã đổi thứ tự."));
		expect(groupNames()).toEqual(["Trà", "Cà phê", "Bánh"]);
	});

	it("gives Lên / Xuống / Xong / Hủy after a tap on the handle (Lên disabled at the top)", async () => {
		renderEditor();
		await ready();
		const milk = handle("Cà phê sữa");
		fireEvent.pointerDown(milk, {
			pointerId: 1,
			button: 0,
			clientX: 5,
			clientY: 5,
		});
		fireEvent.pointerUp(milk, {
			pointerId: 1,
			button: 0,
			clientX: 5,
			clientY: 5,
		});
		const steps = await screen.findByTestId("reorder-steps");
		expect(within(steps).getByRole("button", { name: "Lên" })).toBeDisabled();
		fireEvent.click(within(steps).getByRole("button", { name: "Xuống" }));
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		fireEvent.click(
			within(screen.getByTestId("reorder-steps")).getByRole("button", {
				name: "Xuống",
			}),
		);
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê muối", "Cà phê sữa"]);
		// at the bottom Xuống is disabled and the focus goes to the handle
		expect(
			within(screen.getByTestId("reorder-steps")).getByRole("button", {
				name: "Xuống",
			}),
		).toBeDisabled();
		expect(handle("Cà phê sữa")).toHaveFocus();
		fireEvent.click(screen.getByTestId("reorder-done"));
		await waitFor(() => expect(reorders()).toHaveLength(1));
		expect(reorders()[0]?.args.p_order).toEqual([
			I.bacXiu,
			I.saltCoffee,
			I.milkCoffee,
		]);
		expect(screen.queryByTestId("reorder-steps")).toBeNull();
	});

	it("puts a tapped row back with Hủy or Escape on the step buttons", async () => {
		renderEditor();
		await ready();
		const milk = handle("Cà phê sữa");
		fireEvent.pointerDown(milk, { pointerId: 1, button: 0 });
		fireEvent.pointerUp(milk, { pointerId: 1, button: 0 });
		fireEvent.click(
			within(await screen.findByTestId("reorder-steps")).getByRole("button", {
				name: "Xuống",
			}),
		);
		fireEvent.click(
			within(screen.getByTestId("reorder-steps")).getByRole("button", {
				name: "Hủy",
			}),
		);
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		fireEvent.pointerDown(milk, { pointerId: 2, button: 0 });
		fireEvent.pointerUp(milk, { pointerId: 2, button: 0 });
		const down = within(await screen.findByTestId("reorder-steps")).getByRole(
			"button",
			{ name: "Xuống" },
		);
		fireEvent.click(down);
		fireEvent.keyDown(
			within(screen.getByTestId("reorder-steps")).getByRole("button", {
				name: "Lên",
			}),
			{ key: "Escape" },
		);
		expect(namesIn("Cà phê")).toEqual(["Cà phê sữa", "Bạc xỉu", "Cà phê muối"]);
		expect(screen.queryByTestId("reorder-steps")).toBeNull();
		expect(reorders()).toHaveLength(0);
	});

	it("drags a row by its handle to where the pointer is and saves the new order", async () => {
		renderEditor();
		await ready();
		const milk = handle("Cà phê sữa");
		// the rows' places on the screen: 60 px each, from the top
		const rows = within(groupCard("Cà phê")).getAllByTestId("menu-item-row");
		rows.forEach((row, index) => {
			row.getBoundingClientRect = () =>
				({
					top: index * 60,
					height: 60,
					bottom: index * 60 + 60,
					left: 0,
					right: 300,
					width: 300,
					x: 0,
					y: index * 60,
					toJSON: () => ({}),
				}) as DOMRect;
		});
		fireEvent.pointerDown(milk, {
			pointerId: 7,
			button: 0,
			clientX: 10,
			clientY: 30,
		});
		// a move of a few pixels is not a drag yet
		fireEvent.pointerMove(milk, { pointerId: 7, clientX: 12, clientY: 32 });
		expect(milk).toHaveAttribute("aria-pressed", "false");
		fireEvent.pointerMove(milk, { pointerId: 7, clientX: 10, clientY: 60 });
		expect(voice()).toBe("Đang kéo Cà phê sữa, vị trí 1 trên 3.");
		// past the middle of the second row
		fireEvent.pointerMove(milk, { pointerId: 7, clientX: 10, clientY: 100 });
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		expect(voice()).toBe("Cà phê sữa: vị trí 2 trên 3.");
		fireEvent.pointerUp(milk, { pointerId: 7, clientX: 10, clientY: 100 });
		await waitFor(() => expect(reorders()).toHaveLength(1));
		expect(reorders()[0]?.args.p_order).toEqual([
			I.bacXiu,
			I.milkCoffee,
			I.saltCoffee,
		]);
		// a cancelled pointer puts a dragged row back
		await waitFor(() => expect(state.toasts).toContain("Đã đổi thứ tự."));
		const salt = handle("Cà phê muối");
		fireEvent.pointerDown(salt, {
			pointerId: 8,
			button: 0,
			clientX: 10,
			clientY: 150,
		});
		fireEvent.pointerMove(salt, { pointerId: 8, clientX: 10, clientY: 0 });
		fireEvent.pointerCancel(salt, { pointerId: 8 });
		expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê sữa", "Cà phê muối"]);
		expect(reorders()).toHaveLength(1);
	});

	it("keeps up with a drag faster than the list is drawn: the moves and the drop between two draws", async () => {
		renderEditor();
		await ready();
		const salt = handle("Cà phê muối");
		const rows = within(groupCard("Cà phê")).getAllByTestId("menu-item-row");
		rows.forEach((row, index) => {
			row.getBoundingClientRect = () =>
				({
					top: index * 60,
					height: 60,
					bottom: index * 60 + 60,
					left: 0,
					right: 300,
					width: 300,
					x: 0,
					y: index * 60,
					toJSON: () => ({}),
				}) as DOMRect;
		});
		// one act: React draws nothing until the pointer is up, as when a browser sends the events faster than it draws
		act(() => {
			const send = (event: Event) => salt.dispatchEvent(event);
			const at = (clientY: number) => ({
				pointerId: 9,
				button: 0,
				clientX: 10,
				clientY,
			});
			send(createEvent.pointerDown(salt, at(150)));
			send(createEvent.pointerMove(salt, at(138)));
			send(createEvent.pointerMove(salt, at(4)));
			send(createEvent.pointerUp(salt, at(4)));
		});
		await waitFor(() => expect(reorders()).toHaveLength(1));
		expect(reorders()[0]?.args.p_order).toEqual([
			I.saltCoffee,
			I.milkCoffee,
			I.bacXiu,
		]);
		expect(screen.queryByTestId("reorder-steps")).toBeNull();
	});

	it("reads the order again after a conflict and says it", async () => {
		renderEditor();
		await ready();
		// another device has put Cà phê muối first
		state.server.menu = {
			...state.server.menu,
			items: state.server.menu.items.map((each) =>
				each.id === I.saltCoffee ? { ...each, sort_order: 0 } : each,
			),
		};
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowUp" });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		expect(await screen.findByTestId("menu-edit-message")).toHaveTextContent(
			"Thứ tự vừa được đổi ở máy khác. Đã tải lại, hãy đổi lại nếu cần.",
		);
		await waitFor(() =>
			expect(namesIn("Cà phê")).toEqual([
				"Cà phê muối",
				"Cà phê sữa",
				"Bạc xỉu",
			]),
		);
		expect(state.toasts).not.toContain("Đã đổi thứ tự.");
	});

	it("says a reorder that fails for want of a network and shows the order as read", async () => {
		renderEditor();
		await ready();
		state.server.script("manager_reorder_menu", { network: true });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: "ArrowDown" });
		fireEvent.keyDown(handle("Bạc xỉu"), { key: " " });
		expect(await screen.findByTestId("menu-edit-message")).toHaveTextContent(
			"Không có mạng.",
		);
		await waitFor(() =>
			expect(namesIn("Cà phê")).toEqual([
				"Cà phê sữa",
				"Bạc xỉu",
				"Cà phê muối",
			]),
		);
	});
});

describe("the places of the page", () => {
	it("opens an item beside the list on a tablet, marks its row current and keeps an edit left unsaved", async () => {
		restoreWidth();
		restoreWidth = screenWidth(true);
		renderEditor();
		await ready();
		expect(screen.getByTestId("menu-pick-item")).toHaveTextContent(
			"Chọn một món để sửa",
		);
		// a tablet has no back link to Quản lý: the rail is there
		expect(screen.queryByTestId("menu-back")).toBeNull();
		fireEvent.click(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-open"),
		);
		const editor = await screen.findByTestId("menu-item-editor");
		expect(screen.getByTestId("menu-list")).toBeInTheDocument();
		expect(where()).toBe(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
		expect(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-open"),
		).toHaveAttribute("aria-current", "page");
		expect(
			within(editor).getByRole("heading", { level: 2, name: "Cà phê sữa" }),
		).toBeInTheDocument();
		fireEvent.change(within(editor).getByTestId("menu-item-name"), {
			target: { value: "Cà phê sữa đá" },
		});
		// the pane's title follows the name typed
		expect(
			within(editor).getByRole("heading", { level: 2, name: "Cà phê sữa đá" }),
		).toBeInTheDocument();
		fireEvent.click(within(itemRow("Bạc xỉu")).getByTestId("menu-item-open"));
		await waitFor(() =>
			expect(screen.getByTestId("menu-item-editor")).toHaveAttribute(
				"data-item",
				"Bạc xỉu",
			),
		);
		expect(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-unsaved"),
		).toHaveTextContent("Chưa lưu");
		expect(
			within(itemRow("Bạc xỉu")).queryByTestId("menu-item-unsaved"),
		).toBeNull();
		fireEvent.click(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-open"),
		);
		await waitFor(() =>
			expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa đá"),
		);
		// "Hủy" drops the edit and stays on the item
		fireEvent.click(screen.getByTestId("menu-item-cancel-top"));
		await waitFor(() =>
			expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa"),
		);
		expect(
			within(itemRow("Cà phê sữa")).queryByTestId("menu-item-unsaved"),
		).toBeNull();
		expect(where()).toBe(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
		// an edit typed back to what was read is no edit
		fireEvent.change(screen.getByTestId("menu-item-name"), {
			target: { value: "Cà phê sữa!" },
		});
		expect(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-unsaved"),
		).toBeInTheDocument();
		fireEvent.change(screen.getByTestId("menu-item-name"), {
			target: { value: "Cà phê sữa" },
		});
		expect(
			within(itemRow("Cà phê sữa")).queryByTestId("menu-item-unsaved"),
		).toBeNull();
	});

	it("opens an item as a page of its own on a phone, with its way back", async () => {
		renderEditor();
		await ready();
		expect(screen.getByTestId("menu-back")).toHaveAttribute("href", "/quan-ly");
		fireEvent.click(within(itemRow("Bạc xỉu")).getByTestId("menu-item-open"));
		const editor = await screen.findByTestId("menu-item-editor");
		expect(screen.queryByTestId("menu-list")).toBeNull();
		expect(screen.queryByTestId("menu-tabs")).toBeNull();
		expect(
			within(editor).getByRole("heading", { level: 1, name: "Sửa món" }),
		).toBeInTheDocument();
		expect(editor).toHaveTextContent("Cà phê · Đang bán");
		fireEvent.click(within(editor).getByTestId("menu-item-back"));
		await ready();
		expect(where()).toBe("/quan-ly/thuc-don");
		// "Hủy" on a phone goes back to the list
		fireEvent.click(within(itemRow("Bạc xỉu")).getByTestId("menu-item-open"));
		fireEvent.click(await screen.findByTestId("menu-item-cancel"));
		await ready();
	});

	it.each([
		[
			"an item that is not on the menu",
			"cccccccc-ffff-4000-8000-000000000000",
			"Không tìm thấy món này trong thực đơn.",
		],
		["an archived item", I.lycheeTea, "Món này đã bị xóa khỏi thực đơn."],
	])("says %s and leads back to the list", async (_, id, words) => {
		renderEditor(`/quan-ly/thuc-don/mon/${id}`);
		const missing = await screen.findByTestId("menu-item-missing");
		expect(missing).toHaveTextContent(words);
		fireEvent.click(
			within(missing).getByRole("link", { name: "Thực đơn và giá" }),
		);
		await ready();
	});

	it("asks for a group before a new item when the menu has none", async () => {
		state.server = new FakeMenuServer({
			...sampleMenu(),
			groups: [],
			items: [],
		});
		renderEditor("/quan-ly/thuc-don/mon/moi");
		expect(await screen.findByTestId("menu-item-missing")).toHaveTextContent(
			"Cần có ít nhất một nhóm món trước khi thêm món. Bấm Thêm nhóm.",
		);
	});

	it.each([
		["no group asked: the first group", "/quan-ly/thuc-don/mon/moi", G.coffee],
		["the group asked", `/quan-ly/thuc-don/mon/moi?nhom=${G.cake}`, G.cake],
		[
			"a group that is not the brand's: the first group",
			"/quan-ly/thuc-don/mon/moi?nhom=not-a-group",
			G.coffee,
		],
	])("starts a new item in %s", async (_, path, groupId) => {
		renderEditor(path);
		const editor = await screen.findByTestId("menu-item-editor");
		expect(within(editor).getByTestId("menu-item-group")).toHaveValue(groupId);
		expect(
			within(editor).getByRole("heading", { level: 1, name: "Món mới" }),
		).toBeInTheDocument();
		// a new item has nothing to delete yet
		expect(within(editor).queryByTestId("menu-item-delete")).toBeNull();
	});

	it("goes to each tab's address and shows the delivery tab's entry", async () => {
		renderEditor();
		await ready();
		fireEvent.click(screen.getByRole("button", { name: "Topping · 3" }));
		await screen.findByTestId("menu-toppings");
		expect(where()).toBe("/quan-ly/thuc-don/topping");
		fireEvent.click(screen.getByRole("button", { name: "Nhật ký giá" }));
		await screen.findByTestId("price-log");
		expect(where()).toBe("/quan-ly/thuc-don/nhat-ky");
		fireEvent.click(screen.getByRole("button", { name: "Giao hàng, mang đi" }));
		await screen.findByTestId("delivery-settings-entry");
		expect(where()).toBe("/quan-ly/thuc-don/giao-hang");
		expect(screen.getByTestId("delivery-settings-open")).toHaveAttribute(
			"href",
			"/quan-ly/giao-hang",
		);
		expect(screen.getByTestId("takeaway-card")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Món · 5" }));
		await ready();
		expect(where()).toBe("/quan-ly/thuc-don");
	});

	it("opens the group sheet from 'Thêm nhóm' and 'Sửa nhóm'", async () => {
		renderEditor();
		await ready();
		fireEvent.click(screen.getByTestId("menu-add-group"));
		const sheet = await screen.findByRole("dialog", { name: "Thêm nhóm" });
		fireEvent.click(within(sheet).getByRole("button", { name: "Hủy" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Sửa nhóm Trà" }));
		expect(
			await screen.findByRole("dialog", { name: "Sửa nhóm · Trà" }),
		).toBeInTheDocument();
	});
});
