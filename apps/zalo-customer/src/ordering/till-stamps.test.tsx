import type { Order, OrderStamps } from "@fnb/zalo-mini/ordering";
import { I18nProvider } from "@fnb/zalo-mini/react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { orderingCatalogs } from "./i18n/catalog";
import { StampsCard, stampsView } from "./till-stamps";

// C06 with the iPOS bill step (ADR-079, the owner's Design 1 screen 15): where the order's stamps are on the one card,
// the phone programme ("Thẻ tích dấu").
// - decision table of the line: member × state (waiting, pending, held, credited with stamps and with none, reversed,
//   none) × type (delivery, takeaway) → the words, with "Thẻ tích dấu" in bold and the small print only while waiting;
//   a visitor is told they have not joined, except on an order that ended unsold;
// - an order without the step (null stamps: a native order earns on the Zalo-account card) has no card (regression);
// - the words never promise a time beyond "chậm nhất sáng hôm sau" and never ask for a phone number.

type View = Pick<Order, "stamps" | "type" | "status">;

function viewOf(
	stamps: Partial<OrderStamps> | null,
	type: Order["type"] = "delivery",
	status: Order["status"] = "out_for_delivery",
): View {
	return {
		type,
		status,
		stamps:
			stamps === null
				? null
				: {
						card: "phone",
						member: true,
						state: "waiting",
						stamps: 0,
						...stamps,
					},
	};
}

function card(view: View) {
	render(
		<I18nProvider language="vi" catalogs={orderingCatalogs}>
			<StampsCard order={view as Order} />
		</I18nProvider>,
	);
}

afterEach(cleanup);

describe("the stamps' line of an order of the step", () => {
	it.each([
		[
			viewOf({}),
			"Dấu của đơn này vào Thẻ tích dấu sau khi giao xong và quán khớp hóa đơn.",
			"Thường vài phút sau khi giao, chậm nhất sáng hôm sau. Bạn không cần đọc số điện thoại.",
		],
		[
			viewOf({}, "takeaway", "ready"),
			"Dấu của đơn này vào Thẻ tích dấu sau khi bạn nhận đơn và quán khớp hóa đơn.",
			"Thường vài phút sau khi bạn nhận đơn, chậm nhất sáng hôm sau. Bạn không cần đọc số điện thoại.",
		],
		[
			viewOf({ state: "pending" }, "delivery", "completed"),
			"Quán đang đối chiếu hóa đơn của đơn này. Dấu vào Thẻ tích dấu khi quán xác nhận.",
			null,
		],
		[
			viewOf({ state: "held" }, "delivery", "completed"),
			"Quán đang đối chiếu hóa đơn của đơn này. Dấu vào Thẻ tích dấu khi quán xác nhận.",
			null,
		],
		[
			viewOf({ state: "credited", stamps: 2 }, "delivery", "completed"),
			"Đã cộng 2 dấu vào Thẻ tích dấu.",
			null,
		],
		[
			viewOf({ state: "credited", stamps: 0 }, "takeaway", "completed"),
			"Đơn này không có món được tính dấu vào Thẻ tích dấu.",
			null,
		],
		[
			viewOf({ state: "reversed", stamps: 1 }, "delivery", "completed"),
			"Dấu của đơn này không được tính vào Thẻ tích dấu sau khi quán đối chiếu hóa đơn.",
			null,
		],
		[
			viewOf({ member: false, state: "not_member" }),
			"Bạn chưa tham gia Thẻ tích dấu, nên đơn này chưa được tích dấu.",
			null,
		],
	])("%#: says the line", (view, line, sub) => {
		card(view);
		expect(screen.getByRole("heading").textContent).toBe("Tích dấu");
		expect(screen.getByTestId("order-stamps-line").textContent).toBe(line);
		expect(screen.getByText("Thẻ tích dấu").className).toContain("font-bold");
		if (sub === null)
			expect(screen.queryByTestId("order-stamps-sub")).toBeNull();
		else expect(screen.getByTestId("order-stamps-sub").textContent).toBe(sub);
		expect(screen.getByTestId("order-stamps").textContent).not.toMatch(
			/[0-9]{3}[ .]?[0-9]{3}/,
		);
	});

	it.each([
		["an order without the step", viewOf(null)],
		[
			"a member's order that earns nothing",
			viewOf({ state: "none" }, "delivery", "cancelled"),
		],
		[
			"a visitor's cancelled order",
			viewOf({ member: false, state: "not_member" }, "delivery", "cancelled"),
		],
		[
			"a visitor's failed delivery",
			viewOf(
				{ member: false, state: "not_member" },
				"delivery",
				"delivery_failed",
			),
		],
	])("draws no card for %s", (_case, view) => {
		expect(stampsView(view)).toBeNull();
		card(view);
		expect(screen.queryByTestId("order-stamps")).toBeNull();
	});

	it("reads a member flag over the state: a visitor is never told of stamps credited", () => {
		expect(
			stampsView(viewOf({ member: false, state: "credited", stamps: 3 }))?.lead,
		).toBe("order.stamps.notMember");
	});
});
