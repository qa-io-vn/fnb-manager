// The suite's loopback ports, moved together by E2E_PORT_OFFSET so two suites (or two worktrees) can run side by side.
const offset = Number(process.env.E2E_PORT_OFFSET ?? "0");

/** the production build, served by vite preview */
export const E2E_SITE_PORT = 5782 + offset;
/** the web-order-session function, run by Deno */
export const E2E_SESSION_PORT = 5783 + offset;
/** a page of another origin that frames the site */
export const E2E_FRAMER_PORT = 5784 + offset;

export const SITE_ORIGIN = `http://127.0.0.1:${E2E_SITE_PORT}`;
export const SEEDED_FILE = "seeded.json";
