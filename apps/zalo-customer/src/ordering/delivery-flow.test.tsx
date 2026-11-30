import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import {
	DEMO_ITEMS,
	DEMO_SIZES,
	DEMO_ZONE_IDS,
} from "../demo/ordering-fixtures";
import type { DemoTill } from "../demo/ordering-world";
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
// - the last details are kept on this phone and fill the next delivery;
// - C14, state transitions on C05: the version poll runs while the customer confirms; the store pausing disables "Đặt
//   món" in delivery's words without a tap, and its end enables it again; a placement refused for the store's state
//   (paused, closed_now, payment_not_allowed: decision table of the hold and its release) leaves with its words and
//   "Gọi cho quán" once the poll sees the store take the order again, and the next tap orders;
// - C11: "Gọi cho quán" under a delivery refusal that leaves nothing to change, and on C06 for a delivery, opening the
//   store's number to copy; no button where the store set no phone (equivalence partitions of the store's info);
//   security: C06 offers the number of the order's own store, never the linked store's for another store's order, and
//   nothing where the order's store is not one the app lists.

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
			"Bạn chọn khu vực giao.",
		);
		expect(screen.getByTestId("delivery-address-error")).toHaveTextContent(
			"Bạn nhập địa chỉ nhận hàng.",
		);
		expect(
			screen.getByTestId("delivery-receiverPhone-error"),
		).toHaveTextContent("Bạn nhập số điện thoại người nhận.");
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
		// the save tick is unticked by default: nothing is kept on the phone
		expect(screen.getByTestId("delivery-save")).not.toBeChecked();
		fireEvent.click(submit);

		const order = await screen.findByTestId("order");
		expect(order).toHaveAttribute("data-status", "accepted");
		expect(order).toHaveAttribute("data-payment", "unpaid");
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Quán đã nhận đơn giao hàng",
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
		expect(nativeStorage.getItem(DELIVERY_MEMORY_KEY) || null).toBeNull();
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
			"Khu vực này hiện chưa được giao. Mời bạn chọn khu vực khác.",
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
			"Quán tạm dừng nhận đơn giao hàng, bạn thử lại sau ít phút.",
		);
		expect(problem).not.toHaveTextContent("tại quầy");
		expect(
			await screen.findByTestId("fulfilment-delivery-off"),
		).toHaveTextContent(
			"Chưa nhận giao hàng · Quán tạm dừng nhận đơn giao hàng",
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

	it("keeps the last details on this phone when ticked, fills the next delivery with them, and forgets them when unticked", async () => {
		await toCheckout();
		fireEvent.click(screen.getByTestId("delivery-save"));
		expect(screen.getByTestId("delivery-save")).toBeChecked();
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
		// the tick says the details are kept; unticking forgets them from the phone at once
		const tick = screen.getByTestId("delivery-save");
		expect(tick).toBeChecked();
		fireEvent.click(tick);
		expect(tick).not.toBeChecked();
		expect(nativeStorage.getItem(DELIVERY_MEMORY_KEY) || null).toBeNull();
		// this order's form keeps what was typed
		expect(screen.getByTestId("delivery-address")).toHaveValue(
			"Tòa Mẫu B, căn 3.01",
		);
	});

	it("keeps the zone, fee and total of the last zone chosen when two checks come back in reverse order", async () => {
		const { world } = await toCheckout();
		// hold the cart checks from here on, to answer them in the order the test chooses
		const held: (() => void)[] = [];
		world.setGate((fn) =>
			fn === "customer_check_cart"
				? new Promise<void>((resolve) => held.push(resolve))
				: Promise.resolve(),
		);
		chooseZone(DEMO_ZONE_IDS.near);
		await waitFor(() => expect(held).toHaveLength(1));
		chooseZone(DEMO_ZONE_IDS.far);
		await waitFor(() => expect(held).toHaveLength(2));
		// the far zone's answer comes first, the near zone's late one after it
		held[1]?.();
		await waitFor(() =>
			expect(screen.getByTestId("checkout-fee")).toHaveAttribute(
				"data-price",
				"25000",
			),
		);
		held[0]?.();
		// the late answer of the near zone changes nothing
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(screen.getByTestId("checkout-fee")).toHaveAttribute(
			"data-price",
			"25000",
		);
		expect(screen.getByTestId("checkout-total")).toHaveAttribute(
			"data-price",
			"50000",
		);
		expect(screen.getByTestId("checkout-below-minimum")).toHaveTextContent(
			"Đơn giao tới Khu xa tối thiểu",
		);
	});
});

describe("C05 delivery and the store's settings", () => {
	it("offers no delivery where the store does not take the counter method (paid at the door)", async () => {
		const { till } = renderOrderingApp({ settings: ZONES });
		till.setCounterPayment(false);
		fireEvent.click(await screen.findByTestId("home-tile-menu"));
		await screen.findByTestId("ordering-menu");
		expect(await screen.findByTestId("no-table")).toBeInTheDocument();
		expect(screen.queryByTestId("delivery-banner")).toBeNull();
	});

	it("words a refusal to pay at the door as the store's setting, not as a tap to repeat", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.near);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		till.setCounterPayment(false);
		fireEvent.click(screen.getByTestId("checkout-submit"));
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "payment_not_allowed");
		expect(problem).toHaveTextContent(
			"Quán chưa bật trả tiền khi nhận hàng nên chưa nhận đơn giao hàng.",
		);
		expect(problem).not.toHaveTextContent("bấm Đặt món");
		expect(till.placements()).toBe(0);
		// C11: the customer can do nothing about it in the app: "Gọi cho quán" opens the store's number to copy
		fireEvent.click(within(problem).getByTestId("checkout-call-shop"));
		expect(await screen.findByTestId("sheet-phone-number")).toHaveTextContent(
			"0900 000 321",
		);
	});

	it("offers no Gọi cho quán under a refusal where the store set no phone (C11)", async () => {
		const { till } = await toCheckout({ ...ZONES, storeInfo: [] });
		chooseZone(DEMO_ZONE_IDS.near);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		await waitFor(() =>
			expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
		);
		till.setCounterPayment(false);
		fireEvent.click(screen.getByTestId("checkout-submit"));
		const problem = await screen.findByTestId("checkout-problem");
		expect(problem).toHaveAttribute("data-problem", "payment_not_allowed");
		expect(within(problem).queryByTestId("checkout-call-shop")).toBeNull();
	});

	it("polls the store's state on C05: a pause disables Đặt món without a tap, its end enables it again (C14)", async () => {
		const { till } = await toCheckout(FREE);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		const submit = screen.getByTestId("checkout-submit");
		await waitFor(() => expect(submit).toBeEnabled());
		till.setOrdering("paused");
		await waitFor(
			() =>
				expect(screen.getByTestId("fulfilment-delivery-off")).toHaveTextContent(
					"Chưa nhận giao hàng · Quán tạm dừng nhận đơn giao hàng",
				),
			{ timeout: 8000 },
		);
		expect(screen.getByTestId("checkout-submit")).toBeDisabled();
		expect(till.placements()).toBe(0);
		till.setOrdering(null);
		await waitFor(
			() => expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
			{ timeout: 8000 },
		);
		expect(screen.queryByTestId("fulfilment-delivery-off")).toBeNull();
	}, 30_000);

	it.each([
		// the refusal, the hold the poll has not seen yet, its release
		[
			"paused",
			(till: DemoTill) => till.setOrdering("paused"),
			(till: DemoTill) => till.setOrdering(null),
		],
		[
			"closed_now",
			(till: DemoTill) => till.setOrdering("closed_now"),
			(till: DemoTill) => till.setOrdering(null),
		],
		[
			"payment_not_allowed",
			(till: DemoTill) => till.setCounterPayment(false),
			(till: DemoTill) => till.setCounterPayment(true),
		],
	] as const)(
		"drops a refusal for the store's state (%s) once the poll sees the store take the order again, and the next tap orders (C14)",
		async (refusal, hold, release) => {
			const { till } = await toCheckout(FREE);
			fill("delivery-address", "Tòa Mẫu A, căn 12.05");
			fill("delivery-phone", "0912345678");
			await waitFor(() =>
				expect(screen.getByTestId("checkout-submit")).toBeEnabled(),
			);
			// the store stops taking the order before the poll has seen it: the tap is refused
			hold(till);
			fireEvent.click(screen.getByTestId("checkout-submit"));
			const problem = await screen.findByTestId("checkout-problem");
			expect(problem).toHaveAttribute("data-problem", refusal);
			// "Đặt món" turns off once a check or the poll reads the hold
			await waitFor(
				() => expect(screen.getByTestId("checkout-submit")).toBeDisabled(),
				{ timeout: 8000 },
			);
			expect(till.placements()).toBe(0);
			release(till);
			await waitFor(
				() => expect(screen.queryByTestId("checkout-problem")).toBeNull(),
				{ timeout: 8000 },
			);
			expect(screen.getByTestId("checkout-submit")).toBeEnabled();
			expect(screen.queryByTestId("checkout-call-shop")).toBeNull();
			fireEvent.click(screen.getByTestId("checkout-submit"));
			await screen.findByTestId("order");
			expect(till.placements()).toBe(1);
		},
		30_000,
	);

	it("keeps a refusal about the basket while the store's state does not change it", async () => {
		const { till } = await toCheckout();
		chooseZone(DEMO_ZONE_IDS.far);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		await screen.findByTestId("checkout-below-minimum");
		// the store pauses and opens again: the zone's minimum still holds
		till.setOrdering("paused");
		await waitFor(
			() =>
				expect(
					screen.getByTestId("fulfilment-delivery-off"),
				).toBeInTheDocument(),
			{ timeout: 8000 },
		);
		till.setOrdering(null);
		await waitFor(
			() => expect(screen.queryByTestId("fulfilment-delivery-off")).toBeNull(),
			{ timeout: 8000 },
		);
		expect(screen.getByTestId("checkout-below-minimum")).toBeInTheDocument();
		expect(screen.getByTestId("checkout-submit")).toBeDisabled();
		expect(till.placements()).toBe(0);
	}, 30_000);

	it("shows a refused table link's problem and its scan, never delivery, with delivery on", async () => {
		renderOrderingApp({
			search: "?store=mau-1&src=table&t=forged-token",
			settings: ZONES,
		});
		await screen.findByTestId("ordering-menu");
		const refused = await screen.findByTestId("table-refused");
		expect(refused).toHaveAttribute("data-refusal", "table_unknown");
		expect(
			within(refused).getByRole("button", { name: /Quét mã/ }),
		).toBeInTheDocument();
		expect(screen.queryByTestId("delivery-banner")).toBeNull();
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
	it("offers Gọi cho quán on C06 for a delivery, with the store's number to copy (C11)", async () => {
		await toCheckout(FREE);
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		fireEvent.click(screen.getByTestId("checkout-submit"));
		await screen.findByTestId("order");
		// the order's store is known once the orders are read again after the placement
		fireEvent.click(await screen.findByTestId("order-call-shop"));
		const sheet = await screen.findByTestId("sheet-phone");
		expect(within(sheet).getByTestId("sheet-phone-number")).toHaveTextContent(
			"0900 000 321",
		);
		expect(within(sheet).getByTestId("copy-action")).toHaveTextContent(
			"Sao chép số",
		);
		// nothing leaves the app: no tel: link
		expect(document.querySelector('a[href^="tel:"]')).toBeNull();
	});

	it("offers on C06 the number of the order's own store only: never the linked store's for another store's order (C11)", async () => {
		const { till } = renderOrderingApp({ settings: FREE });
		// orders of the customer the app reads at start: a delivery of the brand's other store (which set no phone), one of
		// a store the app does not list, and one of the linked store
		const line = [{ size: DEMO_SIZES.bananaCake }];
		const other = till.pastOrder({
			type: "delivery",
			status: "accepted",
			storeName: "Cửa hàng Mẫu 2",
			lines: line,
		});
		const unknown = till.pastOrder({
			type: "delivery",
			status: "accepted",
			storeName: "Cửa hàng Khác",
			lines: line,
		});
		const own = till.pastOrder({
			type: "delivery",
			status: "accepted",
			lines: line,
		});
		await screen.findByTestId("home-tile-delivery");
		const open = async (id: string) => {
			fireEvent.click(
				within(screen.getByRole("navigation")).getByText("Tôi", {
					exact: true,
				}),
			);
			fireEvent.click(
				(await screen.findAllByTestId("account-row")).find(
					(row) => row.getAttribute("data-row") === "orders",
				) as HTMLElement,
			);
			const row = await waitFor(() => {
				const found = screen
					.getAllByTestId("order-row")
					.find((element) => element.getAttribute("data-order-id") === id);
				if (found === undefined) throw new Error("no row");
				return found;
			});
			fireEvent.click(row);
			const order = await screen.findByTestId("order");
			// a delivery: its fee line is on show, so the screen has settled
			await screen.findByTestId("order-delivery-fee");
			return order;
		};
		await open(own);
		fireEvent.click(await screen.findByTestId("order-call-shop"));
		expect(await screen.findByTestId("sheet-phone-number")).toHaveTextContent(
			"0900 000 321",
		);
		for (const id of [other, unknown]) {
			await open(id);
			// no number is offered: the other store set none, and a store the app does not list is no store to call
			expect(screen.queryByTestId("order-call-shop")).toBeNull();
			expect(document.body).not.toHaveTextContent("0900 000 321");
		}
	});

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

	it("shows a delivery the shop cancelled with its reason and nothing charged, never the shipper's payment", async () => {
		const { till, id } = await placeFree();
		till.act("cancel", id, "outside_delivery_area");
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"cancelled",
			),
		);
		const cancelled = screen.getByTestId("order-cancelled");
		expect(cancelled).toHaveTextContent(
			"Địa chỉ nằm ngoài khu vực giao của quán.",
		);
		expect(cancelled).toHaveTextContent("Bạn chưa bị trừ tiền.");
		expect(screen.queryByTestId("order-delivery-pay")).toBeNull();
		expect(screen.queryByTestId("order-delivery-eta")).toBeNull();
		expect(screen.getByTestId("order-headline")).toHaveTextContent(
			"Đơn đã hủy",
		);
	});

	it("says a failed delivery paid at the door is handed back, and the inbox names the amount", async () => {
		const { till, id } = await placeFree();
		till.act("start", id);
		till.act("done", id);
		till.act("ship", id);
		// the shipper took the money at the door, then the delivery failed
		till.act("pay", id);
		till.failDelivery("refused", id);
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-payment",
				"refund_pending",
			),
		);
		expect(screen.getByTestId("order")).toHaveAttribute(
			"data-status",
			"delivery_failed",
		);
		expect(screen.getByTestId("order-delivery-refund")).toHaveTextContent(
			"Quán hoàn tiền cho bạn theo cách bạn đã trả.",
		);
		expect(screen.queryByText("Bạn chưa bị trừ tiền.")).toBeNull();
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Trang chủ", {
				exact: true,
			}),
		);
		fireEvent.click(await screen.findByTestId("inbox-bell"));
		const row = await waitFor(() => {
			const found = screen
				.getAllByTestId("inbox-row")
				.find(
					(element) =>
						element.getAttribute("data-kind") === "order_delivery_failed",
				);
			if (found === undefined) throw new Error("no row");
			return found;
		});
		expect(row).toHaveTextContent("Người nhận đã không nhận đơn.");
		expect(row.querySelector("[data-price]")).toHaveAttribute(
			"data-price",
			"25000",
		);
		expect(till.settleRefund(id)).toBe("refunded");
	});
});

describe("C19 and the delivery details", () => {
	it("says what delivery keeps, why and for how long, and lists it among what the deletion removes", async () => {
		renderOrderingApp({ search: "?route=/du-lieu", settings: ZONES });
		const item = await waitFor(() => {
			const found = screen
				.getAllByTestId("data-item")
				.find((element) => element.getAttribute("data-item") === "delivery");
			if (found === undefined) throw new Error("no delivery item");
			return found;
		});
		expect(item).toHaveTextContent(
			"Địa chỉ, người nhận và số điện thoại khi đặt giao hàng",
		);
		expect(item).toHaveTextContent("24 giờ sau khi đơn kết thúc");
		expect(item).toHaveTextContent("xóa 30 ngày sau khi đơn kết thúc");
		expect(item).toHaveTextContent("Lưu thông tin giao cho lần sau");
		fireEvent.click(screen.getByTestId("data-delete"));
		expect(await screen.findByTestId("data-will-delete")).toHaveTextContent(
			"Địa chỉ, người nhận và số điện thoại giao hàng của các đơn",
		);
	});

	/** a delivery with "Lưu thông tin giao cho lần sau" ticked, delivered so nothing is open, the details on the phone */
	async function deliverySaved(member: boolean) {
		const rendered = await toCheckout({ ...FREE, member });
		fill("delivery-address", "Tòa Mẫu A, căn 12.05");
		fill("delivery-phone", "0912345678");
		fireEvent.click(screen.getByTestId("delivery-save"));
		fireEvent.click(screen.getByTestId("checkout-submit"));
		await screen.findByTestId("order");
		for (const action of ["start", "done", "ship", "deliver"] as const)
			rendered.till.act(action);
		await waitFor(() =>
			expect(screen.getByTestId("order")).toHaveAttribute(
				"data-status",
				"completed",
			),
		);
		expect(nativeStorage.getItem(DELIVERY_MEMORY_KEY) || null).not.toBeNull();
		return rendered;
	}

	async function openAccountRow(row: string) {
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Tôi", { exact: true }),
		);
		const rows = await screen.findAllByTestId("account-row");
		fireEvent.click(
			rows.find(
				(element) => element.getAttribute("data-row") === row,
			) as HTMLElement,
		);
	}

	/** after a deletion path: nothing on the phone, and the next delivery's form empty with the tick off */
	async function expectFormEmpty() {
		expect(nativeStorage.getItem(DELIVERY_MEMORY_KEY) || null).toBeNull();
		fireEvent.click(
			within(screen.getByRole("navigation")).getByText("Thực đơn", {
				exact: true,
			}),
		);
		await addCake();
		fireEvent.click(within(screen.getByTestId("cart-bar")).getByRole("button"));
		fireEvent.click(await screen.findByTestId("cart-continue"));
		await screen.findByTestId("checkout-delivery");
		expect(screen.getByTestId("delivery-address")).toHaveValue("");
		expect(screen.getByTestId("delivery-phone")).toHaveValue("");
		expect(screen.getByTestId("delivery-note")).toHaveValue("");
		expect(screen.getByTestId("delivery-save")).not.toBeChecked();
	}

	it("forgets the details when a member asks for the deletion from C19 (Dữ liệu của bạn)", async () => {
		await deliverySaved(true);
		await openAccountRow("data");
		fireEvent.click(await screen.findByTestId("data-delete"));
		fireEvent.click(await screen.findByTestId("data-continue"));
		fireEvent.click(await screen.findByTestId("data-confirm-check"));
		fireEvent.click(screen.getByTestId("data-confirm-delete"));
		expect(await screen.findByTestId("data-deletion-sent")).toBeInTheDocument();
		// C19 is a flow screen: back to Tôi, where the tabs are
		fireEvent.click(screen.getByRole("button", { name: "Quay lại" }));
		await screen.findByRole("navigation");
		await expectFormEmpty();
	});

	it("forgets the details when a member asks for the deletion from Cài đặt", async () => {
		const { world } = await deliverySaved(true);
		await openAccountRow("settings");
		const card = within(await screen.findByTestId("settings-delete"));
		fireEvent.click(card.getByRole("button", { name: "Xóa dữ liệu của tôi" }));
		const dialog = within(await screen.findByRole("dialog"));
		fireEvent.click(dialog.getByRole("checkbox"));
		fireEvent.click(dialog.getByRole("button", { name: "Gửi yêu cầu xóa" }));
		expect(
			await screen.findByText("Đã gửi yêu cầu xóa dữ liệu"),
		).toBeInTheDocument();
		expect(world.deletionRequested()).toBe(true);
		expect(nativeStorage.getItem(DELIVERY_MEMORY_KEY) || null).toBeNull();
		await expectFormEmpty();
	});

	it("forgets the details when a visitor's login is deleted at once from C19", async () => {
		await deliverySaved(false);
		await openAccountRow("data");
		fireEvent.click(await screen.findByTestId("data-delete"));
		fireEvent.click(await screen.findByTestId("data-continue"));
		fireEvent.click(await screen.findByTestId("data-confirm-check"));
		fireEvent.click(screen.getByTestId("data-confirm-delete"));
		await screen.findByTestId("data-deleted");
		fireEvent.click(screen.getByTestId("data-deleted-menu"));
		await screen.findByTestId("ordering-menu");
		await expectFormEmpty();
	});
});
