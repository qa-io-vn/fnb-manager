import { BottomBarsContext, useBarRegistry } from "@fnb/zalo-mini/react";
import { type ReactNode, useLayoutEffect } from "react";

/**
 * The site's side of the bars at the bottom of the screen (the basket bar, a sticky action bar): the Mini App's shell
 * does this for the Mini App, the site has no shell. It collects the bars the screens register and writes their height
 * on the document, so the page leaves room under its last row (--bottom-bars) and a toast sits above the bars instead
 * of on top of them (--bottom-clear).
 */
const SAFE = "env(safe-area-inset-bottom, 0px)";

export function SiteBottomBars({ children }: { readonly children: ReactNode }) {
	const registry = useBarRegistry();
	// a floating bar sits 8 px above the bottom of the screen, clear of a phone's home bar (the page is drawn to the
	// screen's edge: viewport-fit=cover)
	const bars =
		registry.padding > 0 ? `calc(${registry.padding + 8}px + ${SAFE})` : "0px";
	const clear =
		registry.all > 0 ? `calc(${registry.all + 8}px + ${SAFE})` : "0px";
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--shell-bottom", SAFE);
		root.style.setProperty("--bottom-bars", bars);
		root.style.setProperty("--bottom-clear", clear);
		return () => {
			root.style.removeProperty("--shell-bottom");
			root.style.removeProperty("--bottom-bars");
			root.style.removeProperty("--bottom-clear");
		};
	}, [bars, clear]);
	return (
		<BottomBarsContext.Provider value={registry.value}>
			{children}
		</BottomBarsContext.Provider>
	);
}
