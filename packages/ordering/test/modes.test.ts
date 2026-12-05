import type { Order, OrderType } from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import { deliveryMode } from "../src/modes/delivery/index";
import {
	type ModeId,
	modeShown,
	type OrderingMode,
	PAYMENT_COPY_KEYS,
	paymentWords,
	registerModes,
} from "../src/modes/mode";
import { tableMode } from "../src/modes/table/index";
import { takeawayMode } from "../src/modes/takeaway/index";
import {
	isTerminal,
	type TimelineStep,
	timelineSteps,
} from "../src/order-view";
import { at, order } from "./fixtures";

// Test design (ISTQB) for the mode modules:
// - state transitions of an order as each mode shows it: every state from placed to its last step (and, for a
//   delivery, the failed end) gives exactly one current step at the right place, done steps before it, todo after;
//   a cancelled order has no current step; the mode's declared steps are the timeline's;
// - decision table for the shown mode (2.2a): brand × origin × store order types × ordering live × delivery ready;
// - decision table for the payment words: mode × language × brand copy (set, blank, absent);
// - the registry: every mode once, a mode registered twice refused.

const MODES: readonly OrderingMode[] = [tableMode, deliveryMode, takeawayMode];

function states(steps: readonly TimelineStep[]): string {
	return steps.map((step) => `${step.key}:${step.state}`).join(" ");
}

function delivery(overrides: Partial<Order> = {}): Order {
	return order({
		type: "delivery",
		tableLabel: null,
		delivery: {
			zoneId: null,
			zoneName: "Gần",
			fee: 15000,
			etaMinutes: 30,
			etaAt: null,
			outForDeliveryAt: null,
			failedAt: null,
			failedReason: null,
		},
		...overrides,
	});
}

describe("each mode's status steps are the order's timeline", () => {
	it.each(MODES.map((mode) => [mode.id, mode] as const))("%s", (_id, mode) => {
		const sample =
			mode.id === "delivery" ? delivery() : order({ type: mode.id });
		expect(timelineSteps(sample).map((step) => step.key)).toEqual(mode.steps);
	});
});

describe("an order's state transitions, as the status page shows them", () => {
	it("table: placed → paid → preparing → serving → completed", () => {
		const placed = order();
		expect(states(timelineSteps(placed))).toBe(
			"placed:done paid:current preparing:todo serving:todo completed:todo",
		);
		const paid = order({ paymentStatus: "paid", paidAt: at(1) });
		expect(states(timelineSteps(paid))).toBe(
			"placed:done paid:done preparing:current serving:todo completed:todo",
		);
		const preparing = order({
			status: "preparing",
			paymentStatus: "paid",
			paidAt: at(1),
			preparingAt: at(2),
		});
		expect(states(timelineSteps(preparing))).toBe(
			"placed:done paid:done preparing:done serving:current completed:todo",
		);
		const served = order({
			status: "serving",
			paymentStatus: "paid",
			paidAt: at(1),
			preparingAt: at(2),
			doneAt: at(9),
		});
		expect(states(timelineSteps(served))).toBe(
			"placed:done paid:done preparing:done serving:done completed:current",
		);
		const completed = order({
			status: "completed",
			paymentStatus: "paid",
			paidAt: at(1),
			preparingAt: at(2),
			doneAt: at(9),
			completedAt: at(20),
		});
		expect(states(timelineSteps(completed))).toBe(
			"placed:done paid:done preparing:done serving:done completed:done",
		);
		expect(isTerminal(completed)).toBe(true);
		expect(isTerminal(served)).toBe(false);
	});

	it("delivery: placed → preparing → ready → out for delivery → delivered", () => {
		const out = delivery({
			status: "out_for_delivery",
			preparingAt: at(1),
			doneAt: at(10),
			delivery: {
				zoneId: null,
				zoneName: "Gần",
				fee: 15000,
				etaMinutes: 30,
				etaAt: null,
				outForDeliveryAt: at(12),
				failedAt: null,
				failedReason: null,
			},
		});
		expect(states(timelineSteps(out))).toBe(
			"placed:done preparing:done ready:done out_for_delivery:done delivered:current",
		);
		expect(isTerminal(out)).toBe(false);
	});

	it("delivery: a failed delivery ends on its failure, with no current step", () => {
		const failed = delivery({
			status: "delivery_failed",
			preparingAt: at(1),
			doneAt: at(10),
			delivery: {
				zoneId: null,
				zoneName: "Gần",
				fee: 15000,
				etaMinutes: 30,
				etaAt: null,
				outForDeliveryAt: at(12),
				failedAt: at(40),
				failedReason: "not_reachable",
			},
		});
		const steps = timelineSteps(failed);
		expect(steps.map((step) => step.key)).toEqual([
			"placed",
			"preparing",
			"ready",
			"out_for_delivery",
			deliveryMode.failureStep,
		]);
		expect(steps.some((step) => step.state === "current")).toBe(false);
		expect(steps.at(-1)?.state).toBe("failed");
		expect(isTerminal(failed)).toBe(true);
	});

	it("takeaway: placed → preparing → ready → completed", () => {
		const ready = order({
			type: "takeaway",
			tableLabel: null,
			status: "ready",
			preparingAt: at(1),
			doneAt: at(8),
		});
		expect(states(timelineSteps(ready))).toBe(
			"placed:done preparing:done ready:done completed:current",
		);
	});

	it.each(["table", "takeaway", "delivery"] as const)(
		"a cancelled %s order has no current step",
		(type) => {
			const cancelled =
				type === "delivery"
					? delivery({ status: "cancelled", cancelledAt: at(3) })
					: order({ type, status: "cancelled", cancelledAt: at(3) });
			const steps = timelineSteps(cancelled);
			expect(steps.some((step) => step.state === "current")).toBe(false);
			expect(isTerminal(cancelled)).toBe(true);
		},
	);
});

describe("the shown mode: decision table (2.2a)", () => {
	const all: readonly OrderType[] = ["table", "takeaway", "delivery"];
	const agree = {
		brandModes: all,
		originModes: all,
		storeOrderTypes: all,
		orderingLive: true,
		deliveryReady: true,
	};
	const rules: readonly [string, ModeId, Partial<typeof agree>, boolean][] = [
		["every layer agrees: table", "table", {}, true],
		["every layer agrees: delivery", "delivery", {}, true],
		["every layer agrees: takeaway", "takeaway", {}, true],
		[
			"the brand's build leaves it out",
			"delivery",
			{ brandModes: ["table"] },
			false,
		],
		[
			"the origin does not serve it",
			"table",
			{ originModes: ["delivery"] },
			false,
		],
		[
			"the store does not take the type",
			"table",
			{ storeOrderTypes: ["delivery"] },
			false,
		],
		[
			"ordering is not live at the store",
			"table",
			{ orderingLive: false },
			false,
		],
		[
			"delivery without an active zone or the counter method",
			"delivery",
			{ deliveryReady: false },
			false,
		],
		["a table needs no delivery zone", "table", { deliveryReady: false }, true],
		[
			"a takeaway needs no delivery zone",
			"takeaway",
			{ deliveryReady: false },
			true,
		],
		[
			"no layer agrees",
			"table",
			{
				brandModes: [],
				originModes: [],
				storeOrderTypes: [],
				orderingLive: false,
			},
			false,
		],
	];
	it.each(rules)("%s", (_rule, mode, layers, shown) => {
		expect(modeShown(mode, { ...agree, ...layers })).toBe(shown);
	});
});

describe("the payment words: decision table (mode × language × brand copy)", () => {
	it.each(MODES.map((mode) => [mode.id, mode] as const))(
		"%s has every word in both languages, distinct per language",
		(_id, mode) => {
			for (const language of ["vi", "en"] as const) {
				const words = paymentWords(mode, language);
				for (const text of Object.values(words))
					expect(text.trim()).not.toBe("");
			}
			expect(paymentWords(mode, "vi").line).not.toBe(
				paymentWords(mode, "en").line,
			);
		},
	);

	it("table and delivery default to the wording of the plan (2.2a)", () => {
		expect(paymentWords(tableMode, "vi").line).toBe(
			"Thanh toán khi ăn xong: bấm Gọi tính tiền, nhân viên sẽ mang hoá đơn ra bàn",
		);
		expect(paymentWords(deliveryMode, "vi").line).toBe(
			"Trả khi nhận hàng: tiền mặt hoặc chuyển khoản",
		);
		expect(paymentWords(tableMode, "vi").noStaffOnline).not.toBe(
			paymentWords(deliveryMode, "vi").noStaffOnline,
		);
	});

	it.each([
		["the brand's text wins", "Trả tại quầy khi nhận", "Trả tại quầy khi nhận"],
		["a blank text falls back to the default", "   ", null],
		["an absent key falls back to the default", undefined, null],
	] as const)("%s", (_rule, own, expected) => {
		const copy = own === undefined ? {} : { [PAYMENT_COPY_KEYS.line]: own };
		const words = paymentWords(deliveryMode, "vi", copy);
		expect(words.line).toBe(expected ?? deliveryMode.paymentCopy.vi.line);
		// the other keys are untouched
		expect(words.confirmNote).toBe(deliveryMode.paymentCopy.vi.confirmNote);
	});

	it("the copy keys are the brand copy pack's", () => {
		expect(Object.values(PAYMENT_COPY_KEYS)).toEqual([
			"ordering.payment.line",
			"ordering.payment.status_unpaid",
			"ordering.payment.confirm_note",
			"ordering.refusal.no_staff_online",
		]);
	});
});

describe("the mode registry", () => {
	it("holds each mode once, in the order given (a web build registers only its own)", () => {
		expect([...registerModes(MODES).keys()]).toEqual([
			"table",
			"delivery",
			"takeaway",
		]);
		expect([...registerModes([deliveryMode]).keys()]).toEqual(["delivery"]);
	});

	it("refuses a mode registered twice", () => {
		expect(() => registerModes([tableMode, tableMode])).toThrow(/twice/);
	});

	it("only delivery asks for the receiver's details, only takeaway for a pick-up", () => {
		expect(tableMode.confirmFields).toEqual([]);
		expect(deliveryMode.confirmFields).toContain("saveDetails");
		expect(takeawayMode.confirmFields).toEqual(["pickup"]);
		expect(new Set(MODES.map((mode) => mode.entry)).size).toBe(3);
	});
});
