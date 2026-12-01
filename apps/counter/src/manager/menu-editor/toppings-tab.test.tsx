import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToppingsRequest } from "../../menu/menu-editor-api";
import {
	FakeMenuServer,
	I,
	MARKUP,
	sampleMenu,
	screenWidth,
	T,
} from "../../test/menu-editor-fixture";
import { renderEditor } from "../../test/menu-editor-harness";

// counter:component/toppings-tab ("Topping" of Thực đơn và giá, Design 2 screens 24 and 25, ADR-080), the editor's
// functions faked at client.rpc:
// - the topping group as read: its names, "Mỗi ly chọn tối đa", its toppings with their prices, English names and
//   "Đang bán", and "Món có topping" by group (alcohol left out, a group without items left out, n/m counted);
// - the bar: nothing changed, no bar; a change shows it, "Hủy" drops every change; one call (manager_save_toppings) with
//   the version read saves them together;
// - boundary values of "Mỗi ly chọn tối đa": 1 (Bớt một off) to 20 (Thêm một off); a topping's price: empty (free), 0,
//   1.000.000 and 1.000.001; a name of 0, 40 and 41 characters, the same name twice in any case, a control character;
// - decision table of "Lưu thay đổi": a new topping or a changed name saves at once, a changed price of a topping that
//   was there asks "Đổi giá …?" (old → new, the iPOS reminder), Quay lại sends nothing;
// - the toppings: add, edit, "Xóa topping" (out of the group when saved), "Đang bán" off, the order by the keys (kept in
//   the form, sent with the save, no reorder call);
// - "Món có topping": an item on and off, "Chọn cả nhóm" and "Bỏ cả nhóm"; the ids sent sorted;
// - a new topping group: its sheet (a name needed), "Nhóm topping mới chưa lưu.", saved with version 0;
// - state transitions of a save: saved (toast), a conflict merged with the changes kept, option_unknown, 42501 and a
//   lost network said above the block with the changes kept;
// - roles: a manager of one store reads it with nothing to press; no topping group: "Chưa có topping";
// - security: markup in a topping's name is text.

const state = vi.hoisted(() => ({
	server: null as unknown as InstanceType<
		typeof import("../../test/menu-editor-fixture").FakeMenuServer
	>,
	toasts: [] as string[],
}));

vi.mock("../../lib/session", async () => {
	const harness = await import("../../test/menu-editor-harness");
	return {
		useSession: () => harness.sessionOf(state.server.client),
		useMember: () => harness.sessionOf(state.server.client),
	};
});
vi.mock("../../lib/store", () => ({
	useStore: () => ({
		store: {
			id: "11111111-0000-4000-8000-00000000000a",
			name: "Cửa hàng mẫu A",
		},
	}),
}));
vi.mock("../../ui/toast", () => ({
	useToast: () => ({ show: (text: string) => state.toasts.push(text) }),
}));

let restoreWidth: () => void = () => undefined;

beforeEach(() => {
	state.server = new FakeMenuServer();
	state.toasts = [];
	restoreWidth = screenWidth(false);
});

afterEach(() => {
	cleanup();
	restoreWidth();
});

const toppingSaves = () => state.server.callsOf("manager_save_toppings");
const lastToppings = () =>
	toppingSaves()[toppingSaves().length - 1]?.args as {
		p_group: ToppingsRequest;
		p_expected_version: number;
	};

async function openTab() {
	renderEditor("/quan-ly/thuc-don/topping");
	return await screen.findByTestId("menu-topping-group");
}

const row = (name: string) => {
	const found = screen
		.getAllByTestId("menu-topping-row")
		.find((each) => each.getAttribute("data-topping") === name);
	if (found === undefined) throw new Error(`no topping ${name}`);
	return found;
};
const toppingNames = () =>
	screen
		.getAllByTestId("menu-topping-row")
		.map((each) => each.getAttribute("data-topping"));
const bar = () => screen.queryByTestId("menu-toppings-bar");
const saveAll = () => fireEvent.click(screen.getByTestId("menu-toppings-save"));

async function addTopping(name: string, price: string, nameEn = "") {
	fireEvent.click(screen.getByTestId("menu-topping-add"));
	const sheet = await screen.findByTestId("menu-topping-sheet");
	fireEvent.change(within(sheet).getByTestId("menu-topping-name"), {
		target: { value: name },
	});
	fireEvent.change(within(sheet).getByTestId("menu-topping-name-en"), {
		target: { value: nameEn },
	});
	fireEvent.change(within(sheet).getByTestId("menu-topping-price"), {
		target: { value: price },
	});
	fireEvent.click(within(sheet).getByTestId("menu-topping-done"));
	return sheet;
}

describe("the topping group as read (screens 24 and 25)", () => {
	it("draws the group, the maximum per cup, its toppings and the items that offer it", async () => {
		const block = await openTab();
		expect(
			within(block).getByRole("heading", { name: "Thêm vào ly" }),
		).toBeInTheDocument();
		expect(block).toHaveTextContent("Add-ons");
		expect(screen.getByTestId("menu-topping-max")).toHaveTextContent("2");
		expect(toppingNames()).toEqual(["Trân châu", "Thạch", "Kem cheese"]);
		expect(row("Trân châu")).toHaveTextContent("+10.000đ · Pearls");
		expect(row("Thạch")).toHaveTextContent("+5.000đ");
		expect(within(row("Kem cheese")).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"false",
		);
		expect(
			within(row("Trân châu")).getByRole("switch", {
				name: "Trân châu đang bán",
			}),
		).toHaveAttribute("aria-checked", "true");
		const items = screen.getByTestId("menu-topping-items");
		const groups = within(items).getAllByTestId("menu-topping-items-group");
		// Bánh has no item; alcohol never takes toppings
		expect(
			groups.map((each) => each.querySelector("legend")?.textContent),
		).toEqual(["Cà phê", "Trà"]);
		expect(groups[0]).toHaveTextContent("· 1/3");
		expect(groups[1]).toHaveTextContent("· 0/1");
		expect(groups[1]).not.toHaveTextContent("Bia lon");
		expect(within(items).getByLabelText("Cà phê sữa")).toBeChecked();
		expect(within(items).getByLabelText("Bạc xỉu")).not.toBeChecked();
		expect(bar()).toBeNull();
		expect(screen.getByRole("button", { name: "Topping · 3" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	});

	it("says there is no topping yet", async () => {
		state.server = new FakeMenuServer({ ...sampleMenu(), option_groups: [] });
		renderEditor("/quan-ly/thuc-don/topping");
		expect(await screen.findByText("Chưa có topping")).toBeInTheDocument();
		expect(screen.getByTestId("menu-toppings")).toHaveTextContent(
			"Thêm một nhóm topping (ví dụ Thêm vào ly), rồi thêm từng topping với giá.",
		);
	});

	it("lets a manager of one store read it with nothing to press", async () => {
		state.server = new FakeMenuServer(sampleMenu(false));
		await openTab();
		expect(screen.queryByTestId("menu-topping-group-add")).toBeNull();
		expect(screen.queryByTestId("menu-topping-add")).toBeNull();
		expect(screen.queryByTestId("menu-topping-group-edit")).toBeNull();
		expect(screen.queryAllByTestId("menu-topping-handle")).toHaveLength(0);
		expect(screen.getByTestId("menu-topping-max-less")).toBeDisabled();
		expect(screen.getByTestId("menu-topping-max-more")).toBeDisabled();
		for (const open of screen.getAllByTestId("menu-topping-open"))
			expect(open).toBeDisabled();
		for (const toggle of screen.getAllByTestId("menu-topping-on-sale"))
			expect(toggle).toBeDisabled();
		for (const box of screen.getAllByTestId("menu-topping-item"))
			expect(box).toBeDisabled();
		expect(
			screen.queryByRole("button", { name: /Chọn cả nhóm|Bỏ cả nhóm/ }),
		).toBeNull();
	});
});

describe("'Mỗi ly chọn tối đa' (boundary values 1 and 20)", () => {
	it("goes down to 1 and up to 20, never past them", async () => {
		await openTab();
		const less = screen.getByTestId("menu-topping-max-less");
		const more = screen.getByTestId("menu-topping-max-more");
		const value = screen.getByTestId("menu-topping-max");
		expect(less).toHaveAccessibleName("Bớt một");
		expect(less).toHaveAccessibleDescription("Mỗi ly chọn tối đa");
		fireEvent.click(less);
		expect(value).toHaveTextContent("1");
		expect(less).toBeDisabled();
		for (let count = 2; count <= 20; count += 1) {
			fireEvent.click(more);
			expect(value).toHaveTextContent(String(count));
		}
		expect(more).toBeDisabled();
		expect(less).toBeEnabled();
		fireEvent.click(less);
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group).toMatchObject({
			max_select: 19,
			min_select: 0,
		});
		expect(lastToppings().p_expected_version).toBe(4);
	});
});

describe("the bar and the save", () => {
	it("shows the bar for a change only, and 'Hủy' drops every change", async () => {
		await openTab();
		expect(bar()).toBeNull();
		fireEvent.click(screen.getByTestId("menu-topping-max-more"));
		expect(bar()).toHaveTextContent("Topping có thay đổi chưa lưu.");
		fireEvent.click(screen.getByTestId("menu-topping-max-less"));
		// back to what was read: no change, no bar
		expect(bar()).toBeNull();
		fireEvent.click(within(row("Thạch")).getByRole("switch"));
		fireEvent.click(
			within(screen.getByTestId("menu-topping-items")).getByLabelText(
				"Bạc xỉu",
			),
		);
		fireEvent.click(
			within(bar() as HTMLElement).getByRole("button", { name: "Hủy" }),
		);
		expect(bar()).toBeNull();
		expect(within(row("Thạch")).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"true",
		);
		expect(
			within(screen.getByTestId("menu-topping-items")).getByLabelText(
				"Bạc xỉu",
			),
		).not.toBeChecked();
		expect(toppingSaves()).toHaveLength(0);
	});

	it("adds a topping (no question: a new price) and saves the group in one call", async () => {
		await openTab();
		await addTopping("Pudding", "8000", "Pudding");
		expect(toppingNames()).toEqual([
			"Trân châu",
			"Thạch",
			"Kem cheese",
			"Pudding",
		]);
		expect(row("Pudding")).toHaveTextContent("+8.000đ");
		saveAll();
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu topping Thêm vào ly."),
		);
		expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
		const sent = lastToppings();
		expect(sent.p_expected_version).toBe(4);
		expect(sent.p_group.options.map((option) => option.name)).toEqual([
			"Trân châu",
			"Thạch",
			"Kem cheese",
			"Pudding",
		]);
		expect(sent.p_group.options[3]).toMatchObject({
			name: "Pudding",
			name_en: "Pudding",
			price: 8000,
			active: true,
		});
		expect(sent.p_group.item_ids).toEqual([I.milkCoffee]);
		await waitFor(() => expect(bar()).toBeNull());
	});

	it.each([
		["an empty price: a free topping", "", 0],
		["0đ", "0", 0],
		["1.000.000đ, the most", "1.000.000", 1_000_000],
	])("takes %s", async (_, typed, price) => {
		await openTab();
		await addTopping("Đá thêm", typed);
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group.options[3]?.price).toBe(price);
	});

	it.each([
		[
			"a price of 1.000.001đ",
			"Đá thêm",
			"1000001",
			"Giá thêm từ 0đ đến 1.000.000đ.",
		],
		["an empty name", "  ", "5000", "Cần nhập."],
		[
			"a name of 41 characters",
			"n".repeat(41),
			"5000",
			"Dài quá: tối đa 40 ký tự.",
		],
		[
			"the name of another topping in any case",
			"TRÂN CHÂU",
			"5000",
			"Hai topping trùng tên.",
		],
		[
			"a control character",
			"Trân\u0007châu",
			"5000",
			"Viết trên một dòng, không có ký tự lạ.",
		],
	])(
		"refuses %s in the topping's sheet and keeps it open",
		async (_, name, price, words) => {
			await openTab();
			const sheet = await addTopping(name, price);
			expect(within(sheet).getByText(words)).toBeInTheDocument();
			expect(screen.getByTestId("menu-topping-sheet")).toBeInTheDocument();
			expect(toppingNames()).toHaveLength(3);
			expect(bar()).toBeNull();
		},
	);

	it("takes a name of 40 characters", async () => {
		await openTab();
		await addTopping("n".repeat(40), "5000");
		expect(screen.queryByTestId("menu-topping-sheet")).toBeNull();
		expect(toppingNames()).toHaveLength(4);
	});

	it("asks before a changed price of a topping that was there; Quay lại sends nothing, 'Đổi giá' saves", async () => {
		await openTab();
		fireEvent.click(
			screen.getByRole("button", {
				name: "Trân châu +10.000đ · Pearls · bấm để sửa",
			}),
		);
		const sheet = await screen.findByRole("dialog", {
			name: "Sửa topping Trân châu",
		});
		expect(within(sheet).getByTestId("menu-topping-price")).toHaveValue(
			"10.000",
		);
		fireEvent.change(within(sheet).getByTestId("menu-topping-price"), {
			target: { value: "12.000" },
		});
		fireEvent.change(within(sheet).getByTestId("menu-topping-name-en"), {
			target: { value: "Tapioca pearls" },
		});
		fireEvent.click(within(sheet).getByTestId("menu-topping-done"));
		expect(row("Trân châu")).toHaveTextContent("+12.000đ · Tapioca pearls");
		saveAll();
		const dialog = await screen.findByRole("dialog", {
			name: "Đổi giá Thêm vào ly?",
		});
		expect(within(dialog).getByTestId("menu-price-row")).toHaveTextContent(
			"Trân châuGiá cũ10.000đ→giá mới12.000đ",
		);
		expect(within(dialog).getByTestId("menu-price-ipos")).toBeInTheDocument();
		fireEvent.click(within(dialog).getByRole("button", { name: "Quay lại" }));
		expect(toppingSaves()).toHaveLength(0);
		saveAll();
		fireEvent.click(await screen.findByTestId("menu-price-confirm-save"));
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group.options[0]).toMatchObject({
			id: T.pearl,
			price: 12_000,
			name_en: "Tapioca pearls",
		});
		expect(state.server.log.map((each) => each.new_price)).toEqual([12_000]);
	});

	it("takes a topping out with 'Xóa topping' and turns another off sale", async () => {
		await openTab();
		fireEvent.click(
			screen.getByRole("button", { name: /^Thạch .*bấm để sửa$/ }),
		);
		fireEvent.click(await screen.findByTestId("menu-topping-remove"));
		expect(toppingNames()).toEqual(["Trân châu", "Kem cheese"]);
		fireEvent.click(
			within(row("Trân châu")).getByRole("switch", {
				name: "Trân châu đang bán",
			}),
		);
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(
			lastToppings().p_group.options.map((option) => [
				option.id,
				option.active,
			]),
		).toEqual([
			[T.pearl, false],
			[T.cheese, false],
		]);
	});

	it("reorders the toppings with the keys in the form only, and sends the order with the save", async () => {
		await openTab();
		const handle = screen.getByRole("button", {
			name: "Kéo để đổi chỗ: Kem cheese",
		});
		fireEvent.keyDown(handle, { key: " " });
		fireEvent.keyDown(handle, { key: "Home" });
		fireEvent.keyDown(handle, { key: " " });
		await waitFor(() =>
			expect(toppingNames()).toEqual(["Kem cheese", "Trân châu", "Thạch"]),
		);
		expect(state.server.callsOf("manager_reorder_menu")).toHaveLength(0);
		expect(bar()).toBeInTheDocument();
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group.options.map((option) => option.id)).toEqual([
			T.cheese,
			T.pearl,
			T.jelly,
		]);
	});

	it("links items one by one and a whole group at once, sent sorted", async () => {
		await openTab();
		const items = screen.getByTestId("menu-topping-items");
		fireEvent.click(within(items).getByLabelText("Trà đào"));
		expect(items).toHaveTextContent("· 1/1");
		const coffee = within(items).getByRole("button", {
			name: "Chọn cả nhóm Cà phê",
		});
		expect(coffee).toHaveTextContent("Chọn cả nhóm");
		fireEvent.click(coffee);
		expect(within(items).getByLabelText("Bạc xỉu")).toBeChecked();
		expect(within(items).getByLabelText("Cà phê muối")).toBeChecked();
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group.item_ids).toEqual(
			[I.milkCoffee, I.bacXiu, I.saltCoffee, I.peachTea].sort(),
		);
		await waitFor(() => expect(bar()).toBeNull());
		const clear = within(screen.getByTestId("menu-topping-items")).getByRole(
			"button",
			{ name: "Bỏ cả nhóm Cà phê" },
		);
		fireEvent.click(clear);
		fireEvent.click(
			within(screen.getByTestId("menu-topping-items")).getByLabelText(
				"Trà đào",
			),
		);
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(2));
		expect(lastToppings().p_group.item_ids).toEqual([]);
		expect(lastToppings().p_expected_version).toBe(5);
	});

	it("draws markup in a topping's name as text (security)", async () => {
		await openTab();
		await addTopping(MARKUP, "5000");
		expect(row(MARKUP)).toHaveTextContent(MARKUP);
		expect(document.querySelector("img")).toBeNull();
	});
});

describe("a new topping group", () => {
	it("needs a name, then gathers its toppings and saves with version 0", async () => {
		state.server = new FakeMenuServer({ ...sampleMenu(), option_groups: [] });
		renderEditor("/quan-ly/thuc-don/topping");
		fireEvent.click(await screen.findByTestId("menu-topping-group-add"));
		const sheet = await screen.findByRole("dialog", {
			name: "Thêm nhóm topping",
		});
		fireEvent.click(within(sheet).getByTestId("menu-topping-group-done"));
		expect(within(sheet).getByText("Cần nhập.")).toBeInTheDocument();
		fireEvent.change(within(sheet).getByLabelText(/^Tên nhóm/), {
			target: { value: "Thêm vào ly" },
		});
		fireEvent.change(within(sheet).getByLabelText(/^Tên tiếng Anh/), {
			target: { value: "Add-ons" },
		});
		fireEvent.click(within(sheet).getByTestId("menu-topping-group-done"));
		const block = await screen.findByTestId("menu-topping-group");
		expect(block).toHaveTextContent("Nhóm này chưa có topping.");
		expect(bar()).toHaveTextContent("Nhóm topping mới chưa lưu.");
		await addTopping("Trân châu", "10000");
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_expected_version).toBe(0);
		expect(lastToppings().p_group).toMatchObject({
			name: "Thêm vào ly",
			name_en: "Add-ons",
			min_select: 0,
			max_select: 2,
			item_ids: [],
		});
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu topping Thêm vào ly."),
		);
		await waitFor(() => expect(bar()).toBeNull());
		expect(screen.getAllByTestId("menu-topping-group")).toHaveLength(1);
	});

	it("renames a group from its 'Sửa nhóm' sheet, kept in the form until saved", async () => {
		await openTab();
		fireEvent.click(screen.getByTestId("menu-topping-group-edit"));
		const sheet = await screen.findByRole("dialog", {
			name: "Sửa nhóm · Thêm vào ly",
		});
		fireEvent.change(within(sheet).getByLabelText(/^Tên nhóm/), {
			target: { value: "Topping thêm" },
		});
		fireEvent.click(within(sheet).getByTestId("menu-topping-group-done"));
		expect(
			screen.getByRole("heading", { name: "Topping thêm" }),
		).toBeInTheDocument();
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(1));
		expect(lastToppings().p_group.name).toBe("Topping thêm");
	});
});

describe("a save that does not go through", () => {
	it("merges a conflict, keeping the changes made here", async () => {
		await openTab();
		fireEvent.click(screen.getByTestId("menu-topping-max-more"));
		state.server.menu = {
			...state.server.menu,
			option_groups: state.server.menu.option_groups.map((each) => ({
				...each,
				name_en: "Extras",
				version: 5,
			})),
		};
		saveAll();
		expect(
			await screen.findByTestId("menu-toppings-message"),
		).toHaveTextContent(
			"Topping vừa được sửa ở máy khác. Đã tải lại; những gì bạn đã sửa vẫn giữ. Kiểm tra rồi bấm Lưu thay đổi.",
		);
		expect(screen.getByTestId("menu-topping-max")).toHaveTextContent("3");
		expect(screen.getByTestId("menu-topping-group")).toHaveTextContent(
			"Extras",
		);
		saveAll();
		await waitFor(() => expect(toppingSaves()).toHaveLength(2));
		expect(lastToppings().p_expected_version).toBe(5);
		expect(lastToppings().p_group).toMatchObject({
			max_select: 3,
			name_en: "Extras",
		});
	});

	it.each([
		[
			"option_unknown",
			{
				data: {
					state: "refused",
					refusal: "option_unknown",
					replayed: false,
					toppings: null,
					menu_version: 11,
				},
			},
			"Một topping không thuộc nhóm này. Đã tải lại.",
		],
		[
			"item_unknown",
			{
				data: {
					state: "refused",
					refusal: "item_unknown",
					replayed: false,
					toppings: null,
					menu_version: 11,
				},
			},
			"Món này không còn trong thực đơn của thương hiệu. Đã tải lại.",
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
		"says %s above the block and keeps the changes",
		async (_, answer, words) => {
			await openTab();
			state.server.script("manager_save_toppings", answer);
			fireEvent.click(screen.getByTestId("menu-topping-max-more"));
			saveAll();
			expect(
				await screen.findByTestId("menu-toppings-message"),
			).toHaveTextContent(words);
			expect(screen.getByTestId("menu-topping-max")).toHaveTextContent("3");
			expect(bar()).toBeInTheDocument();
			expect(state.toasts).toEqual([]);
		},
	);

	it("disables the bar's buttons while it saves", async () => {
		await openTab();
		let release: () => void = () => undefined;
		state.server.script("manager_save_toppings", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		fireEvent.click(screen.getByTestId("menu-topping-max-more"));
		saveAll();
		await waitFor(() =>
			expect(screen.getByTestId("menu-toppings-save")).toHaveTextContent(
				"Đang lưu…",
			),
		);
		expect(screen.getByTestId("menu-toppings-save")).toBeDisabled();
		expect(
			within(bar() as HTMLElement).getByRole("button", { name: "Hủy" }),
		).toBeDisabled();
		await act(async () => release());
		await waitFor(() => expect(bar()).toBeNull());
		expect(toppingSaves()).toHaveLength(1);
	});

	it("keeps the changes when the tab is left and opened again", async () => {
		await openTab();
		fireEvent.click(screen.getByTestId("menu-topping-max-more"));
		fireEvent.click(screen.getByRole("button", { name: "Nhật ký giá" }));
		await screen.findByTestId("price-log");
		fireEvent.click(screen.getByRole("button", { name: "Topping · 3" }));
		await screen.findByTestId("menu-topping-group");
		expect(screen.getByTestId("menu-topping-max")).toHaveTextContent("3");
		expect(bar()).toBeInTheDocument();
	});
});
