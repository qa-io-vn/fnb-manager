/**
 * Fixed loopback ports of the counter's end-to-end stack: the built app, the sign-in function, the mock Zalo and the
 * online payment function (checkout-order, the VietQR of "Thu tiền"), and a second build of the app for a synthetic
 * brand that has a copy pack (ADR-077 point 8), a third build of the app that is the deploy's neutral one (no shop name
 * built in: the top bar asks the database), and the Pages stand-in: the built counter served from a folder of a shared
 * host the way GitHub Pages serves it next to the manager app (issue #334).
 */
export const E2E_APP_PORT = 5762;
export const E2E_FUNCTION_PORT = 5767;
export const E2E_MOCK_ZALO_PORT = 5768;
export const E2E_CHECKOUT_PORT = 5769;
/** the build of the synthetic brand-3, whose staff row has a counter pack */
export const E2E_BRAND_PORT = 5771;
export const E2E_BRAND_URL = `http://127.0.0.1:${E2E_BRAND_PORT}`;
/** the neutral build (COUNTER_NEUTRAL_BRAND=1, as the public deploy builds it), served from the root of its own port */
export const E2E_NEUTRAL_PORT = 5772;
export const E2E_NEUTRAL_URL = `http://127.0.0.1:${E2E_NEUTRAL_PORT}`;
export const E2E_PAGES_PORT = 5796;
/** the folder of the stand-in repository (a project site is served at /<repository>/) and the counter's folder in it */
export const PAGES_REPOSITORY_PATH = "/fnb-manager/";
export const PAGES_COUNTER_PATH = `${PAGES_REPOSITORY_PATH}counter/`;
/**
 * a second shop's counter in a folder of the same host: another brand of the same system, so the two builds share the
 * origin's storage (two-counters.pages.spec.ts)
 */
export const PAGES_SECOND_COUNTER_PATH = `${PAGES_REPOSITORY_PATH}counter-two/`;
export const PAGES_SECOND_BRAND = "brand-2";
/**
 * a browser that carries this cookie with the value "before" is answered, in the second counter's folder, with a build
 * of before: the worker as it was shipped until the storage keys carried the brand, and a page of its own
 * (pages-site.ts). Taking the cookie away is the deploy of the build of today, at the same addresses.
 */
export const PAGES_BUILD_COOKIE = "counter_build";
export const PAGES_BUILD_OF_BEFORE = "before";
/** the mark of the page of the build of before */
export const PAGES_BEFORE_MARK = "build-of-before";
export const E2E_PAGES_ORIGIN = `http://127.0.0.1:${E2E_PAGES_PORT}`;
export const SEEDED_FILE = "seeded.json";
