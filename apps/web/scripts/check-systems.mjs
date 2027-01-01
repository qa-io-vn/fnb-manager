import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { systemsReport } from "./systems-env.mjs";

/**
 * Says what the build did with its systems: the list of VITE_SYSTEMS, the single project, or neither. A deploy's log
 * then shows whether the list was taken, and whether the single project of before is one of its entries (the rule
 * that keeps that project's members signed in). It prints counts and an entry's place only, and never fails the
 * build. Two things are a warning, an annotation on GitHub Actions: a list without that project, and an entry of
 * that project whose key is not VITE_SUPABASE_PUBLISHABLE_KEY (after a key rotation the list needs the new key too).
 */
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const report = systemsReport(loadEnv("production", appRoot, "VITE_"));
const annotation =
	report.warning && process.env.GITHUB_ACTIONS ? "::warning::" : "";
console.log(`${annotation}systems check: ${report.line}`);
