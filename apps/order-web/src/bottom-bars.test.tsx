import { FloatingBar } from "@fnb/zalo-mini/ui-kit";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteBottomBars } from "./bottom-bars";

// The site tells a toast and the page how tall the bars at the bottom are. State transitions: no bar → a bar → no bar.

const root = () => document.documentElement.style;

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function Page({ bar }: { readonly bar: boolean }) {
	return (
		<SiteBottomBars>
			<FloatingBar kind="cart" testId="bar" show={bar}>
				<span>basket</span>
			</FloatingBar>
		</SiteBottomBars>
	);
}

describe("SiteBottomBars", () => {
	it("leaves no room without a bar", () => {
		render(<Page bar={false} />);
		expect(root().getPropertyValue("--bottom-clear")).toBe("0px");
		expect(root().getPropertyValue("--bottom-bars")).toBe("0px");
	});
	it("clears a bar's height and the gap under it, and gives the room back when the bar goes", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
			height: 56,
		} as DOMRect);
		const page = render(<Page bar={true} />);
		const room = "calc(64px + env(safe-area-inset-bottom, 0px))";
		expect(root().getPropertyValue("--bottom-clear")).toBe(room);
		expect(root().getPropertyValue("--bottom-bars")).toBe(room);
		// the bar itself stands above the phone's home bar
		expect(root().getPropertyValue("--shell-bottom")).toBe(
			"env(safe-area-inset-bottom, 0px)",
		);
		page.rerender(<Page bar={false} />);
		expect(root().getPropertyValue("--bottom-clear")).toBe("0px");
	});
	it("removes what it wrote when the site goes", () => {
		const page = render(<Page bar={false} />);
		page.unmount();
		expect(root().getPropertyValue("--bottom-clear")).toBe("");
	});
});
