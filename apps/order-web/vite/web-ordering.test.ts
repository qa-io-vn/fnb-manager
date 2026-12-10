import { describe, expect, it } from "vitest";
import { NO_CONTACT } from "../src/contact";
import {
	DEFAULT_WEB_ORDERING,
	readWebOrdering,
	WebOrderingError,
} from "./web-ordering";

// webOrdering in a brand's app-config.json: equivalence classes (absent, valid, each invalid kind) and the store
// boundaries (code length 40/41, name length 80/81, 20/21 stores). Its contact section (the shop's Zalo chat, phone and
// website) has its own cases below: each field present or absent, each kind of wrong value, and the schemes and hosts
// that must never ship.

/** Built from parts so the public-safe scan never reads a whole phone number in a test. */
const VN = "+84";

describe("readWebOrdering", () => {
	it("absent is delivery with no stores", () => {
		expect(readWebOrdering(undefined)).toEqual(DEFAULT_WEB_ORDERING);
		expect(DEFAULT_WEB_ORDERING.modes).toEqual(["delivery"]);
	});
	it("reads delivery with stores", () => {
		expect(
			readWebOrdering({
				modes: ["delivery"],
				entry: "delivery",
				stores: [{ code: "s-1", name: "Store one" }],
			}),
		).toEqual({
			modes: ["delivery"],
			entry: "delivery",
			stores: [{ code: "s-1", name: "Store one" }],
			darkFrom: null,
			contact: NO_CONTACT,
		});
	});
	it("reads table with its evening (2D′)", () => {
		expect(readWebOrdering({ modes: ["table"], darkFrom: "17:30" })).toEqual({
			modes: ["table"],
			entry: "table",
			stores: [],
			darkFrom: "17:30",
			contact: NO_CONTACT,
		});
		expect(
			readWebOrdering({ modes: ["delivery", "table"], entry: "table" }).entry,
		).toBe("table");
	});
	it("takes the evening's boundaries: 12:00 and 23:59", () => {
		expect(
			readWebOrdering({ modes: ["table"], darkFrom: "12:00" }).darkFrom,
		).toBe("12:00");
		expect(
			readWebOrdering({ modes: ["table"], darkFrom: "23:59" }).darkFrom,
		).toBe("23:59");
	});
	it.each([
		["not an object", []],
		["unknown key", { modes: ["delivery"], extra: 1 }],
		["empty modes", { modes: [] }],
		["unknown mode", { modes: ["drone"] }],
		["an evening before noon", { modes: ["table"], darkFrom: "11:59" }],
		["an evening of 24:00", { modes: ["table"], darkFrom: "24:00" }],
		["an evening not a time", { modes: ["table"], darkFrom: 1730 }],
		["takeaway is not built yet", { modes: ["delivery", "takeaway"] }],
		["mode twice", { modes: ["delivery", "delivery"] }],
		["entry not a mode", { modes: ["delivery"], entry: "table" }],
		["stores not a list", { modes: ["delivery"], stores: {} }],
		[
			"store code with a slash",
			{ modes: ["delivery"], stores: [{ code: "a/b", name: "x" }] },
		],
		[
			"store code of 41",
			{ modes: ["delivery"], stores: [{ code: "a".repeat(41), name: "x" }] },
		],
		[
			"store name of 81",
			{ modes: ["delivery"], stores: [{ code: "a", name: "n".repeat(81) }] },
		],
		[
			"empty store name",
			{ modes: ["delivery"], stores: [{ code: "a", name: "" }] },
		],
		[
			"21 stores",
			{
				modes: ["delivery"],
				stores: Array.from({ length: 21 }, (_, i) => ({
					code: `s${i}`,
					name: "x",
				})),
			},
		],
	])("refuses %s", (_name, value) => {
		expect(() => readWebOrdering(value)).toThrow(WebOrderingError);
	});
	it("takes the boundaries: a code of 40, a name of 80, 20 stores", () => {
		expect(
			readWebOrdering({
				modes: ["delivery"],
				stores: [{ code: "a".repeat(40), name: "n".repeat(80) }],
			}).stores,
		).toHaveLength(1);
		expect(
			readWebOrdering({
				modes: ["delivery"],
				stores: Array.from({ length: 20 }, (_, i) => ({
					code: `s${i}`,
					name: "x",
				})),
			}).stores,
		).toHaveLength(20);
	});
});

describe("readWebOrdering: contact", () => {
	const delivery = { modes: ["delivery"] };
	const problemsOf = (contact: unknown): readonly string[] => {
		try {
			readWebOrdering({ ...delivery, contact });
		} catch (error) {
			if (error instanceof WebOrderingError) return error.problems;
			throw error;
		}
		return [];
	};

	// equivalence partitioning: the section absent, null or empty is no contact, and the rest reads as it always did
	it.each([
		["absent", delivery],
		["null", { ...delivery, contact: null }],
		["empty", { ...delivery, contact: {} }],
		[
			"with every field null",
			{ ...delivery, contact: { zalo: null, phone: null, website: null } },
		],
	])("a section %s is no contact, and changes nothing else", (_name, value) => {
		expect(readWebOrdering(value)).toEqual({
			modes: ["delivery"],
			entry: "delivery",
			stores: [],
			darkFrom: null,
			contact: { zalo: null, phone: null, website: null },
		});
	});
	it("the default (no webOrdering at all) has no contact", () => {
		expect(readWebOrdering(undefined).contact).toEqual(NO_CONTACT);
	});

	it("reads the three fields, the addresses as a browser normalises them", () => {
		expect(
			readWebOrdering({
				...delivery,
				contact: {
					zalo: "https://zalo.me/0900000000",
					phone: "0900000000",
					website: "https://example.com",
				},
			}).contact,
		).toEqual({
			zalo: "https://zalo.me/0900000000",
			phone: "0900000000",
			website: "https://example.com/",
		});
	});
	// decision table: each field alone leaves the two others null
	it.each([
		["zalo", "https://zalo.me/0900000000"],
		["phone", `${VN}900000000`],
		["website", "https://example.com/menu"],
	] as const)("reads %s alone", (field, value) => {
		expect(
			readWebOrdering({ ...delivery, contact: { [field]: value } }).contact,
		).toEqual({ ...NO_CONTACT, [field]: value });
	});
	it("a table build may carry the section too (the table's page does not show it)", () => {
		expect(
			readWebOrdering({ modes: ["table"], contact: { phone: "0900000000" } })
				.contact.phone,
		).toBe("0900000000");
	});

	// boundary values: 8 and 15 digits are taken, 7 and 16 refused; an address of 200 characters, not 201
	it("takes the boundaries: a phone of 8 and of 15 digits, an address of 200 characters", () => {
		const website = `https://example.com/${"a".repeat(180)}`;
		expect(website).toHaveLength(200);
		expect(
			readWebOrdering({
				...delivery,
				contact: { phone: "12345678", website },
			}).contact,
		).toEqual({ zalo: null, phone: "12345678", website });
		expect(
			readWebOrdering({ ...delivery, contact: { phone: "123456789012345" } })
				.contact.phone,
		).toBe("123456789012345");
	});

	// equivalence partitioning of the wrong values, with the security cases (error guessing): a scheme that runs or
	// carries code, plain http, a chat on another host, credentials, a phone with anything but digits
	it.each([
		["not an object", "https://zalo.me/0900000000"],
		["a list", ["https://zalo.me/0900000000"]],
		["an unknown key", { email: "shop" }],
		["zalo: javascript:", { zalo: "javascript:alert(1)" }],
		["zalo: data:", { zalo: "data:text/html,<p>" }],
		["zalo: plain http", { zalo: "http://zalo.me/0900000000" }],
		["zalo: another host", { zalo: "https://example.com/0900000000" }],
		["zalo: a subdomain", { zalo: "https://chat.zalo.me/0900000000" }],
		["zalo: a look-alike host", { zalo: "https://zalo.me.example.com/1" }],
		[
			"zalo: the host as a user name",
			{ zalo: "https://zalo.me@example.com/1" },
		],
		["zalo: a port", { zalo: "https://zalo.me:444/0900000000" }],
		["zalo: no chat named", { zalo: "https://zalo.me/" }],
		["zalo: not a text", { zalo: 900000000 }],
		["zalo: empty", { zalo: "" }],
		["phone: 7 digits", { phone: "1234567" }],
		["phone: 16 digits", { phone: "1234567890123456" }],
		["phone: spaces", { phone: "0900 000 000" }],
		["phone: a tel: address", { phone: "tel:0900000000" }],
		["phone: a number, not a text", { phone: 900000000 }],
		["phone: empty", { phone: "" }],
		["phone: a 0 after the +", { phone: "+0900000000" }],
		["phone: zeros alone", { phone: "00000000" }],
		["website: javascript:", { website: "javascript:alert(1)" }],
		["website: data:", { website: "data:text/html;base64,PHA+" }],
		["website: vbscript:", { website: "vbscript:msgbox(1)" }],
		["website: file:", { website: "file:///index.html" }],
		["website: plain http", { website: "http://example.com/" }],
		["website: credentials", { website: "https://user:pass@example.com/" }],
		["website: a space", { website: "https://example.com/a b" }],
		[
			"website: 201 characters",
			{ website: `https://example.com/${"a".repeat(181)}` },
		],
		["website: an IP address", { website: "https://127.0.0.1/" }],
		["website: localhost", { website: "https://localhost/" }],
		["website: a host of one label", { website: "https://shop/" }],
		["website: a password alone", { website: "https://:pass@example.com/" }],
		["website: not a text", { website: true }],
		["website: empty", { website: "" }],
	])("refuses %s", (_name, contact) => {
		expect(() => readWebOrdering({ ...delivery, contact })).toThrow(
			WebOrderingError,
		);
	});

	it("names every wrong field at once, by its key and its rule, never by its value", () => {
		const problems = problemsOf({
			zalo: "javascript:alert(document.cookie)",
			phone: "0900 000 000",
			website: "data:text/html,secret-marker",
		});
		expect(problems).toHaveLength(3);
		expect(problems[0]).toMatch(/^contact\.zalo must be an https address/);
		expect(problems[1]).toMatch(/^contact\.phone must be 8 to 15 digits/);
		expect(problems[2]).toMatch(/^contact\.website must be an https address/);
		const told = problems.join(" ");
		expect(told).not.toContain("alert");
		expect(told).not.toContain("secret-marker");
		expect(told).not.toContain("0900 000 000");
	});
	// error guessing (security): the error is printed to the build's log, so a key or a word of the file never starts a
	// line of its own there (a line that starts with :: is a command to a GitHub Actions log) and never floods it
	it.each([
		[
			"an unknown key of the contact",
			{ ...delivery, contact: { "x\n::error::forged": 1 } },
		],
		[
			"an unknown key of the section",
			{ ...delivery, "x\r\n::error::forged": 1 },
		],
		["an unknown mode", { modes: ["x\n::error::forged"] }],
		[
			"a mode that is not a text",
			{ modes: [{ toString: (): string => "x\n::error::forged" }] },
		],
		[
			"a key with a Unicode line separator",
			{ ...delivery, "x\u2028::error::forged": 1 },
		],
	])("%s is shown quoted, on the error's one line", (_name, section) => {
		let message = "";
		try {
			readWebOrdering(section);
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toMatch(/^webOrdering: /);
		// one line of printable ASCII: the break is written out as an escape, so no line starts with the marker
		expect(message).toMatch(/^[ -~]+$/);
		expect(message).toMatch(/"x\\(n|r\\n|u2028)::error::forged"/);
	});
	it("names an unknown key quoted, and cuts a long one", () => {
		expect(problemsOf({ email: "shop" })).toEqual([
			'contact: unknown key "email"',
		]);
		const long = problemsOf({ ["k".repeat(500)]: 1 });
		expect(long).toHaveLength(1);
		expect(long[0]).toBe(`contact: unknown key "${"k".repeat(39)}...`);
	});
	it("a wrong contact is told with the section's other problems", () => {
		try {
			readWebOrdering({ modes: ["drone"], contact: { phone: "x" } });
			expect.unreachable("a wrong section was read");
		} catch (error) {
			expect(error).toBeInstanceOf(WebOrderingError);
			const problems = (error as WebOrderingError).problems.join("; ");
			expect(problems).toContain('unknown mode "drone"');
			expect(problems).toContain("contact.phone must be");
		}
	});
	it("one valid field does not carry a wrong one through", () => {
		expect(
			problemsOf({
				zalo: "https://zalo.me/0900000000",
				website: "http://example.com/",
			}),
		).toEqual([
			"contact.website must be an https address on a host with a name (not an IP address, not localhost), without credentials (at most 200 characters)",
		]);
	});
});
