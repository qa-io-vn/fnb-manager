import { describe, expect, it } from "vitest";
import { appCatalogs } from "../i18n/catalog";
import {
	PROGRAMME_WORDED_KEYS,
	programmeKey,
	programmeStateKey,
} from "./programme";

// Unit tests of the wording by what a programme credits (C5): equivalence partitions of the programme (with points,
// stamps only, none known) → the key read; every stamps-only variant exists in both languages with the same
// placeholders and never speaks of points (the purpose screen is the consent statement: it names only what is
// processed); decision table of a key put together from a state (a claim's, a counter claim's, a closed joining's) x
// the programme → its variant only where the state is worded by the programme; the join prompt, read only while no
// programme is known, never names points and has no variant that could never be read.

describe("the programme's wording (C5)", () => {
	it.each([
		["a programme with points", { pointsEnabled: true }, "join.purpose.intro"],
		[
			"a stamps-only programme",
			{ pointsEnabled: false },
			"join.purpose.introStamps",
		],
		["no programme known", null, "join.purpose.intro"],
	] as const)("%s reads %s", (_case, programme, key) => {
		expect(programmeKey("join.purpose.intro", programme)).toBe(key);
	});

	it.each([
		// key, programme → key read
		[
			"claim.state.matched",
			{ pointsEnabled: false },
			"claim.state.matchedStamps",
		],
		["claim.state.matched", { pointsEnabled: true }, "claim.state.matched"],
		["claim.state.matched", null, "claim.state.matched"],
		["claim.state.pending", { pointsEnabled: false }, "claim.state.pending"],
		["claim.state.rejected", { pointsEnabled: false }, "claim.state.rejected"],
		[
			"claim.result.matched.title",
			{ pointsEnabled: false },
			"claim.result.matched.titleStamps",
		],
		[
			"claim.result.queued.title",
			{ pointsEnabled: false },
			"claim.result.queued.title",
		],
		[
			"counter.result.confirmed.title",
			{ pointsEnabled: false },
			"counter.result.confirmed.titleStamps",
		],
		[
			"counter.result.awaiting_staff.title",
			{ pointsEnabled: false },
			"counter.result.awaiting_staff.title",
		],
		[
			"counterClaims.state.confirmed",
			{ pointsEnabled: false },
			"counterClaims.state.confirmedStamps",
		],
		[
			"counterClaims.state.rejected",
			{ pointsEnabled: false },
			"counterClaims.state.rejected",
		],
		[
			"join.closed.no-privacy",
			{ pointsEnabled: false },
			"join.closed.no-privacyStamps",
		],
		[
			"join.closed.no-programme",
			{ pointsEnabled: true },
			"join.closed.no-programme",
		],
		// error guessing: a state named like a property of every object is no worded key
		["constructor", { pointsEnabled: false }, "constructor"],
	] as const)("a state's key %s for %o reads %s", (key, programme, read) => {
		expect(programmeStateKey(key, programme)).toBe(read);
	});

	it("words the join prompt, read only while no programme is known, for any programme: stamps, never points", () => {
		const catalogs = appCatalogs as Readonly<
			Record<"vi" | "en", Readonly<Record<string, string>>>
		>;
		expect(catalogs.vi["wallet.notMemberBody"]).toBe(
			"Tham gia để tích dấu mỗi lần mua.",
		);
		expect(catalogs.vi["wallet.notMemberBody"]).not.toMatch(/điểm/i);
		expect(catalogs.en["wallet.notMemberBody"]).not.toMatch(/point/i);
		// a variant chosen by a programme could never be read there: it is gone
		expect(PROGRAMME_WORDED_KEYS as readonly string[]).not.toContain(
			"wallet.notMemberBody",
		);
		expect(catalogs.vi["wallet.notMemberBodyStamps"]).toBeUndefined();
		expect(catalogs.en["wallet.notMemberBodyStamps"]).toBeUndefined();
	});

	it("words a matched claim and a closed claim in stamps for a stamps-only programme", () => {
		const vi = appCatalogs.vi as Readonly<Record<string, string>>;
		const stampsOnly = { pointsEnabled: false } as const;
		expect(vi[programmeKey("claim.title", stampsOnly)]).toBe(
			vi[programmeKey("home.claim", stampsOnly)],
		);
		for (const key of [
			"claim.state.matched",
			"claim.result.matched.title",
			"counter.result.confirmed.title",
			"counterClaims.state.confirmed",
		] as const)
			expect(vi[programmeKey(key, stampsOnly)]).toBe("Đã cộng dấu");
		expect(vi[programmeKey("join.closed.no-privacy", stampsOnly)]).toContain(
			"nhận dấu từ hóa đơn",
		);
	});

	it.each(PROGRAMME_WORDED_KEYS)(
		"%s has a stamps-only variant in both languages that never names points",
		(key) => {
			const variant = programmeKey(key, { pointsEnabled: false });
			expect(variant).toBe(`${key}Stamps`);
			const catalogs = appCatalogs as Readonly<
				Record<"vi" | "en", Readonly<Record<string, string>>>
			>;
			for (const language of ["vi", "en"] as const) {
				const base = catalogs[language][key];
				const stamps = catalogs[language][variant];
				expect(base, `${language} ${key}`).toBeDefined();
				expect(stamps, `${language} ${variant}`).toBeDefined();
				const holes = (text: string | undefined) =>
					[...(text ?? "").matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
				expect(holes(stamps)).toEqual(holes(base));
			}
			expect(catalogs.vi[variant]).not.toMatch(/điểm/i);
			expect(catalogs.en[variant]).not.toMatch(/point/i);
		},
	);
});
