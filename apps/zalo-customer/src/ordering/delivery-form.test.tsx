import { DeliveryForm, type DeliveryFormProps } from "@fnb/ordering";
import type { DeliveryZone } from "@fnb/zalo-mini/ordering";
import { I18nProvider } from "@fnb/zalo-mini/react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EMPTY_DELIVERY } from "./delivery-memory";
import { orderingCatalogs } from "./i18n/catalog";

// Component tests of C05's delivery block alone (the owner's rules 1 to 4): boundary values of what a zone shows for
// the basket's subtotal (free_from - 1 pays the fee with the "Miễn phí giao từ" hint; free_from is "Miễn phí giao"
// without one; a fee of 0 never shows "0đ"), of the minimum (0 says nothing), the single zone shown as a fixed line and
// two zones as a choice, the counters at the limits (200/200 and 201/200), and the field problems it is given;
// "Lưu thông tin giao cho lần sau" in its two states (unticked by default, ticked), named and described.

const NEAR: DeliveryZone = {
	id: "dddddddd-0000-4000-8000-0000000000d1",
	name: "Khu gần",
	areaNames: ["Đường Số 1", "Tòa Mẫu A"],
	fee: 15000,
	freeFrom: 150000,
	minOrder: 0,
	etaMinutes: 20,
};
const FAR: DeliveryZone = {
	...NEAR,
	id: "dddddddd-0000-4000-8000-0000000000d3",
	name: "Khu xa",
	fee: 25000,
	freeFrom: null,
	minOrder: 80000,
	etaMinutes: 45,
};

function form(props: Partial<DeliveryFormProps> = {}) {
	return render(
		<I18nProvider language="vi" catalogs={orderingCatalogs}>
			<DeliveryForm
				zones={[NEAR, FAR]}
				zone={null}
				draft={EMPTY_DELIVERY}
				onChange={() => undefined}
				onBlur={() => undefined}
				problems={{}}
				refused={null}
				subtotal={null}
				disabled={false}
				policyMissing={false}
				fieldRef={() => () => undefined}
				onPrivacy={() => undefined}
				save={false}
				onSave={() => undefined}
				{...props}
			/>
		</I18nProvider>,
	);
}

function zoneFacts(name: string) {
	const card = screen
		.getAllByTestId("delivery-zone")
		.find((element) => element.textContent?.includes(name));
	if (card === undefined) throw new Error(`no zone ${name}`);
	return card;
}

describe("the zones of C05", () => {
	it("pay the fee with the free-from hint one đồng under free_from", () => {
		form({ subtotal: 149999 });
		const near = zoneFacts("Khu gần");
		const fee = within(near).getByTestId("delivery-zone-fee");
		expect(fee).toHaveAttribute("data-free", "false");
		expect(fee.querySelector("[data-price]")).toHaveAttribute(
			"data-price",
			"15000",
		);
		expect(
			within(near).getByTestId("delivery-zone-free-from"),
		).toHaveTextContent("Miễn phí giao từ");
	});

	it("read Miễn phí giao without a hint from free_from on, never 0đ", () => {
		form({ subtotal: 150000 });
		const near = zoneFacts("Khu gần");
		const fee = within(near).getByTestId("delivery-zone-fee");
		expect(fee).toHaveAttribute("data-free", "true");
		expect(fee).toHaveTextContent(/^Miễn phí giao$/);
		expect(fee.querySelector("[data-price]")).toBeNull();
		expect(within(near).queryByTestId("delivery-zone-free-from")).toBeNull();
		// a zone that is never free still pays, with its minimum; no minimum is said for 0
		const far = zoneFacts("Khu xa");
		expect(within(far).getByTestId("delivery-zone-fee")).toHaveAttribute(
			"data-free",
			"false",
		);
		expect(within(far).getByTestId("delivery-zone-minimum")).toHaveTextContent(
			"Đơn tối thiểu",
		);
		expect(within(near).queryByTestId("delivery-zone-minimum")).toBeNull();
		expect(within(far).getByTestId("delivery-zone-eta")).toHaveTextContent(
			"~45 phút",
		);
	});

	it("are a choice for two zones and a fixed line for one", () => {
		const { unmount } = form();
		expect(screen.getAllByRole("radio")).toHaveLength(2);
		expect(
			screen.getByRole("group", { name: "Chọn khu vực giao" }),
		).toBeVisible();
		expect(screen.queryByTestId("delivery-zone-fixed")).toBeNull();
		unmount();
		const free = { ...NEAR, fee: 0, freeFrom: 150000 };
		form({ zones: [free], zone: free });
		expect(screen.queryAllByRole("radio")).toHaveLength(0);
		const fixed = screen.getByTestId("delivery-zone-fixed");
		expect(within(fixed).getByTestId("delivery-zone-fee")).toHaveTextContent(
			"Miễn phí giao",
		);
		expect(within(fixed).queryByTestId("delivery-zone-free-from")).toBeNull();
	});
});

describe("the fields of C05's delivery block", () => {
	it("count the address to 200 and the note to 100, and mark the counter past them", () => {
		const { unmount } = form({
			draft: {
				...EMPTY_DELIVERY,
				address: "a".repeat(200),
				note: "g".repeat(101),
			},
		});
		expect(screen.getByTestId("delivery-address-count")).toHaveTextContent(
			"200/200",
		);
		expect(screen.getByTestId("delivery-note-count")).toHaveTextContent(
			"101/100",
		);
		expect(screen.getByTestId("delivery-note-count")).toHaveClass(
			"text-negative",
		);
		unmount();
		form({
			draft: { ...EMPTY_DELIVERY, address: "a".repeat(201) },
			problems: { address: "too_long", receiverName: "too_long" },
		});
		expect(screen.getByTestId("delivery-address-count")).toHaveTextContent(
			"201/200",
		);
		expect(screen.getByTestId("delivery-address-error")).toHaveTextContent(
			"Địa chỉ dài quá 200 ký tự.",
		);
		expect(screen.getByTestId("delivery-receiverName-error")).toHaveTextContent(
			"Tên dài quá 60 ký tự.",
		);
		expect(screen.getByTestId("delivery-address")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(screen.getByTestId("delivery-address")).toHaveAccessibleDescription(
			"201/200 Địa chỉ dài quá 200 ký tự.",
		);
	});

	it("say the shop published no privacy notice, and name the field the server refused", () => {
		form({
			policyMissing: true,
			refused: {
				field: "receiverPhone",
				message: "Số điện thoại chưa đúng.",
			},
		});
		expect(screen.getByTestId("delivery-no-privacy")).toHaveTextContent(
			"Chưa có chính sách bảo mật",
		);
		expect(
			screen.getByTestId("delivery-receiverPhone-error"),
		).toHaveTextContent("Số điện thoại chưa đúng.");
	});

	it("offer the save tick unticked, named and described, and pass a tick and an untick on", () => {
		const onSave = vi.fn();
		const { unmount } = form({ onSave });
		const tick = screen.getByRole("checkbox", {
			name: "Lưu thông tin giao cho lần sau",
		});
		expect(tick).not.toBeChecked();
		expect(tick).toHaveAccessibleDescription(
			"Chỉ lưu trên điện thoại này. Bỏ chọn là xóa.",
		);
		fireEvent.click(tick);
		expect(onSave).toHaveBeenLastCalledWith(true);
		unmount();
		form({ onSave, save: true });
		const ticked = screen.getByTestId("delivery-save");
		expect(ticked).toBeChecked();
		fireEvent.click(ticked);
		expect(onSave).toHaveBeenLastCalledWith(false);
	});
});

describe("the form's own heading", () => {
	it("shows its kicker and is labelled by it, as C05 has it", () => {
		form();
		const section = screen.getByTestId("checkout-delivery");
		const heading = screen.getByRole("heading", {
			name: "Thông tin giao hàng",
		});
		expect(section).toHaveAttribute("aria-labelledby", heading.id);
	});
	it("under a screen title that names it, shows no kicker and is labelled by the title", () => {
		render(<h1 id="details-title">Thông tin giao hàng</h1>);
		form({ labelledBy: "details-title" });
		expect(
			screen.getAllByRole("heading", { name: "Thông tin giao hàng" }),
		).toHaveLength(1);
		expect(screen.getByTestId("checkout-delivery")).toHaveAttribute(
			"aria-labelledby",
			"details-title",
		);
		expect(screen.getByRole("region", { name: "Thông tin giao hàng" })).toBe(
			screen.getByTestId("checkout-delivery"),
		);
	});
});
