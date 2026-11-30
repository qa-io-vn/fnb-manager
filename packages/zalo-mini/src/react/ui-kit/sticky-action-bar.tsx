import { type ReactNode, useRef } from "react";
import { useBottomBar } from "../bottom-bars";

export interface StickyActionBarProps {
	/** One primary action, usually, with a quantity stepper beside it. */
	readonly children: ReactNode;
	readonly testId?: string;
	/** Classes added to the bar's own, such as -mx-4 to reach the screen's edges from inside a padded column. */
	readonly className?: string;
}

/**
 * The bar of a screen that keeps its main action in reach: stuck to the bottom of the page, a card with a hairline on
 * top. On a flow screen it sits on the safe area; on a tab screen it sits on the shell's bars (--shell-bottom, the tab
 * bar and the strip), which already cover the safe area. It sits in the page's own flow, so it takes no padding, but it
 * tells the shell its height so that a focused control is scrolled clear of it, and it marks itself `data-bottom-bar`.
 */
export function StickyActionBar({
	children,
	testId,
	className = "",
}: StickyActionBarProps) {
	const ref = useRef<HTMLDivElement>(null);
	useBottomBar(ref, true, true);
	return (
		<div
			ref={ref}
			data-bottom-bar="action"
			data-testid={testId}
			className={`sticky z-10 flex items-center gap-3 border-t border-line bg-surface-raised px-4 pt-2 ${className}`}
			style={{
				bottom: "var(--shell-bottom, 0px)",
				paddingBottom:
					"calc(0.5rem + var(--shell-safe-bottom, var(--zaui-safe-area-inset-bottom, 0px)))",
			}}
		>
			{children}
		</div>
	);
}
