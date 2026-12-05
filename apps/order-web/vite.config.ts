import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { orderWebCsp } from "./vite/csp.ts";
import { orderWebConfig } from "./vite/order-web-config.ts";

const appRoot = fileURLToPath(new URL(".", import.meta.url));
const portOffset = Number(process.env.E2E_PORT_OFFSET ?? "0");

// The ordering site of one brand (design proposal 2.3): served from the root of its own origin (order.<shop domain>)
// with a hash router, so relative asset addresses work from any folder too. No service worker: an order page must
// never be served stale.
export default defineConfig({
	base: "./",
	plugins: [react(), tailwindcss(), orderWebConfig(appRoot), orderWebCsp()],
	server: { host: "127.0.0.1", port: 5781 + portOffset, strictPort: true },
	preview: { host: "127.0.0.1", port: 5782 + portOffset, strictPort: true },
	build: { target: "es2020", chunkSizeWarningLimit: 1500 },
});
