import { type CatalogSource, mergeCatalogs } from "@fnb/zalo-mini";
import { sharedCatalogs } from "@fnb/zalo-mini/react";
import { vietnamese } from "./vietnamese";

/**
 * The catalogues the app boots with: Vietnamese at once, the app's English fetched only when Zalo's language is English
 * (the staff app follows Zalo's language and never switches while open), so its English messages are not part of the
 * first-load script (G-107). The few shared messages stay held in both languages. With the loyalty screens' texts
 * (loyalty/screens/i18n, which travel with their chunk) they are the messages of catalog.ts (boot.test.ts).
 */
export const bootCatalogs: CatalogSource = {
	vi: mergeCatalogs(sharedCatalogs.vi, vietnamese),
	en: () =>
		import("./english").then(({ english }) =>
			mergeCatalogs(sharedCatalogs.en, english),
		),
};
