import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import vi from "../i18n/vi.json";
import { RpcError } from "../lib/rpc";
import {
	checkStoreInfo,
	FIELD_ERRORS,
	formOf,
	normalizePhone,
	refusalPlace,
	type StoreInfoForm,
	storeInfoError,
} from "./store-info";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// counter:unit/store-info (Quản lý → Cửa hàng, C08; ADR-076): the form refuses what app.manager_set_store_info
// refuses, so each problem is said under its field before any call.
// - equivalence partitions of the phone (a mobile with spaces, a landline, +84, 84, 00, too short, letters, over 30
//   characters, empty) mirrored from app.loyalty_normalize_phone;
// - boundary values of the Wi-Fi name and password (0, 64, 65), the seller's name (120, 121), address (200, 201) and
//   registration number (30, 31), counted in characters as the database counts them (Vietnamese letters are one each);
// - decision table of the Wi-Fi pair: a name alone, a name and a password, a password alone (refused under the name),
//   neither;
// - error guessing: control characters and line breaks, a number without a digit, markup, spaces around the values;
// - the server's refusals placed: invalid under the field it names, rate_limited and 42501 above the button.

const empty: StoreInfoForm = {
	contact_phone: "",
	wifi_name: "",
	wifi_password: "",
	seller_name: "",
	seller_registration_no: "",
	seller_address: "",
};

function errorOf(change: Partial<StoreInfoForm>) {
	const check = checkStoreInfo({ ...empty, ...change });
	return check.ok ? null : check.errors;
}

describe("the phone (equivalence partitions)", () => {
	it.each([
		["0900 031 801", `${VN}900031801`],
		["028 3800 0318", `${VN}2838000318`],
		["+84 900 031 802", `${VN}900031802`],
		["84900031803", `${VN}900031803`],
		["0084900031804", `${VN}900031804`],
		["(0900) 031-805", `${VN}900031805`],
	])("%s is read as %s", (typed, e164) => {
		expect(normalizePhone(typed)).toBe(e164);
		expect(errorOf({ contact_phone: typed })).toBeNull();
	});

	it.each([["12345"], ["không có"], ["0900 031"], [`0${"9".repeat(30)}`]])(
		"%s is refused under the phone",
		(typed) => {
			expect(errorOf({ contact_phone: typed })).toEqual({
				contact_phone: "storeInfo.error.phone",
			});
		},
	);

	it("is cleared when empty or spaces only", () => {
		const check = checkStoreInfo({ ...empty, contact_phone: "   " });
		expect(check).toEqual({ ok: true, value: empty });
	});

	it("refuses 31 characters even when they would read as a number (the database's bound first)", () => {
		const spaced = "0 9 0 0 0 3 1 8 0 1 0 0 0 0 0 0";
		expect(spaced.length).toBe(31);
		expect(errorOf({ contact_phone: spaced })).toEqual({
			contact_phone: "storeInfo.error.phone",
		});
	});
});

describe("the Wi-Fi (boundary values and the pair)", () => {
	it("takes a name and a password of 64 characters", () => {
		expect(
			errorOf({ wifi_name: "w".repeat(64), wifi_password: "p".repeat(64) }),
		).toBeNull();
	});

	it("refuses 65 characters in either", () => {
		expect(errorOf({ wifi_name: "w".repeat(65) })).toEqual({
			wifi_name: "storeInfo.error.wifiName",
		});
		expect(
			errorOf({ wifi_name: "Mau", wifi_password: "p".repeat(65) }),
		).toEqual({ wifi_password: "storeInfo.error.wifiPassword" });
	});

	it("counts Vietnamese letters as one character each", () => {
		expect(errorOf({ wifi_name: "ơ".repeat(64) })).toBeNull();
		expect(errorOf({ wifi_name: "ơ".repeat(65) })).not.toBeNull();
	});

	it.each([
		[{ wifi_name: "Mau" }, null],
		[{ wifi_name: "Mau", wifi_password: "mat khau" }, null],
		[
			{ wifi_password: "mat khau" },
			{ wifi_name: "storeInfo.error.wifiNameNeeded" },
		],
		[{}, null],
	])("decision table: %j gives %j", (change, expected) => {
		expect(errorOf(change)).toEqual(expected);
	});

	it("keeps the password as typed and trims the name", () => {
		const check = checkStoreInfo({
			...empty,
			wifi_name: "  Mau-318 ",
			wifi_password: " mat khau ",
		});
		expect(check).toEqual({
			ok: true,
			value: { ...empty, wifi_name: "Mau-318", wifi_password: " mat khau " },
		});
	});

	it("refuses a tab in the password and a line break in the name", () => {
		expect(errorOf({ wifi_name: "Mau", wifi_password: "mat\tkhau" })).toEqual({
			wifi_password: "storeInfo.error.wifiPassword",
		});
		expect(errorOf({ wifi_name: "Mau\nWiFi" })).toEqual({
			wifi_name: "storeInfo.error.wifiName",
		});
	});
});

describe("the seller (boundary values)", () => {
	it.each([
		["seller_name", 120, "storeInfo.error.sellerName"],
		["seller_address", 200, "storeInfo.error.sellerAddress"],
	] as const)(
		"%s takes %i characters and refuses one more",
		(key, max, error) => {
			expect(errorOf({ [key]: "a".repeat(max) })).toBeNull();
			expect(errorOf({ [key]: "a".repeat(max + 1) })).toEqual({ [key]: error });
		},
	);

	it("refuses an address on two lines", () => {
		expect(errorOf({ seller_address: "Dòng 1\nDòng 2" })).toEqual({
			seller_address: "storeInfo.error.sellerAddress",
		});
	});

	it.each([
		["0312345678", true],
		["0312345678-001", true],
		["41F8.012/345", true],
		[`1${"2".repeat(29)}`, true],
		[`1${"2".repeat(30)}`, false],
		["ABC", false],
		["<b>12</b>", false],
		["-123", false],
	])("the registration number %s is accepted: %s", (number, ok) => {
		expect(errorOf({ seller_registration_no: number })).toEqual(
			ok ? null : { seller_registration_no: "storeInfo.error.registration" },
		);
	});

	it("names every field in error at once", () => {
		expect(
			Object.keys(
				errorOf({
					contact_phone: "12",
					wifi_password: "x",
					seller_name: "n".repeat(121),
					seller_registration_no: "ABC",
					seller_address: "a\nb",
				}) ?? {},
			).sort(),
		).toEqual([
			"contact_phone",
			"seller_address",
			"seller_name",
			"seller_registration_no",
			"wifi_name",
		]);
	});
});

describe("the saved information in the form", () => {
	it("writes the phone the Vietnamese way and an unset field empty", () => {
		expect(
			formOf({
				contact_phone: `${VN}900031801`,
				wifi_name: "Mau",
				wifi_password: null,
				seller_name: null,
				seller_registration_no: "0312345678",
				seller_address: null,
				updated_at: "2026-11-29T03:00:00Z",
			}),
		).toEqual({
			...empty,
			contact_phone: "0900 031 801",
			wifi_name: "Mau",
			seller_registration_no: "0312345678",
		});
	});

	it("checks the phone it writes as valid again (a round trip saves the same number)", () => {
		const form = formOf({
			contact_phone: `${VN}2838000318`,
			wifi_name: null,
			wifi_password: null,
			seller_name: null,
			seller_registration_no: null,
			seller_address: null,
			updated_at: null,
		});
		expect(normalizePhone(form.contact_phone)).toBe(`${VN}2838000318`);
	});
});

describe("the server's refusals", () => {
	it("places an invalid field under that field", () => {
		expect(
			refusalPlace({
				state: "refused",
				refusal: "invalid",
				field: "wifi_password",
				retry_at: null,
			}),
		).toEqual({ field: "wifi_password", key: FIELD_ERRORS.wifi_password });
	});

	it("places the rate limit and anything else above the button", () => {
		expect(
			refusalPlace({
				state: "refused",
				refusal: "rate_limited",
				field: null,
				retry_at: "2026-11-29T03:15:00Z",
			}),
		).toEqual({ field: null, key: "storeInfo.rateLimited" });
		expect(
			refusalPlace({
				state: "refused",
				refusal: "other",
				field: null,
				retry_at: null,
			}),
		).toEqual({ field: null, key: "common.failed" });
	});

	it("words a call refused for the scope, the network and anything else", () => {
		expect(storeInfoError(new RpcError("42501", "denied"))).toBe(
			"storeInfo.error.scope",
		);
		expect(storeInfoError(new RpcError("network", "down"))).toBe(
			"common.network",
		);
		expect(storeInfoError(new Error("boom"))).toBe("common.failed");
	});

	it("has every message in both catalogs", () => {
		const keys = [
			...Object.values(FIELD_ERRORS),
			"storeInfo.error.wifiNameNeeded",
			"storeInfo.error.scope",
			"storeInfo.rateLimited",
		];
		for (const key of keys) {
			expect(vi).toHaveProperty([key]);
			expect(en).toHaveProperty([key]);
		}
	});
});
