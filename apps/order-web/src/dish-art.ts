// A dish's drawing from a brand kit (vite/brand-kit.ts), matched by the dish's name: shared by the build and the page.

/** Lower case, no Vietnamese marks, đ as d, only letters and digits: "Ốc móng tay" → "oc mong tay". */
export function plainWords(text: string): string[] {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[đĐ]/g, "d")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word !== "");
}

/**
 * The drawing of a dish: the longest key that starts at a word of its name and runs over whole words ("mongtay" in
 * "oc mong tay" beats "oc"); null when none does (the platform's default then).
 */
export function dishArt(
	name: string,
	dishes: readonly { readonly key: string; readonly url: string }[],
): string | null {
	const words = plainWords(name);
	let best: { key: string; url: string } | null = null;
	for (let start = 0; start < words.length; start += 1) {
		let joined = "";
		for (let end = start; end < words.length; end += 1) {
			joined += words[end];
			const found = dishes.find((dish) => dish.key === joined);
			if (
				found !== undefined &&
				(best === null || found.key.length > best.key.length)
			)
				best = found;
		}
	}
	return best?.url ?? null;
}

/**
 * The picture a dish is shown with: its own drawing, else the kit's plain plate (`illustration/mon.svg`) when the kit
 * has one, so that a brand with a kit never falls back to the platform's mark; null without either.
 */
export function artFor(
	name: string,
	art: {
		readonly dishes: readonly { readonly key: string; readonly url: string }[];
		readonly plate: string | null;
	},
): string | null {
	return dishArt(name, art.dishes) ?? art.plate;
}
