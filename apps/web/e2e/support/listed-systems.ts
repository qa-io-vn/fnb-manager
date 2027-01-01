/**
 * Two invented systems for the `listed` Playwright project: the page is built over this list beside the two
 * single-system variables, as deploy-web.yml builds it, and the specs answer every request to the two addresses
 * themselves (nothing listens on these loopback ports, and no request leaves the browser). The second entry is the
 * single project of before the list, so the list also proves that its place in the list does not matter.
 */
export interface ListedSystem {
	readonly id: string;
	readonly label: string;
	readonly url: string;
	readonly publishableKey: string;
}

export const SYSTEM_TWO: ListedSystem = {
	id: "p2",
	label: "System 2",
	url: "http://127.0.0.1:47632",
	publishableKey: "sb_publishable_AbCdEfGh12345678two",
};

/** The single project of VITE_SUPABASE_URL, listed last under an id of its own. */
export const SYSTEM_ONE: ListedSystem = {
	id: "p1",
	label: "System 1",
	url: "http://127.0.0.1:47631",
	publishableKey: "sb_publishable_AbCdEfGh12345678one",
};

export const LISTED_SYSTEMS: readonly ListedSystem[] = [SYSTEM_TWO, SYSTEM_ONE];

/** The environment of the build under test. */
export const listedEnv = {
	VITE_SUPABASE_URL: SYSTEM_ONE.url,
	VITE_SUPABASE_PUBLISHABLE_KEY: SYSTEM_ONE.publishableKey,
	VITE_SYSTEMS: JSON.stringify(LISTED_SYSTEMS),
};
