// A brand's display name as Cài đặt → Thương hiệu checks it before the database decides again: the column check of
// public.brands (char_length(display_name) between 1 and 80, and no [[:cntrl:]]). The page also trims the name and
// refuses one of spaces only, so what it saves is what the counter's top bar can show on one line.

export const BRAND_NAME_MAX = 80;

/** The constraint the database names when it refuses the name (the column check of public.brands). */
export const BRAND_NAME_CONSTRAINT = "brands_display_name_check";

export type BrandNameIssue = "empty" | "tooLong" | "controlChars";

export interface BrandNameReading {
	/** the name as it would be saved: NFC, without spaces at either end */
	readonly value: string;
	readonly issue: BrandNameIssue | null;
}

/** Characters as char_length counts them: code points, not UTF-16 units. */
export function brandNameLength(text: string): number {
	return [...text].length;
}

/**
 * A control character as Postgres's [[:cntrl:]] reads it (C0, DEL and C1), and the two Unicode line separators, which
 * would break the one line of the top bar the same way.
 */
export function hasControlCharacter(text: string): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return true;
		if (code === 0x2028 || code === 0x2029) return true;
	}
	return false;
}

export function readBrandName(text: string): BrandNameReading {
	const value = text.normalize("NFC").trim();
	if (value === "") return { value, issue: "empty" };
	if (hasControlCharacter(value)) return { value, issue: "controlChars" };
	if (brandNameLength(value) > BRAND_NAME_MAX) {
		return { value, issue: "tooLong" };
	}
	return { value, issue: null };
}

export function brandNameIssue(text: string): BrandNameIssue | null {
	return readBrandName(text).issue;
}
