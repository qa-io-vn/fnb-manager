/**
 * The loopback ports the journey suite adds to the counter's own (e2e/support/ports.ts): the guests' ordering site,
 * which is the table build of apps/order-web, and the web-order-session function that signs its guests in. The
 * counter itself is built and served as in the counter's suite, on the same ports, so the two suites never run at once.
 */
export const JOURNEY_SITE_PORT = 5797;
export const JOURNEY_SESSION_PORT = 5798;
export const JOURNEY_SITE_ORIGIN = `http://127.0.0.1:${JOURNEY_SITE_PORT}`;
export const JOURNEY_FILE = "seeded-journey.json";
