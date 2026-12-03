import { mergeCatalogs } from "@fnb/zalo-mini";
import { withSharedMessages } from "@fnb/zalo-mini/react";
import loyaltyScreensEn from "../loyalty/screens/i18n/en.json";
import loyaltyScreensVi from "../loyalty/screens/i18n/vi.json";
import { english } from "./english";
import { vietnamese } from "./vietnamese";

/**
 * Every text of the app in both languages: the first-load messages (vietnamese.ts, english.ts) and the texts of the
 * till screens, which travel with their lazily loaded chunk (BillTexts in LoyaltyRoute). The tests, the harnesses and
 * the till screens read it; the app boots with boot.ts's catalogues instead (G-107).
 */
export const appCatalogs = {
	vi: mergeCatalogs(vietnamese, loyaltyScreensVi),
	en: mergeCatalogs(english, loyaltyScreensEn),
} as const;

export const catalogs = withSharedMessages(appCatalogs);
