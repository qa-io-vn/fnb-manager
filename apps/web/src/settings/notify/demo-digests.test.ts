// Test design (ISTQB, #108, FR-NOT-19 "digest equals Ngày"): the demo Bản tin is built by the digest builder of
// @fnb/notify over the demo engine, as the demo owner, so each digest's net revenue and invoices equal the demo Ngày
// for the same day and stores. Equivalence over the 14 days (each day is its own class: weekdays, weekends and any
// holiday in the window), boundary values at the newest (yesterday) and oldest (14 days back) day, and the one
// correction at its fixed index. Negative and security cases: no other day carries a correction, the text bodies are
// plain text with no markup, no day outside the window and no store outside the demo appears.
import {
	createDemoAnalyticsSource,
	DemoDayCache,
	demoStores,
} from "@fnb/demo-analytics";
import { compareDigestWithNgay } from "@fnb/notify/browser";
import {
	addDays,
	dayReport,
	periodContaining,
	type ReportStore,
	runReport,
} from "@fnb/reports";
import { beforeAll, describe, expect, it } from "vitest";
import {
	buildDemoDigests,
	DEMO_CORRECTED_INDEX,
	DEMO_DIGEST_DAYS,
	demoDigestModel,
} from "./demo-digests";
import type { DigestRecord } from "./source";

const NOW = new Date("2026-11-04T05:30:00.000Z");

function setting() {
	const days = new DemoDayCache({ now: () => NOW });
	const asOf = days.asOf();
	const stores: ReportStore[] = demoStores(asOf).map((store) => ({
		id: store.id,
		name: store.name,
		timeZone: store.timeZone,
		businessDayStartMinutes: store.businessDayStartMinutes,
	}));
	const source = createDemoAnalyticsSource({ now: () => NOW, days });
	return { asOf, stores, source, input: { source, stores, asOf, now: NOW } };
}

describe("the demo digests built from the demo engine", () => {
	const context = setting();
	let digests: DigestRecord[] = [];

	beforeAll(async () => {
		digests = await buildDemoDigests(context.input);
	}, 120_000);

	it("covers the 14 business days before the demo's today, newest first, for every demo store", () => {
		expect(digests).toHaveLength(DEMO_DIGEST_DAYS);
		expect(digests.map((row) => row.businessDate)).toEqual(
			Array.from({ length: DEMO_DIGEST_DAYS }, (_, index) =>
				addDays(context.asOf, -(index + 1)),
			),
		);
		for (const row of digests) {
			expect(row.storeIds).toEqual(context.stores.map((store) => store.id));
			expect(row.net).not.toBeNull();
			expect(row.invoices).not.toBeNull();
		}
	});

	it("equals the demo Ngày headline for the same day and stores, every day", async () => {
		for (const row of digests) {
			const model = await demoDigestModel(context.input, row.businessDate);
			const cards = await runReport(
				dayReport,
				{
					tenantId: "demo-tenant",
					stores: context.stores,
					allStoresSelected: true,
					period: periodContaining("day", row.businessDate, context.asOf),
					sample: true,
				},
				context.source,
			);
			const comparison = compareDigestWithNgay(model, cards);
			expect(comparison.differing, row.businessDate).toEqual([]);
			expect(comparison.equal).toBe(true);
			expect(comparison.fields).toBeGreaterThan(0);
			expect(model.totals.net).toBe(row.net);
			expect(model.totals.invoices).toBe(row.invoices);
		}
	}, 120_000);

	it("carries exactly one correction, on its fixed day, sent after the digest", () => {
		const corrected = digests.filter((row) => row.revision === 1);
		expect(corrected.map((row) => row.id)).toEqual([
			`demo-digest-${DEMO_CORRECTED_INDEX + 1}`,
		]);
		const [digest, correction] = corrected[0]?.deliveries ?? [];
		expect(correction?.kind).toBe("digest_correction");
		expect(correction?.body).toMatch(/^Cập nhật bản tin ngày /);
		expect((correction?.sentAt ?? "") > (digest?.sentAt ?? "")).toBe(true);
		for (const row of digests.filter((entry) => entry.revision === 0)) {
			expect(row.deliveries).toHaveLength(1);
		}
	});

	it("sends plain-text bodies with the day's net revenue and no markup", () => {
		for (const row of digests) {
			const body = row.deliveries[0]?.body ?? "";
			expect(body).toContain("Doanh thu thuần");
			expect(body).not.toMatch(/<[a-z!/]/i);
		}
	});
});
