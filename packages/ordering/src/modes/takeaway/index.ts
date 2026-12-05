import type { OrderingMode } from "../mode";

export * from "./takeaway";

/** Takeaway: the store and a pick-up time (C17), collected at the counter. */
export const takeawayMode: OrderingMode = {
	id: "takeaway",
	entry: "store-and-pickup",
	confirmFields: ["pickup"],
	steps: ["placed", "preparing", "ready", "completed"],
	failureStep: null,
	paymentCopy: {
		vi: {
			line: "Trả khi nhận món tại quầy",
			statusUnpaid: "Chưa thanh toán (trả khi nhận món)",
			confirmNote:
				"Quán làm món theo giờ bạn chọn. Bạn thanh toán khi nhận món.",
			noStaffOnline:
				"Quán chưa nhận đơn mang đi qua web lúc này, vui lòng gọi quán",
		},
		en: {
			line: "Pay at the counter when you collect",
			statusUnpaid: "Not paid yet (pay when you collect)",
			confirmNote:
				"The shop makes your order for the time you chose. You pay when you collect.",
			noStaffOnline:
				"The shop is not taking web takeaway orders right now, please call the shop",
		},
	},
};
