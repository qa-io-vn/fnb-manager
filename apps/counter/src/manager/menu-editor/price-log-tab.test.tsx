import {
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	FakeMenuServer,
	I,
	logRow,
	MARKUP,
	ME,
	S,
	screenWidth,
} from "../../test/menu-editor-fixture";
import { renderEditor } from "../../test/menu-editor-harness";
import { searchable } from "./price-log-tab";

// counter:component/price-log-tab ("Nhật ký giá", Design 2 screen 23, ADR-080), the editor's functions faked at
// client.rpc:
// - equivalence partitions of a row: a price changed (old → new), a new item, a new size, a new topping; who: the
//   member reading (their name), another named person, a person without a name ("Quản lý"), the system ("Hệ thống");
//   the size's name when there is one; the time as day/month and clock in Vietnam;
// - the search: without diacritics or case ("ca phe" finds "Cà phê sữa", "dao" finds "Trà đào"), by a size's name,
//   no match said, nothing logged said;
// - paging (boundary values of 50 a page): 120 rows are 50, then 100 with the cursor of the last row, then 120 and no
//   "Xem thêm"; exactly 50 shows no "Xem thêm";
// - a failed read in words (42501, no network); markup in an item's name is text (security);
// - regression: a price saved in the item editor is in the log when the tab is opened again (the log is read again).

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

const lines = () => screen.queryAllByTestId("price-log-line");
const logCalls = () => state.server.callsOf("manager_menu_price_log");

async function openLog() {
	renderEditor("/quan-ly/thuc-don/nhat-ky");
	return await screen.findByTestId("price-log");
}

describe("the rows of the price log (screen 23)", () => {
	it("says each kind of change, who made it and when, newest first", async () => {
		state.server.log = [
			logRow(1, "Cà phê sữa", {
				size_label: "Vừa",
				changed_by: null,
				changed_by_name: null,
				changed_at: "2026-11-29T17:30:00Z",
			}),
			logRow(2, "Bánh chuối", {
				kind: "new_item",
				old_price: null,
				new_price: 25_000,
				changed_by: ME,
				changed_by_name: "Tên cũ trong nhật ký",
			}),
			logRow(3, "Cà phê sữa", {
				kind: "new_size",
				size_label: "Lớn",
				old_price: null,
				new_price: 39_000,
				changed_by_name: null,
			}),
			logRow(4, "Topping: Trân châu", {
				kind: "new_option",
				item_id: null,
				size_id: null,
				option_id: "dddddddd-0000-4000-8000-0000000000e9",
				old_price: null,
				new_price: 5_000,
			}),
		];
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(4));
		const [option, size, item, price] = lines();
		expect(option).toHaveTextContent("Topping: Trân châu");
		expect(option).toHaveTextContent("topping mới · 5.000đ");
		expect(option).toHaveTextContent("· Chủ quán mẫu");
		expect(size).toHaveTextContent("Cà phê sữaLớn");
		expect(size).toHaveTextContent("thêm cỡ · 39.000đ");
		// a person without a name in the log
		expect(size).toHaveTextContent("· Quản lý");
		// the member reading is named as they are now
		expect(item).toHaveTextContent("món mới · 25.000đ");
		expect(item).toHaveTextContent("· Quản lý thử");
		expect(item).not.toHaveTextContent("Tên cũ trong nhật ký");
		expect(price).toHaveTextContent("Cà phê sữaVừa");
		expect(price).toHaveTextContent("29.000đ → 30.000đ");
		expect(price).toHaveTextContent("· Hệ thống");
		// 17:30 UTC is 00:30 of the next day in Vietnam
		expect(price).toHaveTextContent("30/11 00:30");
		expect(logCalls()[0]?.args).toEqual({
			p_store: "11111111-0000-4000-8000-00000000000a",
			p_before: null,
			p_limit: 50,
		});
		expect(
			screen.getByRole("region", { name: "Nhật ký đổi giá" }),
		).toBeInTheDocument();
	});

	it("says when nothing was logged yet", async () => {
		await openLog();
		expect(await screen.findByTestId("price-log-empty")).toHaveTextContent(
			"Chưa có lần đổi giá nào.",
		);
		expect(screen.queryByTestId("price-log-more")).toBeNull();
	});

	it("draws markup in a name as text (security)", async () => {
		state.server.log = [logRow(1, MARKUP, { size_label: MARKUP })];
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(1));
		expect(lines()[0]).toHaveTextContent(`${MARKUP}${MARKUP}`);
		expect(document.querySelector("img")).toBeNull();
	});

	it.each([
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
	])("says a failed read in words (%s)", async (_, answer, words) => {
		state.server.script("manager_menu_price_log", answer);
		const log = await openLog();
		expect(await within(log).findByRole("alert")).toHaveTextContent(words);
	});
});

describe("the search", () => {
	beforeEach(() => {
		state.server.log = [
			logRow(1, "Cà phê sữa", { size_label: "Vừa" }),
			logRow(2, "Trà đào"),
			logRow(3, "Bạc xỉu", { size_label: "Lớn" }),
		];
	});

	it.each([
		["ca phe", ["Cà phê sữa"]],
		["CÀ PHÊ", ["Cà phê sữa"]],
		["dao", ["Trà đào"]],
		["  xiu  ", ["Bạc xỉu"]],
		["lon", ["Bạc xỉu"]],
		["", ["Bạc xỉu", "Trà đào", "Cà phê sữa"]],
	])("finds %j without diacritics or case", async (typed, names) => {
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(3));
		fireEvent.change(screen.getByTestId("price-log-search"), {
			target: { value: typed },
		});
		expect(
			lines().map((line) => line.querySelector(".font-bold")?.textContent),
		).toEqual(names);
	});

	it("says when nothing matches", async () => {
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(3));
		fireEvent.change(screen.getByLabelText("Tìm món trong nhật ký giá"), {
			target: { value: "sinh tố" },
		});
		expect(screen.getByTestId("price-log-empty")).toHaveTextContent(
			"Không có món nào khớp.",
		);
	});

	it("folds đ and Đ and the marks of Vietnamese", () => {
		expect(searchable("Đá ĐƯỜNG Trà Đào")).toBe("da duong tra dao");
		expect(searchable("Cà phê sữa")).toBe("ca phe sua");
	});
});

describe("paging, 50 a page", () => {
	it("reads 120 rows as 50, 100 and 120 with the cursor of the last row", async () => {
		state.server.log = Array.from({ length: 120 }, (_, index) =>
			logRow(index + 1, `Món ${index + 1}`),
		);
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(50));
		expect(lines()[0]).toHaveTextContent("Món 120");
		fireEvent.click(screen.getByTestId("price-log-more"));
		await waitFor(() => expect(lines()).toHaveLength(100));
		expect(logCalls()[1]?.args).toMatchObject({ p_before: 71, p_limit: 50 });
		fireEvent.click(screen.getByRole("button", { name: "Xem thêm" }));
		await waitFor(() => expect(lines()).toHaveLength(120));
		expect(logCalls()[2]?.args).toMatchObject({ p_before: 21 });
		expect(screen.queryByTestId("price-log-more")).toBeNull();
		expect(lines()[119]).toHaveTextContent("Món 1");
	});

	it("shows no 'Xem thêm' for exactly one page", async () => {
		state.server.log = Array.from({ length: 50 }, (_, index) =>
			logRow(index + 1, `Món ${index + 1}`),
		);
		await openLog();
		await waitFor(() => expect(lines()).toHaveLength(50));
		expect(screen.queryByTestId("price-log-more")).toBeNull();
	});
});

describe("regression: the log follows a price saved in the editor", () => {
	it("reads the log again after a price change", async () => {
		renderEditor("/quan-ly/thuc-don/nhat-ky");
		expect(await screen.findByTestId("price-log-empty")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Món · 5" }));
		await screen.findByTestId("menu-list");
		fireEvent.click(
			screen
				.getAllByTestId("menu-item-open")
				.find((link) =>
					link.getAttribute("href")?.endsWith(I.bacXiu),
				) as HTMLElement,
		);
		fireEvent.change(await screen.findByTestId("menu-size-price"), {
			target: { value: "34000" },
		});
		fireEvent.click(screen.getByTestId("menu-item-save"));
		fireEvent.click(await screen.findByTestId("menu-price-confirm-save"));
		await waitFor(() =>
			expect(state.toasts).toContain(
				"Đã lưu Bạc xỉu và ghi nhật ký giá. Nhớ đổi giá trên iPOS.",
			),
		);
		fireEvent.click(screen.getByTestId("menu-item-back"));
		fireEvent.click(await screen.findByRole("button", { name: "Nhật ký giá" }));
		await waitFor(() => expect(lines()).toHaveLength(1));
		expect(lines()[0]).toHaveTextContent("Bạc xỉu");
		expect(lines()[0]).toHaveTextContent("32.500đ → 34.000đ");
		expect(lines()[0]).toHaveTextContent("· Quản lý thử");
		expect(state.server.log[0]?.size_id).toBe(S.bacXiu);
	});
});
