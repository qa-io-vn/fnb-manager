import { join } from "node:path";
import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import { loadCounterConfig } from "../../vite/counter-config";

// The counter's copy pack of a synthetic brand, read the way a build reads it (counter-config.ts), for the component
// tests: invented wording only, never a real brand's.

const appRoot = join(import.meta.dirname, "..", "..");

/** The synthetic brand-3's pack; the tests that need a brand with a voice use it. */
export function syntheticPack(brand = "brand-3"): BrandCopy {
	const copy = loadCounterConfig({ VITE_BRAND_KEY: brand }, appRoot).copy;
	if (copy === null) throw new Error(`${brand} has no counter pack`);
	return copy;
}
