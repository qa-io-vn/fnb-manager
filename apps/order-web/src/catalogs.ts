import { orderingCatalogs, orderingHostCatalogs } from "@fnb/ordering/i18n";
import {
	type Catalog,
	type Language,
	mergeCatalogs,
} from "@fnb/zalo-mini/i18n/translate";
import en from "./i18n/en.json";
import vi from "./i18n/vi.json";

// The site's messages: the shared ones (read at build time into the brand's config, since @fnb/zalo-mini/react pulls
// Zalo's SDK), the ordering screens' and their host's, and the site's own on top (its payment words for a delivery paid
// at the door, its landing, its refusals). A brand's copy pack overrides any of them (ADR-077).

export const webCatalogs: Readonly<Record<Language, Catalog>> = { vi, en };

export function siteCatalogs(shared: {
	readonly vi: Catalog;
	readonly en: Catalog;
}): Readonly<Record<Language, Catalog>> {
	return {
		vi: mergeCatalogs(
			shared.vi,
			orderingCatalogs.vi,
			orderingHostCatalogs.vi,
			webCatalogs.vi,
		),
		en: mergeCatalogs(
			shared.en,
			orderingCatalogs.en,
			orderingHostCatalogs.en,
			webCatalogs.en,
		),
	};
}
