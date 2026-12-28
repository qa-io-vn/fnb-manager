import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DishIcon } from "./dish-icon";

// counter:component/dish-icon. Test design (ISTQB): the decision table of the brand's choice (no theme, a theme that
// names none, "cup", "bowl") against the pictogram drawn; a brand that made no choice keeps the cup it had (regression).

const state: { theme: { dishIcon?: "cup" | "bowl" } | null } = { theme: null };
vi.mock("virtual:counter-config", () => ({
	default: {
		brand: "brand-1",
		title: { vi: "", en: "" },
		get theme() {
			return state.theme;
		},
		copy: null,
	},
}));

const CUP = "M5 9h11";
const BOWL = "M4 11h16";
const drawn = () =>
	render(<DishIcon />)
		.container.querySelector("path")
		?.getAttribute("d") ?? "";

afterEach(() => {
	cleanup();
	state.theme = null;
});

describe("DishIcon", () => {
	it("draws a cup for a brand that made no choice", () => {
		expect(drawn()).toContain(CUP);
		cleanup();
		state.theme = {};
		expect(drawn()).toContain(CUP);
		cleanup();
		state.theme = { dishIcon: "cup" };
		expect(drawn()).toContain(CUP);
	});

	it("draws a bowl for a brand that asked for one", () => {
		state.theme = { dishIcon: "bowl" };
		expect(drawn()).toContain(BOWL);
		expect(drawn()).not.toContain(CUP);
	});

	it("stays out of the reading order, as every pictogram does", () => {
		state.theme = { dishIcon: "bowl" };
		const { container } = render(<DishIcon />);
		expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
	});
});
