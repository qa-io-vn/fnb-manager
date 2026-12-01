import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRequest } from "../../menu/menu-editor-api";
import {
	FakeMenuServer,
	G,
	MARKUP,
	screenWidth,
} from "../../test/menu-editor-fixture";
import {
	groupCard,
	groupNames,
	renderEditor,
} from "../../test/menu-editor-harness";

// counter:component/group-sheet ("Sửa nhóm", Design 2 screen 18, ADR-080), opened from the list, the editor's
// functions faked at client.rpc:
// - the fields as the printed menu has them, each in Vietnamese and English with its language and its bound (name 40,
//   subtitle 60, tagline 120): read, trimmed when saved (an empty one is none), one call with the version read;
// - boundary values and error guessing: 0, 40 and 41 characters for the name, 60 / 61 and 120 / 121 for the others, a
//   control or bidirectional character, each said under its field with the first focused and nothing sent; markup is
//   sent and drawn as text;
// - "Hiện trên ứng dụng" (Hiện / Ẩn): the group is hidden from the customer app only, the list says "Đang ẩn";
// - the place: "Nhóm thứ n / 3", Lên disabled at the top and Xuống at the bottom, each step saved at once with the order
//   seen and the new one (the groups' order, no parent), both disabled while it saves;
// - state transitions of "Lưu nhóm": saved (the sheet closes, the toast, the list), a conflict merged (the fields
//   changed here stay, the next save names the new version), a conflict with nothing to merge, group_unknown, 42501 and
//   a lost network said in the sheet with what was typed kept; Esc and "Hủy" close it, not while it saves;
// - "Thêm nhóm": an empty sheet without a place, saved with version 0 and its own id, last in the list.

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

const groupSaves = () => state.server.callsOf("manager_save_menu_group");
const lastGroup = () =>
	groupSaves()[groupSaves().length - 1]?.args as {
		p_group: GroupRequest;
		p_expected_version: number;
	};

async function openSheet(name = "Cà phê") {
	renderEditor();
	await screen.findByTestId("menu-list");
	fireEvent.click(screen.getByRole("button", { name: `Sửa nhóm ${name}` }));
	return await screen.findByTestId("menu-group-sheet");
}

const field = (name: string) => screen.getByTestId(`menu-group-${name}`);
const type = (name: string, value: string) =>
	fireEvent.change(field(name), { target: { value } });
const saveGroup = () => fireEvent.click(screen.getByTestId("menu-group-save"));

describe("the fields of a group (screen 18)", () => {
	it("reads the group in both languages, each field bounded and labelled with its language", async () => {
		const sheet = await openSheet();
		expect(sheet).toHaveAccessibleName("Sửa nhóm · Cà phê");
		expect(field("name")).toHaveValue("Cà phê");
		expect(field("name_en")).toHaveValue("Coffee");
		expect(field("name_en")).toHaveAttribute("lang", "en");
		expect(field("subtitle_vi")).toHaveValue("Rang mộc");
		expect(field("subtitle_en")).toHaveValue("Light roast");
		expect(field("tagline_vi")).toHaveValue("");
		for (const [name, max] of [
			["name", "40"],
			["name_en", "40"],
			["subtitle_vi", "60"],
			["subtitle_en", "60"],
			["tagline_vi", "120"],
			["tagline_en", "120"],
		] as const)
			expect(field(name)).toHaveAttribute("maxlength", max);
		expect(field("subtitle_vi")).toHaveAccessibleDescription(
			"Không bắt buộc. In hoa nhỏ dưới tên nhóm.",
		);
		expect(
			within(sheet).getByRole("switch", { name: "Hiện trên ứng dụng" }),
		).toHaveAttribute("aria-checked", "true");
	});

	it("saves the fields trimmed, the empty ones as none, with the version read, and closes", async () => {
		await openSheet();
		type("name", "  Cà phê phin ");
		type("name_en", " ");
		type("subtitle_en", "");
		type("tagline_vi", " Mỗi sáng một ly ");
		type("tagline_en", "A cup every morning");
		saveGroup();
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu nhóm Cà phê phin."),
		);
		expect(lastGroup()).toEqual({
			p_group: {
				id: G.coffee,
				brand_id: "22222222-0000-4000-8000-0000000000b1",
				name: "Cà phê phin",
				name_en: null,
				subtitle_vi: "Rang mộc",
				subtitle_en: null,
				tagline_vi: "Mỗi sáng một ly",
				tagline_en: "A cup every morning",
				in_app: true,
				visible: true,
			},
			p_expected_version: 1,
		});
		expect(screen.queryByTestId("menu-group-sheet")).toBeNull();
		await waitFor(() => expect(groupNames()[0]).toBe("Cà phê phin"));
	});

	it.each([
		["name", "", "Cần nhập."],
		["name", "n".repeat(41), "Dài quá: tối đa 40 ký tự."],
		["name_en", "e".repeat(41), "Dài quá: tối đa 40 ký tự."],
		["subtitle_vi", "s".repeat(61), "Dài quá: tối đa 60 ký tự."],
		["subtitle_en", "s".repeat(61), "Dài quá: tối đa 60 ký tự."],
		["tagline_vi", "t".repeat(121), "Dài quá: tối đa 120 ký tự."],
		["tagline_en", "Hello‮world", "Viết trên một dòng, không có ký tự lạ."],
		["name", "Cà\u0000phê", "Viết trên một dòng, không có ký tự lạ."],
	])(
		"refuses the %s %j under its field, focuses it and sends nothing",
		async (name, value, words) => {
			await openSheet();
			type(name, value);
			saveGroup();
			await waitFor(() => expect(field(name)).toHaveFocus());
			expect(field(name)).toHaveAttribute("aria-invalid", "true");
			expect(
				within(screen.getByTestId("menu-group-sheet")).getByText(words),
			).toBeInTheDocument();
			expect(groupSaves()).toHaveLength(0);
		},
	);

	it.each([
		["name", "n".repeat(40)],
		["subtitle_vi", "s".repeat(60)],
		["tagline_en", "t".repeat(120)],
	])("takes the %s at its bound", async (name, value) => {
		await openSheet();
		type(name, value);
		saveGroup();
		await waitFor(() => expect(groupSaves()).toHaveLength(1));
	});

	it("sends markup as typed and draws it as text (security)", async () => {
		await openSheet("Bánh");
		type("name", MARKUP);
		saveGroup();
		await waitFor(() => expect(groupSaves()).toHaveLength(1));
		expect(lastGroup().p_group.name).toBe(MARKUP);
		await waitFor(() => expect(groupCard(MARKUP)).toHaveTextContent(MARKUP));
		expect(document.querySelector("img")).toBeNull();
	});

	it("hides a group from the customer app only: Ẩn, saved, the list says 'Đang ẩn'", async () => {
		const sheet = await openSheet();
		const inApp = within(sheet).getByRole("switch", {
			name: "Hiện trên ứng dụng",
		});
		expect(inApp.parentElement).toHaveTextContent("Hiện");
		fireEvent.click(inApp);
		expect(inApp.parentElement).toHaveTextContent("Ẩn");
		expect(sheet).toHaveTextContent(
			"Tắt: cả nhóm ẩn khỏi Mini App, ở quầy vẫn bán.",
		);
		saveGroup();
		await waitFor(() => expect(groupSaves()).toHaveLength(1));
		expect(lastGroup().p_group).toMatchObject({ in_app: false, visible: true });
		await waitFor(() =>
			expect(groupCard("Cà phê")).toHaveTextContent("Đang ẩn"),
		);
	});
});

describe("the place of a group (Lên / Xuống)", () => {
	it("moves a group down and up, each step saved at once with the order seen", async () => {
		const sheet = await openSheet();
		const position = within(sheet).getByTestId("menu-group-position");
		expect(position).toHaveTextContent("Nhóm thứ 1 / 3");
		expect(within(sheet).getByTestId("menu-group-up")).toBeDisabled();
		fireEvent.click(within(sheet).getByTestId("menu-group-down"));
		await waitFor(() => expect(position).toHaveTextContent("Nhóm thứ 2 / 3"));
		const reorders = state.server.callsOf("manager_reorder_menu");
		expect(reorders[0]?.args).toMatchObject({
			p_kind: "groups",
			p_parent: null,
			p_seen: [G.coffee, G.tea, G.cake],
			p_order: [G.tea, G.coffee, G.cake],
		});
		await waitFor(() =>
			expect(within(sheet).getByTestId("menu-group-up")).toBeEnabled(),
		);
		fireEvent.click(within(sheet).getByTestId("menu-group-down"));
		await waitFor(() => expect(position).toHaveTextContent("Nhóm thứ 3 / 3"));
		await waitFor(() =>
			expect(within(sheet).getByTestId("menu-group-down")).toBeDisabled(),
		);
		expect(state.server.callsOf("manager_reorder_menu")[1]?.args).toMatchObject(
			{
				p_seen: [G.tea, G.coffee, G.cake],
				p_order: [G.tea, G.cake, G.coffee],
			},
		);
		fireEvent.click(within(sheet).getByTestId("menu-group-up"));
		await waitFor(() => expect(position).toHaveTextContent("Nhóm thứ 2 / 3"));
		// the moves never change what is typed, nor save it
		expect(groupSaves()).toHaveLength(0);
		fireEvent.click(within(sheet).getByRole("button", { name: "Hủy" }));
		await waitFor(() =>
			expect(groupNames()).toEqual(["Trà", "Cà phê", "Bánh"]),
		);
	});

	it("disables Lên and Xuống while a step saves", async () => {
		const sheet = await openSheet("Trà");
		let release: () => void = () => undefined;
		state.server.script("manager_reorder_menu", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		fireEvent.click(within(sheet).getByTestId("menu-group-up"));
		expect(within(sheet).getByTestId("menu-group-position")).toHaveTextContent(
			"Nhóm thứ 1 / 3",
		);
		await waitFor(() =>
			expect(within(sheet).getByTestId("menu-group-down")).toBeDisabled(),
		);
		expect(within(sheet).getByTestId("menu-group-up")).toBeDisabled();
		await act(async () => release());
		await waitFor(() =>
			expect(within(sheet).getByTestId("menu-group-down")).toBeEnabled(),
		);
	});
});

describe("a save that does not go through, and closing", () => {
	it("merges a conflict: the field changed here stays, the others are the other device's", async () => {
		await openSheet();
		type("tagline_vi", "Mỗi sáng một ly");
		state.server.menu = {
			...state.server.menu,
			groups: state.server.menu.groups.map((each) =>
				each.id === G.coffee
					? { ...each, name_en: "Coffees", version: 2 }
					: each,
			),
		};
		saveGroup();
		expect(await screen.findByTestId("menu-group-message")).toHaveTextContent(
			"Nhóm vừa được sửa ở máy khác. Đã tải lại; những ô bạn đã sửa vẫn giữ. Kiểm tra rồi bấm Lưu nhóm.",
		);
		expect(field("tagline_vi")).toHaveValue("Mỗi sáng một ly");
		expect(field("name_en")).toHaveValue("Coffees");
		saveGroup();
		await waitFor(() => expect(groupSaves()).toHaveLength(2));
		expect(lastGroup().p_expected_version).toBe(2);
		expect(lastGroup().p_group).toMatchObject({
			name_en: "Coffees",
			tagline_vi: "Mỗi sáng một ly",
		});
	});

	it.each([
		[
			"a conflict with nothing to merge",
			{
				data: {
					state: "conflict",
					refusal: "conflict",
					replayed: false,
					group: null,
					menu_version: 11,
				},
			},
			"Thực đơn vừa được sửa ở máy khác. Đã tải lại, hãy sửa lại nếu cần.",
		],
		[
			"group_unknown",
			{
				data: {
					state: "refused",
					refusal: "group_unknown",
					replayed: false,
					group: null,
					menu_version: 11,
				},
			},
			"Nhóm món không còn. Chọn nhóm khác rồi lưu lại.",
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
		"says %s in the sheet and keeps what was typed",
		async (_, answer, words) => {
			await openSheet();
			state.server.script("manager_save_menu_group", answer);
			type("name", "Cà phê rang");
			saveGroup();
			expect(await screen.findByTestId("menu-group-message")).toHaveTextContent(
				words,
			);
			expect(field("name")).toHaveValue("Cà phê rang");
			expect(screen.getByTestId("menu-group-sheet")).toBeInTheDocument();
			expect(state.toasts).toEqual([]);
		},
	);

	it("closes with Esc and 'Hủy' without saving, but not while it saves", async () => {
		await openSheet();
		type("name", "Đổi rồi bỏ");
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("menu-group-sheet")).toBeNull();
		expect(groupSaves()).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "Sửa nhóm Cà phê" }));
		const sheet = await screen.findByTestId("menu-group-sheet");
		// a new opening reads the group again: what was typed before is gone
		expect(field("name")).toHaveValue("Cà phê");
		let release: () => void = () => undefined;
		state.server.script("manager_save_menu_group", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		type("name", "Cà phê rang");
		saveGroup();
		await waitFor(() =>
			expect(screen.getByTestId("menu-group-save")).toHaveTextContent(
				"Đang lưu…",
			),
		);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(within(sheet).getByRole("button", { name: "Hủy" })).toBeDisabled();
		expect(screen.getByTestId("menu-group-sheet")).toBeInTheDocument();
		await act(async () => release());
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu nhóm Cà phê rang."),
		);
	});
});

describe("'Thêm nhóm'", () => {
	it("opens empty without a place, saves with version 0 and its own id, and puts the group last", async () => {
		renderEditor();
		await screen.findByTestId("menu-list");
		fireEvent.click(screen.getByTestId("menu-add-group"));
		const sheet = await screen.findByRole("dialog", { name: "Thêm nhóm" });
		expect(field("name")).toHaveValue("");
		expect(within(sheet).queryByTestId("menu-group-position")).toBeNull();
		expect(
			within(sheet).getByRole("switch", { name: "Hiện trên ứng dụng" }),
		).toHaveAttribute("aria-checked", "true");
		saveGroup();
		expect(await within(sheet).findByText("Cần nhập.")).toBeInTheDocument();
		type("name", "Sinh tố");
		type("name_en", "Smoothies");
		saveGroup();
		await waitFor(() => expect(groupSaves()).toHaveLength(1));
		expect(lastGroup().p_expected_version).toBe(0);
		expect(lastGroup().p_group.id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);
		expect(lastGroup().p_group).toMatchObject({
			name: "Sinh tố",
			name_en: "Smoothies",
			in_app: true,
			visible: true,
		});
		await waitFor(() =>
			expect(groupNames()).toEqual(["Cà phê", "Trà", "Bánh", "Sinh tố"]),
		);
		expect(state.toasts).toContain("Đã lưu nhóm Sinh tố.");
	});
});
