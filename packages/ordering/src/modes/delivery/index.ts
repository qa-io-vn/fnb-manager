import type { OrderingMode } from "../mode";

export * from "./delivery";
export * from "./memory";

/**
 * Delivery (ADR-078): the store and zone first, the receiver's details at confirm ("Lưu thông tin giao cho lần sau"
 * off by default, kept on the device only when ticked), paid at the door; it may end on a failed delivery with a reason.
 */
export const deliveryMode: OrderingMode = {
	id: "delivery",
	entry: "store-and-zone",
	confirmFields: [
		"zone",
		"address",
		"receiverName",
		"receiverPhone",
		"note",
		"saveDetails",
	],
	steps: ["placed", "preparing", "ready", "out_for_delivery", "delivered"],
	failureStep: "delivery_failed",
	paymentCopy: {
		vi: {
			line: "Trả khi nhận hàng: tiền mặt hoặc chuyển khoản",
			statusUnpaid: "Trả khi nhận hàng",
			confirmNote: "Quán sẽ gọi lại nếu cần xác nhận địa chỉ.",
			noStaffOnline:
				"Quán chưa nhận đơn giao qua web lúc này, vui lòng gọi quán",
		},
		en: {
			line: "Pay on delivery: cash or bank transfer",
			statusUnpaid: "Pay on delivery",
			confirmNote: "The shop calls you back if the address needs checking.",
			noStaffOnline:
				"The shop is not taking web deliveries right now, please call the shop",
		},
	},
};
