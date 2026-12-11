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
 * as "giao diện tối sau 17:30"); without it the page follows the phone.
 *
 * `contact` is the shop's own contact, shown under a delivery refusal that tells the guest to reach the shop (the shop
 * is not taking deliveries now, the gate is busy): `zalo` an https address on zalo.me that opens the shop's chat,
 * `phone` digits with an optional leading +, `website` an https address on a named host. Each is optional and public; each is checked
 * here (src/contact.ts holds the rules, which the page applies again before drawing an address), so another scheme
 * (javascript:, data:, http:), another host for the chat, or credentials in an address fail the build. Without the
 * section, or without a field, the page shows nothing for it.
 */

import {
	CONTACT_URL_MAX,
	NO_CONTACT,
	shopPhone,
	type WebContact,
	websiteUrl,
	ZALO_CHAT_HOST,
	zaloChatUrl,
} from "../src/contact.ts";

export const WEB_MODES = ["delivery", "table", "takeaway"] as const;
export type WebMode = (typeof WEB_MODES)[number];
/** The modes this build has screens for. */
export const BUILT_MODES: readonly WebMode[] = ["delivery", "table"];
/** "HH:MM", 12:00 to 23:59: when the brand's evening (its dark palette) starts */
export const DARK_FROM_PATTERN = /^(1[2-9]|2[0-3]):[0-5][0-9]$/;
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
	/** the shop's own contact under a delivery refusal (its Zalo chat, its phone, its website); each null without one */
	readonly contact: WebContact;
}

/** Delivery only, no store named: the neutral build and a brand without the section. */
export const DEFAULT_WEB_ORDERING: WebOrdering = {
	modes: ["delivery"],
	entry: "delivery",
	stores: [],
	darkFrom: null,
	contact: NO_CONTACT,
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

const CONTACT_KEYS = ["zalo", "phone", "website"] as const;

const SHOWN_MAX = 40;

/**
 * A key or a word of the file as a build error may show it: quoted, with every character outside printable ASCII
 * written as an escape, and cut short. The error is printed to the build's log, where a line break would start a line
 * of the writer's own (a line that starts with `::` is a command to a GitHub Actions log).
 */
function shown(value: unknown): string {
	const text = JSON.stringify(String(value)).replace(
		/[^ -~]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
	return text.length > SHOWN_MAX ? `${text.slice(0, SHOWN_MAX)}...` : text;
}

/**
 * Reads and checks `contact`; absent or null (the section or a field) means none. A problem names the field, never its
 * value; an unknown key is shown quoted and cut (`shown`).
 */
function readContact(value: unknown, problems: string[]): WebContact {
	if (value === undefined || value === null) return NO_CONTACT;
	if (!isRecord(value)) {
		problems.push("contact must be an object {zalo, phone, website}");
		return NO_CONTACT;
	}
	for (const key of Object.keys(value))
		if (!(CONTACT_KEYS as readonly string[]).includes(key))
			problems.push(`contact: unknown key ${shown(key)}`);
	const field = (
		key: (typeof CONTACT_KEYS)[number],
		read: (raw: unknown) => string | null,
		rule: string,
	): string | null => {
		if (value[key] === undefined || value[key] === null) return null;
		const checked = read(value[key]);
		if (checked === null) problems.push(`contact.${key} must be ${rule}`);
		return checked;
	};
	return {
		zalo: field(
			"zalo",
			zaloChatUrl,
			`an https address on ${ZALO_CHAT_HOST} that names a chat (https://${ZALO_CHAT_HOST}/<id>, no other host, port or credentials, at most ${CONTACT_URL_MAX} characters)`,
		),
		phone: field(
			"phone",
			shopPhone,
			"8 to 15 digits with an optional leading + (no space, dot or dash; no 0 right after the +, not zeros alone)",
		),
		website: field(
			"website",
			websiteUrl,
			`an https address on a host with a name (not an IP address, not localhost), without credentials (at most ${CONTACT_URL_MAX} characters)`,
		),
	};
}

/** Reads and checks `webOrdering`; absent means the default. Every problem is reported at once. */
export function readWebOrdering(value: unknown): WebOrdering {
	if (value === undefined) return DEFAULT_WEB_ORDERING;
	const problems: string[] = [];
	if (!isRecord(value)) throw new WebOrderingError(["must be an object"]);
	for (const key of Object.keys(value))
		if (!["modes", "entry", "stores", "darkFrom", "contact"].includes(key))
			problems.push(`unknown key ${shown(key)}`);
	const modes: WebMode[] = [];
	if (!Array.isArray(value.modes) || value.modes.length === 0) {
		problems.push("modes must be a non-empty list");
	} else {
		for (const mode of value.modes) {
			if (!(WEB_MODES as readonly unknown[]).includes(mode)) {
				problems.push(`unknown mode ${shown(mode)}`);
			} else if (!BUILT_MODES.includes(mode as WebMode)) {
				problems.push(`mode ${shown(mode)} has no screens in this build yet`);
			} else if (modes.includes(mode as WebMode)) {
				problems.push(`mode ${shown(mode)} named twice`);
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
	const contact = readContact(value.contact, problems);
	if (problems.length > 0) throw new WebOrderingError(problems);
	return {
		modes,
		entry: entry as WebMode,
		stores,
		darkFrom: darkFrom as string | null,
		contact,
	};
}
