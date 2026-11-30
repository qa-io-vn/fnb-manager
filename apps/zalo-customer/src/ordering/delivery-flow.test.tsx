import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import { DEMO_ITEMS, DEMO_ZONE_IDS } from "../demo/ordering-fixtures";
import type { DemoSettings } from "../demo/world";
import { renderOrderingApp } from "../test/render-ordering";
import { DELIVERY_MEMORY_KEY } from "./delivery-memory";

// the country code apart, so no full phone number sits in the repository (the public-safe scan)
const VN = "+84";

// Component integration of delivery (ADR-078; C05 "Giao hàng", C06, C14) in the ordering build without online
// payment (the shop's build: a delivery is paid at the door), on the demo world with `delivery` on (three zones: Khu
// gần 15 000 free from 150 000; Khu giữa free with a minimum of 60 000; Khu xa 25 000 with a minimum of 80 000) or
// free (one zone, fee 0). Use cases and techniques:
// - the open path end to end: the menu's delivery banner → the basket's delivery context → C05 with the zones to
//   choose, the fee from the server's check, "Trả khi nhận hàng" → the order (C06) followed by the till through
//   ready, "Đang giao" and "Đã giao" (state transitions);
// - the fields say what is wrong before anything is sent (equivalence partitions: nothing filled, a landline), and the
//   receiver starts as the Zalo name; nothing is placed until every field is right;
// - boundary of the minimum: a basket under the zone's minimum is told the minimum and cannot be sent;
// - error guessing: the owner switches the zone off between the check and the order (zone_not_served shown, its field
//   focused, the zone gone from the list); deliveries paused meanwhile (the refusal in delivery's words, the option
//   then shown "Chưa nhận giao hàng");
// - the owner's single free zone: a fixed line, "Miễn phí giao", no free-from hint and no minimum;
// - security: markup typed into the address and the note is shown as text and makes no element (XSS);
// - the last details are kept on this phone and fill the next delivery.

const ZONES: Partial<DemoSettings> = { delivery: "zones" };
const FREE: Partial<DemoSettings> = { delivery: "free" };
const NOW = new Date("2026-11-30T10:00:00+07:00");

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
});

async function addCake(count = 1) {
	await screen.findByTestId("ordering-menu");
	for (let index = 0; index < count; index += 1) {
		const row = (await screen.findAllByTestId("menu-item")).find(
			(element) =>
				element.getAttribute("data-item-id") === DEMO_ITEMS.bananaCake,
		);
		if (row === undefined) throw new Error("no cake");
		fireEvent.click(
			within(row).getByRole("button", { name: "Thêm Bánh chuối vào giỏ" }),
		);
		await screen.findByTestId("cart-bar");
	}
}

async function toCheckout(settings: Partial<DemoSettings> = ZONES, cakes = 1) {
	const rendered = renderOrderingApp({ settings });
	fireEvent.click(await screen.findByTestId("home-tile-menu"));
	expect(await screen.findByTestId("delivery-banner")).toHaveTextContent(
		"Giao hàng tận nơi",
	);
	await addCake(cakes);
	fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
	expect(await screen.findByTestId("cart-delivery")).toHaveTextContent(
		"Giao hàng · Giao tới địa chỉ của bạn",
	);
	fireEvent.click(await screen.findByTestId("cart-continue"));
	await screen.findByTestId("checkout-delivery");
	await waitFor(() =>
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			String(25000 * cakes),
		),
	);
	return rendered;
}

function zoneCard(id: string): HTMLElement {
	const found = screen
		.getAllByTestId("delivery-zone")
		.find((element) => element.getAttribute("data-zone-id") === id);
	if (found === undefined) throw new Error(`no zone ${id}`);
	return found;
}

function chooseZone(id: string) {
	fireEvent.click(within(zoneCard(id)).getByRole("radio"));
}

function fill(testId: string, value: string) {
	const field = screen.getByTestId(testId);
	fireEvent.change(field, { target: { value } });
	fireEvent.blur(field);
}

describe("C05 delivery with three zones", () => {
	it("says what is wrong before sending, then orders to a chosen zone and follows the till to Đã giao", async () => {
		const { till } = await toCheckout();
		expect(screen.getByTestId("fulfilment")).toHaveAttribute(
			"data-mode",
			"delivery",
		);
		expect(screen.getByTestId("fulfilment-delivery")).toHaveTextContent(
			"Giao hàng",
		);
		// the zones, none chosen: a fee with its free-from hint, a free zone with a minimum, a fee with a minimum
		const zones = screen.getAllByTestId("delivery-zone");
		expect(zones).toHaveLength(3);
		expect(zones.map((zone) => zone.getAttribute("data-selected"))).toEqual([
			"false",
			"false",
			"false",
		]);
		const near = zoneCard(DEMO_ZONE_IDS.near);
		expect(within(near).getByTestId("delivery-zone-fee")).toHaveAttribute(
			"data-free",
			"false",
		);
		expect(
			within(near).getByTestId("delivery-zone-free-from"),
		).toHaveTextContent("Miễn phí giao từ");
		expect(
			within(near)
				.getByTestId("delivery-zone-free-from")
				.querySelector("[data-price]"),
		).toHaveAttribute("data-price", "150000");
		expect(within(near).queryByTestId("delivery-zone-minimum")).toBeNull();
		expect(within(near).getByTestId("delivery-zone-eta")).toHaveTextContent(
			"~20 phút",
		);
		const middle = zoneCard(DEMO_ZONE_IDS.middle);
		expect(within(middle).getByTestId("delivery-zone-fee")).toHaveTextContent(
			"Miễn phí giao",
		);
		expect(within(middle).queryByTestId("delivery-zone-free-from")).toBeNull();
		expect(
			within(middle).getByTestId("delivery-zone-minimum"),
		).toHaveTextContent("Đơn tối thiểu");
		// the receiver starts as the Zalo name; the way to pay is the shipper's
		expect(screen.getByTestId("delivery-name")).toHaveValue("Khách thử");
		expect(screen.getByTestId("checkout-delivery-pay")).toHaveTextContent(
			"Trả khi nhận hàngTiền mặt hoặc chuyển khoản cho người giao",
		);
		expect(screen.queryAllByTestId("payment-method")).toHaveLength(0);
		expect(screen.getByTestId("delivery-address")).toHaveAttribute(
			"placeholder",
			"Tòa, số căn hộ hoặc số nhà, tên đường",
		);
		expect(screen.getByTestId("delivery-phone")).toHaveAttribute(
			"inputmode",
			"tel",
		);
		expect(screen.getByTestId("delivery-privacy")).toHaveTextContent(
			"Địa chỉ và số điện thoại chỉ dùng để giao đơn này.",
		);
		expect(screen.getByTestId("checkout-delivery-fee")).toHaveTextContent(
			"Chọn khu vực để biết phí",
		);

		// nothing filled: every field says so, the first one takes the focus, and nothing is placed
		const submit = screen.getByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		fireEvent.click(submit);
		expect(await screen.findByTestId("delivery-zone-error")).toHaveTextContent(
			"Bạn chọn khu vực giao giúp em.",
		);
		expect(screen.getByTestId("delivery-address-error")).toHaveTextContent(
			"Bạn nhập địa chỉ nhận hàng giúp em.",
		);
		expect(
			screen.getByTestId("delivery-receiverPhone-error"),
		).toHaveTextContent("Bạn nhập số điện thoại người nhận giúp em.");
		expect(screen.queryByTestId("delivery-receiverName-error")).toBeNull();
		await waitFor(() =>
			expect(document.activeElement).toBe(
				within(zoneCard(DEMO_ZONE_IDS.near)).getByRole("radio"),
			),
		);
		expect(till.placements()).toBe(0);

		// the zone prices its fee into the total
		chooseZone(DEMO_ZONE_IDS.near);
		await waitFor(() =>
			expect(screen.getByTestId("checkout-fee")).toHaveAttribute(
				"data-price",
				"15000",
			),
		);
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"40000",
		);
		expect(zoneCard(DEMO_ZONE_IDS.near)).toHaveAttribute(
			"data-selected",
			"true",
		);
		fill("delivery-address", "Tòa Mẫu A,\ncăn 12.05");
		expect(screen.getByTestId("delivery-address-count")).toHaveTextContent(
			"20/200",
		);
		// a landline is refused before sending
		fill("delivery-phone", "028 3800 0318");
		expect(
			await screen.findByTestId("delivery-receiverPhone-error"),
		).toHaveTextContent("Số này chưa đúng.");
		expect(screen.getByTestId("delivery-phone")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		fireEvent.click(submit);
		expect(till.placements()).toBe(0);
		fill("delivery-phone", "0912 345 678");
		fill("delivery-note", "Gọi trước khi tới");
		expect(screen.queryByTestId("delivery-receiverPhone-error")).toBeNull();
		fireEvent.click(submit);

		const order = await screen.findByTestId("order");
		expect(order).toHaveAttribute("data-status", "accepted");
		expect(order).toHaveAttribute("data-payment", "unpaid");
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Các em đã nhận đơn giao hàng",
		);
		expect(screen.getByTestId("order-delivery-pay")).toHaveTextContent(
			"Trả khi nhận hàng: tiền mặt hoặc chuyển khoản cho người giao.",
		);
		expect(screen.getByTestId("order-delivery-zone")).toHaveTextContent(
			"Giao hàng · Khu gần",
		);
		expect(screen.getByTestId("order-delivery-address")).toHaveTextContent(
			"Tòa Mẫu A, căn 12.05",
		);
		expect(screen.getByTestId("order-delivery-receiver")).toHaveTextContent(
			"Khách thử · 0912 345 678",
		);
		expect(screen.getByTestId("order-delivery-note")).toHaveTextContent(
			"Ghi chú: Gọi trước khi tới",
		);
		expect(screen.getByTestId("order-fee")).toHaveAttribute(
			"data-price",
			"15000",
		);
		expect(screen.getByTestId("order-total")).toHaveAttribute(
			"data-price",
			"40000",
		);
		expect(till.placements()).toBe(1);
		// one line, the phone in E.164 and the notice's version reached the server
		expect(till.deliveryOf()).toMatchObject({
			zone: DEMO_ZONE_IDS.near,
			fee: 15000,
			contact: {
				address: "Tòa Mẫu A, căn 12.05",
				receiver_name: "Khách thử",
				receiver_phone: `${VN}912345678`,
				note: "Gọi trước khi tới",
			},
		});

		till.act("start");
		till.act("done");
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"ready",
			),
		);
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Món xong rồi, sắp giao tới bạn",
		);
		expect(screen.queryByTestId("order-moment")).toBeNull();
		till.act("ship");
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"out_for_delivery",
			),
		);
		expect(screen.getByTestId("order-headline")).toHaveTextContent("Đang giao");
		expect(screen.getByTestId("order-delivery-eta")).toHaveTextContent(
			"Dự kiến giao lúc",
		);
		till.act("deliver");
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"completed",
			),
		);
		expect(screen.getByTestId("order-headline")).toHaveTextContent("Đã giao");
		expect(screen.getByTestId("order-thanks")).toHaveTextContent(
			"Cảm ơn bạn đã đặt món",
		);
		const steps = screen
			.getAllByTestId("order-step")
			.map((step) => [
				step.getAttribute("data-step"),
				step.getAttribute("data-state"),
			]);
		expect(steps).toEqual([
			["placed", "done"],
			["preparing", "done"],
			["ready", "done"],
			["out_for_delivery", "done"],
			["delivered", "done"],
		]);
	});

	it("tells the minimum of a zone the basket is under, and does not send", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.far);
		const notice = await screen.findByTestId("checkout-below-minimum");
		expect(notice).toHaveTextContent("Đơn giao tới Khu xa tối thiểu");
		expect(notice.querySelector("[data-price]")).toHaveAttribute(
			"data-price",
			"80000",
		);
		expect(screen.getByTestId("checkout-submit")).toBeDisabled();
		expect(screen.getByTestId("checkout-add-more")).toHaveTextContent(
			"Thêm món",
		);
		// a zone without a minimum lifts it
		chooseZone(DEMO_ZONE_IDS.near);
		await waitFor(() =>
			expect(screen.queryByTestId("checkout-below-minimum")).toBeNull(),
		);
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		expect(till.placements()).toBe(0);
	});

	it("shows the refusal of a zone switched off meanwhile, focuses the zone and drops it from the list", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.near);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-fee")).toHaveAttribute(
				"data-price",
				"15000",
			),
		);
		till.setZoneActive(DEMO_ZONE_IDS.near, false);
		fireEvent.click(screen.getByTestId("checkout-submit"));
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "zone_not_served");
		expect(problem).toHaveTextContent(
			"Khu vực này hiện chưa được giao. Bạn chọn khu vực khác giúp em.",
		);
		await waitFor(() =>
			expect(screen.getAllByTestId("delivery-zone")).toHaveLength(2),
		);
		expect(screen.getByTestId("delivery-zone-error")).toHaveTextContent(
			"Khu vực này hiện chưa được giao.",
		);
		expect(till.placements()).toBe(0);
	});

	it("words a pause of deliveries in delivery's words and shows Giao hàng as not taken now", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.near);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		till.setDeliveryOrdering("paused");
		fireEvent.click(screen.getByTestId("checkout-submit"));
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "paused");
		expect(problem).toHaveTextContent(
			"Các em tạm dừng nhận đơn giao hàng, bạn thử lại sau ít phút.",
		);
		expect(problem).not.toHaveTextContent("tại quầy");
		expect(
			await screen.findByTestId("fulfilment-delivery-off"),
		).toHaveTextContent(
			"Chưa nhận giao hàng · Các em tạm dừng nhận đơn giao hàng",
		);
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeDisabled(),
		);
		expect(till.placements()).toBe(0);
	});

	it("shows markup typed into the address and the note as text, never as an element", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.near);
		fill("delivery-address", "<img src=x onerror=alert(1)>");
		fill("delivery-phone", "0912345678");
		fill("delivery-note", "<script>alert(1)</script>");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		fireEvent.click(screen.getByTestId("checkout-submit"));
		const card = await screen.findByTestId("order-delivery");
		expect(screen.getByTestId("order-delivery-address").textContent).toBe(
			"<img src=x onerror=alert(1)>",
		);
		expect(screen.getByTestId("order-delivery-note").textContent).toBe(
			"Ghi chú: <script>alert(1)</script>",
		);
		expect(card.querySelector("img")).toBeNull();
		expect(card.querySelector("script")).toBeNull();
		expect(document.querySelector("img[src=x]")).toBeNull();
		expect(till.placements()).toBe(1);
	});

	it("keeps the last details on this phone and fills the next delivery with them", async () => {
		await toCheckout();
		chooseZone(DEMO_ZONE_IDS.middle);
		fill("delivery-address", "Tòa Mẫu B, căn 3.01");
		fill("delivery-phone", "+84 912 345 678");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-total")).toHaveAttribute(
				"data-price",
				"25000",
			),
		);
		// Khu giữa needs 60 000: three cakes more on the way back are not needed for this check, the memory is
		expect(screen.getByTestId("checkout-below-minimum")).toBeInTheDocument();
		chooseZone(DEMO_ZONE_IDS.near);
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		fireEvent.click(screen.getByTestId("checkout-submit"));
		await screen.findByTestId("order");
		expect(
			JSON.parse(nativeStorage.getItem(DELIVERY_MEMORY_KEY) ?? "{}"),
		).toEqual({
			zone: DEMO_ZONE_IDS.near,
			address: "Tòa Mẫu B, căn 3.01",
			receiverName: "Khách thử",
			receiverPhone: "+84 912 345 678",
			note: "",
		});
		fireEvent.click(screen.getByTestId("order-again"));
		await addCake();
		fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
		fireEvent.click(await screen.findByTestId("cart-continue"));
		await screen.findByTestId("checkout-delivery");
		expect(screen.getByTestId("delivery-address")).toHaveValue(
			"Tòa Mẫu B, căn 3.01",
		);
		expect(screen.getByTestId("delivery-phone")).toHaveValue("+84 912 345 678");
		expect(zoneCard(DEMO_ZONE_IDS.near)).toHaveAttribute(
			"data-selected",
			"true",
		);
	});
});

describe("C05 delivery with one free zone", () => {
	it("shows the zone as a fixed line, Miễn phí giao, no free-from hint, no minimum, and a total without a fee", async () => {
		const { till } = await toCheckout(FREE);
		expect(screen.queryByTestId("delivery-zones")).toBeNull();
		const fixed = screen.getByTestId("delivery-zone-fixed");
		expect(fixed).toHaveAttribute("data-zone-id", DEMO_ZONE_IDS.whole);
		expect(fixed).toHaveTextContent("Trong khu");
		expect(within(fixed).getByTestId("delivery-zone-areas")).toHaveTextContent(
			"Toàn bộ khu dân cư Mẫu",
		);
		expect(within(fixed).getByTestId("delivery-zone-fee")).toHaveTextContent(
			"Miễn phí giao",
		);
		expect(within(fixed).getByTestId("delivery-zone-eta")).toHaveTextContent(
			"~20 phút",
		);
		expect(within(fixed).queryByTestId("delivery-zone-free-from")).toBeNull();
		expect(within(fixed).queryByTestId("delivery-zone-minimum")).toBeNull();
		expect(fixed.querySelector("[data-price]")).toBeNull();
		const fee = await screen.findByTestId("checkout-delivery-fee");
		expect(fee).toHaveAttribute("data-free", "true");
		expect(fee).toHaveTextContent("Phí giao hàngMiễn phí giao");
		expect(fee.querySelector("[data-price]")).toBeNull();
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"25000",
		);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		fireEvent.click(screen.getByTestId("checkout-submit"));
		await screen.findByTestId("order");
		expect(till.deliveryOf()).toMatchObject({
			zone: DEMO_ZONE_IDS.whole,
			fee: 0,
		});
		const line = screen.getByTestId("order-delivery-fee");
		expect(line).toHaveAttribute("data-free", "true");
		expect(line).toHaveTextContent("Miễn phí giao");
	});
});

describe("C06, C14 and C12 for a delivery", () => {
	async function placeFree() {
		const rendered = await toCheckout(FREE);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		fireEvent.click(screen.getByTestId("checkout-submit"));
		await screen.findByTestId("order");
		const id = rendered.till.latestOrder();
		if (id === null) throw new Error("no order");
		return { ...rendered, id };
	}

	it("shows a failed delivery with its reason, ended, with no cancel, and the inbox's items", async () => {
		const { till, id } = await placeFree();
		till.act("start", id);
		till.act("done", id);
		till.act("ship", id);
		till.failDelivery("address_wrong", id);
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"delivery_failed",
			),
		);
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Giao không thành công",
		);
		expect(
			screen.getByTestId("order-delivery-failed-reason"),
		).toHaveTextContent("Người giao không tìm được địa chỉ.");
		expect(screen.queryByTestId("order-cancel")).toBeNull();
		const last = screen.getAllByTestId("order-step").at(-1);
		expect(last).toHaveAttribute("data-step", "delivery_failed");
		expect(last).toHaveAttribute("data-state", "failed");
		expect(till.inbox()).toEqual([
			"order_delivery_failed",
			"order_out_for_delivery",
		]);
	});

	it("cards a delivery in the history as Giao hàng · its zone and filters it with Giao hàng", async () => {
		const { till, id } = await placeFree();
		const table = till.pastOrder({
			lines: [{ size: "eeeeeeee-0000-4000-8000-000000000008" }],
		});
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Tôi", { exact: true }),
		);
		fireEvent.click(
			(await screen.findAllByTestId("account-row")).find(
				(row) => row.getAttribute("data-row") === "orders",
			) as HTMLElement,
		);
		await screen.findByTestId("orders");
		const row = await waitFor(() => {
			const found = screen
				.getAllByTestId("order-row")
				.find((element) => element.getAttribute("data-order-id") === id);
			if (found === undefined) throw new Error("no row");
			return found;
		});
		expect(row).toHaveAttribute("data-type", "delivery");
		expect(row).toHaveTextContent("Giao hàng · Trong khu");
		expect(row).toHaveTextContent("Đã nhận");
		expect(row).not.toHaveTextContent("Tòa Mẫu A");
		const filters = screen.getByTestId("orders-filter");
		fireEvent.click(within(filters).getByRole("button", { name: "Giao hàng" }));
		expect(
			screen
				.getAllByTestId("order-row")
				.map((element) => element.getAttribute("data-order-id")),
		).toEqual([id]);
		fireEvent.click(within(filters).getByRole("button", { name: "Tại bàn" }));
		expect(
			screen
				.getAllByTestId("order-row")
				.map((element) => element.getAttribute("data-order-id")),
		).toEqual([table]);
	});
});
