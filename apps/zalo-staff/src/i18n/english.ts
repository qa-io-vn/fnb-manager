import { mergeCatalogs } from "@fnb/zalo-mini";
import loyaltyEn from "../loyalty/i18n/en.json";
import shiftEn from "../shift/i18n/en.json";
import teamEn from "../team/i18n/en.json";
import en from "./en.json";

/**
 * The staff app's own English messages. The app boots with them only when Zalo's language is English, and fetches this
 * module then (boot.ts), so they are not part of the first-load script (G-107).
 */
export const english = mergeCatalogs(en, shiftEn, loyaltyEn, teamEn);
