// A brand's display name as Cài đặt → Thương hiệu checks it before the database decides again: the column check of
// public.brands (char_length(display_name) between 1 and 80, and no [[:cntrl:]]) and, since ADR-081, the one rule of
// every display name (app.display_name_valid, the check brands_display_name_plain): one line, no bidirectional
// control, no invisible character, no < or >. The page also trims the name and refuses one of spaces only, since a
// brand keeps a name.

import {
	DISPLAY_NAME_MAX,
	type DisplayNameIssue,
	type DisplayNameReading,
	displayNameLength,
	hasRefusedCharacter,
	readDisplayName,
} from "../display-name";

export const BRAND_NAME_MAX = DISPLAY_NAME_MAX;

/** The constraint the database names when it refuses the name (the column check of public.brands). */
export const BRAND_NAME_CONSTRAINT = "brands_display_name_check";

export type BrandNameIssue = DisplayNameIssue;

export type BrandNameReading = DisplayNameReading;

/** Characters as char_length counts them: code points, not UTF-16 units. */
export function brandNameLength(text: string): number {
	return displayNameLength(text);
}

/**
 * A control character as Postgres's [[:cntrl:]] reads it (C0, DEL and C1), a bidirectional control, the two Unicode
 * line separators, which would break the one line of the top bar the same way, and the invisible characters the
 * server refuses (U+200B, U+2060 to U+2064, U+FEFF).
 */
export function hasControlCharacter(text: string): boolean {
	return hasRefusedCharacter(text);
}

export function readBrandName(text: string): BrandNameReading {
	return readDisplayName(text, false);
}

export function brandNameIssue(text: string): BrandNameIssue | null {
	return readBrandName(text).issue;
}
