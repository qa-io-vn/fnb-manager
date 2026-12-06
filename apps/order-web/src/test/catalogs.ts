import sharedEn from "../../../../packages/zalo-mini/src/i18n/messages/en.json";
import sharedVi from "../../../../packages/zalo-mini/src/i18n/messages/vi.json";
import { siteCatalogs } from "../catalogs";

/** The site's merged catalogs as a build has them. */
export const testCatalogs = siteCatalogs({ vi: sharedVi, en: sharedEn });

/** A table build's merged catalogs. */
export const testTableCatalogs = siteCatalogs(
	{ vi: sharedVi, en: sharedEn },
	"table",
);
