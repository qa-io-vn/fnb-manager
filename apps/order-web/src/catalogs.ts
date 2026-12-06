import { orderingCatalogs, orderingHostCatalogs } from "@fnb/ordering/i18n";
import {
	type Catalog,
	type Language,
	mergeCatalogs,
} from "@fnb/zalo-mini/i18n/translate";
import deliveryEn from "./delivery/i18n/en.json";
import deliveryVi from "./delivery/i18n/vi.json";
import en from "./i18n/en.json";
import vi from "./i18n/vi.json";
import tableEn from "./table/i18n/en.json";
import tableVi from "./table/i18n/vi.json";

// The site's messages: the shared ones (read at build time into the brand's config, since @fnb/zalo-mini/react pulls
// Zalo's SDK), the ordering screens' and their host's, and the site's own on top (its payment words for a delivery paid
// at the door, its landing, its refusals). A brand's copy pack overrides any of them (ADR-077).

export const webCatalogs: Readonly<Record<Language, Catalog>> = { vi, en };

/** Delivery mode's payment words (paid at the door). */
export const deliveryCatalogs: Readonly<Record<Language, Catalog>> = {
	vi: deliveryVi,
	en: deliveryEn,
};

/** Table mode's words on top (2D′): its payment words for a bill brought to the table, its screens, its refusals. */
export const tableCatalogs: Readonly<Record<Language, Catalog>> = {
	vi: tableVi,
	en: tableEn,
};

export function siteCatalogs(
	shared: {
		readonly vi: Catalog;
		readonly en: Catalog;
	},
	mode: "delivery" | "table" = "delivery",
): Readonly<Record<Language, Catalog>> {
	const merged = (language: Language) =>
		mergeCatalogs(
			shared[language],
			orderingCatalogs[language],
			orderingHostCatalogs[language],
			webCatalogs[language],
			mode === "table" ? tableCatalogs[language] : deliveryCatalogs[language],
		);
	return { vi: merged("vi"), en: merged("en") };
}
