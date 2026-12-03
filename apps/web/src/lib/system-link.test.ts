import { describe, expect, it } from "vitest";
import {
	addressWithoutLink,
	readSystemLink,
	systemRedirectUrl,
} from "./system-link";

const two = [{ id: "p1" }, { id: "p2" }];
const one = [{ id: "default" }];

/** Decision table: {system named: listed, unlisted, malformed, absent} × {code: present, absent} × {systems: 1, 2}. */
describe("readSystemLink (security S2, S3)", () => {
	it.each([
		["", two, { kind: "none" }],
		["?other=1", two, { kind: "none" }],
		["?system=p2", two, { kind: "system", systemId: "p2", code: null }],
		[
			"?system=p2&code=abc-123",
			two,
			{ kind: "system", systemId: "p2", code: "abc-123" },
		],
		["?system=p9", two, { kind: "refused" }],
		["?system=p9&code=abc", two, { kind: "refused" }],
		["?system=..%2F", two, { kind: "refused" }],
		["?system=https%3A%2F%2Fevil.example", two, { kind: "refused" }],
		["?system=P2", two, { kind: "refused" }],
		["?system=", two, { kind: "refused" }],
		["?system=p1&system=p2", two, { kind: "refused" }],
		["?code=abc", two, { kind: "refused" }],
		["?code=abc", one, { kind: "system", systemId: "default", code: "abc" }],
		["?system=p2&code=a%22b", two, { kind: "refused" }],
		["?system=p2&code=a&code=b", two, { kind: "refused" }],
	])("%s with %j systems → %j", (search, systems, expected) => {
		expect(readSystemLink(search, systems)).toEqual(expected);
	});
});

describe("the address after a link", () => {
	it("drops the link's parameters and keeps the route", () => {
		expect(
			addressWithoutLink(
				"https://manager.example/?system=p2&code=abc&keep=1#/mat-khau-moi",
			),
		).toBe("https://manager.example/?keep=1#/mat-khau-moi");
	});

	it("S3: the reset link always returns to this page with a listed id", () => {
		expect(
			systemRedirectUrl(
				{ origin: "https://manager.example", pathname: "/" },
				"p2",
				"/mat-khau-moi",
			),
		).toBe("https://manager.example/?system=p2#/mat-khau-moi");
	});
});
