/**
 * The web ordering section of a brand's configuration (design proposal "multi-system and web ordering" 2.2a): the
 * modes the brand's ordering site serves, the one it opens on, and the public list of its stores the site may order
 * from (code and name only; a build-time list, since a visitor has no session before choosing a store). It lives in
 * the brand's generated app-config.json as `webOrdering`, beside `app` and `theme`, and is checked here as the theme
 * is checked by the app-config command: a wrong value fails the build.
 *
 * This build carries the delivery mode (phase 2D) and the table mode (2D′); takeaway comes later, so a brand that names
 * it fails the build instead of shipping a site without its screens. `darkFrom` is the brand's evening: from that time
 * of the shop's day (until 05:00) the page shows the brand's dark palette whatever the phone's setting (a kit rule such
 * as "giao diện tối sau 17:30"); without it the page follows the phone. `startIn` is the language the page opens in
 * whatever the phone's language (a shop whose menu is in one language only reads mixed otherwise); without it the page
 * follows the phone. The guest's language button stays either way. `scheme` is one palette for the whole day ("light"
 * or "dark"), whatever the hour and the phone's setting: a shop that wants its page light in the evening too. It
 * cannot stand beside `darkFrom`, which changes the palette with the hour. `sizesOnRow`: a dish sold in several sizes
 * with nothing else to choose lists its sizes on its menu row, each with its own "+", so every "+" adds at once (a
 * café whose board lists a dish once with its cups); without it "+" opens the dish's page to ask the size.
 */

export const WEB_MODES = ["delivery", "table", "takeaway"] as const;
export type WebMode = (typeof WEB_MODES)[number];
/** The modes this build has screens for. */
export const BUILT_MODES: readonly WebMode[] = ["delivery", "table"];
/** "HH:MM", 12:00 to 23:59: when the brand's evening (its dark palette) starts */
export const DARK_FROM_PATTERN = /^(1[2-9]|2[0-3]):[0-5][0-9]$/;
/** The languages a site can be told to open in. */
export const START_LANGUAGES = ["vi", "en"] as const;
export type StartLanguage = (typeof START_LANGUAGES)[number];
/** The palettes a site can be told to keep all day. */
export const FIXED_SCHEMES = ["light", "dark"] as const;
export type FixedScheme = (typeof FIXED_SCHEMES)[number];
export const STORE_CODE_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const STORE_NAME_MAX = 80;
export const STORES_MAX = 20;

export interface WebStore {
	readonly code: string;
	readonly name: string;
}

export interface WebOrdering {
	readonly modes: readonly WebMode[];
	readonly entry: WebMode;
	readonly stores: readonly WebStore[];
	/** when the page turns to the brand's dark palette ("HH:MM"), null to follow the phone */
	readonly darkFrom: string | null;
	/** the language the page opens in ("vi" or "en"), null to follow the phone */
	readonly startIn: StartLanguage | null;
	/** the palette the page keeps all day ("light" or "dark"), null for the evening rule or the phone */
	readonly scheme: FixedScheme | null;
	/** a dish of several sizes lists them on its menu row, each with its own "+" */
	readonly sizesOnRow: boolean;
}

/** Delivery only, no store named: the neutral build and a brand without the section. */
export const DEFAULT_WEB_ORDERING: WebOrdering = {
	modes: ["delivery"],
	entry: "delivery",
	stores: [],
	darkFrom: null,
	startIn: null,
	scheme: null,
	sizesOnRow: false,
};

export class WebOrderingError extends Error {
	constructor(readonly problems: readonly string[]) {
		super(`webOrdering: ${problems.join("; ")}`);
		this.name = "WebOrderingError";
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads and checks `webOrdering`; absent means the default. Every problem is reported at once. */
export function readWebOrdering(value: unknown): WebOrdering {
	if (value === undefined) return DEFAULT_WEB_ORDERING;
	const problems: string[] = [];
	if (!isRecord(value)) throw new WebOrderingError(["must be an object"]);
	for (const key of Object.keys(value))
		if (
			![
				"modes",
				"entry",
				"stores",
				"darkFrom",
				"startIn",
				"scheme",
				"sizesOnRow",
			].includes(key)
		)
			problems.push(`unknown key ${key}`);
	const modes: WebMode[] = [];
	if (!Array.isArray(value.modes) || value.modes.length === 0) {
		problems.push("modes must be a non-empty list");
	} else {
		for (const mode of value.modes) {
			if (!(WEB_MODES as readonly unknown[]).includes(mode)) {
				problems.push(`unknown mode ${String(mode)}`);
			} else if (!BUILT_MODES.includes(mode as WebMode)) {
				problems.push(`mode ${String(mode)} has no screens in this build yet`);
			} else if (modes.includes(mode as WebMode)) {
				problems.push(`mode ${String(mode)} named twice`);
			} else {
				modes.push(mode as WebMode);
			}
		}
	}
	const entry = value.entry ?? modes[0];
	if (!modes.includes(entry as WebMode))
		problems.push("entry must be one of the modes");
	const stores: WebStore[] = [];
	if (value.stores !== undefined) {
		if (!Array.isArray(value.stores)) {
			problems.push("stores must be a list");
		} else {
			if (value.stores.length > STORES_MAX)
				problems.push(`at most ${STORES_MAX} stores`);
			for (const store of value.stores) {
				if (
					!isRecord(store) ||
					typeof store.code !== "string" ||
					!STORE_CODE_PATTERN.test(store.code) ||
					typeof store.name !== "string" ||
					store.name.trim() === "" ||
					[...store.name].length > STORE_NAME_MAX ||
					Object.keys(store).some((key) => key !== "code" && key !== "name")
				) {
					problems.push(
						`a store is {code, name}: a code of 1 to 40 letters, digits, - or _, a name of 1 to ${STORE_NAME_MAX} characters`,
					);
					continue;
				}
				if (stores.some((known) => known.code === store.code))
					problems.push(`store ${store.code} named twice`);
				else stores.push({ code: store.code, name: store.name.trim() });
			}
		}
	}
	const darkFrom = value.darkFrom ?? null;
	if (
		darkFrom !== null &&
		(typeof darkFrom !== "string" || !DARK_FROM_PATTERN.test(darkFrom))
	)
		problems.push("darkFrom must be a time from 12:00 to 23:59 (HH:MM)");
	const startIn = value.startIn ?? null;
	if (
		startIn !== null &&
		!(START_LANGUAGES as readonly unknown[]).includes(startIn)
	)
		problems.push('startIn must be "vi" or "en"');
	const scheme = value.scheme ?? null;
	if (
		scheme !== null &&
		!(FIXED_SCHEMES as readonly unknown[]).includes(scheme)
	)
		problems.push('scheme must be "light" or "dark"');
	else if (scheme !== null && darkFrom !== null)
		problems.push(
			"scheme keeps one palette all day and darkFrom changes it with the hour: name one of them",
		);
	const sizesOnRow = value.sizesOnRow ?? false;
	if (typeof sizesOnRow !== "boolean")
		problems.push("sizesOnRow must be true or false");
	if (problems.length > 0) throw new WebOrderingError(problems);
	return {
		modes,
		entry: entry as WebMode,
		stores,
		darkFrom: darkFrom as string | null,
		startIn: startIn as StartLanguage | null,
		scheme: scheme as FixedScheme | null,
		sizesOnRow: sizesOnRow === true,
	};
}
