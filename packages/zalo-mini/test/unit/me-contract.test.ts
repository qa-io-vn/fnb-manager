import { describe, expect, it } from "vitest";
import { readCustomerStore } from "../../src/loyalty/contract";
import {
	cleanFeedback,
	FAVOURITES_MAX,
	FEEDBACK_TEXT_MAX,
	feedbackTextProblem,
	readFavourites,
	readFeedback,
	readMyFeedback,
	readSendFeedbackAnswer,
	readSetFavouriteAnswer,
	sendFeedbackArgs,
	setFavouriteArgs,
} from "../../src/ordering/me-contract";

// Test design (ISTQB) for the wire contract of C08 "Tôi" (docs/api.md 3.34, ADR-076):
// - boundary values: a feedback of 0, 1, 500 and 501 characters (counted after cleaning, as the database counts); a
//   rating of 0, 1, 5 and 6; a count of favourites at 49, 50 and 51 as the server answers it;
// - equivalence partitions of each answer: the well-formed one, each refusal, a malformed one (refused by the reader);
//   of a store's information: none, each key alone, all of them, a malformed value;
// - error guessing: markup and control characters in a text are kept as text or refused, never interpreted; line
//   breaks in every spelling; a letter outside the basic plane; a rating that is not whole.

const ITEM = "dddddddd-0000-4000-8000-000000000001";
const REQUEST = "aaaaaaaa-0000-4000-8000-000000000001";
const AT = "2026-11-29T03:00:00.000Z";
const VN = "+84";

const STORE = {
	code: "mau-1",
	name: "Cửa hàng Mẫu 1",
	address: "12 Đường Số 1",
	opening_hours: null,
	receipt_numbers_reset: "yearly",
};

const FEEDBACK = {
	id: "bbbbbbbb-0000-4000-8000-000000000001",
	store: "mau-1",
	status: "answered",
	text: "Quán <b>ồn</b> quá\ndòng hai",
	rating: 4,
	order_no: "#007",
	created_at: AT,
	read_at: AT,
	answer: "Cảm ơn bạn",
	answered_at: AT,
};

describe("a store's information in customer_home (decision table)", () => {
	it("is absent for a store that set nothing, as before C08", () => {
		expect(readCustomerStore(STORE)).toMatchObject({
			contactPhone: null,
			wifi: null,
			seller: null,
			booking: null,
		});
	});

	it("reads each key that is set, alone or together", () => {
		const phone = `${VN}900000321`;
		expect(
			readCustomerStore({ ...STORE, contact_phone: phone }).contactPhone,
		).toBe(phone);
		expect(
			readCustomerStore({ ...STORE, wifi: { name: "Quan", password: "p w" } })
				.wifi,
		).toEqual({ name: "Quan", password: "p w" });
		// an open network: the password is null
		expect(
			readCustomerStore({ ...STORE, wifi: { name: "Quan", password: null } })
				.wifi,
		).toEqual({ name: "Quan", password: null });
		expect(
			readCustomerStore({
				...STORE,
				seller: { name: "Hộ kinh doanh", registration_no: null, address: null },
			}).seller,
		).toEqual({ name: "Hộ kinh doanh", registrationNo: null, address: null });
		const full = readCustomerStore({
			...STORE,
			contact_phone: phone,
			wifi: { name: "Quan", password: "x" },
			seller: { name: "A", registration_no: "0100000000", address: "B" },
			booking: { answer_minutes: 30 },
		});
		expect(full.booking).toEqual({ answerMinutes: 30 });
		expect(full.seller?.registrationNo).toBe("0100000000");
	});

	it.each([
		["a phone that is not E.164", { contact_phone: "0900000321" }],
		["a phone with markup", { contact_phone: "<b>+1</b>" }],
		["a Wi-Fi without a name", { wifi: { password: "x" } }],
		["a Wi-Fi that is a text", { wifi: "Quan" }],
		["a seller that is a list", { seller: [] }],
		["a booking with text minutes", { booking: { answer_minutes: "30" } }],
	])("refuses %s", (_name, extra) => {
		expect(() => readCustomerStore({ ...STORE, ...extra })).toThrow();
	});
});

describe("favourites", () => {
	const item = {
		item_id: ITEM,
		name: "<i>Cà phê</i>",
		photo_path: null,
		shown: true,
		added_at: AT,
	};

	it("reads the list with its count and maximum, names as text", () => {
		const read = readFavourites({ items: [item], count: 1, max: 50 });
		expect(read).toEqual({
			items: [
				{
					itemId: ITEM,
					name: "<i>Cà phê</i>",
					// an answer from before ADR-080 has no English name: the customer reading English sees the Vietnamese one
					nameEn: null,
					photoPath: null,
					shown: true,
					addedAt: AT,
				},
			],
			count: 1,
			max: FAVOURITES_MAX,
		});
		expect(readFavourites({ items: [], count: 0, max: 50 }).items).toEqual([]);
	});

	it("reads an item's English name (ADR-080) as text, and refuses one that is not text", () => {
		expect(
			readFavourites({
				items: [{ ...item, name_en: "<i>Coffee</i>" }],
				count: 1,
				max: 50,
			}).items[0]?.nameEn,
		).toBe("<i>Coffee</i>");
		expect(() =>
			readFavourites({
				items: [{ ...item, name_en: 7 }],
				count: 1,
				max: 50,
			}),
		).toThrow(/English name/);
	});

	it.each([
		["no list", { count: 0, max: 50 }],
		[
			"an item without an id",
			{ items: [{ ...item, item_id: "x" }], count: 1, max: 50 },
		],
		[
			"an item without a name",
			{ items: [{ ...item, name: "" }], count: 1, max: 50 },
		],
		["a negative count", { items: [], count: -1, max: 50 }],
	])("refuses %s", (_name, value) => {
		expect(() => readFavourites(value)).toThrow();
	});

	it.each([49, 50])("reads a star at %i of 50 (boundary values)", (count) => {
		expect(
			readSetFavouriteAnswer({
				state: "ok",
				refusal: null,
				retry_at: null,
				on: true,
				changed: true,
				count,
				max: 50,
			}),
		).toEqual({ state: "ok", on: true, changed: true, count, max: 50 });
	});

	it("reads the refusal of the 51st, of an unknown item and of too many calls", () => {
		// the server counts only for the limit's refusal
		expect(
			readSetFavouriteAnswer({
				state: "refused",
				refusal: "unknown_item",
				retry_at: null,
				on: false,
				changed: false,
				count: null,
				max: 50,
			}),
		).toEqual({
			state: "refused",
			refusal: "unknown_item",
			retryAt: null,
			count: null,
			max: 50,
		});
		for (const refusal of ["too_many", "unknown_item", "rate_limited"]) {
			expect(
				readSetFavouriteAnswer({
					state: "refused",
					refusal,
					retry_at: refusal === "rate_limited" ? AT : null,
					on: false,
					changed: false,
					count: 50,
					max: 50,
				}),
			).toEqual({
				state: "refused",
				refusal,
				retryAt: refusal === "rate_limited" ? AT : null,
				count: 50,
				max: 50,
			});
		}
		expect(() => readSetFavouriteAnswer({ state: "maybe" })).toThrow();
		expect(() =>
			readSetFavouriteAnswer({
				state: "refused",
				refusal: "<x>",
				count: 0,
				max: 50,
			}),
		).toThrow();
	});

	it("names the item by a UUID only", () => {
		expect(setFavouriteArgs(ITEM, true)).toEqual({ p_item: ITEM, p_on: true });
		expect(() => setFavouriteArgs("1; drop table", true)).toThrow();
	});
});

describe("a feedback's text, checked as the server checks it", () => {
	it.each([
		[0, "empty"],
		[1, null],
		[FEEDBACK_TEXT_MAX, null],
		[FEEDBACK_TEXT_MAX + 1, "too_long"],
	] as const)("of %i characters: %s (boundary values)", (length, problem) => {
		expect(feedbackTextProblem("ạ".repeat(length))).toBe(problem);
	});

	it("counts after cleaning: the space around is dropped, line breaks are one character each", () => {
		expect(
			feedbackTextProblem(`  ${"a".repeat(FEEDBACK_TEXT_MAX)}  \n`),
		).toBeNull();
		expect(feedbackTextProblem(" \n\t ")).toBe("empty");
		expect(cleanFeedback("một\r\nhai\rba\n")).toBe("một\nhai\nba");
		expect(feedbackTextProblem(`${"a".repeat(499)}\r\n`)).toBeNull();
		// a letter outside the basic plane is one character
		expect(feedbackTextProblem("𝒜".repeat(FEEDBACK_TEXT_MAX))).toBeNull();
	});

	it("keeps line breaks and markup as text and refuses any other control character", () => {
		expect(feedbackTextProblem("dòng một\ndòng hai")).toBeNull();
		expect(feedbackTextProblem("<script>alert(1)</script>")).toBeNull();
		expect(feedbackTextProblem(`a${String.fromCodePoint(0)}b`)).toBe("control");
		expect(feedbackTextProblem(`a${String.fromCodePoint(27)}b`)).toBe(
			"control",
		);
		expect(feedbackTextProblem("a\tb")).toBe("control");
	});
});

describe("sending a feedback", () => {
	const input = {
		requestId: REQUEST,
		store: "mau-1",
		text: "Ngon",
		rating: null,
		order: null,
	};

	it.each([
		[0, false],
		[1, true],
		[5, true],
		[6, false],
		[2.5, false],
	])(
		"with a rating of %s: accepted %s (boundary values)",
		(rating, accepted) => {
			const build = () => sendFeedbackArgs({ ...input, rating });
			if (accepted) expect(build()).toMatchObject({ p_feedback: { rating } });
			else expect(build).toThrow("a rating is a whole number from 1 to 5");
		},
	);

	it("sends exactly the five keys the server takes", () => {
		expect(sendFeedbackArgs({ ...input, order: ITEM })).toEqual({
			p_feedback: {
				request_id: REQUEST,
				store: "mau-1",
				text: "Ngon",
				rating: null,
				order: ITEM,
			},
		});
		expect(() => sendFeedbackArgs({ ...input, requestId: "1" })).toThrow();
		expect(() => sendFeedbackArgs({ ...input, order: "007" })).toThrow();
	});

	it("reads the feedback sent, a replay and each refusal", () => {
		expect(
			readSendFeedbackAnswer({
				state: "sent",
				refusal: null,
				retry_at: null,
				replayed: true,
				feedback: FEEDBACK,
			}),
		).toMatchObject({ state: "sent", replayed: true });
		for (const refusal of [
			"daily_limit",
			"rate_limited",
			"text_invalid",
			"rating_invalid",
			"unknown_order",
			"store_unknown",
			"request_conflict",
		]) {
			expect(
				readSendFeedbackAnswer({
					state: "refused",
					refusal,
					retry_at: refusal === "daily_limit" ? AT : null,
					replayed: false,
					feedback: null,
				}),
			).toEqual({
				state: "refused",
				refusal,
				retryAt: refusal === "daily_limit" ? AT : null,
			});
		}
		expect(() => readSendFeedbackAnswer({ state: "sent" })).toThrow();
	});
});

describe("the customer's own feedback", () => {
	it("reads the text and the answer as they are, with the state", () => {
		expect(readFeedback(FEEDBACK)).toEqual({
			id: FEEDBACK.id,
			store: "mau-1",
			status: "answered",
			text: "Quán <b>ồn</b> quá\ndòng hai",
			rating: 4,
			orderNo: "#007",
			createdAt: AT,
			readAt: AT,
			answer: "Cảm ơn bạn",
			answeredAt: AT,
		});
		const fresh = readFeedback({
			...FEEDBACK,
			status: "new",
			rating: null,
			order_no: null,
			read_at: null,
			answer: null,
			answered_at: null,
		});
		expect(fresh).toMatchObject({ status: "new", rating: null, answer: null });
	});

	it.each([
		["an unknown state", { status: "archived" }],
		["a rating of 6", { rating: 6 }],
		["a rating of 0", { rating: 0 }],
		["an empty text", { text: "" }],
		["an answer that is not a text", { answer: 5 }],
		["an id that is not a UUID", { id: "1" }],
	])("refuses %s", (_name, extra) => {
		expect(() => readFeedback({ ...FEEDBACK, ...extra })).toThrow();
	});

	it("reads the list with what may still be sent", () => {
		expect(
			readMyFeedback({
				feedback: [FEEDBACK],
				left_today: 0,
				next_at: AT,
				max_length: 500,
			}),
		).toMatchObject({ leftToday: 0, nextAt: AT, maxLength: 500 });
		expect(
			readMyFeedback({ feedback: [], left_today: 3, next_at: null }),
		).toEqual({ feedback: [], leftToday: 3, nextAt: null, maxLength: 500 });
		expect(() => readMyFeedback({ left_today: 3 })).toThrow();
	});
});
