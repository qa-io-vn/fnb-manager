// Test design (ISTQB): the live check of ADR-058 phase 3 is read-only and prints counts only. Partitions of its
// output: the option-group and online-menu tables absent or present; disagreements zero or not. The statements
// are checked to hold no write, and the command to be registered with its usage.
import { describe, expect, it } from "vitest";
import { findCommand } from "../../src/commands/index.js";
import {
	ONLINE_MENU_CHECK_STATEMENTS,
	type OnlineMenuCheckCounts,
	onlineMenuCheckLines,
} from "../../src/commands/online-menu-check.js";

const AGREEING: OnlineMenuCheckCounts = {
	optionGroupsReady: true,
	optionGroups: 4,
	activeOptionGroups: 3,
	options: 12,
	targets: 20,
	onlineMenuReady: true,
	takeawayLines: 40,
	takeawayLinesDisagreeing: 0,
	takeawayItemsDisagreeing: 0,
	onlineTakeawayItemsDisagreeing: 0,
	dineInLines: 300,
	dineInLinesDisagreeing: 0,
	dineInItemsDisagreeing: 0,
};

describe("fnb online-menu check", () => {
	it("is registered and needs a tenant", () => {
		expect(findCommand(["online-menu", "check"])?.usage).toBe(
			"fnb online-menu check --tenant <slug> [--days <1-366>]",
		);
	});

	it("reads only: no statement inserts, updates, deletes or changes the schema", () => {
		for (const statement of ONLINE_MENU_CHECK_STATEMENTS) {
			expect(statement).not.toMatch(
				/\b(insert|update|delete|truncate|alter|drop|create|grant|merge)\b/i,
			);
		}
	});

	it("prints counts and an agreeing verdict", () => {
		expect(onlineMenuCheckLines(AGREEING, 30)).toEqual([
			"option groups: 4 (3 active), 12 options, 20 targets",
			"takeaway sale lines of the last 30 days: 40, of which 0 disagree with the price precedence, on 0 store item(s)",
			"online menu items whose takeaway sales disagree: 0",
			"dine-in sale lines of the last 30 days: 300, of which 0 disagree, on 0 store item(s)",
			"verdict: the price precedence agrees with every compared sale line",
		]);
	});

	it("names missing tables and a disagreeing verdict", () => {
		const lines = onlineMenuCheckLines(
			{
				...AGREEING,
				optionGroupsReady: false,
				onlineMenuReady: false,
				onlineTakeawayItemsDisagreeing: null,
				takeawayLinesDisagreeing: 2,
				takeawayItemsDisagreeing: 1,
			},
			7,
		);

		expect(lines[0]).toContain("no option-group tables yet");
		expect(lines[2]).toContain("no online menu yet");
		expect(lines[4]).toContain("some sale lines disagree");
	});
});
