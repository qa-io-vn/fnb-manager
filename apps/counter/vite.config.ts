import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { normalizeBasePath } from "./src/lib/base-path.ts";
import { counterConfig } from "./vite/counter-config.ts";
import { counterCsp } from "./vite/csp.ts";

const appRoot = fileURLToPath(new URL(".", import.meta.url));

// VITE_BASE_PATH is the folder the build is served from: "/" by default, "/<repository>/counter/" next to the manager app
// on GitHub Pages (.github/workflows/deploy-web.yml). It is normalised and checked, so a doubled or missing slash is
// repaired and a value the sign-in could not use fails the build.
const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);

export default defineConfig({
	base: basePath,
	plugins: [react(), tailwindcss(), counterConfig(appRoot), counterCsp()],
	server: {
		host: "127.0.0.1",
		port: 5761,
		strictPort: true,
	},
	preview: {
		host: "127.0.0.1",
		port: 5762,
		strictPort: true,
	},
	build: {
		target: "es2020",
		chunkSizeWarningLimit: 1500,
	},
});
