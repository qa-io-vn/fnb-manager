import { expect, type Page } from "@playwright/test";

// The bars at the bottom of a staff screen (design spec 7.4): the tab bar and a screen's sticky action bar. A keyboard
// user tabbing through the page must never reach a control that a bar hides (WCAG 2.4.11, focus not obscured).

const BARS = "[data-bottom-bar], .zaui-bottom-navigation";

export interface Reached {
	readonly name: string;
	readonly inBar: boolean;
	readonly obscuredBy: string | null;
}

/** Presses Tab from the top of the page and reports what each press reached and whether a bar covers it. */
export async function tabThrough(
	page: Page,
	presses: number,
): Promise<Reached[]> {
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	const reached: Reached[] = [];
	for (let press = 0; press < presses; press += 1) {
		await page.keyboard.press("Tab");
		// WebKit scrolls the focused control into view a frame after the key press: two frames let the scroll land
		await page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		);
		const now = await page.evaluate((selector) => {
			const element = document.activeElement as HTMLElement | null;
			if (element === null || element === document.body) return null;
			const box = element.getBoundingClientRect();
			const name =
				element.getAttribute("aria-label") ??
				element.textContent?.trim().slice(0, 40) ??
				element.tagName;
			const inBar = element.closest(selector) !== null;
			const covering = [...document.querySelectorAll(selector)]
				.filter((bar) => bar.getClientRects().length > 0)
				.find((bar) => {
					const rect = bar.getBoundingClientRect();
					return (
						rect.height > 0 &&
						box.bottom > rect.top &&
						box.top < rect.bottom &&
						box.right > rect.left &&
						box.left < rect.right
					);
				});
			return {
				name,
				inBar,
				obscuredBy:
					!inBar && covering !== undefined
						? (covering.getAttribute("data-bottom-bar") ?? "tab bar")
						: null,
			};
		}, BARS);
		if (now === null) break;
		reached.push(now);
	}
	return reached;
}

/**
 * The screen's action bar is the kit's: marked, counted by the shell next to the tab bar, and sitting on the tab bar
 * rather than under it or floating at a hand-made offset.
 */
export async function expectActionBarOnTabs(
	page: Page,
	testId: string,
): Promise<void> {
	const bar = page.getByTestId(testId);
	await expect(bar).toHaveAttribute("data-bottom-bar", "action");
	await expect(page.getByTestId("shell")).toHaveAttribute(
		"data-bottom-bars",
		"2",
	);
	// it sticks at the tab bar's height (--shell-bottom), not at a hand-made offset, and the tab bar never covers it
	const offsets = await page.evaluate((id) => {
		const element = document.querySelector(`[data-testid="${id}"]`);
		const tabs = document.querySelector(".zaui-bottom-navigation");
		if (element === null || tabs === null) return null;
		return {
			stuckAt: Number.parseFloat(getComputedStyle(element).bottom),
			tabs: tabs.getBoundingClientRect().height,
		};
	}, testId);
	expect(offsets).not.toBeNull();
	expect(
		Math.abs((offsets?.stuckAt ?? 0) - (offsets?.tabs ?? 0)),
	).toBeLessThanOrEqual(1);
	const barBox = await bar.boundingBox();
	const tabsBox = await page.locator(".zaui-bottom-navigation").boundingBox();
	if (barBox === null || tabsBox === null) throw new Error("no bar on screen");
	expect(barBox.y + barBox.height).toBeLessThanOrEqual(tabsBox.y + 1);
}
