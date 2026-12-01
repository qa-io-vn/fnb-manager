import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemRequest } from "../../menu/menu-editor-api";
import {
	FakeMenuServer,
	G,
	I,
	MARKUP,
	S,
	sampleMenu,
	screenWidth,
} from "../../test/menu-editor-fixture";
import {
	itemRow,
	namesIn,
	renderEditor,
	where,
} from "../../test/menu-editor-harness";
import type { MenuPhotoUpload } from "./photo";

// counter:component/item-editor (screens 19 to 22 and 26 of Design 2, ADR-080), through the page at
// /quan-ly/thuc-don/mon/<item> on a phone, the editor's functions faked at client.rpc:
// - the names in Vietnamese and English: read into the form, trimmed when saved (an empty English name is none),
//   "Chưa có tiếng Anh" by the decision table (English name empty; English description empty while the Vietnamese one
//   is not), the fields' lang and their maxLength (60, 200, 20);
// - the form's rules before any call (equivalence partitions and boundary values): a name of 0, 60 and 61 characters,
//   a control or a bidirectional character, a description with a link or a phone number, a line break typed (one line),
//   each said under its field with the first one focused and nothing sent; markup is sent and drawn as text;
// - the sizes: the circle's letter from the English name, the names opened by a tap, "Thêm cỡ" up to 10 (9 adds, 10
//   does not), "Bỏ cỡ" never the last; a second size asks a name of every size (opened and said), two sizes of one
//   name in any case, an English name without a Vietnamese one; prices 0, 1, 100.000.000 and 100.000.001, letters
//   dropped, "50000" written "50.000" on leaving the field;
// - decision table of "Lưu" (screen 22): a new item, an item whose prices are kept, a changed price, an added size:
//   only a changed or added price asks "Đổi giá …?" with old → new, the kept ones, the iPOS reminder and who the log
//   names; Quay lại sends nothing, "Đổi giá" saves; the toast reminds of iPOS;
// - the marks: one or none (a second replaces the first, the same again clears), the brand's words;
// - the switches: Có topping (with the toppings on sale listed), Tính dấu, Hiện trên ứng dụng (Hiện / Ẩn), the group
//   (moved to the end of the new one), alcohol's note;
// - the photo: uploading, uploaded (drawn with its name), removed, and the three problems in words;
// - state transitions of a save: saved (a new item goes to its address), a conflict merged (the fields changed here
//   stay, the others are the other device's, the next save names the new version), a conflict with nothing to merge,
//   each refusal in words, 42501, 22023 and a lost network keep what was typed; a new item's ids are the same on the
//   second try (the server replays it: idempotency);
// - "Xóa món" (screen 26): the confirmation and its lines, Quay lại sends nothing, the archive with the version read
//   moves the item to "Món đã xóa", a conflict and a lost network are said in the dialog.

const state = vi.hoisted(() => ({
	server: null as unknown as InstanceType<
		typeof import("../../test/menu-editor-fixture").FakeMenuServer
	>,
	toasts: [] as string[],
	upload: null as
		| null
		| ((file: Blob) => Promise<import("./photo").MenuPhotoUpload>),
	uploads: [] as { tenant: string; brand: string }[],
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
vi.mock("./photo", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./photo")>();
	return {
		...actual,
		uploadMenuPhoto: async (
			_client: unknown,
			tenant: string,
			brand: string,
			file: Blob,
		) => {
			state.uploads.push({ tenant, brand });
			if (state.upload === null) throw new Error("no upload scripted");
			return await state.upload(file);
		},
	};
});

let restoreWidth: () => void = () => undefined;

beforeEach(() => {
	state.server = new FakeMenuServer();
	state.toasts = [];
	state.upload = null;
	state.uploads = [];
	restoreWidth = screenWidth(false);
});

afterEach(() => {
	cleanup();
	restoreWidth();
});

const saves = () => state.server.callsOf("manager_save_menu_item");
const lastItem = () =>
	saves()[saves().length - 1]?.args as {
		p_item: ItemRequest;
		p_expected_version: number;
	};

async function open(id: string = I.milkCoffee) {
	renderEditor(`/quan-ly/thuc-don/mon/${id}`);
	return await screen.findByTestId("menu-item-editor");
}

function type(testId: string, value: string, at = 0) {
	const field = screen.getAllByTestId(testId)[at];
	if (field === undefined) throw new Error(`no field ${testId}`);
	fireEvent.change(field, { target: { value } });
}

function save() {
	fireEvent.click(screen.getByTestId("menu-item-save"));
}

const sizeRows = () => screen.getAllByTestId("menu-size-row");

describe("names in Vietnamese and English (screen 19)", () => {
	it("reads the item into the form, each field labelled with its language and bounded", async () => {
		const editor = await open();
		const name = within(editor).getByLabelText(/^Tên món/);
		expect(name).toHaveValue("Cà phê sữa");
		expect(name).toHaveAttribute("maxlength", "60");
		expect(name).not.toHaveAttribute("lang");
		const nameEn = within(editor).getByLabelText(/^Tên tiếng Anh/);
		expect(nameEn).toHaveValue("Iced milk coffee");
		expect(nameEn).toHaveAttribute("lang", "en");
		expect(within(editor).getByLabelText(/^Mô tả ngắn/)).toHaveAttribute(
			"maxlength",
			"200",
		);
		expect(within(editor).getByLabelText(/^Mô tả tiếng Anh/)).toHaveValue(
			"Phin coffee, condensed milk",
		);
		expect(editor).not.toHaveTextContent("Chưa có tiếng Anh");
	});

	it.each([
		// English name, Vietnamese description, English description → the hints shown
		["", "", "", ["Khách chọn English vẫn thấy tên tiếng Việt."]],
		["Latte", "", "", []],
		[
			"Latte",
			"Sữa tươi",
			"",
			["Khách chọn English vẫn thấy mô tả tiếng Việt."],
		],
		["Latte", "Sữa tươi", "Fresh milk", []],
		[
			"  ",
			"Sữa tươi",
			" ",
			[
				"Khách chọn English vẫn thấy tên tiếng Việt.",
				"Khách chọn English vẫn thấy mô tả tiếng Việt.",
			],
		],
	])(
		"says 'Chưa có tiếng Anh' by the decision table (name EN %j, description VI %j, EN %j)",
		async (nameEn, description, descriptionEn, hints) => {
			const editor = await open();
			type("menu-item-name-en", nameEn);
			type("menu-item-description", description);
			type("menu-item-description-en", descriptionEn);
			const shown = within(editor)
				.queryAllByText(/^Khách chọn English vẫn thấy/)
				.map((node) => node.textContent);
			expect(shown).toEqual(hints);
			expect(within(editor).queryAllByText("Chưa có tiếng Anh")).toHaveLength(
				hints.length,
			);
			// the hint describes its field
			const english = within(editor).getByLabelText(/^Tên tiếng Anh/);
			if (nameEn.trim() === "")
				expect(english).toHaveAccessibleDescription(
					"Chưa có tiếng Anh Khách chọn English vẫn thấy tên tiếng Việt.",
				);
			else expect(english).not.toHaveAttribute("aria-describedby");
		},
	);

	it("saves the names trimmed, an empty English text as none, in one call with the version read", async () => {
		await open();
		type("menu-item-name", "  Cà phê sữa đá  ");
		type("menu-item-name-en", "   ");
		type("menu-item-description", " Phin, sữa đặc ");
		type("menu-item-description-en", "");
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		const sent = lastItem();
		expect(sent.p_expected_version).toBe(3);
		expect(sent.p_item).toMatchObject({
			id: I.milkCoffee,
			name: "Cà phê sữa đá",
			name_en: null,
			description: "Phin, sữa đặc",
			description_en: null,
		});
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu Cà phê sữa đá."),
		);
		// one call: nothing else wrote
		expect(
			state.server.calls.filter((call) => call.fn !== "manager_menu"),
		).toHaveLength(1);
	});

	it("keeps a description on one line: a line break typed is a space and Enter does nothing", async () => {
		await open();
		const description = screen.getByTestId("menu-item-description");
		fireEvent.change(description, {
			target: { value: "Cà phê phin\nsữa đặc\r\n đá" },
		});
		expect(description).toHaveValue("Cà phê phin sữa đặc đá");
		const enter = fireEvent.keyDown(description, { key: "Enter" });
		expect(enter).toBe(false);
	});

	it.each([
		["name", "", "Cần nhập."],
		["name", "   ", "Cần nhập."],
		["name", "x".repeat(61), "Dài quá: tối đa 60 ký tự."],
		["name", "Cà phê‮sữa", "Viết trên một dòng, không có ký tự lạ."],
		["name", "Cà phê‏sữa", "Viết trên một dòng, không có ký tự lạ."],
		["name", "Cà phê\tsữa", "Viết trên một dòng, không có ký tự lạ."],
		["name", "Cà phê\u0085sữa", "Viết trên một dòng, không có ký tự lạ."],
		["name-en", "y".repeat(61), "Dài quá: tối đa 60 ký tự."],
		["name-en", "Milk⁦coffee", "Viết trên một dòng, không có ký tự lạ."],
		["description", "d".repeat(201), "Dài quá: tối đa 200 ký tự."],
		["description", "Xem www.example.com", "Không ghi đường link vào mô tả."],
		["description", "Gọi 0900 000 001", "Không ghi số điện thoại vào mô tả."],
		[
			"description-en",
			"See https://example.com",
			"Không ghi đường link vào mô tả.",
		],
	])(
		"refuses the %s %j under its field, focuses it and sends nothing",
		async (field, value, words) => {
			await open();
			type(`menu-item-${field}`, value);
			save();
			expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
				"Chưa lưu: kiểm tra lại các ô được đánh dấu.",
			);
			const input = screen.getByTestId(`menu-item-${field}`);
			expect(input).toHaveAttribute("aria-invalid", "true");
			expect(input).toHaveAccessibleDescription(
				new RegExp(words.replace(/[.()]/g, "\\$&")),
			);
			await waitFor(() => expect(input).toHaveFocus());
			expect(saves()).toHaveLength(0);
		},
	);

	it.each([
		["a name of 60 characters", "name", "x".repeat(60)],
		["a name of one character", "name", "x"],
		["an English name of 60", "name-en", "y".repeat(60)],
		["a description of 200", "description", "d".repeat(200)],
		[
			"a description with a price, not a phone",
			"description",
			"Ly 500ml giá 35.000đ",
		],
	])("takes %s", async (_, field, value) => {
		await open(I.bacXiu);
		type(`menu-item-${field}`, value);
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
	});

	it("sends markup as typed and draws it as text (security: the server keeps it as text)", async () => {
		restoreWidth();
		restoreWidth = screenWidth(true);
		await open(I.bacXiu);
		type("menu-item-name", MARKUP);
		expect(
			screen.getByRole("heading", { level: 2, name: MARKUP }),
		).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("menu-item-save"));
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.name).toBe(MARKUP);
		await waitFor(() => expect(itemRow(MARKUP)).toBeInTheDocument());
		expect(document.querySelector("img")).toBeNull();
	});
});

describe("sizes and prices (screens 20 and 22)", () => {
	it("draws a size's circle from its English name, else its Vietnamese one, and opens its names on a tap", async () => {
		await open();
		const badge = (row: HTMLElement | undefined) =>
			row?.querySelector('span[aria-hidden="true"]')?.textContent;
		const [medium, large] = sizeRows();
		// "Vừa" / "Medium" is M (the English name's letter), "Lớn" without one is L
		expect(badge(medium)).toBe("M");
		expect(medium).toHaveTextContent("EN: Medium");
		expect(badge(large)).toBe("L");
		expect(large).toHaveTextContent("EN: chưa có");
		const rename = within(large as HTMLElement).getByRole("button", {
			name: "Lớn EN: chưa có · bấm để sửa tên cỡ",
		});
		// named by the words it shows first (label in name), the English line marked English only when it is English
		expect(
			within(medium as HTMLElement).getByRole("button", {
				name: "Vừa EN: Medium · bấm để sửa tên cỡ",
			}),
		).toBeInTheDocument();
		expect(
			within(large as HTMLElement).getByText("EN: chưa có"),
		).not.toHaveAttribute("lang");
		expect(
			within(medium as HTMLElement).getByText("EN: Medium"),
		).toHaveAttribute("lang", "en");
		expect(rename).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryAllByTestId("menu-size-label")).toHaveLength(0);
		fireEvent.click(rename);
		expect(rename).toHaveAttribute("aria-expanded", "true");
		const label = within(large as HTMLElement).getByTestId("menu-size-label");
		expect(label).toHaveValue("Lớn");
		expect(label).toHaveAttribute("maxlength", "20");
		fireEvent.change(
			within(large as HTMLElement).getByTestId("menu-size-label-en"),
			{ target: { value: "Large" } },
		);
		expect(large).toHaveTextContent("EN: Large");
		// a name of one or two letters is the circle itself, a longer one gives its first letter
		fireEvent.change(
			within(large as HTMLElement).getByTestId("menu-size-label-en"),
			{ target: { value: "xl" } },
		);
		expect(badge(large)).toBe("XL");
		fireEvent.change(
			within(large as HTMLElement).getByTestId("menu-size-label-en"),
			{ target: { value: "xxl" } },
		);
		expect(badge(large)).toBe("X");
		// the price fields are named by their size
		expect(screen.getByLabelText("Giá cỡ Vừa (đồng)")).toHaveValue("29.000");
		expect(screen.getByLabelText("Giá cỡ Lớn (đồng)")).toHaveValue("35.000");
		// an item of one size has no name to show
		cleanup();
		await open(I.bacXiu);
		expect(screen.getByLabelText("Giá cỡ Một cỡ (đồng)")).toHaveValue("32.500");
		expect(sizeRows()[0]).not.toHaveTextContent("EN:");
	});

	it("adds sizes up to 10 (the 9th adds, at 10 the button is off) and never removes the last", async () => {
		await open(I.bacXiu);
		const add = screen.getByTestId("menu-size-add");
		expect(screen.getByTestId("menu-size-remove")).toBeDisabled();
		for (let count = 2; count <= 9; count += 1) {
			fireEvent.click(add);
			expect(sizeRows()).toHaveLength(count);
			expect(add).toBeEnabled();
		}
		fireEvent.click(add);
		expect(sizeRows()).toHaveLength(10);
		expect(add).toBeDisabled();
		// a size added opens its names for typing
		expect(screen.getAllByTestId("menu-size-label")).toHaveLength(9);
		for (const remove of screen.getAllByTestId("menu-size-remove"))
			expect(remove).toBeEnabled();
		for (let count = 9; count >= 1; count -= 1) {
			const removes = screen.getAllByTestId("menu-size-remove");
			fireEvent.click(removes[removes.length - 1] as HTMLElement);
			expect(sizeRows()).toHaveLength(count);
		}
		expect(screen.getByTestId("menu-size-remove")).toBeDisabled();
		expect(add).toBeEnabled();
	});

	it("asks a name of every size once there are two: the problem opened, said and focused", async () => {
		await open(I.bacXiu);
		fireEvent.click(screen.getByTestId("menu-size-add"));
		type("menu-size-price", "39000", 1);
		type("menu-size-label", "Lớn", 0);
		save();
		expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
			"Chưa lưu",
		);
		// the first size had no name: its names are opened to show the problem
		const first = sizeRows()[0] as HTMLElement;
		const label = within(first).getByTestId("menu-size-label");
		expect(label).toHaveAccessibleDescription("Món nhiều cỡ: mỗi cỡ cần tên.");
		await waitFor(() => expect(label).toHaveFocus());
		expect(saves()).toHaveLength(0);
		fireEvent.change(label, { target: { value: "Vừa" } });
		save();
		// a new size asks "Đổi giá …?" (screen 22: an added price)
		const dialog = await screen.findByTestId("menu-price-confirm");
		expect(
			within(dialog).getAllByTestId("menu-price-row")[0],
		).toHaveTextContent("LớnCỡ mới39.000đ");
		fireEvent.click(within(dialog).getByTestId("menu-price-confirm-save"));
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.sizes).toEqual([
			{
				id: S.bacXiu,
				label: "Vừa",
				label_en: null,
				price: 32_500,
				is_default: true,
			},
			expect.objectContaining({
				label: "Lớn",
				label_en: null,
				price: 39_000,
				is_default: false,
			}),
		]);
	});

	it.each([
		["two sizes of one name in any case", "lớn", "", "Hai cỡ trùng tên."],
		[
			"an English name without a Vietnamese one",
			"",
			"Large",
			"Món nhiều cỡ: mỗi cỡ cần tên.",
		],
		[
			"a size name of 21 characters",
			"s".repeat(21),
			"",
			"Dài quá: tối đa 20 ký tự.",
		],
	])("refuses %s", async (_, label, labelEn, words) => {
		await open();
		fireEvent.click(screen.getByTestId("menu-size-add"));
		type("menu-size-price", "40000", 2);
		const third = sizeRows()[2] as HTMLElement;
		fireEvent.change(within(third).getByTestId("menu-size-label"), {
			target: { value: label },
		});
		fireEvent.change(within(third).getByTestId("menu-size-label-en"), {
			target: { value: labelEn },
		});
		save();
		expect(await within(third).findByText(words)).toBeInTheDocument();
		expect(saves()).toHaveLength(0);
	});

	it("refuses an English size name without a Vietnamese one on an item of one size", async () => {
		await open(I.bacXiu);
		fireEvent.click(
			screen.getByRole("button", { name: "Một cỡ · bấm để sửa tên cỡ" }),
		);
		type("menu-size-label-en", "Regular");
		save();
		expect(
			await screen.findByText("Nhập tên tiếng Việt của cỡ trước."),
		).toBeInTheDocument();
		expect(saves()).toHaveLength(0);
	});

	it.each([
		["empty", "", false],
		["0đ", "0", false],
		["1đ, the least", "1", true],
		["100.000.000đ, the most", "100.000.000", true],
		["100.000.001đ", "100000001", false],
		["a billion", "1.000.000.000", false],
	])("checks a price at its bounds: %s", async (_, typed, ok) => {
		await open(I.bacXiu);
		type("menu-size-price", typed);
		save();
		if (ok) {
			fireEvent.click(await screen.findByTestId("menu-price-confirm-save"));
			await waitFor(() => expect(saves()).toHaveLength(1));
			expect(lastItem().p_item.sizes[0]?.price).toBe(
				Number(typed.replace(/\./g, "")),
			);
		} else {
			expect(
				await screen.findByText("Giá là số tiền từ 1đ đến 100.000.000đ."),
			).toBeInTheDocument();
			expect(screen.getByTestId("menu-size-price")).toHaveAttribute(
				"aria-invalid",
				"true",
			);
			expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
			expect(saves()).toHaveLength(0);
		}
	});

	it("drops letters typed in a price and writes it with dots on leaving the field", async () => {
		await open(I.bacXiu);
		const price = screen.getByTestId("menu-size-price");
		fireEvent.change(price, { target: { value: "4a5b000đ" } });
		expect(price).toHaveValue("45000");
		fireEvent.blur(price);
		expect(price).toHaveValue("45.000");
		fireEvent.change(price, { target: { value: "-5" } });
		expect(price).toHaveValue("5");
		fireEvent.change(price, { target: { value: "" } });
		fireEvent.blur(price);
		expect(price).toHaveValue("");
	});
});

describe("'Lưu' and 'Đổi giá …?' (decision table, screen 22)", () => {
	it("asks before a changed price: old → new, the kept one, the iPOS reminder and the log's name; Quay lại sends nothing", async () => {
		await open();
		type("menu-size-price", "31.000", 0);
		fireEvent.click(screen.getByTestId("menu-item-save-top"));
		const dialog = await screen.findByRole("dialog", {
			name: "Đổi giá Cà phê sữa?",
		});
		const [changed] = within(dialog).getAllByTestId("menu-price-row");
		expect(changed).toHaveTextContent("Vừa");
		expect(changed).toHaveTextContent("Giá cũ29.000đ→giá mới31.000đ");
		expect(dialog).toHaveTextContent("Lớn35.000đ · giữ nguyên");
		expect(within(dialog).getByTestId("menu-price-ipos")).toHaveTextContent(
			"Nhớ đổi giá trên iPOS nữa, để tổng trên bill khớp với đơn.",
		);
		expect(dialog).toHaveTextContent(
			"Khách thấy giá mới trên ứng dụng ngay. Đơn đã đặt giữ giá cũ.",
		);
		expect(dialog).toHaveTextContent("Ghi vào nhật ký đổi giá: Quản lý thử ·");
		// "Đổi giá" takes the focus
		expect(within(dialog).getByTestId("menu-price-confirm-save")).toHaveFocus();
		fireEvent.click(within(dialog).getByRole("button", { name: "Quay lại" }));
		expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
		expect(saves()).toHaveLength(0);
		// what was typed is still there
		expect(screen.getByLabelText("Giá cỡ Vừa (đồng)")).toHaveValue("31.000");
	});

	it("saves the changed price after 'Đổi giá' and reminds of iPOS in the toast", async () => {
		await open();
		type("menu-size-price", "31000", 0);
		save();
		fireEvent.click(await screen.findByTestId("menu-price-confirm-save"));
		await waitFor(() =>
			expect(state.toasts).toContain(
				"Đã lưu Cà phê sữa và ghi nhật ký giá. Nhớ đổi giá trên iPOS.",
			),
		);
		expect(lastItem().p_item.sizes.map((size) => size.price)).toEqual([
			31_000, 35_000,
		]);
		expect(state.server.log).toHaveLength(1);
		expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
	});

	it.each([
		["a name changed, the prices kept", I.milkCoffee, false],
		["a price typed back to what it was", I.milkCoffee, true],
	])(
		"saves without asking when no price changes: %s",
		async (_, id, retype) => {
			await open(id);
			type("menu-item-name", "Cà phê sữa nóng");
			if (retype) {
				type("menu-size-price", "30.000", 0);
				type("menu-size-price", "29000", 0);
			}
			save();
			await waitFor(() => expect(saves()).toHaveLength(1));
			expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
			await waitFor(() =>
				expect(state.toasts).toContain("Đã lưu Cà phê sữa nóng."),
			);
		},
	);

	it("never asks for a new item (its prices are its first) and saves it with version 0 and its own ids", async () => {
		restoreWidth();
		restoreWidth = screenWidth(true);
		renderEditor(`/quan-ly/thuc-don/mon/moi?nhom=${G.cake}`);
		await screen.findByTestId("menu-item-editor");
		type("menu-item-name", "Bánh chuối");
		type("menu-size-price", "25000");
		fireEvent.click(screen.getByTestId("menu-item-save"));
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
		const sent = lastItem();
		expect(sent.p_expected_version).toBe(0);
		expect(sent.p_item).toMatchObject({
			category_id: G.cake,
			name: "Bánh chuối",
			labels: [],
			visible: true,
			in_app: true,
			counts_for_stamps: true,
			order_types: ["table", "takeaway"],
			photo_path: null,
			option_group_ids: [],
		});
		expect(sent.p_item.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(sent.p_item.sizes).toEqual([
			expect.objectContaining({ label: null, price: 25_000, is_default: true }),
		]);
		await waitFor(() =>
			expect(where()).toBe(`/quan-ly/thuc-don/mon/${sent.p_item.id}`),
		);
		expect(namesIn("Bánh")).toEqual(["Bánh chuối"]);
		expect(state.toasts).toContain(
			"Đã lưu Bánh chuối và ghi nhật ký giá. Nhớ đổi giá trên iPOS.",
		);
	});

	it("sends a new item's same ids again after a lost answer, so the server replays it (idempotency)", async () => {
		renderEditor("/quan-ly/thuc-don/mon/moi");
		await screen.findByTestId("menu-item-editor");
		type("menu-item-name", "Trà sữa");
		type("menu-size-price", "35000");
		state.server.script("manager_save_menu_item", { network: true });
		save();
		expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
			"Không có mạng. Những gì bạn đã nhập vẫn còn: lưu lại khi có mạng.",
		);
		expect(screen.getByTestId("menu-item-name")).toHaveValue("Trà sữa");
		save();
		await waitFor(() => expect(saves()).toHaveLength(2));
		const [first, second] = saves();
		expect(second?.args).toEqual(first?.args);
	});

	it("disables both save buttons while a save runs, so a double tap sends once", async () => {
		await open(I.bacXiu);
		let release: () => void = () => undefined;
		state.server.script("manager_save_menu_item", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		type("menu-item-name", "Bạc xỉu nóng");
		save();
		await waitFor(() =>
			expect(screen.getByTestId("menu-item-save")).toHaveTextContent(
				"Đang lưu…",
			),
		);
		expect(screen.getByTestId("menu-item-save")).toBeDisabled();
		expect(screen.getByTestId("menu-item-save-top")).toBeDisabled();
		save();
		await act(async () => release());
		await waitFor(() => expect(state.toasts).toContain("Đã lưu Bạc xỉu nóng."));
		expect(saves()).toHaveLength(1);
	});
});

describe("marks (screen 20)", () => {
	const mark = (name: RegExp) => screen.getByRole("button", { name });

	it("takes one mark or none: a second replaces the first, the same again clears", async () => {
		await open();
		const best = mark(/Bán chạy/);
		const must = mark(/Nên thử/);
		const fresh = mark(/^Mới$/);
		expect(best).toHaveAttribute("aria-pressed", "true");
		expect(best).toHaveTextContent("★ Bán chạy");
		expect(must).toHaveTextContent("✦ Nên thử");
		expect(fresh).toHaveTextContent("Mới");
		fireEvent.click(must);
		expect(must).toHaveAttribute("aria-pressed", "true");
		expect(best).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(fresh);
		expect(fresh).toHaveAttribute("aria-pressed", "true");
		expect(must).toHaveAttribute("aria-pressed", "false");
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.labels).toEqual(["new"]);
		cleanup();
		await open(I.bacXiu);
		fireEvent.click(mark(/Nên thử/));
		expect(mark(/Nên thử/)).toHaveAttribute("aria-pressed", "false");
		save();
		await waitFor(() => expect(saves()).toHaveLength(2));
		expect(lastItem().p_item.labels).toEqual([]);
	});

	it("says what a customer reading English sees, and a brand's pack words its marks", async () => {
		renderEditor(`/quan-ly/thuc-don/mon/${I.milkCoffee}`, {
			copy: { vi: { "menu.mark.best_seller": "Ngả khuyên dùng" }, en: {} },
		});
		const editor = await screen.findByTestId("menu-item-editor");
		expect(editor).toHaveTextContent(
			"Chọn một hoặc không. Khách đọc tiếng Anh thấy: ★ Best seller · ✦ Must try · New.",
		);
		expect(
			within(screen.getByTestId("menu-item-marks")).getByRole("button", {
				name: "★ Ngả khuyên dùng",
			}),
		).toHaveAttribute("aria-pressed", "true");
	});
});

describe("how it is sold: the switches, the group, alcohol (screen 21)", () => {
	it("lists the toppings on sale under 'Có topping' and takes the link off", async () => {
		await open();
		const toppings = screen.getByRole("switch", { name: "Có topping" });
		expect(toppings).toHaveAttribute("aria-checked", "true");
		const editor = screen.getByTestId("menu-item-editor");
		// the toppings on sale, with their prices short; the one off sale is left out
		expect(editor).toHaveTextContent("Trân châu +10k, Thạch +5k");
		expect(editor).not.toHaveTextContent("Kem cheese");
		fireEvent.click(toppings);
		expect(toppings).toHaveAttribute("aria-checked", "false");
		expect(editor).toHaveTextContent("Món này không cho thêm topping.");
		fireEvent.click(screen.getByRole("switch", { name: "Tính dấu" }));
		const inApp = screen.getByRole("switch", { name: "Hiện trên ứng dụng" });
		expect(inApp.parentElement).toHaveTextContent("Hiện");
		fireEvent.click(inApp);
		expect(inApp).toHaveAttribute("aria-checked", "false");
		expect(inApp.parentElement).toHaveTextContent("Ẩn");
		expect(editor).toHaveTextContent(
			"Tắt: khách không thấy món này trong Mini App. Ở quầy vẫn bán.",
		);
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item).toMatchObject({
			option_group_ids: [],
			counts_for_stamps: false,
			in_app: false,
			visible: true,
		});
		// hidden from the app only: the list says so, the item stays on sale
		cleanup();
		renderEditor();
		await screen.findByTestId("menu-list");
		expect(itemRow("Cà phê sữa")).toHaveTextContent("Ẩn trên ứng dụng");
		expect(within(itemRow("Cà phê sữa")).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	it("offers each topping group by name when there are several, and says when there are none", async () => {
		const menu = sampleMenu();
		const second = {
			...(menu.option_groups[0] as (typeof menu.option_groups)[number]),
			id: "dddddddd-0000-4000-8000-0000000000d2",
			name: "Đường",
			options: [],
			item_ids: [],
			sort_order: 2,
		};
		state.server = new FakeMenuServer({
			...menu,
			option_groups: [...menu.option_groups, second],
		});
		await open(I.bacXiu);
		expect(
			screen.getByRole("switch", { name: "Có Thêm vào ly" }),
		).toHaveAttribute("aria-checked", "false");
		const sugar = screen.getByRole("switch", { name: "Có Đường" });
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Món này không cho chọn Đường.",
		);
		fireEvent.click(sugar);
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Nhóm topping này chưa có topping đang bán.",
		);
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.option_group_ids).toEqual([second.id]);
		cleanup();
		state.server = new FakeMenuServer({ ...sampleMenu(), option_groups: [] });
		await open(I.bacXiu);
		expect(screen.queryByRole("switch", { name: /^Có / })).toBeNull();
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Chưa có topping. Thêm ở thẻ Topping.",
		);
	});

	it("moves an item to another group, said to go to its end", async () => {
		await open(I.bacXiu);
		const select = screen.getByLabelText("Nhóm món");
		expect(
			within(select)
				.getAllByRole("option")
				.map((each) => each.textContent),
		).toEqual(["Cà phê", "Trà", "Bánh"]);
		expect(screen.queryByText("Lưu xong, món về cuối nhóm mới.")).toBeNull();
		fireEvent.change(select, { target: { value: G.tea } });
		expect(
			screen.getByText("Lưu xong, món về cuối nhóm mới."),
		).toBeInTheDocument();
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Trà · Đang bán",
		);
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.category_id).toBe(G.tea);
		fireEvent.click(screen.getByTestId("menu-item-back"));
		await screen.findByTestId("menu-list");
		await waitFor(() =>
			expect(namesIn("Trà")).toEqual(["Trà đào", "Bia lon", "Bạc xỉu"]),
		);
	});

	it("says alcohol cannot go on sale", async () => {
		await open(I.beer);
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Món có cồn: không bật Đang bán được, quầy và ứng dụng không bán.",
		);
		expect(screen.getByTestId("menu-item-editor")).toHaveTextContent(
			"Trà · Ngừng bán",
		);
	});
});

describe("the photo (screen 21)", () => {
	const picker = () =>
		document.querySelector<HTMLInputElement>('input[type="file"]');
	const file = () => new File(["x"], "anh.jpg", { type: "image/jpeg" });

	it("uploads a picked photo under the member's tenant and the brand, shows it and saves its path", async () => {
		let finish: (answer: MenuPhotoUpload) => void = () => undefined;
		state.upload = () =>
			new Promise<MenuPhotoUpload>((resolve) => {
				finish = resolve;
			});
		await open(I.bacXiu);
		expect(picker()).toHaveAttribute(
			"accept",
			"image/jpeg,image/png,image/webp",
		);
		expect(screen.getByTestId("menu-item-photo-pick")).toHaveTextContent(
			"Chọn ảnh",
		);
		fireEvent.change(picker() as HTMLInputElement, {
			target: { files: [file()] },
		});
		await waitFor(() =>
			expect(screen.getByTestId("menu-item-photo-pick")).toHaveTextContent(
				"Đang tải ảnh…",
			),
		);
		expect(screen.getByTestId("menu-item-photo-pick")).toBeDisabled();
		const path =
			"00000000-0000-4000-8000-000000000001/22222222-0000-4000-8000-0000000000b1/eeeeeeee-0000-4000-8000-000000000000.jpg";
		await act(async () => finish({ ok: true, path }));
		const photo = await screen.findByTestId("menu-item-photo");
		expect(photo).toHaveAttribute("alt", "Ảnh món Bạc xỉu");
		expect(photo).toHaveAttribute(
			"src",
			`https://storage.example.com/menu-photos/${path}`,
		);
		expect(state.uploads).toEqual([
			{
				tenant: "00000000-0000-4000-8000-000000000001",
				brand: "22222222-0000-4000-8000-0000000000b1",
			},
		]);
		expect(screen.getByTestId("menu-item-photo-pick")).toHaveTextContent(
			"Đổi ảnh",
		);
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.photo_path).toBe(path);
	});

	it("takes the photo off with 'Bỏ ảnh'", async () => {
		const menu = sampleMenu();
		state.server = new FakeMenuServer({
			...menu,
			items: menu.items.map((each) =>
				each.id === I.bacXiu
					? {
							...each,
							photo_path: "t/b/11111111-1111-4111-8111-111111111111.jpg",
						}
					: each,
			),
		});
		await open(I.bacXiu);
		expect(screen.getByTestId("menu-item-photo")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Bỏ ảnh" }));
		expect(screen.queryByTestId("menu-item-photo")).toBeNull();
		save();
		await waitFor(() => expect(saves()).toHaveLength(1));
		expect(lastItem().p_item.photo_path).toBeNull();
	});

	it.each([
		["unreadable", "Không đọc được ảnh này. Chọn ảnh JPG hoặc PNG khác."],
		["tooBig", "Ảnh quá lớn, thu nhỏ vẫn chưa đủ. Chọn ảnh khác."],
		["upload", "Chưa tải ảnh lên được. Kiểm tra mạng rồi chọn lại."],
	] as const)(
		"says a photo that failed (%s) and keeps the item's photo as it was",
		async (problem, words) => {
			state.upload = async () => ({ ok: false, problem });
			await open(I.bacXiu);
			fireEvent.change(picker() as HTMLInputElement, {
				target: { files: [file()] },
			});
			expect(await screen.findByRole("alert")).toHaveTextContent(words);
			expect(screen.queryByTestId("menu-item-photo")).toBeNull();
			expect(screen.getByTestId("menu-item-photo-pick")).toBeEnabled();
		},
	);

	it("does nothing when the picker is closed without a file", async () => {
		state.upload = async () => ({ ok: true, path: "never" });
		await open(I.bacXiu);
		fireEvent.change(picker() as HTMLInputElement, { target: { files: [] } });
		expect(state.uploads).toEqual([]);
	});
});

describe("a save that does not go through (state transitions)", () => {
	it("merges a conflict: the fields changed here stay, the others are the other device's, and the next save names the new version", async () => {
		await open();
		type("menu-item-name", "Cà phê sữa đá");
		// meanwhile another device changes the English name and a price
		state.server.touchItem(I.milkCoffee, {
			name_en: "Vietnamese iced coffee",
			description: "Phin, sữa đặc, đá",
		});
		save();
		const message = await screen.findByTestId("menu-item-message");
		expect(message).toHaveTextContent(
			"Món vừa được sửa ở máy khác. Đã tải lại; những ô bạn đã sửa vẫn giữ. Kiểm tra rồi bấm Lưu lại.",
		);
		await waitFor(() => expect(message.parentElement).toHaveFocus());
		expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa đá");
		expect(screen.getByTestId("menu-item-name-en")).toHaveValue(
			"Vietnamese iced coffee",
		);
		expect(screen.getByTestId("menu-item-description")).toHaveValue(
			"Phin, sữa đặc, đá",
		);
		save();
		await waitFor(() => expect(saves()).toHaveLength(2));
		expect(lastItem().p_expected_version).toBe(4);
		expect(lastItem().p_item).toMatchObject({
			name: "Cà phê sữa đá",
			name_en: "Vietnamese iced coffee",
		});
		await waitFor(() =>
			expect(state.toasts).toContain("Đã lưu Cà phê sữa đá."),
		);
	});

	it("says a conflict with nothing to merge in the general words", async () => {
		await open();
		state.server.script("manager_save_menu_item", {
			data: {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				item: null,
				menu_version: 11,
			},
		});
		type("menu-item-name", "Cà phê sữa đá");
		save();
		expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
			"Thực đơn vừa được sửa ở máy khác. Đã tải lại, hãy sửa lại nếu cần.",
		);
		expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa đá");
	});

	it.each([
		[
			"item_unknown",
			"Món này không còn trong thực đơn của thương hiệu. Đã tải lại.",
		],
		["archived", "Món này đã bị xóa ở máy khác, không lưu được nữa."],
		["group_unknown", "Nhóm món không còn. Chọn nhóm khác rồi lưu lại."],
		[
			"option_group_unknown",
			"Một nhóm topping không còn. Kiểm tra Có topping rồi lưu lại.",
		],
		["size_unknown", "Một cỡ không thuộc món này. Đã tải lại, hãy sửa lại cỡ."],
		["restricted", "Món có cồn không bật Đang bán được."],
		["photo_missing", "Ảnh chưa tải lên xong. Chọn ảnh lại rồi lưu."],
		["no_such_refusal", "Không lưu được thay đổi này. Đã tải lại thực đơn."],
	])(
		"says the refusal %s in words, keeps what was typed and reads the menu again",
		async (refusal, words) => {
			await open();
			state.server.script("manager_save_menu_item", {
				data: {
					state: "refused",
					refusal,
					replayed: false,
					item: null,
					menu_version: 11,
				},
			});
			type("menu-item-name", "Cà phê sữa đá");
			save();
			expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
				words,
			);
			expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa đá");
			await waitFor(() =>
				expect(state.server.callsOf("manager_menu")).toHaveLength(2),
			);
			expect(state.toasts).toEqual([]);
		},
	);

	it.each([
		[
			"42501 (no longer a manager of every store)",
			{ error: { code: "42501", message: "not allowed" } },
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		],
		[
			"22023 (a value the server does not take)",
			{ error: { code: "22023", message: "invalid" } },
			"Giá trị không hợp lệ (giá từ 1đ, tên ngắn gọn, một dòng).",
		],
		[
			"a server failure",
			{ error: { code: "XX000", message: "internal" } },
			"Chưa lưu được. Thử lại.",
		],
	])("says %s and keeps what was typed", async (_, answer, words) => {
		await open();
		state.server.script("manager_save_menu_item", answer);
		type("menu-item-name", "Cà phê sữa đá");
		type("menu-size-price", "31000", 0);
		save();
		fireEvent.click(await screen.findByTestId("menu-price-confirm-save"));
		expect(await screen.findByTestId("menu-item-message")).toHaveTextContent(
			words,
		);
		expect(screen.queryByTestId("menu-price-confirm")).toBeNull();
		expect(screen.getByTestId("menu-item-name")).toHaveValue("Cà phê sữa đá");
		expect(screen.getByLabelText("Giá cỡ Vừa (đồng)")).toHaveValue("31000");
	});

	it("keeps an edit through leaving the item and coming back on a phone", async () => {
		await open();
		type("menu-item-name", "Cà phê sữa đá");
		fireEvent.click(screen.getByTestId("menu-item-back"));
		await screen.findByTestId("menu-list");
		expect(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-unsaved"),
		).toBeInTheDocument();
		fireEvent.click(
			within(itemRow("Cà phê sữa")).getByTestId("menu-item-open"),
		);
		expect(await screen.findByTestId("menu-item-name")).toHaveValue(
			"Cà phê sữa đá",
		);
	});
});

describe("'Xóa món' (screen 26): an archive, never a delete", () => {
	it("asks first with what goes and what stays; Quay lại sends nothing", async () => {
		await open();
		fireEvent.click(screen.getByTestId("menu-item-delete"));
		const dialog = await screen.findByRole("dialog", {
			name: "Xóa món Cà phê sữa?",
		});
		expect(dialog).toHaveTextContent(
			"Món biến mất khỏi thực đơn ở quầy và trên ứng dụng, không bật lại được ở đây.",
		);
		expect(dialog).toHaveTextContent(
			"Đơn cũ, báo cáo và nhật ký giá vẫn giữ tên món.",
		);
		expect(dialog).toHaveTextContent(
			"Chỉ muốn tạm ngừng? Tắt Đang bán thay vì xóa.",
		);
		expect(dialog).toHaveTextContent("Ghi vào nhật ký: Quản lý thử, giờ xóa.");
		const back = within(dialog).getByRole("button", { name: "Quay lại" });
		expect(back).toHaveFocus();
		fireEvent.click(back);
		expect(screen.queryByTestId("menu-delete-confirm")).toBeNull();
		expect(state.server.callsOf("manager_archive_menu_item")).toHaveLength(0);
	});

	it("archives with the version read, goes back to the list and lists it under 'Món đã xóa'", async () => {
		await open();
		fireEvent.click(screen.getByTestId("menu-item-delete"));
		fireEvent.click(await screen.findByTestId("menu-delete-confirm-yes"));
		await waitFor(() =>
			expect(state.toasts).toContain("Đã xóa Cà phê sữa khỏi thực đơn."),
		);
		expect(state.server.callsOf("manager_archive_menu_item")[0]?.args).toEqual({
			p_item: I.milkCoffee,
			p_expected_version: 3,
		});
		await screen.findByTestId("menu-list");
		expect(where()).toBe("/quan-ly/thuc-don");
		await waitFor(() =>
			expect(namesIn("Cà phê")).toEqual(["Bạc xỉu", "Cà phê muối"]),
		);
		expect(screen.getByTestId("menu-archived")).toHaveTextContent(
			"Món đã xóa · 2",
		);
		// its address now says it was deleted
		cleanup();
		renderEditor(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
		expect(await screen.findByTestId("menu-item-missing")).toHaveTextContent(
			"Món này đã bị xóa khỏi thực đơn.",
		);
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
			"Món vừa được sửa ở máy khác. Đã tải lại; xem lại rồi xóa nếu vẫn muốn.",
		],
		[
			"no network",
			{ network: true as const },
			"Không có mạng. Những gì bạn đã nhập vẫn còn: lưu lại khi có mạng.",
		],
		[
			"42501",
			{ error: { code: "42501", message: "not allowed" } },
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		],
	])("says %s in the dialog and keeps the item", async (_, answer, words) => {
		await open();
		state.server.script("manager_archive_menu_item", answer);
		fireEvent.click(screen.getByTestId("menu-item-delete"));
		fireEvent.click(await screen.findByTestId("menu-delete-confirm-yes"));
		expect(await screen.findByTestId("menu-delete-message")).toHaveTextContent(
			words,
		);
		expect(screen.getByTestId("menu-delete-confirm")).toBeInTheDocument();
		expect(state.toasts).toEqual([]);
		expect(where()).toBe(`/quan-ly/thuc-don/mon/${I.milkCoffee}`);
	});

	it("cannot be closed with Escape while it archives", async () => {
		await open();
		let release: () => void = () => undefined;
		state.server.script("manager_archive_menu_item", {
			hold: new Promise<void>((resolve) => {
				release = resolve;
			}),
		});
		fireEvent.click(screen.getByTestId("menu-item-delete"));
		fireEvent.click(await screen.findByTestId("menu-delete-confirm-yes"));
		await waitFor(() =>
			expect(screen.getByTestId("menu-delete-confirm-yes")).toBeDisabled(),
		);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByTestId("menu-delete-confirm")).toBeInTheDocument();
		await act(async () => release());
		await waitFor(() =>
			expect(state.toasts).toContain("Đã xóa Cà phê sữa khỏi thực đơn."),
		);
		expect(state.server.callsOf("manager_archive_menu_item")).toHaveLength(1);
	});
});
