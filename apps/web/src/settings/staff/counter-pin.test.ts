import { describe, expect, it } from "vitest";
import { SettingsWriteError, writeCodeOf } from "../source";
import {
	CounterPinRefusal,
	counterPinDraftValid,
	counterPinErrorKey,
	counterPinProblems,
	counterPinReasonOf,
	pinDigits,
	pinTooSimple,
} from "./counter-pin";

const EMAIL = "staff.one@example.com";

function problems(pin: string, confirm = pin, email = EMAIL) {
	return counterPinProblems({ email, pin, confirm });
}

describe("the counter PIN rules (ADR-087)", () => {
	it.each([
		["", "settings.staff.pin.error.pinShape"],
		["480", "settings.staff.pin.error.pinShape"],
		["4807", null],
		["48072", null],
		["480725", null],
		["4807251", "settings.staff.pin.error.pinShape"],
		["48a7", "settings.staff.pin.error.pinShape"],
		[" 4807", "settings.staff.pin.error.pinShape"],
	])("takes %j as %s (boundaries 3, 4, 6 and 7 digits)", (pin, expected) => {
		expect(problems(pin).pin).toBe(expected);
	});

	it.each([
		["1111", true],
		["000000", true],
		["1234", true],
		["6543", true],
		["7890", true],
		["890123", true],
		["3210", true],
		["1235", false],
		["1122", false],
		["2580", false],
		["1212", false],
	])("finds %j too simple: %s (as the database does)", (pin, simple) => {
		expect(pinTooSimple(pin)).toBe(simple);
		expect(problems(pin).pin).toBe(
			simple ? "settings.staff.pin.error.pinSimple" : null,
		);
	});

	it("never calls a malformed PIN too simple", () => {
		expect(pinTooSimple("111")).toBe(false);
		expect(pinTooSimple("1111111")).toBe(false);
	});

	it.each([
		["", "settings.staff.pin.error.emailMissing"],
		["   ", "settings.staff.pin.error.emailMissing"],
		["no-at-sign.example.com", "settings.staff.pin.error.email"],
		["two@@example.com", "settings.staff.pin.error.email"],
		["a b@example.com", "settings.staff.pin.error.email"],
		["name@nodot", "settings.staff.pin.error.email"],
		[`${"a".repeat(201)}@example.com`, "settings.staff.pin.error.email"],
		[`${"a".repeat(200)}@example.com`, null],
		[`a@${"b".repeat(250)}.com`, "settings.staff.pin.error.email"],
		["  Staff.One@Example.COM ", null],
	])("takes the email %j as %s", (email, expected) => {
		expect(problems("4807", "4807", email).email).toBe(expected);
	});

	it("asks for the same PIN twice, but only once the PIN itself is right", () => {
		expect(problems("4807", "4806").confirm).toBe(
			"settings.staff.pin.error.confirm",
		);
		expect(problems("4807", "").confirm).toBe(
			"settings.staff.pin.error.confirm",
		);
		expect(problems("480", "999").confirm).toBeNull();
		expect(
			counterPinDraftValid({ email: EMAIL, pin: "4807", confirm: "4807" }),
		).toBe(true);
		expect(
			counterPinDraftValid({ email: EMAIL, pin: "4807", confirm: "4806" }),
		).toBe(false);
		expect(
			counterPinDraftValid({ email: "", pin: "4807", confirm: "4807" }),
		).toBe(false);
	});

	it("keeps only digits in the PIN field, at most six", () => {
		expect(pinDigits("12 34")).toBe("1234");
		expect(pinDigits("abc")).toBe("");
		expect(pinDigits("12345678")).toBe("123456");
		expect(pinDigits("٣٤٥٦")).toBe("");
	});

	it("names each refusal the database gives as a hint", () => {
		expect(counterPinReasonOf("email_taken")).toBe("email_taken");
		expect(counterPinReasonOf("something_else")).toBeNull();
		expect(counterPinReasonOf(null)).toBeNull();
		const taken = new CounterPinRefusal("email_taken");
		expect(taken).toBeInstanceOf(SettingsWriteError);
		expect(writeCodeOf(taken)).toBe("invalid");
		expect(taken.constraint).toBe("email_taken");
		expect(writeCodeOf(new CounterPinRefusal("owner_only"))).toBe("forbidden");
	});

	it.each([
		["invalid", "email_taken", "settings.staff.pin.error.emailTaken"],
		["invalid", "pin_too_simple", "settings.staff.pin.error.pinSimple"],
		["invalid", "invalid_pin", "settings.staff.pin.error.pinShape"],
		["invalid", "invalid_email", "settings.staff.pin.error.email"],
		["invalid", "inactive", "settings.staff.pin.error.inactive"],
		["forbidden", "owner_only", "settings.staff.pin.error.ownerOnly"],
		["forbidden", null, "settings.staff.pin.error.forbidden"],
		["network", null, "settings.staff.pin.error.network"],
		["invalid", "some_other_constraint", "settings.staff.pin.error.failed"],
		["frozen", null, "settings.staff.pin.error.failed"],
	] as const)("shows a %s refusal (%s) as %s", (code, constraint, key) => {
		expect(counterPinErrorKey(code, constraint)).toBe(key);
	});

	it("shows nothing when nothing was refused", () => {
		expect(counterPinErrorKey(null, "email_taken")).toBeNull();
	});
});
