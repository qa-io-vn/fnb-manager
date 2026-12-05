import { describe, expect, it } from "vitest";
import { isFramed } from "./framing";

describe("isFramed", () => {
	it("the top window is not framed", () => {
		const view = {} as Window;
		expect(isFramed({ top: view, self: view } as unknown as Window)).toBe(
			false,
		);
	});
	it("a window under another is framed", () => {
		expect(
			isFramed({ top: {} as Window, self: {} as Window } as unknown as Window),
		).toBe(true);
	});
	it("a top that cannot be read counts as framed", () => {
		const view = {
			get top(): Window {
				throw new Error("cross-origin");
			},
			self: {} as Window,
		};
		expect(isFramed(view as unknown as Window)).toBe(true);
	});
	it("this test page is not framed", () => {
		expect(isFramed()).toBe(false);
	});
});
