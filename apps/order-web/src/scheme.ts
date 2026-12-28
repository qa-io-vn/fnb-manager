// The brand's evening (vite/web-ordering.ts `darkFrom`): from that time of the shop's day until 05:00 the page shows
// the brand's dark palette whatever the phone's setting, and its light one in the day; without it the page follows
// the phone (prefers-color-scheme). The shop's clock is Vietnam's (UTC+7, no summer time), not the phone's. A brand
// can also keep one palette all day (vite/web-ordering.ts `scheme`): then neither the hour nor the phone changes it.

export type Scheme = "light" | "dark";

const SHOP_OFFSET_MINUTES = 7 * 60;
const MORNING_MINUTES = 5 * 60;

/** Minutes since the shop's midnight at an instant. */
export function shopMinutes(at: number): number {
	const minutes = Math.floor(at / 60_000) + SHOP_OFFSET_MINUTES;
	return ((minutes % 1440) + 1440) % 1440;
}

/** The page's scheme at an instant: dark from darkFrom until 05:00, light otherwise; null follows the phone. */
export function schemeAt(darkFrom: string | null, at: number): Scheme | null {
	if (darkFrom === null) return null;
	const match = /^(\d{2}):(\d{2})$/.exec(darkFrom);
	if (match === null) return null;
	const from = Number(match[1]) * 60 + Number(match[2]);
	const now = shopMinutes(at);
	return now >= from || now < MORNING_MINUTES ? "dark" : "light";
}

/**
 * Sets the root's data-scheme now and each minute; answers the stop. `fixed` is the palette a brand keeps all day: it
 * is set once and no clock runs.
 */
export function keepScheme(
	darkFrom: string | null,
	root: HTMLElement,
	now: () => number = Date.now,
	fixed: Scheme | null = null,
): () => void {
	if (fixed !== null) {
		root.dataset.scheme = fixed;
		return () => undefined;
	}
	const apply = () => {
		const scheme = schemeAt(darkFrom, now());
		if (scheme === null) delete root.dataset.scheme;
		else root.dataset.scheme = scheme;
	};
	apply();
	if (darkFrom === null) return () => undefined;
	const timer = setInterval(apply, 60_000);
	return () => clearInterval(timer);
}
