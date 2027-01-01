import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	cachedPackText,
	forgetPacks,
	rememberedOwnerNote,
	rememberOwnerNote,
	rememberPack,
} from "../datapack/pack-cache";
import { monthlyTallyKey } from "../exports/estimate";
import { setStorageNamespace } from "../lib/storage-namespace";
import {
	defaultPreferences,
	loadPreferences,
	PREFERENCES_KEY,
	PREFERENCES_V1_KEY,
	PreferencesProvider,
	savedByTheSingleSystem,
	storedPreferencesOf,
	usePreferences,
	withActiveSystem,
} from "./preferences";
import {
	carrySingleSystemScope,
	migratePreferences,
} from "./preferences-migration";

const morning = new Date("2026-12-03T02:00:00.000Z");
const stored = () =>
	JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) ?? "null");

afterEach(() => {
	window.localStorage.clear();
	setStorageNamespace("");
});

describe("preferences v1 → v2 (design 1.4)", () => {
	it("reads v1's tenant and stores into the legacy system's scope, keeps the shared fields", () => {
		window.localStorage.setItem(
			PREFERENCES_V1_KEY,
			JSON.stringify({
				tenantId: "t1",
				storeIds: ["s1"],
				language: "en",
				csvDialect: "semicolon",
				themePreset: "7d",
			}),
		);
		migratePreferences([
			{ id: "p1", legacy: false },
			{ id: "p2", legacy: true },
		]);
		expect(stored()).toMatchObject({
			activeSystemId: "p2",
			scopes: { p2: { tenantId: "t1", storeIds: ["s1"] } },
			language: "en",
			csvDialect: "semicolon",
			themePreset: "7d",
		});
		expect(stored().tenantId).toBeUndefined();
		const loaded = loadPreferences(morning);
		expect(loaded).toMatchObject({
			activeSystemId: "p2",
			tenantId: "t1",
			storeIds: ["s1"],
			language: "en",
		});
	});

	it("falls back to the first system, and to the demo scope without systems", () => {
		window.localStorage.setItem(
			PREFERENCES_V1_KEY,
			JSON.stringify({ tenantId: "t1" }),
		);
		migratePreferences([{ id: "default", legacy: false }]);
		expect(stored().scopes).toEqual({
			default: { tenantId: "t1", storeIds: null },
		});
		window.localStorage.removeItem(PREFERENCES_KEY);
		migratePreferences([]);
		expect(stored()).toMatchObject({
			activeSystemId: null,
			scopes: { demo: { tenantId: "t1", storeIds: null } },
		});
	});

	it("does nothing without v1, and leaves v1 for an older build", () => {
		migratePreferences([{ id: "p1", legacy: true }]);
		expect(stored()).toBeNull();
		window.localStorage.setItem(PREFERENCES_V1_KEY, "{}");
		migratePreferences([{ id: "p1", legacy: true }]);
		expect(window.localStorage.getItem(PREFERENCES_V1_KEY)).toBe("{}");
	});
});

/**
 * The upgrade from the page of one system to a list (ADR-088): that page saved the active system "default" and its
 * tenant and stores under the scope "default". ISTQB: a decision table of {saved active system: default, a listed
 * id, none} × {the list: with a legacy entry, without one, the one-system build}, the boundary of the entry's place
 * (first, last), a state transition (the step happens once), and error guessing (no scope saved, an older scope of
 * the entry, preferences that are not JSON).
 */
describe("the single system's saved choices move to its listed entry", () => {
	const legacyFirst = [
		{ id: "p1", legacy: true },
		{ id: "p2", legacy: false },
	];
	const legacyLast = [
		{ id: "p2", legacy: false },
		{ id: "p1", legacy: true },
	];
	const noLegacy = [
		{ id: "p1", legacy: false },
		{ id: "p2", legacy: false },
	];
	const oneSystem = [{ id: "default", legacy: true }];
	const save = (value: Record<string, unknown>) =>
		window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(value));
	const savedOnOneSystem = {
		activeSystemId: "default",
		scopes: { default: { tenantId: "tB", storeIds: ["s2"] } },
		language: "en",
		languageChosen: true,
		csvDialect: "semicolon",
	};

	it.each([
		["first", legacyFirst],
		["last", legacyLast],
	])(
		"the entry listed %s becomes the active system and opens the saved tenant and stores, once",
		(_place, systems) => {
			save(savedOnOneSystem);
			expect(savedByTheSingleSystem(systems)).toBe(true);
			carrySingleSystemScope(systems);
			expect(stored()).toEqual({
				...savedOnOneSystem,
				activeSystemId: "p1",
				scopes: {
					default: { tenantId: "tB", storeIds: ["s2"] },
					p1: { tenantId: "tB", storeIds: ["s2"] },
				},
			});
			expect(loadPreferences(morning)).toMatchObject({
				activeSystemId: "p1",
				tenantId: "tB",
				storeIds: ["s2"],
				language: "en",
				csvDialect: "semicolon",
			});
			expect(savedByTheSingleSystem(systems)).toBe(false);
		},
	);

	it.each([
		[
			"a listed id is saved",
			{ ...savedOnOneSystem, activeSystemId: "p2" },
			legacyFirst,
		],
		[
			"no system is saved",
			{ ...savedOnOneSystem, activeSystemId: null },
			legacyFirst,
		],
		["the list has no legacy entry", savedOnOneSystem, noLegacy],
		["the build is the page of one system", savedOnOneSystem, oneSystem],
		["the build is the demo", savedOnOneSystem, []],
	])("nothing moves when %s", (_name, saved, systems) => {
		save(saved);
		const before = window.localStorage.getItem(PREFERENCES_KEY);
		expect(savedByTheSingleSystem(systems)).toBe(false);
		carrySingleSystemScope(systems);
		expect(window.localStorage.getItem(PREFERENCES_KEY)).toBe(before);
	});

	it.each([
		["nothing is saved", null],
		["the saved text is not JSON", "{not json"],
		["the saved value is a list", "[]"],
	])("nothing is written when %s", (_name, raw) => {
		if (raw !== null) window.localStorage.setItem(PREFERENCES_KEY, raw);
		expect(savedByTheSingleSystem(legacyFirst)).toBe(false);
		carrySingleSystemScope(legacyFirst);
		expect(window.localStorage.getItem(PREFERENCES_KEY)).toBe(raw);
	});

	it("the scope the device used last replaces an older one of the entry, and other systems' scopes stay", () => {
		save({
			...savedOnOneSystem,
			scopes: {
				...savedOnOneSystem.scopes,
				p1: { tenantId: "tA", storeIds: null },
				p2: { tenantId: "tZ", storeIds: ["s9"] },
			},
		});
		carrySingleSystemScope(legacyFirst);
		expect(stored().scopes).toEqual({
			default: { tenantId: "tB", storeIds: ["s2"] },
			p1: { tenantId: "tB", storeIds: ["s2"] },
			p2: { tenantId: "tZ", storeIds: ["s9"] },
		});
	});

	it("without a saved scope only the active system changes", () => {
		save({ activeSystemId: "default", themePreset: "7d" });
		carrySingleSystemScope(legacyLast);
		expect(stored()).toEqual({
			activeSystemId: "p1",
			themePreset: "7d",
			scopes: {},
		});
	});
});

describe("per-system scopes", () => {
	it("a switch saves the old system's tenant and stores and loads the new one's", () => {
		const start = {
			...defaultPreferences(morning),
			activeSystemId: "p1",
			tenantId: "t1",
			storeIds: ["s1"],
		};
		const onP2 = withActiveSystem(start, "p2");
		expect(onP2).toMatchObject({
			activeSystemId: "p2",
			tenantId: null,
			storeIds: null,
		});
		const back = withActiveSystem({ ...onP2, tenantId: "t2" }, "p1");
		expect(back).toMatchObject({ tenantId: "t1", storeIds: ["s1"] });
		expect(back.scopes.p2).toEqual({ tenantId: "t2", storeIds: null });
	});

	it("stores tenant and stores only inside the scopes", () => {
		const value = storedPreferencesOf({
			...defaultPreferences(morning),
			activeSystemId: "p1",
			tenantId: "t1",
		});
		expect(value.tenantId).toBeUndefined();
		expect(value.scopes).toEqual({ p1: { tenantId: "t1", storeIds: null } });
	});

	it("drops a scope with a malformed system id when reading", () => {
		window.localStorage.setItem(
			PREFERENCES_KEY,
			JSON.stringify({
				activeSystemId: "../x",
				scopes: { "../x": { tenantId: "t9" }, p1: { tenantId: "t1" } },
			}),
		);
		const loaded = loadPreferences(morning);
		expect(loaded.activeSystemId).toBeNull();
		expect(Object.keys(loaded.scopes)).toEqual(["p1"]);
		expect(loaded.tenantId).toBeNull();
	});

	it("the provider keeps each system's tenant across switches", () => {
		const { result } = renderHook(() => usePreferences(), {
			wrapper: PreferencesProvider,
		});
		act(() => result.current.update({ activeSystemId: "p1" }));
		act(() => result.current.update({ tenantId: "t1" }));
		act(() => result.current.update({ activeSystemId: "p2", tenantId: "t2" }));
		expect(result.current.preferences.tenantId).toBe("t2");
		act(() => result.current.update({ activeSystemId: "p1" }));
		expect(result.current.preferences.tenantId).toBe("t1");
		expect(stored().scopes).toEqual({
			p1: { tenantId: "t1", storeIds: null },
			p2: { tenantId: "t2", storeIds: null },
		});
	});
});

describe("local data per system (design 1.4: packs, notes, export tallies)", () => {
	const packA = "a".repeat(64);

	it("a pack read from one system is never offered while another is active", () => {
		setStorageNamespace("p2.");
		rememberPack(packA, "pack of p2", morning);
		expect(cachedPackText(packA, morning)).toBe("pack of p2");
		setStorageNamespace("");
		expect(cachedPackText(packA, morning)).toBeNull();
		setStorageNamespace("p3.");
		expect(cachedPackText(packA, morning)).toBeNull();
	});

	it("forgetting one system's packs keeps the other's; null forgets them all", () => {
		setStorageNamespace("");
		rememberPack(packA, "first", morning);
		setStorageNamespace("p2.");
		rememberPack(packA, "second", morning);
		forgetPacks("p2.");
		expect(cachedPackText(packA, morning)).toBeNull();
		setStorageNamespace("");
		expect(cachedPackText(packA, morning)).toBe("first");
		setStorageNamespace("p2.");
		rememberPack(packA, "second", morning);
		forgetPacks(null);
		expect(cachedPackText(packA, morning)).toBeNull();
		setStorageNamespace("");
		expect(cachedPackText(packA, morning)).toBeNull();
	});

	it("keeps the first system's keys as they were (no sign-out or loss on upgrade)", () => {
		setStorageNamespace("");
		rememberPack(packA, "x", morning);
		expect(window.localStorage.getItem(`fnb.pack.${packA}`)).not.toBeNull();
		expect(monthlyTallyKey("2026-12")).toBe("fnb.export-bytes.2026-12");
		setStorageNamespace("p2.");
		expect(monthlyTallyKey("2026-12")).toBe("fnb.export-bytes.p2.2026-12");
	});

	it("owner notes are kept per system", () => {
		setStorageNamespace("p2.");
		rememberOwnerNote("t1", "note in p2");
		setStorageNamespace("");
		expect(rememberedOwnerNote("t1")).toBe("");
		setStorageNamespace("p2.");
		expect(rememberedOwnerNote("t1")).toBe("note in p2");
	});
});
