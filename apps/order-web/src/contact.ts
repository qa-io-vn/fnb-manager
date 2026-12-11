// The shop's own contact a brand may give its ordering site (`webOrdering.contact`: its Zalo chat, its phone, its
// website), shown under a delivery refusal that leaves the guest nowhere to go on the page (the shop is not taking
// deliveries now, the gate is busy, the device is blocked). The values are public, yet they become addresses a guest
// taps, so each has one rule, checked twice: when the site is built (vite/web-ordering.ts: a wrong value fails the
// build) and again here before an address is drawn, so nothing but an https address on its expected host or a tel:
// number ever reaches the page, whatever filled the configuration. This file imports nothing: the build's
// configuration reads it under Node (the hours a refusal tells are in shop-hours.ts).

/** the longest address taken, as written and as the browser normalises it */
export const CONTACT_URL_MAX = 200;
/**
 * digits with an optional leading +, 8 (a short hotline) to 15 (the longest international number); after a + the
 * country code never starts with 0, and a number of zeros alone is nobody's (either can only be a typing mistake)
 */
export const CONTACT_PHONE_PATTERN =
	/^(?:\+[1-9][0-9]{7,14}|(?!0+$)[0-9]{8,15})$/;
/** the one host a Zalo chat address may name */
export const ZALO_CHAT_HOST = "zalo.me";
/** printable ASCII without the backslash (a browser reads it as a slash): no space, no control or non-ASCII character */
const ADDRESS_TEXT = /^[!-[\]-~]+$/;

export interface WebContact {
	/** the shop's Zalo chat, `https://zalo.me/<id>`; null without one */
	readonly zalo: string | null;
	/** the shop's phone: digits with an optional leading +; null without one */
	readonly phone: string | null;
	/** the shop's own website, https; null without one */
	readonly website: string | null;
}

export const NO_CONTACT: WebContact = {
	zalo: null,
	phone: null,
	website: null,
};

/** An https address as the browser reads it; null for anything else (another scheme, credentials, odd characters). */
function httpsAddress(value: unknown): URL | null {
	if (
		typeof value !== "string" ||
		value.length > CONTACT_URL_MAX ||
		!value.startsWith("https://") ||
		!ADDRESS_TEXT.test(value)
	)
		return null;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	return url.protocol === "https:" &&
		url.hostname !== "" &&
		url.username === "" &&
		url.password === "" &&
		url.href.length <= CONTACT_URL_MAX
		? url
		: null;
}

/** The shop's Zalo chat: https on zalo.me itself (no other host, no port), naming a chat; normalised, or null. */
export function zaloChatUrl(value: unknown): string | null {
	const url = httpsAddress(value);
	return url !== null &&
		url.hostname === ZALO_CHAT_HOST &&
		url.port === "" &&
		url.pathname.length > 1
		? url.href
		: null;
}

/**
 * A host a guest's browser can find by name: two labels or more of letters, digits and hyphens, the last one not a
 * number. So not an IP address (as a browser reads it: `2130706433` is `127.0.0.1`), not `localhost` or another
 * single label, not a lone dot or a dot at the end: each of those ships a link that leads nowhere.
 */
function namedHost(hostname: string): boolean {
	const labels = hostname.split(".");
	return (
		labels.length >= 2 &&
		labels.every((label) => /^[a-z0-9-]+$/.test(label)) &&
		!/^[0-9]+$/.test(labels[labels.length - 1] ?? "")
	);
}

/** The shop's website: an https address on a named host, without credentials; normalised, or null. */
export function websiteUrl(value: unknown): string | null {
	const url = httpsAddress(value);
	return url !== null && namedHost(url.hostname) ? url.href : null;
}

/** The shop's phone as dialled: digits with an optional leading +; or null. */
export function shopPhone(value: unknown): string | null {
	return typeof value === "string" && CONTACT_PHONE_PATTERN.test(value)
		? value
		: null;
}

/** A phone as people read it: a Vietnamese number of ten digits as 0900 000 000, any other as written. */
export function shownContactPhone(phone: string): string {
	const national = phone.startsWith("+84") ? `0${phone.slice(3)}` : phone;
	return /^0\d{9}$/.test(national)
		? `${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}`
		: phone;
}

export interface ContactLinks {
	/** opens the shop's Zalo chat (a new tab) */
	readonly zalo: string | null;
	/** `tel:` with the number, and the number as shown */
	readonly phone: { readonly href: string; readonly shown: string } | null;
	/** the shop's website */
	readonly website: string | null;
}

/** The addresses the page may draw for a contact: each value checked again, a wrong one left out. */
export function contactLinks(
	contact: WebContact | null | undefined,
): ContactLinks {
	const phone = shopPhone(contact?.phone);
	return {
		zalo: zaloChatUrl(contact?.zalo),
		phone:
			phone === null
				? null
				: { href: `tel:${phone}`, shown: shownContactPhone(phone) },
		website: websiteUrl(contact?.website),
	};
}

/** Whether a contact gives the page anything to draw. */
export function hasContact(links: ContactLinks): boolean {
	return links.zalo !== null || links.phone !== null || links.website !== null;
}
