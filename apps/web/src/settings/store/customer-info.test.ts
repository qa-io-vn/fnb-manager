import { describe, expect, it } from "vitest";
import type { StoreCustomerInfoFields } from "../source";
import {
	applyCustomerInfoChange,
	customerInfoDraftOf,
	customerInfoProblem,
	formatPhone,
	normalizePhone,
	readCustomerInfoDraft,
	refusedField,
} from "./customer-info";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// Test design (ISTQB) of the store's information for customers as Cài đặt → Cửa hàng checks it before the database
// (app.manager_set_store_info) decides again:
// - equivalence partitions of the phone (a mobile with spaces, a landline, +84, 0084, 84 without the plus, too short,
//   letters, more than 30 characters, empty) and of each text (empty, valid, a control character or a line break);
// - boundary values at 0, 64 and 65 characters for the Wi-Fi name and password, 120/121 for the seller's name,
//   200/201 for the address and 30/31 for the registration number (characters, not UTF-16 units);
// - a decision table of the password and the name (both, a name alone, a password alone, neither);
// - the state of a draft against the saved values (unchanged, changed, cleared, blocked by an issue).

const EMPTY: StoreCustomerInfoFields = {
	contactPhone: null,
	wifiName: null,
	wifiPassword: null,
	sellerName: null,
	sellerRegistrationNo: null,
	sellerAddress: null,
};

const SAVED: StoreCustomerInfoFields = {
	...EMPTY,
	contactPhone: `${VN}900012345`,
	wifiName: "Mau-WiFi",
	wifiPassword: "mat khau",
};

function draft(
	overrides: Partial<Record<keyof StoreCustomerInfoFields, string>>,
) {
	return { ...customerInfoDraftOf(SAVED), ...overrides };
}

describe("the phone (equivalence partitions)", () => {
	it.each([
		["0900 012 345", `${VN}900012345`],
		["0900.012.345", `${VN}900012345`],
		["(028) 3800 0318", `${VN}2838000318`],
		["+84 900 012 345", `${VN}900012345`],
		["0084900012345", `${VN}900012345`],
		["84900012345", `${VN}900012345`],
	])("reads %s as %s, as app.loyalty_normalize_phone does", (typed, e164) => {
		expect(normalizePhone(typed)).toBe(e164);
	});

	it.each([["12345"], ["không có"], ["0900-012"], [""]])(
		"refuses %s",
		(typed) => {
			expect(normalizePhone(typed)).toBeNull();
		},
	);

	it("writes the saved E.164 the Vietnamese way and leaves another country's number", () => {
		expect(formatPhone(`${VN}900012345`)).toBe("0900 012 345");
		expect(formatPhone(`${VN}2838000318`)).toBe("028 3800 0318");
		expect(formatPhone("+6512345678")).toBe("+6512345678");
	});

	it("shows the saved phone formatted and sends nothing when it is retyped the same", () => {
		expect(customerInfoDraftOf(SAVED).contactPhone).toBe("0900 012 345");
		const reading = readCustomerInfoDraft(
			SAVED,
			draft({ contactPhone: "0900012345" }),
		);
		expect(reading.changed).toEqual([]);
		expect(reading.changes).toEqual({});
	});

	it("sends a new phone as E.164 and refuses one that cannot be read, or over 30 characters", () => {
		expect(
			readCustomerInfoDraft(SAVED, draft({ contactPhone: "028 3800 0318" }))
				.changes,
		).toEqual({ contactPhone: `${VN}2838000318` });
		expect(
			readCustomerInfoDraft(SAVED, draft({ contactPhone: "12345" })),
		).toMatchObject({ changes: null, issues: { contactPhone: "phone" } });
		expect(
			readCustomerInfoDraft(SAVED, draft({ contactPhone: "0".repeat(31) }))
				.issues.contactPhone,
		).toBe("phone");
	});
});

describe("the texts (boundary values)", () => {
	it.each([
		["wifiName", 64, 65],
		["wifiPassword", 64, 65],
		["sellerName", 120, 121],
		["sellerAddress", 200, 201],
	] as const)("%s takes %i characters and refuses %i", (field, ok, over) => {
		const longest = readCustomerInfoDraft(
			SAVED,
			draft({ [field]: "ơ".repeat(ok) }),
		);
		expect(longest.issues[field]).toBeUndefined();
		expect(longest.changes?.[field]).toBe("ơ".repeat(ok));
		expect(
			readCustomerInfoDraft(SAVED, draft({ [field]: "ơ".repeat(over) })).issues[
				field
			],
		).toBe("tooLong");
	});

	it("counts characters, not UTF-16 units", () => {
		expect(
			readCustomerInfoDraft(SAVED, draft({ wifiName: "😀".repeat(64) })).issues
				.wifiName,
		).toBeUndefined();
	});

	it("clears a field left empty (0 characters) and trims every text but the password", () => {
		const reading = readCustomerInfoDraft(
			SAVED,
			draft({
				contactPhone: "",
				wifiName: "  Mau-WiFi-2 ",
				wifiPassword: " mat khau 2 ",
			}),
		);
		expect(reading.changes).toEqual({
			contactPhone: null,
			wifiName: "Mau-WiFi-2",
			wifiPassword: " mat khau 2 ",
		});
	});

	it("refuses a line break or a tab, which a pasted text may carry", () => {
		expect(
			readCustomerInfoDraft(SAVED, draft({ sellerAddress: "Dòng 1\nDòng 2" }))
				.issues.sellerAddress,
		).toBe("controlChars");
		expect(
			readCustomerInfoDraft(SAVED, draft({ wifiPassword: "mat\tkhau" })).issues
				.wifiPassword,
		).toBe("controlChars");
	});

	it.each([
		["0312345678", undefined],
		["0312345678-001", undefined],
		[`1${"2".repeat(29)}`, undefined],
		[`1${"2".repeat(30)}`, "registration"],
		["ABC", "registration"],
		["<b>12</b>", "registration"],
		["-12", "registration"],
	])("the registration number %s: %s", (typed, issue) => {
		expect(
			readCustomerInfoDraft(SAVED, draft({ sellerRegistrationNo: typed }))
				.issues.sellerRegistrationNo,
		).toBe(issue);
	});
});

describe("the Wi-Fi name and password (decision table)", () => {
	it.each([
		["Mau", "pw", undefined],
		["Mau", "", undefined],
		["", "", undefined],
		["", "pw", "needsName"],
	])("name %j and password %j: %s", (name, password, issue) => {
		expect(
			readCustomerInfoDraft(
				SAVED,
				draft({ wifiName: name, wifiPassword: password }),
			).issues.wifiName,
		).toBe(issue);
	});

	it("names the password, not the name, when the password itself is too long", () => {
		const reading = readCustomerInfoDraft(
			SAVED,
			draft({ wifiName: "", wifiPassword: "p".repeat(65) }),
		);
		expect(reading.issues).toEqual({ wifiPassword: "tooLong" });
		expect(
			customerInfoProblem({ ...EMPTY, wifiPassword: "p".repeat(65) }),
		).toBe("wifiPassword");
		expect(customerInfoProblem({ ...EMPTY, wifiPassword: "pw" })).toBe(
			"wifiName",
		);
	});
});

describe("a save as the database computes it", () => {
	it("keeps a field left out, clears an empty or null one, trims and keeps the phone as E.164", () => {
		expect(
			applyCustomerInfoChange(SAVED, {
				contactPhone: "028 3800 0318",
				wifiName: "",
				wifiPassword: null,
				sellerName: "  Tên mẫu ",
			}),
		).toEqual({
			...SAVED,
			contactPhone: `${VN}2838000318`,
			wifiName: null,
			wifiPassword: null,
			sellerName: "Tên mẫu",
		});
		expect(applyCustomerInfoChange(SAVED, {})).toEqual(SAVED);
	});

	it("keeps an unreadable phone as typed, for the check to refuse it", () => {
		const next = applyCustomerInfoChange(SAVED, { contactPhone: "12345" });
		expect(customerInfoProblem(next)).toBe("contactPhone");
	});

	it("maps the database's refused field and nothing else to a field", () => {
		expect(refusedField("store_customer_info.contact_phone")).toBe(
			"contactPhone",
		);
		expect(refusedField("store_customer_info.seller_registration_no")).toBe(
			"sellerRegistrationNo",
		);
		expect(refusedField("store_customer_info.rate_limited")).toBeNull();
		expect(refusedField("stores_code_unique_in_tenant")).toBeNull();
		expect(refusedField(null)).toBeNull();
	});
});
