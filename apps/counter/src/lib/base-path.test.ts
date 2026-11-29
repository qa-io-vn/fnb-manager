import { describe, expect, it } from "vitest";
import { counterQrAddress } from "../shift/api";
import {
	appAddress,
	BASE_PATH_MAX_LENGTH,
	normalizeBasePath,
} from "./base-path";
import { returnAddress } from "./zalo-login";

// counter:unit/base-path (issue #334): the folder the counter is served from. The build reads VITE_BASE_PATH, the app
// builds from the base it was built for the address Zalo returns to and the address a QR code opens.
// - EP of the value: nothing (a host of its own), one folder, nested folders, each with and without the leading and
//   the trailing slash; a value that carries spaces around it;
// - decision table of the slashes (missing / doubled, leading / inside / trailing) and of what configure-pages gives
//   (its base path is "/<repository>" or empty, the workflow appends "/counter/");
// - EP of what is refused: a scheme or host, a protocol-relative address, dot segments, a query, a hash, a backslash,
//   a space inside, an encoded character, a dot (the sign-in function accepts none in a path), a non-ASCII letter;
// - BVA of the length: 100 characters (the longest) and 101, with the room it leaves under the function's 200;
// - the return address against the pattern of the function's list, an exact match and nothing else.

describe("the build's base path (EP)", () => {
	it.each([
		[undefined, "/"],
		["", "/"],
		["   ", "/"],
		["/", "/"],
		["repo", "/repo/"],
		["/repo", "/repo/"],
		["repo/", "/repo/"],
		["/repo/", "/repo/"],
		["/repo/counter/", "/repo/counter/"],
		["repo/counter", "/repo/counter/"],
		["/fnb-manager_2/counter/", "/fnb-manager_2/counter/"],
		["  /repo/counter/  ", "/repo/counter/"],
	])("%j is %j", (value, expected) => {
		expect(normalizeBasePath(value)).toBe(expected);
	});
});

describe("missing and doubled slashes (decision table)", () => {
	it.each([
		["//", "/"],
		["///", "/"],
		["//repo", "/repo/"],
		["/repo//", "/repo/"],
		["/repo//counter//", "/repo/counter/"],
		["/repo///counter", "/repo/counter/"],
	])("%j is %j", (value, expected) => {
		expect(normalizeBasePath(value)).toBe(expected);
	});

	it.each([
		["", "/", "/"],
		["", "/counter/", "/counter/"],
		["/repo", "/counter/", "/repo/counter/"],
		["/", "/counter/", "/counter/"],
		["/repo/", "/counter/", "/repo/counter/"],
	])(
		"the Pages base path %j followed by %j is %j",
		(pagesBase, folder, expected) => {
			expect(normalizeBasePath(`${pagesBase}${folder}`)).toBe(expected);
		},
	);

	it("is stable: a normalised value is its own normal form", () => {
		for (const value of ["/", "/repo/", "/repo/counter/", "/a-b/c_d/"]) {
			expect(normalizeBasePath(normalizeBasePath(value))).toBe(value);
		}
	});
});

describe("a value that could leave the host or never sign in (EP, error guessing)", () => {
	it.each([
		["a scheme and host", "https://evil.example.com/"],
		["a protocol-relative host", "//evil.example.com/"],
		["a scheme without slashes", "javascript:alert(1)"],
		["a relative base", "./"],
		["a dot segment", "/repo/./counter/"],
		["a parent segment", "/repo/../"],
		["only a parent segment", ".."],
		["a dot in a name", "/my.repo/counter/"],
		["a query", "/repo/?next=https://evil.example.com"],
		["a hash", "/repo/#/orders"],
		["a backslash", "\\repo\\counter\\"],
		["a space inside", "/repo counter/"],
		["a tab inside", "/repo\tcounter/"],
		["a percent-encoded dot", "/%2e%2e/"],
		["a percent-encoded slash", "/repo%2fcounter/"],
		["a semicolon", "/repo;x/"],
		["a non-ASCII letter", "/quầy/"],
		["a colon", "/repo:8080/"],
		["an at sign", "/user@host/"],
		["a newline", "/repo\n/"],
	])("refuses %s", (_name, value) => {
		expect(() => normalizeBasePath(value)).toThrow(/VITE_BASE_PATH/);
	});
});

describe("the longest base path (BVA)", () => {
	const folder = (length: number) => `/${"a".repeat(length - 2)}/`;

	it("accepts one folder of one character, the shortest named folder", () => {
		expect(normalizeBasePath("a")).toBe("/a/");
	});

	it("accepts exactly the longest base path", () => {
		const path = folder(BASE_PATH_MAX_LENGTH);
		expect(path).toHaveLength(BASE_PATH_MAX_LENGTH);
		expect(normalizeBasePath(path)).toBe(path);
	});

	it("refuses one character more", () => {
		expect(() => normalizeBasePath(folder(BASE_PATH_MAX_LENGTH + 1))).toThrow(
			/at most 100/,
		);
	});

	it("leaves room for an origin under the function's 200 characters", () => {
		const origin = `https://${"h".repeat(60)}.example.com`;
		expect(
			appAddress(origin, folder(BASE_PATH_MAX_LENGTH)).length,
		).toBeLessThanOrEqual(200);
	});
});

describe("the address of the app", () => {
	it.each([
		["https://counter.example.com", "/", "https://counter.example.com/"],
		[
			"https://shop.example.com",
			"/repo/counter/",
			"https://shop.example.com/repo/counter/",
		],
		[
			"https://shop.example.com/",
			"/repo/counter/",
			"https://shop.example.com/repo/counter/",
		],
		[
			"https://shop.example.com",
			"repo/counter",
			"https://shop.example.com/repo/counter/",
		],
		["https://shop.example.com", "", "https://shop.example.com/"],
		["http://127.0.0.1:5762", "/", "http://127.0.0.1:5762/"],
	])("%s with %j is %s", (origin, base, expected) => {
		expect(appAddress(origin, base)).toBe(expected);
	});

	it("refuses a base that is not a folder of this host", () => {
		expect(() => appAddress("https://shop.example.com", "//evil/..")).toThrow();
	});
});

// The sign-in function accepts an https return address that matches this pattern and is on its list byte for byte
// (HTTPS_REDIRECT and allowedRedirects in supabase/functions/counter-session/handler.ts; its Deno tests cover the
// folder case from its side).
const FUNCTION_PATTERN =
	/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9/_-]*$/;

describe("the return address Zalo is given", () => {
	it.each([
		["https://counter.example.com", "/", "https://counter.example.com/"],
		[
			"https://shop.example.com",
			"/repo/counter/",
			"https://shop.example.com/repo/counter/",
		],
		[
			"https://shop.example.com",
			"/counter/",
			"https://shop.example.com/counter/",
		],
	])(
		"on %s with the base %j is %s and fits the function's list",
		(origin, base, expected) => {
			const address = returnAddress({ origin }, base);
			expect(address).toBe(expected);
			expect(address).toMatch(FUNCTION_PATTERN);
		},
	);

	it("does not follow the page's own path, query or hash", () => {
		// the page may be opened as /repo/counter/index.html or with a query: the address stays the folder
		const location = {
			origin: "https://shop.example.com",
			pathname: "/repo/counter/index.html",
			search: "?code=1&state=2",
			hash: "#/orders",
		};
		expect(returnAddress(location, "/repo/counter/")).toBe(
			"https://shop.example.com/repo/counter/",
		);
	});

	it("is the root of the host in a build without a base (the default of the tests and the local stack)", () => {
		expect(returnAddress({ origin: "http://127.0.0.1:5762" }, "/")).toBe(
			"http://127.0.0.1:5762/",
		);
	});

	it("is what this build's own base path gives (the tests run with the default, the root)", () => {
		expect(
			returnAddress(
				{ origin: "http://127.0.0.1:5762" },
				import.meta.env.BASE_URL,
			),
		).toBe("http://127.0.0.1:5762/");
	});
});

describe("the address in the counter's QR code", () => {
	const token = "AbCdEfGhIjKlMnOpQrStUv";

	it("keeps the root of a host of its own as it was", () => {
		expect(counterQrAddress("https://counter.example.com", token, "/")).toBe(
			`https://counter.example.com/#/ca?ma=${token}`,
		);
	});

	it("names the app's folder, not the host's root, in a folder of a shared host", () => {
		expect(
			counterQrAddress("https://shop.example.com", token, "/repo/counter/"),
		).toBe(`https://shop.example.com/repo/counter/#/ca?ma=${token}`);
	});

	it("still encodes the code", () => {
		expect(
			counterQrAddress("https://shop.example.com", "a b&c", "/repo/counter/"),
		).toBe("https://shop.example.com/repo/counter/#/ca?ma=a%20b%26c");
	});
});
