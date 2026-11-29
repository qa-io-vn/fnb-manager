import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import vi from "../i18n/vi.json";
import { RpcError } from "../lib/rpc";
import {
	ANSWER_MAX,
	answerLength,
	answerProblem,
	answerRefusalKey,
	answerText,
	type Feedback,
	feedbackError,
	feedbackOrder,
	isOpen,
	newCount,
} from "./feedback";

// counter:unit/feedback (Quản lý → Góp ý, C18 from the counter; ADR-076):
// - the order of the list (state transition order new -> read -> answered, then newest first, then by id);
// - the badge's count as an equivalence partition of what the server answers (a count, 0, a negative or a fraction,
//   nothing loaded);
// - boundary values of the answer (0, 1, 500, 501 characters after trimming; Vietnamese letters one each; CR LF one
//   line break) and error guessing (spaces only, a tab), mirroring app.feedback_text;
// - the refusals worded (conflict, already_answered, answer_invalid, rate_limited, another) and the failed calls.

function feedback(overrides: Partial<Feedback>): Feedback {
	return {
		id: "44444444-0000-4000-8000-000000000001",
		store: "mau-a",
		status: "new",
		text: "Ly hơi ngọt",
		rating: null,
		order_no: null,
		order_id: null,
		created_at: "2026-11-29T03:00:00Z",
		read_at: null,
		read_by_name: null,
		answer: null,
		answered_at: null,
		answered_by_name: null,
		version: 1,
		...overrides,
	};
}

describe("the list's order", () => {
	it("puts the new first, then the read, then the answered, each newest first", () => {
		const list = [
			feedback({
				id: "a",
				status: "answered",
				created_at: "2026-11-29T05:00:00Z",
			}),
			feedback({ id: "b", status: "read", created_at: "2026-11-29T01:00:00Z" }),
			feedback({ id: "c", status: "new", created_at: "2026-11-29T02:00:00Z" }),
			feedback({ id: "d", status: "new", created_at: "2026-11-29T04:00:00Z" }),
			feedback({ id: "e", status: "read", created_at: "2026-11-29T03:00:00Z" }),
			feedback({ id: "f", status: "new", created_at: "2026-11-29T04:00:00Z" }),
		];
		expect(feedbackOrder(list).map((item) => item.id)).toEqual([
			"d",
			"f",
			"c",
			"e",
			"b",
			"a",
		]);
	});

	it("keeps the answered out of Chưa trả lời", () => {
		expect(isOpen({ status: "new" })).toBe(true);
		expect(isOpen({ status: "read" })).toBe(true);
		expect(isOpen({ status: "answered" })).toBe(false);
	});
});

describe("the badge's count", () => {
	it.each([
		[{ new: 3 }, 3],
		[{ new: 0 }, 0],
		[{ new: -1 }, 0],
		[{ new: 1.5 }, 0],
		[undefined, 0],
	])("%j counts %i", (list, count) => {
		expect(newCount(list)).toBe(count);
	});
});

describe("the answer (boundary values)", () => {
	it.each([
		["", "empty"],
		["   \n\t ", "empty"],
		["x", null],
		["a".repeat(ANSWER_MAX), null],
		["ơ".repeat(ANSWER_MAX), null],
		["a".repeat(ANSWER_MAX + 1), "too_long"],
		[`  ${"a".repeat(ANSWER_MAX)}\n `, null],
		["Cảm ơn\tbạn", "invalid"],
		["Cảm ơn\r\nbạn", null],
	])("%j is %s", (text, problem) => {
		expect(answerProblem(text)).toBe(problem);
	});

	it("keeps the text as the database will: CR LF one line break, spaces around dropped, composed", () => {
		expect(answerText("  Dòng 1\r\nDòng 2 \n")).toBe("Dòng 1\nDòng 2");
		expect(answerText("Café")).toBe("Café");
		expect(answerLength("  Café ")).toBe(4);
		expect(answerLength("a\r\nb")).toBe(3);
	});
});

describe("the refusals", () => {
	it.each([
		[{ state: "conflict", feedback: feedback({}) }, "feedback.conflict"],
		[
			{
				state: "refused",
				refusal: "already_answered",
				retry_at: null,
				feedback: null,
			},
			"feedback.alreadyAnswered",
		],
		[
			{
				state: "refused",
				refusal: "answer_invalid",
				retry_at: null,
				feedback: null,
			},
			"feedback.answerInvalid",
		],
		[
			{
				state: "refused",
				refusal: "rate_limited",
				retry_at: "2026-11-29T03:15:00Z",
				feedback: null,
			},
			"feedback.rateLimited",
		],
		[
			{
				state: "refused",
				refusal: "something_new",
				retry_at: null,
				feedback: null,
			},
			"feedback.refused",
		],
	] as const)("%j is worded %s", (result, key) => {
		expect(answerRefusalKey(result)).toBe(key);
		expect(vi).toHaveProperty([key]);
		expect(en).toHaveProperty([key]);
	});

	it("words a failed call", () => {
		expect(feedbackError(new RpcError("42501", "denied"))).toBe(
			"common.forbidden",
		);
		expect(feedbackError(new RpcError("network", "down"))).toBe(
			"common.network",
		);
		expect(feedbackError(new Error("boom"))).toBe("common.failed");
	});
});
