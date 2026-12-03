import { AnalyticsCallError } from "@fnb/reports";
import { describe, expect, it } from "vitest";
import type { AggregateStore } from "../../src/aggregates.js";
import { forecastAccuracy } from "../../src/functions/forecast-accuracy.js";
import { itemVelocity } from "../../src/functions/item-velocity.js";
import { monthPace } from "../../src/functions/month-pace.js";
import { periodCompare } from "../../src/functions/period-compare.js";
import type { HandlerContext } from "../../src/functions/support.js";

const unreachableStore = new Proxy({} as AggregateStore, {
	get() {
		throw new Error("the store was read before the arguments were checked");
	},
});
const unreachableContext = new Proxy({} as HandlerContext, {
	get() {
		throw new Error("the context was read before the arguments were checked");
	},
});

const fiftyOne = Array.from({ length: 51 }, (_, index) => `store-${index}`);

const calls = {
	period_compare: () =>
		periodCompare(
			unreachableStore,
			{ store_ids: fiftyOne, grain: "day", anchor: "2026-11-03" },
			unreachableContext,
		),
	month_pace: () =>
		monthPace(
			unreachableStore,
			{ store_ids: fiftyOne, month_start: "2026-11-01" },
			unreachableContext,
		),
	item_velocity: () =>
		itemVelocity(
			unreachableStore,
			{ store_ids: fiftyOne, as_of_date: "2026-11-03" },
			unreachableContext,
		),
	forecast_accuracy: () =>
		forecastAccuracy(
			unreachableStore,
			{ store_ids: fiftyOne, as_of_date: "2026-11-03", days: 28 },
			unreachableContext,
		),
} as const;

describe("the phase 8 ports refuse more than 50 store ids like the database", () => {
	it.each(Object.entries(calls))(
		"%s refuses 51 store ids with 22023 before reading any data",
		(name, call) => {
			let caught: unknown;
			try {
				call();
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(AnalyticsCallError);
			expect(caught).toMatchObject({
				code: "22023",
				functionName: name,
				message: `${name}: ${name} needs store_ids with 0 to 50 store ids`,
			});
		},
	);
});
