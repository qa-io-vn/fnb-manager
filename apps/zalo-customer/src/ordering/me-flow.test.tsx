import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of C08 "Tôi" and of the v2 home and ready moment on the demo world (ADR-076, ADR-077):
// - decision table: the rows and sheets of Tôi against what the store told its customers (nothing, a phone, a Wi-Fi
//   with and without a password, a seller, everything), a member and a visitor;
// - use cases: copy the address, the number and the password; star an item, see it in the favourites, remove it; send
//   a feedback and read the store's answer; the seller's information; the settings on their own screen;
// - state transitions of the star with its rollback: at the limit of 50 (the refusal in words) and on a lost answer;
// - boundary values of the feedback form: 0 and 501 characters are held back in words, 500 is sent;
// - a brand's copy pack words the home's answer line and the ready moment; without one the neutral words show;
// - security: markup in a feedback and in an answer is drawn as text; another customer's feedback is not on the page;
//   nothing opens a map, a call or a link.

const TABLE = "?store=mau-1&src=table&t=demo-table-12";

afterEach(() => {
	vi.restoreAllMocks();
	Reflect.deleteProperty(navigator, "clipboard");
});

function clipboard(): ReturnType<typeof vi.fn> {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText },
	});
	return writeText;
}

async function openMe(): Promise<void> {
	fireEvent.click(
		within(await screen.findByRole("navigation")).getByText("Tôi", {
			exact: true,
		}),
	);
	await screen.findByTestId("account");
}

/** A table's link opens the menu: the home is a tab away. */
async function openHome(): Promise<void> {
	await screen.findByTestId("ordering-menu");
	fireEvent.click(
		within(screen.getByRole("navigation")).getByText("Trang chủ", {
			exact: true,
		}),
	);
}

function rowNames(): (string | null)[] {
	return screen
		.getAllByTestId("account-row")
		.map((row) => row.getAttribute("data-row"));
}

function row(name: string): HTMLElement {
	const found = screen
		.getAllByTestId("account-row")
		.find((entry) => entry.getAttribute("data-row") === name);
	if (found === undefined) throw new Error(`no row ${name}`);
	return found;
}

async function meWith(
	storeInfo: DemoSettings["storeInfo"],
	extra: Partial<DemoSettings> = {},
) {
	const rendered = renderOrderingApp({ settings: { storeInfo, ...extra } });
	await openMe();
	await screen.findByTestId("find-us");
	return rendered;
}

const ALWAYS = {
	yours: ["orders", "favourites", "requests"],
	more: ["code", "offers", "inbox", "company"],
};

describe("C08 Tôi: the rows a store has the information for (decision table)", () => {
	it.each([
		["nothing", [], ["feedback", "data"], true],
		["a phone", ["phone"], ["phone", "feedback", "data"], true],
		["a Wi-Fi", ["wifi"], ["wifi", "feedback", "data"], true],
		["an open Wi-Fi", ["open_wifi"], ["wifi", "feedback", "data"], true],
		[
			"everything",
			["phone", "wifi", "seller", "booking"],
			["wifi", "phone", "feedback", "data"],
			true,
		],
	] as const)("a store that set %s", async (_name, info, store, seller) => {
		await meWith(info);
		expect(rowNames()).toEqual([
			...ALWAYS.yours,
			...store,
			...ALWAYS.more,
			...(seller ? ["seller"] : []),
			"settings",
		]);
	});

	it("names the Wi-Fi in its row, with the password a tap away or said to be open", async () => {
		await meWith(["wifi"]);
		expect(row("wifi")).toHaveTextContent("Wi-Fi: QuanMau-Khach");
		expect(row("wifi")).toHaveTextContent("Xem mật khẩu");
	});

	it("shows the customer's card for a visitor and for a member", async () => {
		await meWith(["phone"]);
		expect(screen.getByTestId("account-header")).toHaveAttribute(
			"data-member",
			"false",
		);
		expect(screen.getByTestId("account-sub")).toHaveTextContent(
			"Chưa là thành viên",
		);
		expect(
			screen.getByRole("button", { name: "Tham gia thành viên" }),
		).toBeInTheDocument();
	});

	it("shows a member's name, masked phone and the month joined, with the initial in the circle", async () => {
		await meWith(["phone"], { member: true });
		await waitFor(() =>
			expect(screen.getByTestId("account-sub")).toHaveTextContent(
				/^•••• ••• 789 · thành viên từ \d{2}\/\d{4}$/,
			),
		);
		expect(screen.getByTestId("account-name")).toHaveTextContent("Khách thử");
		expect(screen.getByTestId("account-initial")).toHaveTextContent("K");
		expect(
			screen.queryByRole("button", { name: "Tham gia thành viên" }),
		).toBeNull();
	});
});

describe("C08 Tôi: the find-us card and the sheets", () => {
	it("draws the store with its answer, address and hours, and copies the address from a sheet", async () => {
		const writeText = clipboard();
		await meWith(["phone", "wifi", "seller"]);
		const card = screen.getByTestId("find-us");
		expect(within(card).getByText("Quán ở đây")).toBeInTheDocument();
		expect(screen.getByTestId("find-us-place")).toHaveTextContent(
			"Cửa hàng Mẫu 1 · 12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
		);
		expect(card.querySelector("[data-art=pin]")).not.toBeNull();
		expect(card.querySelector("[data-art=tag]")).not.toBeNull();
		// nothing on the card or the page leads out of the app
		expect(document.querySelector("a[href]")).toBeNull();
		fireEvent.click(screen.getByTestId("find-us-directions"));
		const sheet = await screen.findByTestId("sheet-address");
		expect(within(sheet).getByTestId("sheet-address-text")).toHaveTextContent(
			"12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
		);
		fireEvent.click(within(sheet).getByTestId("copy-action"));
		await waitFor(() =>
			expect(within(sheet).getByTestId("copy-result")).toHaveTextContent(
				"Đã sao chép",
			),
		);
		expect(writeText).toHaveBeenCalledWith(
			"12 Đường Số 1, Phường Mẫu, Thành phố Mẫu",
		);
		expect(sheet.querySelector("a[href]")).toBeNull();
	});

	it("shows the phone in a sheet with a copy action, never a call link", async () => {
		const writeText = clipboard();
		await meWith(["phone"]);
		fireEvent.click(row("phone"));
		const sheet = await screen.findByTestId("sheet-phone");
		expect(within(sheet).getByTestId("sheet-phone-number")).toHaveTextContent(
			"0900 000 321",
		);
		fireEvent.click(within(sheet).getByTestId("copy-action"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("0900000321"));
		expect(document.querySelector("a[href^='tel:']")).toBeNull();
	});

	it("shows the Wi-Fi password in a sheet and copies it as typed", async () => {
		const writeText = clipboard();
		await meWith(["wifi"]);
		fireEvent.click(row("wifi"));
		const sheet = await screen.findByTestId("sheet-wifi");
		expect(within(sheet).getByTestId("sheet-wifi-name")).toHaveTextContent(
			"QuanMau-Khach",
		);
		expect(within(sheet).getByTestId("sheet-wifi-password")).toHaveTextContent(
			"camonban2026",
		);
		fireEvent.click(within(sheet).getByTestId("copy-action"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("camonban2026"));
	});

	it("says an open network needs no password and offers nothing to copy", async () => {
		await meWith(["open_wifi"]);
		expect(row("wifi")).toHaveTextContent("Không cần mật khẩu");
		fireEvent.click(row("wifi"));
		const sheet = await screen.findByTestId("sheet-wifi");
		expect(within(sheet).getByTestId("sheet-wifi-open")).toBeInTheDocument();
		expect(within(sheet).queryByTestId("copy-action")).toBeNull();
		expect(within(sheet).queryByTestId("sheet-wifi-password")).toBeNull();
	});

	it("says so when the phone cannot copy", async () => {
		await meWith(["phone"]);
		fireEvent.click(row("phone"));
		const sheet = await screen.findByTestId("sheet-phone");
		fireEvent.click(within(sheet).getByTestId("copy-action"));
		await waitFor(() =>
			expect(within(sheet).getByTestId("copy-result")).toHaveAttribute(
				"data-state",
				"failed",
			),
		);
	});
});

describe("favourites: the star and the list", () => {
	async function openItem(name: RegExp): Promise<HTMLElement> {
		fireEvent.click(await screen.findByRole("button", { name }));
		await screen.findByTestId("item");
		return screen.getByTestId("favourite-toggle");
	}

	it("stars an item at once, lists it under Tôi with its price from the menu, and removes it", async () => {
		const { till } = renderOrderingApp({ search: TABLE });
		const star = await openItem(/^Cà phê sữa/);
		expect(star).toHaveAttribute("aria-pressed", "false");
		expect(star).toHaveAccessibleName("Yêu thích Cà phê sữa");
		fireEvent.click(star);
		// the star answers before the server does
		expect(star).toHaveAttribute("aria-pressed", "true");
		await waitFor(() =>
			expect(screen.getByTestId("favourite-note")).toHaveTextContent(
				"Đã lưu vào món yêu thích",
			),
		);
		expect(till.favourites()).toEqual([DEMO_ITEMS.milkCoffee]);
		fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
		await openMe();
		await waitFor(() => expect(row("favourites")).toHaveTextContent("1 món"));
		fireEvent.click(row("favourites"));
		const list = await screen.findByTestId("favourites");
		const entry = within(list).getByTestId("favourite-row");
		expect(entry).toHaveTextContent("Cà phê sữa");
		expect(entry.querySelector("[data-price]")).toHaveAttribute(
			"data-price",
			"35000",
		);
		expect(screen.getByTestId("favourites-count")).toHaveTextContent(
			"1/50 món",
		);
		fireEvent.click(within(entry).getByTestId("favourite-toggle"));
		await waitFor(() => expect(till.favourites()).toEqual([]));
		expect(screen.getByTestId("favourites-count")).toHaveTextContent(
			"0/50 món",
		);
	});

	it("puts the star back at the limit of 50 and says the limit in words", async () => {
		const { till } = renderOrderingApp({ search: TABLE });
		await screen.findByTestId("ordering-menu");
		till.fillFavourites(50);
		const star = await openItem(/^Cà phê sữa/);
		fireEvent.click(star);
		expect(star).toHaveAttribute("aria-pressed", "true");
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent(
				"Bạn đã lưu đủ 50 món. Bỏ bớt một món để lưu món mới.",
			),
		);
		expect(star).toHaveAttribute("aria-pressed", "false");
		expect(till.favourites()).toHaveLength(50);
		expect(till.favourites()).not.toContain(DEMO_ITEMS.milkCoffee);
	});

	it("takes the 50th when 49 are saved", async () => {
		const { till } = renderOrderingApp({ search: TABLE });
		await screen.findByTestId("ordering-menu");
		till.fillFavourites(49);
		const star = await openItem(/^Cà phê sữa/);
		fireEvent.click(star);
		await waitFor(() => expect(till.favourites()).toHaveLength(50));
		expect(star).toHaveAttribute("aria-pressed", "true");
	});

	it("puts the star back when the answer is lost, and takes the next press", async () => {
		const { till } = renderOrderingApp({
			search: TABLE,
			settings: { network: "lost-once" },
		});
		const star = await openItem(/^Cà phê sữa/);
		fireEvent.click(star);
		expect(star).toHaveAttribute("aria-pressed", "true");
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent(
				"Chưa lưu được. Kiểm tra mạng rồi thử lại.",
			),
		);
		expect(star).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(star);
		await waitFor(() =>
			expect(screen.getByTestId("favourite-note")).toHaveTextContent(
				"Đã lưu vào món yêu thích",
			),
		);
		expect(star).toHaveAttribute("aria-pressed", "true");
		expect(till.favourites()).toEqual([DEMO_ITEMS.milkCoffee]);
	});

	it("keeps an item the brand hides in the list, said in words, without a price or a link", async () => {
		const { till } = renderOrderingApp({ search: TABLE });
		const star = await openItem(/^Cà phê sữa/);
		fireEvent.click(star);
		await waitFor(() => expect(till.favourites()).toHaveLength(1));
		till.hideFavourite(DEMO_ITEMS.milkCoffee);
		fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
		await openMe();
		fireEvent.click(row("favourites"));
		const entry = await screen.findByTestId("favourite-row");
		expect(within(entry).getByTestId("favourite-hidden")).toHaveTextContent(
			"Quán đang không bán món này",
		);
		expect(entry.querySelector("[data-price]")).toBeNull();
		expect(within(entry).queryByTestId("favourite-open")).toBeNull();
	});

	it("says so when nothing is starred", async () => {
		renderOrderingApp();
		await openMe();
		fireEvent.click(row("favourites"));
		expect(await screen.findByTestId("favourites-empty")).toHaveTextContent(
			"Chưa có món yêu thích. Bấm ngôi sao ở món bạn thích để lưu lại.",
		);
	});
});

describe("feedback", () => {
	async function openFeedback() {
		const rendered = renderOrderingApp();
		await openMe();
		fireEvent.click(row("feedback"));
		await screen.findByTestId("feedback");
		return rendered;
	}

	function type(text: string): void {
		fireEvent.change(screen.getByTestId("feedback-text"), {
			target: { value: text },
		});
	}

	it("sends a feedback with a rating, lists it, and shows the store's answer as text", async () => {
		const { till } = await openFeedback();
		const hostile = '<img src=x onerror="window.__hit = 1">Quán ồn\nquá';
		type(hostile);
		fireEvent.click(screen.getByRole("button", { name: "4 sao" }));
		expect(screen.getByRole("button", { name: "4 sao" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		fireEvent.click(screen.getByTestId("feedback-submit"));
		expect(await screen.findByTestId("feedback-done")).toHaveTextContent(
			"Cảm ơn bạn. Quán đã nhận góp ý.",
		);
		expect(till.feedback()).toEqual([hostile]);
		const entry = await screen.findByTestId("feedback-row");
		expect(within(entry).getByTestId("feedback-row-text").textContent).toBe(
			hostile,
		);
		expect(entry.querySelector("img")).toBeNull();
		expect(within(entry).getByTestId("feedback-status")).toHaveAttribute(
			"data-status",
			"new",
		);
		expect(entry).toHaveTextContent("4 sao");
		expect(screen.getByTestId("feedback-left")).toHaveTextContent(
			"Bạn còn gửi được 2 góp ý trong 24 giờ này.",
		);
		// the form is empty again
		expect(screen.getByTestId("feedback-text")).toHaveValue("");
		// the store answers; the customer reads it on the next visit
		till.answerFeedback("<b>Cảm ơn</b> bạn,\nquán sẽ sửa");
		fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
		fireEvent.click(row("feedback"));
		const answered = await screen.findByTestId("feedback-answer");
		expect(answered.querySelector("b")).toBeNull();
		expect(answered).toHaveTextContent("<b>Cảm ơn</b> bạn, quán sẽ sửa");
		expect(screen.getByTestId("feedback-status")).toHaveAttribute(
			"data-status",
			"answered",
		);
		expect((window as unknown as { __hit?: number }).__hit).toBeUndefined();
	});

	it("holds back an empty and an over-long feedback in words, and sends one of 500 (boundary values)", async () => {
		const { till } = await openFeedback();
		fireEvent.click(screen.getByTestId("feedback-submit"));
		expect(screen.getByTestId("feedback-count")).toHaveTextContent(
			"Bạn viết góp ý trước khi gửi.",
		);
		expect(screen.getByTestId("feedback-text")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		type("ạ".repeat(501));
		expect(screen.getByTestId("feedback-count")).toHaveTextContent(
			"Góp ý dài quá 500 ký tự.",
		);
		fireEvent.click(screen.getByTestId("feedback-submit"));
		expect(till.feedbackSent()).toBe(0);
		type("ạ".repeat(500));
		expect(screen.getByTestId("feedback-count")).toHaveTextContent("500/500");
		fireEvent.click(screen.getByTestId("feedback-submit"));
		await screen.findByTestId("feedback-done");
		expect(till.feedbackSent()).toBe(1);
	});

	it("is one feedback for a double tap", async () => {
		const { till } = await openFeedback();
		type("Ngon");
		const submit = screen.getByTestId("feedback-submit");
		fireEvent.click(submit);
		fireEvent.click(submit);
		await screen.findByTestId("feedback-done");
		expect(till.feedbackSent()).toBe(1);
		expect(screen.getAllByTestId("feedback-row")).toHaveLength(1);
	});

	it("closes the form after three in 24 hours and says when the next may go", async () => {
		await openFeedback();
		for (const text of ["Một", "Hai", "Ba"]) {
			type(text);
			fireEvent.click(screen.getByTestId("feedback-submit"));
			await waitFor(() =>
				expect(
					screen
						.getAllByTestId("feedback-row-text")
						.map((entry) => entry.textContent),
				).toContain(text),
			);
		}
		expect(await screen.findByTestId("feedback-limit")).toHaveTextContent(
			/^Bạn đã gửi đủ 3 góp ý trong 24 giờ\. Gửi tiếp được từ \d{2}:\d{2} /,
		);
		expect(screen.queryByTestId("feedback-submit")).toBeNull();
		expect(screen.getAllByTestId("feedback-row")).toHaveLength(3);
	});

	it("never shows another customer's feedback", async () => {
		await openFeedback();
		expect(screen.queryByTestId("feedback-list")).toBeNull();
		expect(document.body).not.toHaveTextContent("khách khác");
	});
});

describe("the seller's information and the settings", () => {
	it("names the seller as the store wrote it, with the phone as people read it", async () => {
		await meWith(["phone", "seller"]);
		fireEvent.click(row("seller"));
		const page = await screen.findByTestId("seller");
		const field = (name: string) =>
			page.querySelector(`[data-field=${name}] dd`)?.textContent;
		expect(field("name")).toBe("Hộ kinh doanh Quán Mẫu");
		expect(field("number")).toBe("0100000000-001");
		expect(field("address")).toBe("12 Đường Số 1, Phường Mẫu, Thành phố Mẫu");
		expect(field("phone")).toBe("0900 000 321");
		expect(page).toHaveTextContent("Hỗ trợ và khiếu nại");
		// the critic item: the goods line names the ways this store sells, and the Mini App's version is shown
		expect(screen.getByTestId("seller-goods")).toHaveTextContent(
			"Đồ uống và món ăn pha chế tại quán, phục vụ tại bàn.",
		);
		expect(field("version")).toMatch(/^\d+\.\d+\.\d+(\+[0-9a-f]{4,40})?$/);
	});

	it("names delivery in the goods line of a store that delivers (critic item)", async () => {
		await meWith(["phone", "seller"], { delivery: "free", tables: false });
		fireEvent.click(row("seller"));
		await screen.findByTestId("seller");
		await waitFor(() =>
			expect(screen.getByTestId("seller-goods")).toHaveTextContent(
				"Đồ uống và món ăn pha chế tại quán, giao tận nơi.",
			),
		);
		expect(screen.getByTestId("seller-goods")).not.toHaveTextContent("tại bàn");
	});

	it("falls back to the tenant's name and the store's address, and says what the store did not publish", async () => {
		await meWith([]);
		fireEvent.click(row("seller"));
		const page = await screen.findByTestId("seller");
		const field = (name: string) =>
			page.querySelector(`[data-field=${name}] dd`)?.textContent;
		expect(field("name")).not.toBe("Quán chưa công bố");
		expect(field("address")).toBe("12 Đường Số 1, Phường Mẫu, Thành phố Mẫu");
		expect(field("number")).toBe("Quán chưa công bố");
		expect(field("phone")).toBe("Quán chưa công bố");
	});

	it("keeps the settings a tap away: the marketing consent, the deletion and the legal texts", async () => {
		await meWith(["phone"], { member: true, marketing: true });
		fireEvent.click(row("settings"));
		await screen.findByTestId("settings");
		expect(await screen.findByTestId("settings-marketing")).toBeInTheDocument();
		expect(screen.getByTestId("settings-delete")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Chính sách bảo mật" }),
		).toBeInTheDocument();
	});
});

describe("the v2 home and the ready moment, with and without a copy pack", () => {
	const PACK: BrandCopy = {
		vi: {
			"ordering.helloName": "quán thử chào {name},",
			"ordering.answer": "Thử đây!",
			"ordering.heroLineTable":
				"{table} sẵn rồi. Gọi món đi, quán thử mang ra.",
			"order.moment.lead": "Ly của bạn",
			"order.moment.answer": "tới đây!",
			"order.step.preparing": "Quán thử đang pha",
		},
		en: {},
	};

	it("greets with the neutral answer line and the table as a pin", async () => {
		renderOrderingApp({ search: TABLE });
		await openHome();
		const greeting = await screen.findByTestId("greeting");
		expect(greeting).toHaveTextContent("Chào Khách thử, Mừng bạn ghé quán");
		await waitFor(() =>
			expect(screen.getByTestId("hero-line")).toHaveTextContent(
				"Bàn 12 của bạn. Gọi món trong ứng dụng, quán mang ra tận bàn.",
			),
		);
		const pin = screen.getByTestId("table-pin");
		expect(pin).toHaveTextContent("12");
		expect(pin).toHaveAttribute("aria-hidden", "true");
		expect(screen.getByTestId("home-tile-table")).toHaveTextContent(
			"Gọi tại bànBàn 12 · Tầng 1",
		);
	});

	it("shows no pin without a table and asks to scan", async () => {
		renderOrderingApp();
		await screen.findByTestId("greeting");
		expect(screen.queryByTestId("table-pin")).toBeNull();
		// the line waits for the store's order types (C9): a store that takes table orders asks to scan
		await waitFor(() =>
			expect(screen.getByTestId("hero-line")).toHaveTextContent(
				"Quét mã trên bàn để gọi món tại bàn.",
			),
		);
	});

	it("greets in the brand's words when it has a pack", async () => {
		renderOrderingApp({ search: TABLE, copy: PACK });
		await openHome();
		expect(await screen.findByTestId("greeting")).toHaveTextContent(
			"quán thử chào Khách thử, Thử đây!",
		);
		await waitFor(() =>
			expect(screen.getByTestId("hero-line")).toHaveTextContent(
				"Bàn 12 sẵn rồi. Gọi món đi, quán thử mang ra.",
			),
		);
	});

	async function serve(copy?: BrandCopy) {
		const { till } = renderOrderingApp({
			search: TABLE,
			...(copy === undefined ? {} : { copy }),
		});
		const item = (await screen.findAllByTestId("menu-item")).find(
			(element) =>
				element.getAttribute("data-item-id") === DEMO_ITEMS.blackCoffee,
		);
		fireEvent.click(
			within(item as HTMLElement).getByRole("button", {
				name: "Thêm Cà phê đen vào giỏ",
			}),
		);
		fireEvent.click(
			within(await screen.findByTestId("cart-bar")).getByRole("button"),
		);
		fireEvent.click(await screen.findByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		fireEvent.click(submit);
		await screen.findByTestId("order");
		return till;
	}

	it("shows the ready moment when the order is on its way to the table, and no status card", async () => {
		const till = await serve();
		expect(screen.queryByTestId("order-moment")).toBeNull();
		till.act("pay");
		till.act("start");
		till.act("done");
		const moment = await screen.findByTestId("order-moment", undefined, {
			timeout: 10_000,
		});
		expect(within(moment).getByTestId("order-number")).toHaveTextContent(
			"Mang ra bàn · Bàn 12",
		);
		const tile = within(moment).getByTestId("order-moment-tile");
		expect(tile).toHaveTextContent("Món của bạnxong rồi!");
		// a lead line under 24 px puts the tile on the darker ground
		expect(tile).toHaveAttribute("data-ground", "deep");
		expect(within(moment).getByTestId("order-moment-body")).toHaveTextContent(
			"Cà phê đen. Nhân viên đang mang ra Bàn 12.",
		);
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Quán đang mang ra Bàn 12",
		);
		expect(screen.queryByTestId("order-status")).toBeNull();
		// the moment holds no price; the lines keep theirs in their own card
		expect(moment.querySelector("[data-price]")).toBeNull();
		expect(
			screen.getByTestId("order-lines").querySelector("[data-art]"),
		).toBeNull();
		expect(screen.getByTestId("order-call")).toBeInTheDocument();
		expect(screen.getByTestId("order-again")).toBeInTheDocument();
	}, 30_000);

	it("says the moment and the timeline in the brand's words when it has a pack", async () => {
		const till = await serve(PACK);
		till.act("pay");
		till.act("start");
		await waitFor(
			() =>
				expect(
					screen
						.getAllByTestId("order-step")
						.find((step) => step.getAttribute("data-step") === "preparing"),
				).toHaveTextContent("Quán thử đang pha"),
			{ timeout: 10_000 },
		);
		till.act("done");
		const tile = await screen.findByTestId("order-moment-tile", undefined, {
			timeout: 10_000,
		});
		expect(tile).toHaveTextContent("Ly của bạntới đây!");
	}, 30_000);
});
