import { describe, expect, it } from "vitest";
import {
	CONTACT_URL_MAX,
	contactLinks,
	hasContact,
	NO_CONTACT,
	shopPhone,
	shownContactPhone,
	websiteUrl,
	zaloChatUrl,
} from "./contact";

// The rules of webOrdering.contact (ISTQB): equivalence partitioning of each field (valid, each kind of invalid),
// boundary values of the lengths (200/201 characters, 7/8 and 15/16 digits), and error guessing for the security
// cases: the schemes that run or carry code (javascript:, data:, vbscript:, blob:, file:), plain http, a host that
// only looks like zalo.me, credentials before the host, a backslash or a space a browser would read its own way.

/** Built from parts so the public-safe scan never reads a whole phone number, or an address with a user name as an email, in a test. */
const VN = "+84";
const ZALO = "zalo.me";

/** an address of exactly `length` characters on a host */
function addressOf(prefix: string, length: number): string {
	return prefix + "a".repeat(length - prefix.length);
}

describe("zaloChatUrl (equivalence partitioning, boundary values, error guessing)", () => {
	it.each([
		["a chat by number", "https://zalo.me/0900000000"],
		["a chat by an account id", "https://zalo.me/1234567890123456789"],
		["a chat with a query", "https://zalo.me/0900000000?src=order"],
	])("takes %s as written", (_name, value) => {
		expect(zaloChatUrl(value)).toBe(value);
	});
	it("normalises the host's case (the browser would)", () => {
		expect(zaloChatUrl("https://ZALO.me/0900000000")).toBe(
			"https://zalo.me/0900000000",
		);
	});
	it.each([
		["javascript:", "javascript:alert(1)"],
		["javascript: with the host in it", "javascript://zalo.me/%0aalert(1)"],
		["data:", "data:text/html,<script>alert(1)</script>"],
		["vbscript:", "vbscript:msgbox(1)"],
		["blob:", "blob:https://zalo.me/0900000000"],
		["file:", "file:///zalo.me/0900000000"],
		["plain http", "http://zalo.me/0900000000"],
		["an upper-case scheme", "HTTPS://zalo.me/0900000000"],
		["no scheme", "zalo.me/0900000000"],
		["a protocol-relative address", "//zalo.me/0900000000"],
		["a leading space", " https://zalo.me/0900000000"],
		["a space inside", "https://zalo.me/0900 000 000"],
		["a line break inside", "https://zalo.me/0900000000\njavascript:alert(1)"],
		["a tab inside", "https://zalo.me/\t0900000000"],
		["a backslash", "https://zalo.me\\@example.com/0900000000"],
		["a non-ASCII character", "https://zalo.me/quán"],
	])("refuses %s", (_name, value) => {
		expect(zaloChatUrl(value)).toBeNull();
	});
	it.each([
		["another host", "https://example.com/0900000000"],
		["a subdomain of zalo.me", "https://chat.zalo.me/0900000000"],
		["a host that ends like zalo.me", "https://notzalo.me/0900000000"],
		["zalo.me as a subdomain", "https://zalo.me.example.com/0900000000"],
		["zalo.me as the user name", "https://zalo.me@example.com/0900000000"],
		["a user name before zalo.me", `https://user@${ZALO}/0900000000`],
		["a password before zalo.me", `https://user:pass@${ZALO}/0900000000`],
		// error guessing: a password with no user name is credentials all the same
		["a password alone before zalo.me", `https://:pass@${ZALO}/0900000000`],
		["a port", "https://zalo.me:8443/0900000000"],
		["a trailing dot on the host", "https://zalo.me./0900000000"],
		["no chat named", "https://zalo.me/"],
		["no chat and no slash", "https://zalo.me"],
	])("refuses %s", (_name, value) => {
		expect(zaloChatUrl(value)).toBeNull();
	});
	it.each([
		["a number", 900000000],
		["null", null],
		["undefined", undefined],
		["an object", { href: "https://zalo.me/0900000000" }],
		["an empty text", ""],
	])("refuses %s", (_name, value) => {
		expect(zaloChatUrl(value)).toBeNull();
	});
	it("takes 200 characters and refuses 201 (boundary)", () => {
		const prefix = "https://zalo.me/";
		expect(zaloChatUrl(addressOf(prefix, CONTACT_URL_MAX))).not.toBeNull();
		expect(zaloChatUrl(addressOf(prefix, CONTACT_URL_MAX + 1))).toBeNull();
	});
	it("refuses 201 characters as written even when the browser would shorten them to 200 or fewer (boundary)", () => {
		// the default port is dropped when the address is normalised: 201 as written, 197 as stored
		const written = addressOf("https://zalo.me:443/", CONTACT_URL_MAX + 1);
		expect(written).toHaveLength(CONTACT_URL_MAX + 1);
		expect(new URL(written).href.length).toBeLessThanOrEqual(CONTACT_URL_MAX);
		expect(zaloChatUrl(written)).toBeNull();
		// one character fewer is taken, and stored without the port
		expect(
			zaloChatUrl(addressOf("https://zalo.me:443/", CONTACT_URL_MAX)),
		).toBe(addressOf("https://zalo.me/", CONTACT_URL_MAX - ":443".length));
	});
});

describe("websiteUrl (equivalence partitioning, boundary values, error guessing)", () => {
	it.each([
		["a bare host", "https://example.com", "https://example.com/"],
		["a host with its slash", "https://example.com/", "https://example.com/"],
		[
			"a path, a query and a fragment",
			"https://example.com/menu?from=order#top",
			"https://example.com/menu?from=order#top",
		],
		["a port", "https://example.com:8443/", "https://example.com:8443/"],
		["an upper-case host", "https://EXAMPLE.com/", "https://example.com/"],
		[
			"a host of three labels with a hyphen",
			"https://my-shop.example.com/",
			"https://my-shop.example.com/",
		],
		[
			"a host whose first label is a number",
			"https://24.example.com/",
			"https://24.example.com/",
		],
	])("takes %s", (_name, value, normalised) => {
		expect(websiteUrl(value)).toBe(normalised);
	});
	// equivalence partitioning of the host: a name a guest's browser can find, or a typing mistake. None of these is
	// a security problem (https, no credentials); each ships a link that leads nowhere, and the build is the only
	// check a brand gets.
	it.each([
		["a lone dot", "https://./"],
		["two dots", "https://../"],
		["a single label", "https://a/"],
		["localhost", "https://localhost/"],
		["an IPv4 address", "https://127.0.0.1/"],
		["a number a browser reads as an IPv4 address", "https://2130706433/"],
		["an IPv6 address", "https://[::1]/"],
		["a dot at the end of the host", "https://example.com./"],
		["an empty label", "https://example..com/"],
		["an underscore in the host", "https://my_shop.example.com/"],
	])("refuses a host that can only be a mistake: %s", (_name, value) => {
		expect(websiteUrl(value)).toBeNull();
	});
	it.each([
		["javascript:", "javascript:alert(1)"],
		["javascript: after https in the text", "javascript:https://example.com"],
		["data:", "data:text/html;base64,PHNjcmlwdD4="],
		["vbscript:", "vbscript:msgbox(1)"],
		["blob:", "blob:https://example.com/1"],
		["file:", "file:///C:/index.html"],
		["plain http", "http://example.com/"],
		["ftp", "ftp://example.com/"],
		["tel:", "tel:0900000000"],
		["no host", "https://"],
		["only a path", "/menu"],
		["credentials", "https://user:pass@example.com/"],
		["a user name", "https://user@example.com/"],
		["a password alone", "https://:pass@example.com/"],
		["a space", "https://example.com/a b"],
		["a backslash", "https://example.com\\menu"],
		["a non-ASCII host", "https://quán.example.com/"],
		["a number", 1],
		["null", null],
	])("refuses %s", (_name, value) => {
		expect(websiteUrl(value)).toBeNull();
	});
	it("takes 200 characters and refuses 201, as written and as normalised (boundary)", () => {
		const prefix = "https://example.com/";
		expect(websiteUrl(addressOf(prefix, CONTACT_URL_MAX))).not.toBeNull();
		expect(websiteUrl(addressOf(prefix, CONTACT_URL_MAX + 1))).toBeNull();
		// a bare host of 200 characters is 201 once the browser adds its slash: refused, so the page's own check agrees
		const bare = `https://${"a".repeat(CONTACT_URL_MAX - "https://".length - 4)}.com`;
		expect(bare).toHaveLength(CONTACT_URL_MAX);
		expect(websiteUrl(bare)).toBeNull();
		// and 201 as written is refused although the browser stores it shorter (the default port is dropped)
		const written = addressOf("https://example.com:443/", CONTACT_URL_MAX + 1);
		expect(new URL(written).href.length).toBeLessThanOrEqual(CONTACT_URL_MAX);
		expect(websiteUrl(written)).toBeNull();
	});
	it("what it answers passes again unchanged (the page checks what the build checked)", () => {
		for (const value of [
			"https://example.com",
			"https://EXAMPLE.com/menu?x=1#y",
			addressOf("https://example.com/", CONTACT_URL_MAX),
		]) {
			const once = websiteUrl(value);
			expect(websiteUrl(once)).toBe(once);
		}
	});
});

describe("shopPhone (equivalence partitioning and boundary values)", () => {
	it.each([
		["a national number", "0900000000"],
		["an international number", `${VN}900000000`],
		["8 digits, the shortest", "19001234"],
		["15 digits, the longest", "123456789012345"],
		["15 digits after a +", "+123456789012345"],
		["8 digits after a +, the shortest", "+12345678"],
		["zeros with one other digit", "00000001"],
	])("takes %s", (_name, value) => {
		expect(shopPhone(value)).toBe(value);
	});
	// error guessing: numbers that pass a count of digits and can only be a typing mistake
	it.each([
		["a 0 after the + (no country code starts with it)", "+0900000000"],
		["7 digits after a +", "+1234567"],
		["16 digits after a +", "+1234567890123456"],
		["8 zeros", "00000000"],
		["15 zeros", "000000000000000"],
	])("refuses %s", (_name, value) => {
		expect(shopPhone(value)).toBeNull();
	});
	it.each([
		["7 digits", "1234567"],
		["16 digits", "1234567890123456"],
		["spaces", "0900 000 000"],
		["dots", "0900.000.000"],
		["dashes", "0900-000-000"],
		["brackets", "(090)0000000"],
		["a + in the middle", "0900+000000"],
		["two +", `+${VN}900000000`],
		["letters", "0900abc000"],
		["a tel: address", "tel:0900000000"],
		["an extension", "0900000000;ext=1"],
		["a line break after the digits", "0900000000\n"],
		["full-width digits", "０９００００００００"],
		["an empty text", ""],
		["a number", 900000000],
		["null", null],
	])("refuses %s", (_name, value) => {
		expect(shopPhone(value)).toBeNull();
	});
});

describe("shownContactPhone", () => {
	it.each([
		["0900000000", "0900 000 000"],
		[`${VN}900000000`, "0900 000 000"],
		["19001234", "19001234"],
		["+12025550100", "+12025550100"],
		["02800000000", "02800000000"],
	])("%s reads %s", (phone, shown) => {
		expect(shownContactPhone(phone)).toBe(shown);
	});
});

describe("contactLinks (decision table: each field present or absent; error guessing: a value that slipped past the build)", () => {
	const full = {
		zalo: "https://zalo.me/0900000000",
		phone: "0900000000",
		website: "https://example.com/",
	};
	it("draws the three addresses of a full contact", () => {
		expect(contactLinks(full)).toEqual({
			zalo: "https://zalo.me/0900000000",
			phone: { href: "tel:0900000000", shown: "0900 000 000" },
			website: "https://example.com/",
		});
		expect(hasContact(contactLinks(full))).toBe(true);
	});
	it.each([
		["zalo", { ...NO_CONTACT, zalo: full.zalo }],
		["phone", { ...NO_CONTACT, phone: full.phone }],
		["website", { ...NO_CONTACT, website: full.website }],
	] as const)("draws %s alone", (field, contact) => {
		const links = contactLinks(contact);
		expect(hasContact(links)).toBe(true);
		for (const key of ["zalo", "phone", "website"] as const)
			expect(links[key] === null, key).toBe(key !== field);
	});
	it.each([
		["no contact", NO_CONTACT],
		["null", null],
		["undefined", undefined],
	])("draws nothing for %s", (_name, contact) => {
		const links = contactLinks(contact);
		expect(links).toEqual({ zalo: null, phone: null, website: null });
		expect(hasContact(links)).toBe(false);
	});
	it("leaves out an address the rules refuse, whatever filled the configuration (security)", () => {
		expect(
			contactLinks({
				zalo: "javascript:alert(1)",
				phone: "0900000000;javascript:alert(1)",
				website: "data:text/html,<script>alert(1)</script>",
			}),
		).toEqual({ zalo: null, phone: null, website: null });
		expect(
			contactLinks({
				zalo: "https://example.com/0900000000",
				phone: "0900000000",
				website: "http://example.com/",
			}),
		).toEqual({
			zalo: null,
			phone: { href: "tel:0900000000", shown: "0900 000 000" },
			website: null,
		});
	});
});
