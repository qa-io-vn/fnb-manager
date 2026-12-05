import type { OrderingMode } from "../mode";

export * from "./table-link";

/**
 * Table ordering: the table's QR opens the menu, no field at confirm, the bill brought to the table at the end
 * (a table order the Mini App sends to the counter shows its payment step between placed and preparing).
 */
export const tableMode: OrderingMode = {
	id: "table",
	entry: "table-scan",
	confirmFields: [],
	steps: ["placed", "paid", "preparing", "serving", "completed"],
	failureStep: null,
	paymentCopy: {
		vi: {
			line: "Thanh toán khi ăn xong: bấm Gọi tính tiền, nhân viên sẽ mang hoá đơn ra bàn",
			statusUnpaid: "Chưa thanh toán (trả khi ăn xong)",
			confirmNote:
				"Quán làm món ngay khi nhận đơn. Bạn thanh toán một lần khi ăn xong.",
			noStaffOnline:
				"Quán chưa nhận gọi món qua điện thoại lúc này, vui lòng gọi nhân viên",
		},
		en: {
			line: "Pay when you finish: tap Ask for the bill and staff bring it to your table",
			statusUnpaid: "Not paid yet (pay when you finish)",
			confirmNote:
				"The kitchen starts as soon as the order arrives. You pay once, when you finish.",
			noStaffOnline:
				"The shop is not taking phone orders right now, please ask a member of staff",
		},
	},
};
