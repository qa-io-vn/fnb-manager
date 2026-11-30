import { DemoSettingsStore } from "@fnb/demo-analytics";
import { describe, expect, it } from "vitest";
import { createDemoSettingsSource } from "../demo-settings-source";
import {
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	SettingsWriteError,
	writeCodeOf,
} from "../source";
import { DEMO_BRAND_ID, DEMO_BRAND_KEY, DEMO_BRAND_NAME } from "./demo-brands";

// Test design (ISTQB) of the demo's Thương hiệu, which runs with synthetic data and no network:
// - state transitions of the demo brand's menu: empty → imported (counts of the demo catalogue) → a second import
//   refused already_imported, the state kept for the session of one store and not of another;
// - equivalence partitions of a rename: valid (saved, with "you" as the author), invalid (empty, too long, a control
//   character, untrimmed: refused as the column check would), an unknown brand (forbidden);
// - the import's inputs: a store not of the brand (22023, named), an unknown brand (forbidden), the preview of a
//   store that does not exist (forbidden).

const TENANT = "demo-tenant";

function demo() {
	const store = new DemoSettingsStore();
	return { store, source: createDemoSettingsSource(store) };
}

describe("the demo's brands", () => {
	it("lists one synthetic brand of every demo store, with an empty menu", async () => {
		const { store, source } = demo();
		const [brand, ...rest] = await source.brands(TENANT);
		expect(rest).toEqual([]);
		expect(brand).toMatchObject({
			brandId: DEMO_BRAND_ID,
			brandKey: DEMO_BRAND_KEY,
			displayName: DEMO_BRAND_NAME,
			menu: { kind: "empty" },
			audit: null,
		});
		expect(brand?.storeIds).toEqual(
			store.storeProfiles().map((profile) => profile.storeId),
		);
	});

	it("keeps a valid name for the session, by you, and only in this session's store", async () => {
		const { source } = demo();
		const saved = await source.updateBrandName(
			TENANT,
			DEMO_BRAND_ID,
			"Brand One",
		);
		expect(saved.displayName).toBe("Brand One");
		expect(saved.audit?.author).toEqual({ kind: "you" });
		expect((await source.brands(TENANT))[0]?.displayName).toBe("Brand One");
		expect((await demo().source.brands(TENANT))[0]?.displayName).toBe(
			DEMO_BRAND_NAME,
		);
	});

	it.each([[""], ["   "], ["a".repeat(81)], ["Brand\nOne"], [" Brand One "]])(
		"refuses the name %j as the column check would",
		async (name) => {
			const { source } = demo();
			const error = (await source
				.updateBrandName(TENANT, DEMO_BRAND_ID, name)
				.catch((caught: unknown) => caught)) as SettingsWriteError;
			expect(error).toBeInstanceOf(SettingsWriteError);
			expect([error.code, error.constraint]).toEqual([
				"invalid",
				"brands_display_name_check",
			]);
			expect((await source.brands(TENANT))[0]?.displayName).toBe(
				DEMO_BRAND_NAME,
			);
		},
	);

	it("refuses an unknown brand as forbidden", async () => {
		const { source } = demo();
		await expect(
			source.updateBrandName(TENANT, "other-brand", "Brand One"),
		).rejects.toSatisfy((error) => writeCodeOf(error) === "forbidden");
		await expect(
			source.importBrandMenu(TENANT, "other-brand", "MOCK-S1"),
		).rejects.toSatisfy((error) => writeCodeOf(error) === "forbidden");
	});

	it("previews the demo catalogue for a demo store and refuses a store that does not exist", async () => {
		const { source } = demo();
		const preview = await source.menuImportPreview(TENANT, "MOCK-S1");
		expect(preview.sizes).toBeGreaterThan(0);
		expect(preview.items).toBeGreaterThan(0);
		expect(preview.items).toBeLessThanOrEqual(preview.sizes);
		await expect(source.menuImportPreview(TENANT, "MOCK-S9")).rejects.toSatisfy(
			(error) => writeCodeOf(error) === "forbidden",
		);
	});

	it("imports once, then refuses as already imported, and shows the import in the brand's state", async () => {
		const { source } = demo();
		const preview = await source.menuImportPreview(TENANT, "MOCK-S2");
		const first = await source.importBrandMenu(
			TENANT,
			DEMO_BRAND_ID,
			"MOCK-S2",
		);
		expect(first.state).toBe("imported");
		if (first.state !== "imported") return;
		expect(first.counts).toMatchObject({
			categories: preview.categories,
			items: preview.items,
			sizes: preview.sizes,
		});
		const [brand] = await source.brands(TENANT);
		expect(brand?.menu).toMatchObject({ kind: "imported", storeId: "MOCK-S2" });
		expect(
			await source.importBrandMenu(TENANT, DEMO_BRAND_ID, "MOCK-S1"),
		).toEqual({ state: "refused", refusal: "already_imported" });
	});

	it("refuses a store that is not one of the brand's with the named 22023", async () => {
		const { source } = demo();
		const error = (await source
			.importBrandMenu(TENANT, DEMO_BRAND_ID, "MOCK-S9")
			.catch((caught: unknown) => caught)) as SettingsWriteError;
		expect([error.code, error.constraint]).toEqual([
			"invalid",
			MENU_IMPORT_STORE_NOT_IN_BRAND,
		]);
		expect((await source.brands(TENANT))[0]?.menu).toEqual({ kind: "empty" });
	});
});
