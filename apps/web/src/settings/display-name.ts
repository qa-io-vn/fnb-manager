// The owner's display names of a brand and its stores (ADR-081) as the database reads them before it decides again:
// app.display_name_valid takes a text trimmed and NFC of 1 to 80 characters on one line, without control characters,
// bidirectional controls (U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), line or paragraph separators (U+2028,
// U+2029), or the markup characters < and >. A store's name may be cleared (the apps then show the iPOS name); a
// brand's may not.

export const DISPLAY_NAME_MAX = 80;

/** The constraints the database names when it refuses a display name. */
export const DISPLAY_NAME_CONSTRAINTS: readonly string[] = [
	"brands_display_name_check",
	"brands_display_name_plain",
	"stores_display_name_check",
];

/** What a SettingsWriteError of owner_set_store_name names for its 22023 (a name app.display_name_valid refuses). */
export const STORE_NAME_REFUSED = "stores_display_name_check";

export type DisplayNameIssue = "empty" | "tooLong" | "controlChars" | "markup";

export interface DisplayNameReading {
	/** the name as it would be saved: NFC, without spaces at either end; empty clears a store's name */
	readonly value: string;
	readonly issue: DisplayNameIssue | null;
}

/** Characters as char_length counts them: code points, not UTF-16 units. */
export function displayNameLength(text: string): number {
	return [...text].length;
}

function isBidirectionalControl(code: number): boolean {
	return (
		code === 0x200e ||
		code === 0x200f ||
		(code >= 0x202a && code <= 0x202e) ||
		(code >= 0x2066 && code <= 0x2069)
	);
}

/**
 * A character a display name may not hold besides < and >: a control character as Postgres's [[:cntrl:]] reads it
 * (C0, DEL and C1), a bidirectional control, or one of the two Unicode line separators.
 */
export function hasRefusedCharacter(text: string): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return true;
		if (code === 0x2028 || code === 0x2029) return true;
		if (isBidirectionalControl(code)) return true;
	}
	return false;
}

export function readDisplayName(
	text: string,
	clearable: boolean,
): DisplayNameReading {
	const value = text.normalize("NFC").trim();
	if (value === "") return { value, issue: clearable ? null : "empty" };
	if (hasRefusedCharacter(value)) return { value, issue: "controlChars" };
	if (/[<>]/.test(value)) return { value, issue: "markup" };
	if (displayNameLength(value) > DISPLAY_NAME_MAX) {
		return { value, issue: "tooLong" };
	}
	return { value, issue: null };
}
