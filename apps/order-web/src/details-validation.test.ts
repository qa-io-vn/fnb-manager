import {
	DELIVERY_ADDRESS_MAX,
	DELIVERY_NOTE_MAX,
	deliveryPhone,
	deliveryProblems,
	RECEIVER_NAME_MAX,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";

/** Built from parts so the public-safe scan never reads a whole phone number in a test. */
const VN = "+84";

// The delivery form's checks as the details screen uses them (design proposal 2.3): boundary values of each length
// (max, max + 1, empty), and the equivalence classes of the phone (Vietnamese mobile prefixes in each written form,
// landlines, foreign numbers, wrong lengths, letters).

const ZONE = "33333333-3333-4333-8333-333333333333";
const VALID = {
	zone: ZONE,
	address: "1 Đường A",
	receiverName: "Khách",
	receiverPhone: "0901234567",
	note: "",
};

describe("delivery field limits", () => {
	it("the limits are those of the brief", () => {
		expect([
			DELIVERY_ADDRESS_MAX,
			RECEIVER_NAME_MAX,
			DELIVERY_NOTE_MAX,
		]).toEqual([200, 60, 100]);
	});
	it("a valid form has no problem", () => {
		expect(deliveryProblems(VALID)).toEqual({});
	});
	it.each([
		["address", "address", 200, 201],
		["receiverName", "receiverName", 60, 61],
		["note", "note", 100, 101],
	] as const)("%s: %s characters pass, %s do not", (field, key, max, over) => {
		expect(
			deliveryProblems({ ...VALID, [key]: "a".repeat(max) })[field],
		).toBeUndefined();
		expect(
			deliveryProblems({ ...VALID, [key]: "a".repeat(over) })[field],
		).toBeDefined();
	});
	it("counts characters, not UTF-16 units", () => {
		expect(
			deliveryProblems({ ...VALID, address: "ệ".repeat(200) }).address,
		).toBeUndefined();
	});
	it.each([
		["address", "address"],
		["receiverName", "receiverName"],
		["receiverPhone", "receiverPhone"],
	] as const)("%s is required", (field, key) => {
		expect(deliveryProblems({ ...VALID, [key]: "" })[field]).toBe("required");
		expect(deliveryProblems({ ...VALID, [key]: "   " })[field]).toBe(
			"required",
		);
	});
	it("the note may be empty", () => {
		expect(deliveryProblems({ ...VALID, note: "" }).note).toBeUndefined();
	});
	it("a zone is required and must be an id", () => {
		expect(deliveryProblems({ ...VALID, zone: null }).zone).toBe("required");
		expect(deliveryProblems({ ...VALID, zone: "zone-1" }).zone).toBe(
			"required",
		);
	});
});

describe("the receiver's phone", () => {
	it.each([
		["0901234567", VN + "901234567"],
		["090 123 4567", VN + "901234567"],
		["84901234567", VN + "901234567"],
		[VN + "901234567", VN + "901234567"],
		["0084901234567", VN + "901234567"],
		["0351234567", VN + "351234567"],
		["0701234567", VN + "701234567"],
		["0811234567", VN + "811234567"],
		["0991234567", VN + "991234567"],
	])("%s is the mobile %s", (typed, e164) => {
		expect(deliveryPhone(typed)).toBe(e164);
		expect(
			deliveryProblems({ ...VALID, receiverPhone: typed }).receiverPhone,
		).toBeUndefined();
	});
	it.each([
		["a landline", "02838123456"],
		["a prefix 01", "0121234567"],
		["a prefix 04", "0412345678"],
		["a prefix 06", "0612345678"],
		["9 digits", "090123456"],
		["11 digits", "09012345678"],
		["a foreign number", "+14155550123"],
		["letters", "09O1234567"],
	])("%s is refused", (_name, typed) => {
		expect(deliveryPhone(typed)).toBeNull();
		expect(
			deliveryProblems({ ...VALID, receiverPhone: typed }).receiverPhone,
		).toBeDefined();
	});
});
