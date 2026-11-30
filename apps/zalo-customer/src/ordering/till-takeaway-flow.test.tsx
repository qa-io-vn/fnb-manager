import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../demo/ordering-fixtures";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of a takeaway at a store of the iPOS bill step (review fix 1, ADR-079) in the shop's ordering
// build, the one without online payment: the demo world with takeaway on and `?till=ipos` (iPOS till, the step
// required, payment at the counter only), at a fixed clock (Friday 27/11/2026 14:05 on the shop's clock).
// - use case: Trang chủ "Mang đi" → the menu → the basket → C05 with "Mang đi" chosen, the counter as the only way to
//   pay, worded as paying when the order is picked up, no promise of online payment → C17 "Càng sớm" (its note says
//   the counter, not "thanh toán trước") → "Đặt món" sends the counter → the order is accepted, made at once, unpaid,
//   with the line about paying on pick-up → the counter starts it, makes it, saves its bill, takes the money and
//   completes it ("Hoàn thành") → C06 says the shop's till issues its invoice (review fix 5), no company invoice asked;
// - decision table (regression): a store without the step in the same build offers no takeaway; the same store with
//   online payment keeps its online ways (pickup-flow.test.tsx).

const TILL: Partial<DemoSettings> = { takeaway: true, tillBill: true };
const NOW = new Date("2026-11-27T14:05:00+07:00");

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
});

async function addCake() {
	await screen.findByTestId("ordering-menu");
	const row = (await screen.findAllByTestId("menu-item")).find(
		(element) => element.getAttribute("data-item-id") === DEMO_ITEMS.bananaCake,
	);
	if (row === undefined) throw new Error("no cake");
	fireEvent.click(within(row).getAllByRole("button").at(-1) as HTMLElement);
}

describe("a takeaway at a store of the iPOS bill step", () => {
	it("is offered without online payment, paid at the counter on pick-up, and followed to Hoàn thành", async () => {
		const { till } = renderOrderingApp({
			search: "?takeaway=on&till=ipos",
			settings: TILL,
		});
		fireEvent.click(await screen.findByTestId("home-tile-takeaway"));
		await addCake();
		fireEvent.click(
			within(await screen.findByTestId("cart-bar")).getByRole("button"),
		);
		expect(await screen.findByTestId("cart-takeaway")).toHaveTextContent(
			"Mang đi · Lấy tại quầy",
		);
		fireEvent.click(await screen.findByTestId("cart-continue"));
		await screen.findByTestId("checkout");
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"takeaway",
		);
		// the counter is the only way, chosen, worded for a pick-up; nothing online is offered or promised
		await waitFor(() =>
			expect(
				screen
					.getAllByTestId("payment-method")
					.map((element) => element.getAttribute("data-method")),
			).toEqual(["counter"]),
		);
		const counter = screen.getByTestId("payment-method");
		expect(counter).toHaveAttribute("data-selected", "true");
		expect(counter).toHaveTextContent("Trả tại quầy");
		expect(counter).toHaveTextContent(
			"Trả khi đến lấy món: tiền mặt, thẻ hoặc chuyển khoản.",
		);
		expect(screen.queryByTestId("checkout-takeaway-prepaid")).toBeNull();
		expect(
			screen.getByTestId("checkout-takeaway-at-counter"),
		).toHaveTextContent(
			"Quán nhận đơn và pha ngay. Bạn trả tiền tại quầy khi đến lấy món.",
		);
		expect(screen.getByTestId("checkout")).not.toHaveTextContent(
			/Ví Zalo|VietQR|thanh toán trước/,
		);

		fireEvent.click(screen.getByTestId("checkout-pickup-change"));
		await screen.findByTestId("pickup-slots");
		const note = screen.getByTestId("pickup-prepay");
		expect(note).toHaveAttribute("data-pay", "counter");
		expect(note).toHaveTextContent(
			"Trả tiền tại quầy khi lấy món. Quán pha kịp giờ bạn chọn.",
		);
		fireEvent.click(
			within(screen.getByTestId("pickup-asap")).getByRole("radio"),
		);
		fireEvent.click(screen.getByTestId("pickup-continue"));
		await screen.findByTestId("checkout-pickup-when");

		const submit = screen.getByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		expect(submit).toHaveTextContent("Đặt món");
		expect(submit).not.toHaveTextContent("Thanh toán");
		fireEvent.click(submit);
		const order = await screen.findByTestId("order");
		await waitFor(() =>
			expect(order).toHaveAttribute("data-status", "accepted"),
		);
		expect(order).toHaveAttribute("data-payment", "unpaid");
		expect(screen.queryByTestId("pay-step")).toBeNull();
		// made at once: never "Mời bạn ra quầy thanh toán" first
		expect(order).not.toHaveTextContent("Mời bạn ra quầy thanh toán");
		expect(screen.getByTestId("order-takeaway-pay")).toHaveTextContent(
			"Trả tại quầy khi lấy món: tiền mặt, thẻ hoặc chuyển khoản.",
		);
		expect(till.status()).toBe("accepted");

		// the counter: started unpaid, made, the bill saved, paid at the till on pick-up, completed
		till.act("start");
		till.act("done");
		expect(till.act("complete")).toBe("ready");
		expect(till.saveBill("001234")).toBe(true);
		till.act("pay");
		expect(till.act("complete")).toBe("completed");
		await waitFor(
			() => expect(order).toHaveAttribute("data-status", "completed"),
			{ timeout: 8000 },
		);
		expect(screen.queryByTestId("order-takeaway-pay")).toBeNull();
		// review fix 5: the shop's iPOS till issues its invoice; the order offers no company invoice of its own
		expect(await screen.findByTestId("order-invoice-till")).toHaveTextContent(
			"Hóa đơn của đơn này do máy tính tiền của quán xuất. Cần hóa đơn công ty, bạn hỏi nhân viên ở quầy.",
		);
		expect(screen.queryByTestId("order-invoice-ask")).toBeNull();
	});

	it("is not offered by the same build at a store without the step (regression)", async () => {
		renderOrderingApp({ search: "?takeaway=on", settings: { takeaway: true } });
		await screen.findByTestId("home-tile-menu");
		expect(screen.queryByTestId("home-tile-takeaway")).toBeNull();
	});
});
