// The table suite's loopback ports (beside the delivery suite's 5782..5784), moved together by E2E_PORT_OFFSET.
const offset = Number(process.env.E2E_PORT_OFFSET ?? "0");

/** the table build, served by vite preview */
export const TABLE_SITE_PORT = 5785 + offset;
/** the web-order-session function for the table origin */
export const TABLE_SESSION_PORT = 5786 + offset;
/** a page of another origin that frames the table site */
export const TABLE_FRAMER_PORT = 5787 + offset;

export const TABLE_SITE_ORIGIN = `http://127.0.0.1:${TABLE_SITE_PORT}`;
export const TABLE_SEEDED_FILE = "seeded-table.json";
