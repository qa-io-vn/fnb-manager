/**
 * Fixed loopback ports of the counter's end-to-end stack: the built app, the sign-in function, the mock Zalo and the
 * online payment function (checkout-order, the VietQR of "Thu tiền"), and a second build of the app for a synthetic
 * brand that has a copy pack (ADR-077 point 8).
 */
export const E2E_APP_PORT = 5762;
export const E2E_FUNCTION_PORT = 5767;
export const E2E_MOCK_ZALO_PORT = 5768;
export const E2E_CHECKOUT_PORT = 5769;
/** the build of the synthetic brand-3, whose staff row has a counter pack */
export const E2E_BRAND_PORT = 5771;
export const E2E_BRAND_URL = `http://127.0.0.1:${E2E_BRAND_PORT}`;
export const SEEDED_FILE = "seeded.json";
