import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
	viteConfig,
	defineConfig({
		test: {
			environment: "jsdom",
			include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
			setupFiles: ["src/test/setup.ts"],
			css: false,
			// userEvent typing is slow on shared CI runners: a long form test went past the 5 s default there
			testTimeout: 20_000,
			env: {
				VITE_SUPABASE_URL: "",
				VITE_SUPABASE_PUBLISHABLE_KEY: "",
			},
		},
	}),
);
