import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	AnswerTile,
	answerGround,
	LARGE_BOLD_PX,
	NameTag,
	PIN_TEXT_MAX,
	PinBadge,
	POINT_CORNERS,
} from "../../src/react/ui-kit/index";

// Test design (ISTQB) for the answer tile, the pin badge and the name tag (design system 2.4):
// - boundary values of the contrast rule: bold text of 23 and 24 px, and 24 px text that is not bold;
// - decision table of the tile's ground: the answer's size (under 24, 24 and more) x a lead line (given or not);
// - equivalence partitions of a pin's text: none, one to three characters, four, an empty one; of its size: under and
//   at the smallest that keeps the text at 24 px; both tones; every corner a point may take;
// - the shapes follow the theme: the corners read the theme's shape properties and the colours its roles;
// - security: text with markup is drawn as text; every shape is marked data-art, and the pin is hidden from assistive
//   technology (what it marks is said in words beside it).

const DEEP = "var(--brand-hero, var(--accent))";
const PRIMARY = "var(--brand-primary, var(--brand-hero, var(--accent)))";
const LIGHT = "var(--brand-hero-ink, var(--accent-ink))";

describe("the ground light text may stand on", () => {
	it.each([
		[23, true, "deep"],
		[24, true, "primary"],
		[48, true, "primary"],
		[24, false, "deep"],
		[48, false, "deep"],
	] as const)("text of %i px, bold %s: %s", (px, bold, ground) => {
		expect(answerGround([{ px, bold }])).toBe(ground);
	});

	it("is the darker one as soon as one text on the shape is small or light", () => {
		expect(LARGE_BOLD_PX).toBe(24);
		expect(
			answerGround([
				{ px: 40, bold: true },
				{ px: 20, bold: false },
			]),
		).toBe("deep");
		expect(
			answerGround([
				{ px: 40, bold: true },
				{ px: 24, bold: true },
			]),
		).toBe("primary");
		expect(answerGround([])).toBe("primary");
	});
});

describe("AnswerTile", () => {
	it.each([
		[undefined, undefined, "primary"],
		[24, undefined, "primary"],
		[23, undefined, "deep"],
		[undefined, "Món của bạn", "deep"],
		[48, "Món của bạn", "deep"],
	] as const)(
		"with a size of %s and the lead %s stands on the %s ground (decision table)",
		(size, lead, ground) => {
			render(
				<AnswerTile
					answer="xong rồi!"
					testId="tile"
					{...(size === undefined ? {} : { size })}
					{...(lead === undefined ? {} : { lead })}
				/>,
			);
			const tile = screen.getByTestId("tile");
			expect(tile).toHaveAttribute("data-ground", ground);
			expect(tile.style.background).toBe(ground === "primary" ? PRIMARY : DEEP);
			expect(tile.style.color).toBe(LIGHT);
		},
	);

	it("draws the answer bold at its size and the lead under 24 px, as text", () => {
		render(
			<AnswerTile
				answer="<b>đây</b>!"
				lead="<i>Món</i> của bạn"
				size={44}
				testId="tile"
			/>,
		);
		const tile = screen.getByTestId("tile");
		expect(tile.querySelector("b, i")).toBeNull();
		const [lead, answer] = [...tile.querySelectorAll("span")];
		expect(lead?.textContent).toBe("<i>Món</i> của bạn");
		expect(Number.parseFloat(lead?.style.fontSize ?? "")).toBeLessThan(
			LARGE_BOLD_PX,
		);
		expect(answer?.textContent).toBe("<b>đây</b>!");
		expect(answer?.style.fontSize).toBe("44px");
		expect(answer?.className).toContain("font-extrabold");
		expect(answer?.className).toContain("font-display");
	});

	it("takes its corners from the theme's panel radius and brings one to a point", () => {
		for (const corner of POINT_CORNERS) {
			const { unmount } = render(
				<AnswerTile answer="xong!" point={corner} testId="tile" />,
			);
			const tile = screen.getByTestId("tile");
			expect(tile).toHaveAttribute("data-art", "answer");
			expect(tile).toHaveAttribute("data-point", corner);
			const radii = {
				tl: tile.style.borderTopLeftRadius,
				tr: tile.style.borderTopRightRadius,
				br: tile.style.borderBottomRightRadius,
				bl: tile.style.borderBottomLeftRadius,
			};
			for (const [name, radius] of Object.entries(radii)) {
				expect(radius, `${corner} ${name}`).toBe(
					name === corner
						? "min(3px, var(--radius-panel, 1rem))"
						: "var(--radius-panel, 1rem)",
				);
			}
			unmount();
		}
	});

	it("points to the bottom left unless told otherwise", () => {
		render(<AnswerTile answer="xong!" testId="tile" />);
		expect(screen.getByTestId("tile")).toHaveAttribute("data-point", "bl");
	});
});

describe("PinBadge", () => {
	it("is a picture: hidden from assistive technology and marked as art", () => {
		render(<PinBadge text="12" testId="pin" />);
		const pin = screen.getByTestId("pin");
		expect(pin).toHaveAttribute("aria-hidden", "true");
		expect(pin).toHaveAttribute("data-art", "pin");
		expect(pin).toHaveTextContent("12");
	});

	it.each([
		["7", "7"],
		["12", "12"],
		["120", "120"],
		["1200", ""],
		["", ""],
		[undefined, ""],
	] as const)(
		"with the text %s shows %j (three characters at most)",
		(text, shown) => {
			render(
				<PinBadge testId="pin" {...(text === undefined ? {} : { text })} />,
			);
			expect(PIN_TEXT_MAX).toBe(3);
			expect(screen.getByTestId("pin").textContent).toBe(shown);
		},
	);

	it.each([
		[32, 48],
		[48, 48],
		[66, 66],
	])(
		"asked for %i px with a text is %i px wide, so the text is bold and 24 px at least",
		(size, head) => {
			render(<PinBadge text="12" size={size} testId="pin" />);
			const pin = screen.getByTestId("pin");
			expect(pin.style.width).toBe(`${head}px`);
			const label = pin.querySelectorAll("span")[1];
			expect(
				Number.parseFloat(label?.style.fontSize ?? ""),
			).toBeGreaterThanOrEqual(LARGE_BOLD_PX);
			expect(label?.className).toContain("font-extrabold");
		},
	);

	it("keeps the size asked for without a text", () => {
		render(<PinBadge size={32} testId="pin" />);
		const pin = screen.getByTestId("pin");
		expect(pin.style.width).toBe("32px");
		// the head and its point: a square turned 45 degrees reaches 0.707 of its side below its centre
		expect(pin.style.height).toBe("39px");
	});

	it("draws the light tone on the brand's own ground and the primary tone on a page (decision table)", () => {
		const { rerender } = render(
			<PinBadge text="12" tone="light" testId="pin" />,
		);
		let [head, label] = [...screen.getByTestId("pin").querySelectorAll("span")];
		expect(head?.style.background).toBe(LIGHT);
		expect(label?.style.color).toBe(DEEP);
		rerender(<PinBadge text="12" tone="primary" testId="pin" />);
		[head, label] = [...screen.getByTestId("pin").querySelectorAll("span")];
		expect(head?.style.background).toBe(PRIMARY);
		expect(label?.style.color).toBe(LIGHT);
		expect(screen.getByTestId("pin")).toHaveAttribute("data-tone", "primary");
		// a round head with one corner brought to a point, turned so that the point is at the bottom
		expect(head?.style.borderTopLeftRadius).toBe("50%");
		expect(head?.style.borderBottomRightRadius).toBe("3px");
		expect(head?.style.transform).toBe("rotate(45deg)");
	});
});

describe("NameTag", () => {
	it("is an outlined tag in the ink on a raised surface, with the theme's tile radius and one point", () => {
		render(
			<NameTag point="br" testId="tag">
				{"<b>Quán mẫu</b>"}
			</NameTag>,
		);
		const tag = screen.getByTestId("tag");
		expect(tag).toHaveAttribute("data-art", "tag");
		expect(tag.querySelector("b")).toBeNull();
		expect(tag.textContent).toBe("<b>Quán mẫu</b>");
		expect(tag.className).toContain("bg-surface-raised");
		expect(tag.className).toContain("text-ink");
		expect(tag.className).toContain("border-ink");
		expect(tag.style.borderBottomRightRadius).toBe(
			"min(3px, var(--radius-tile, 0.75rem))",
		);
		expect(tag.style.borderTopLeftRadius).toBe("var(--radius-tile, 0.75rem)");
		expect(tag.style.borderWidth).toBe(
			"max(1.5px, var(--outline-width, 1.5px))",
		);
	});
});
