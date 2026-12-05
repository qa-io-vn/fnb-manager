import { orderingCatalogs as screenCatalogs } from "@fnb/ordering/i18n";
import { mergeCatalogs } from "@fnb/zalo-mini";
import { withSharedMessages } from "@fnb/zalo-mini/react";
import { appCatalogs } from "../../i18n/catalog";
import en from "./en.json";
import vi from "./vi.json";

// The ordering build's messages (design spec C01 to C20), loaded only by that build: the ordering screens' own from
// @fnb/ordering, and here the member's (home tiles, stamps, offers, inbox, invoices, Tôi). They are generic: a brand's
// own words belong in its private copy pack.
export const orderingAppCatalogs = {
	vi: mergeCatalogs(screenCatalogs.vi, vi),
	en: mergeCatalogs(screenCatalogs.en, en),
} as const;

export const orderingCatalogs = withSharedMessages({
	vi: mergeCatalogs(appCatalogs.vi, orderingAppCatalogs.vi),
	en: mergeCatalogs(appCatalogs.en, orderingAppCatalogs.en),
});
