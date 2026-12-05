import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { pageVisible, usePageVisible } from "../src/use-visible";

// Test design (ISTQB state transitions, 2.5 "polls pause when hidden"): the page shown → hidden → shown again, as the
// Page Visibility API tells it; the hook follows each change, and a page without the API counts as shown.

function setVisibility(state: "visible" | "hidden"): void {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => state,
	});
	document.dispatchEvent(new Event("visibilitychange"));
}

function Probe() {
	return <p data-testid="visible">{String(usePageVisible())}</p>;
}

afterEach(() => setVisibility("visible"));

describe("the page's visibility", () => {
	it("is shown unless the document says hidden", () => {
		setVisibility("visible");
		expect(pageVisible()).toBe(true);
		setVisibility("hidden");
		expect(pageVisible()).toBe(false);
	});

	it("the hook follows shown → hidden → shown", () => {
		render(<Probe />);
		expect(screen.getByTestId("visible").textContent).toBe("true");
		act(() => setVisibility("hidden"));
		expect(screen.getByTestId("visible").textContent).toBe("false");
		act(() => setVisibility("visible"));
		expect(screen.getByTestId("visible").textContent).toBe("true");
	});
});
