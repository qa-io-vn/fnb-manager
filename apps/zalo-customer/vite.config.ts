import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { miniApp } from "@fnb/zalo-mini/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const appRoot = fileURLToPath(new URL(".", import.meta.url));

/**
 * The version "Thông tin người bán" shows (the Mini App agreement 5.5(a)): VITE_APP_VERSION when the deploy sets one,
 * else the package's version with the commit it was built from, so a Development upload can be told from the next.
 */
function appVersion(): string {
	const given = process.env.VITE_APP_VERSION?.trim();
	if (given) return given;
	const { version } = JSON.parse(
		readFileSync(new URL("./package.json", import.meta.url), "utf8"),
	) as { readonly version: string };
	try {
		const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
			cwd: appRoot,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		return /^[0-9a-f]{4,40}$/.test(commit) ? `${version}+${commit}` : version;
	} catch {
		return version;
	}
}

export default defineConfig({
	define: {
		"import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion()),
	},
	plugins: [
		react(),
		tailwindcss(),
		...miniApp({
			kind: "customer",
			developmentOnlyMarkers: ["phone-probe", "kit-probe"],
			// test ids only the ordering screens hold: a build without VITE_ORDERING=on that holds one fails
			orderingOnlyMarkers: [
				"ordering-menu",
				"checkout-submit",
				"active-order-strip",
				"pay-step",
				"company-invoice-form",
				"inbox-marketing-card",
			],
			// the ordering screens' messages: a build without the flag leaves the brand's words for them out of its copy pack
			orderingCatalogs: [
				"src/ordering/i18n",
				"../../packages/ordering/src/i18n",
			],
			appRoot,
		}),
	],
	server: {
		host: "127.0.0.1",
		port: 5751,
		strictPort: true,
	},
	preview: {
		host: "127.0.0.1",
		port: 5754,
		strictPort: true,
	},
});
