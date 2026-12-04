import { describe, expect, it } from "vitest";
import { FRAMED_NOTICE, isFramed, showFramedNotice } from "./framing-guard";

describe("the framing guard (security S10)", () => {
	it("is not framed as a top-level page", () => {
		expect(isFramed(window)).toBe(false);
	});

	it("is framed when the top window is another one", () => {
		const view = { self: {}, top: {} } as unknown as Window;
		expect(isFramed(view)).toBe(true);
	});

	it("counts a cross-origin top that cannot be read as framed", () => {
		const view = {
			self: {},
			get top(): Window {
				throw new DOMException("blocked", "SecurityError");
			},
		} as unknown as Window;
		expect(isFramed(view)).toBe(true);
	});

	it("replaces the page with a static notice and no control", () => {
		const root = document.createElement("div");
		root.innerHTML = "<button>x</button>";
		showFramedNotice(root);
		expect(root.textContent).toBe(FRAMED_NOTICE);
		expect(root.querySelector("button, a, input, select, textarea")).toBeNull();
	});
});
