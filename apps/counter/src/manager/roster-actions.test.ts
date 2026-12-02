import { describe, expect, it } from "vitest";
import { rosterRowActionable } from "./roster-actions";

// Decision table: caller role x row role x own row (#351, pairing codes for manager rows are an owner's alone).
describe("rosterRowActionable", () => {
	const me = "user-me";
	const cases: ReadonlyArray<[string, string, string | null, boolean]> = [
		["owner", "manager", "user-other", true],
		["owner", "manager", null, true],
		["owner", "staff", "user-other", true],
		["manager", "staff", "user-other", true],
		["manager", "staff", null, true],
		["manager", "manager", null, false],
		["manager", "manager", "user-other", false],
		["manager", "manager", me, false],
		["owner", "staff", me, false],
		["viewer", "manager", null, false],
	];
	it.each(cases)(
		"a %s on a %s row (user %s) -> %s",
		(caller, role, userId, expected) => {
			expect(
				rosterRowActionable({ role, user_id: userId }, { role: caller }, me),
			).toBe(expected);
		},
	);
});
