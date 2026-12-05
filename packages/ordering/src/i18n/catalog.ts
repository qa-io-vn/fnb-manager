import hostEn from "../host-i18n/en.json";
import hostVi from "../host-i18n/vi.json";
import en from "./en.json";
import vi from "./vi.json";

// The ordering screens' messages (design spec C01 to C20), generic: a brand's own words belong in its private copy
// pack. Declared in package.json (fnb.catalogs) so a host app's copy pack is checked against them too.
export const orderingCatalogs = { vi, en } as const;

/**
 * The few messages of the host's own catalogue the ordering screens also use (loading, retry, back, offline, the legal
 * texts' popup). The customer Mini App has them in its catalogue already; a web ordering app without one loads these.
 */
export const orderingHostCatalogs = { vi: hostVi, en: hostEn } as const;
