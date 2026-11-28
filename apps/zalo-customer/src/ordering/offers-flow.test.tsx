import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of C13 Ưu đãi and the basket's offer on the demo world (design spec C13, C04, C05; GA-067 to
// GA-070; ADR-074):
// - use case: C13 lists the offers in the design's order (usable first, used last), each an article named by its
//   title, with what it gives, the window in words and the dates; "Dùng ngay" (named with the offer) puts it on the
//   basket, whose discount line and total are the server's, which C05 sends and C06 shows;
// - state transitions of the code field: "Áp dụng" disabled under 4 characters, busy, then the result line under the
//   field (invalid, ok with the new card), a Vietnamese mark refused alike;
// - decision table of the basket's offer: applied (the line with "Bỏ ưu đãi"), refused by its window (the reason, the
//   order blocked until it is removed), removed (back to "Chọn ưu đãi");
// - regression: the stamp card's gift from C13 on the cheapest drink; the empty state without offers.

const TABLE = "?store=mau-1&src=table&t=demo-table-12";
/** Monday 30 November 2026 at 08:00 in Vietnam: the morning offer's window is open. */
const MONDAY_MORNING = () => Date.parse("2026-11-30T08:00:00+07:00");
const MONDAY_LATE = () => Date.parse("2026-11-30T10:30:00+07:00");

async function add(itemId: string, name: string) {
	const row = (await screen.findAllByTestId("menu-item")).find(
		(element) => element.getAttribute("data-item-id") === itemId,
	);
	if (row === undefined) throw new Error(`no ${name}`);
	fireEvent.click(
		within(row).getByRole("button", { name: `Thêm ${name} vào giỏ` }),
	);
}

async function basketOfCakeAndCoffee(now = MONDAY_MORNING) {
	const rendered = renderOrderingApp({ search: TABLE, now });
	await screen.findByTestId("ordering-menu");
	await add(DEMO_ITEMS.bananaCake, "Bánh chuối");
	await add(DEMO_ITEMS.blackCoffee, "Cà phê đen");
	await screen.findByTestId("cart-bar");
	fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
	await screen.findByTestId("cart-table");
	return rendered;
}

describe("C13 Ưu đãi", () => {
	it("lists the offers usable first, each an article with its kind, its words and a named Dùng ngay", async () => {
		renderOrderingApp({ search: "?route=/uu-dai", now: MONDAY_MORNING });
		const cards = await screen.findAllByTestId("offer-card");
		expect(
			cards.map((card) => `${card.dataset.kind}:${card.dataset.state}`),
		).toEqual(["once:usable", "window:usable", "voucher:used"]);
		const [once, window, used] = cards as [
			HTMLElement,
			HTMLElement,
			HTMLElement,
		];
		expect(screen.getByRole("article", { name: "Mừng khách mới" })).toBe(once);
		expect(once).toHaveTextContent("Tặng Bánh chuối");
		expect(once).toHaveTextContent("Áp dụng 1 lần cho mỗi khách");
		expect(
			within(once).getByRole("button", { name: "Dùng ngay Mừng khách mới" }),
		).toBeVisible();
		expect(within(window).getByTestId("offer-condition")).toHaveTextContent(
			"Ghé trước 10:00, thứ Hai – thứ Sáu",
		);
		// the cap is a PriceText, never words
		expect(
			within(window).getByTestId("offer-benefit").querySelector("[data-price]"),
		).toHaveAttribute("data-price", "15000");
		expect(within(used).getByTestId("offer-pill")).toHaveTextContent("Đã dùng");
		expect(within(used).queryByTestId("offer-use")).toBeNull();
	});

	it("enables Áp dụng from 4 characters and answers a wrong code, a marked one and a good one under the field", async () => {
		renderOrderingApp({ search: "?route=/uu-dai", now: MONDAY_MORNING });
		await screen.findAllByTestId("offer-card");
		const field = screen.getByLabelText("Nhập mã ưu đãi");
		const apply = screen.getByTestId("offer-code-apply");
		fireEvent.change(field, { target: { value: "ab c" } });
		expect(apply).toBeDisabled();
		fireEvent.change(field, { target: { value: "nope1" } });
		expect(apply).toBeEnabled();
		fireEvent.click(apply);
		const result = screen.getByTestId("offer-code-result");
		await waitFor(() =>
			expect(result).toHaveAttribute("data-result", "invalid"),
		);
		expect(result).toHaveTextContent("Mã không đúng hoặc đã hết hạn.");
		expect(field).toHaveAttribute("aria-describedby", result.id);
		fireEvent.change(field, { target: { value: "chào bạn" } });
		fireEvent.click(apply);
		await waitFor(() =>
			expect(result).toHaveAttribute("data-result", "invalid"),
		);
		fireEvent.change(field, { target: { value: "donlon" } });
		fireEvent.click(apply);
		await waitFor(() => expect(result).toHaveAttribute("data-result", "ok"));
		expect(result).toHaveTextContent(
			'Đã thêm ưu đãi "Ưu đãi đơn lớn" vào ví của bạn.',
		);
		const added = await screen.findByRole("article", {
			name: "Ưu đãi đơn lớn",
		});
		expect(within(added).getByTestId("offer-condition")).toHaveTextContent(
			"Áp dụng 1 lần cho mỗi khách",
		);
		expect(
			within(added).getByTestId("offer-minimum").querySelector("[data-price]"),
		).toHaveAttribute("data-price", "50000");
		expect(field).toHaveValue("");
	});

	it("shows the empty state without offers", async () => {
		renderOrderingApp({
			search: "?route=/uu-dai",
			now: MONDAY_MORNING,
			settings: { offers: false },
		});
		expect(await screen.findByTestId("offers-empty")).toHaveTextContent(
			"Bạn chưa có ưu đãi nào.",
		);
	});
});

describe("the offer on the basket", () => {
	it("Dùng ngay puts the gift on the basket: its line, the server's total, and its removal", async () => {
		await basketOfCakeAndCoffee();
		expect(screen.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"54000",
		);
		fireEvent.click(screen.getByTestId("cart-offer-pick"));
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Dùng cho đơn đang đặt: Mừng khách mới",
			}),
		);
		expect(await screen.findByTestId("cart-offer-applied")).toHaveTextContent(
			"Đã chọn Mừng khách mới cho đơn đang đặt.",
		);
		const line = await screen.findByTestId("cart-offer");
		expect(line).toHaveTextContent("Ưu đãi Mừng khách mới");
		await waitFor(() =>
			expect(screen.getByTestId("cart-discount")).toHaveAttribute(
				"data-price",
				"-25000",
			),
		);
		expect(screen.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"29000",
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Bỏ ưu đãi Mừng khách mới" }),
		);
		await screen.findByTestId("cart-offer-pick");
		expect(screen.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"54000",
		);
	});

	it("C05 sends the voucher, the order shows its discount, and C13 reads it held by the order", async () => {
		await basketOfCakeAndCoffee();
		fireEvent.click(screen.getByTestId("cart-offer-pick"));
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Dùng cho đơn đang đặt: Mừng khách mới",
			}),
		);
		await waitFor(() =>
			expect(screen.getByTestId("cart-total")).toHaveAttribute(
				"data-price",
				"29000",
			),
		);
		fireEvent.click(screen.getByTestId("cart-continue"));
		const submit = await screen.findByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		expect(screen.getByTestId("checkout-discount")).toHaveAttribute(
			"data-price",
			"-25000",
		);
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"29000",
		);
		expect(submit).toHaveAccessibleName(/Đặt món.*29\.000 đồng/);
		fireEvent.click(submit);
		await screen.findByTestId("order");
		expect(screen.getByTestId("order-offer")).toHaveTextContent(
			"Ưu đãi Mừng khách mới",
		);
		expect(screen.getByTestId("order-discount")).toHaveAttribute(
			"data-price",
			"-25000",
		);
		expect(screen.getByTestId("order-total")).toHaveAttribute(
			"data-price",
			"29000",
		);
	});

	it("a voucher refused by its window says why and blocks the order until it is removed", async () => {
		await basketOfCakeAndCoffee(MONDAY_LATE);
		fireEvent.click(screen.getByTestId("cart-offer-pick"));
		fireEvent.click(
			await screen.findByRole("button", {
				name: "Dùng cho đơn đang đặt: Cà phê sáng sớm",
			}),
		);
		const refused = await screen.findByTestId("cart-offer-refused");
		expect(refused).toHaveTextContent(
			"Ưu đãi này chỉ dùng được khi: Ghé trước 10:00, thứ Hai – thứ Sáu.",
		);
		expect(screen.getByTestId("cart-continue")).toBeDisabled();
		expect(screen.getByTestId("cart-blocked")).toHaveTextContent(
			"Bỏ ưu đãi để đặt tiếp.",
		);
		expect(screen.getByTestId("cart-total")).toHaveAttribute(
			"data-price",
			"54000",
		);
		fireEvent.click(screen.getByTestId("cart-offer-remove"));
		await waitFor(() =>
			expect(screen.getByTestId("cart-continue")).toBeEnabled(),
		);
	});

	it("uses the stamp card's gift from C13 on the cheapest drink", async () => {
		renderOrderingApp({
			search: TABLE,
			now: MONDAY_MORNING,
			settings: { reward: true, offers: false },
		});
		await screen.findByTestId("ordering-menu");
		await add(DEMO_ITEMS.blackCoffee, "Cà phê đen");
		await screen.findByTestId("cart-bar");
		fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
		fireEvent.click(await screen.findByTestId("cart-offer-pick"));
		const card = await screen.findByRole("article", { name: "Ly miễn phí" });
		expect(card).toHaveAttribute("data-kind", "reward");
		expect(card).toHaveTextContent("Đủ 9 dấu thẻ tích dấu");
		expect(card).toHaveTextContent("Không hết hạn");
		fireEvent.click(within(card).getByTestId("offer-use"));
		expect(await screen.findByTestId("cart-offer")).toHaveTextContent(
			"Quà thẻ tích dấu: Ly miễn phí",
		);
		await waitFor(() =>
			expect(screen.getByTestId("cart-discount")).toHaveAttribute(
				"data-price",
				"-29000",
			),
		);
		expect(screen.getByTestId("cart-total")).toHaveAttribute("data-price", "0");
	});
});
