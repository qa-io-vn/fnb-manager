import { DEMO_TENANT_ID, DEMO_TIME_ZONE } from "@fnb/demo-analytics";
import {
	buildDigestModel,
	correctionDelta,
	type DigestModel,
	type DueDigest,
	defaultRuleSet,
	recordingSource,
	renderCorrection,
	renderDigest,
} from "@fnb/notify/browser";
import {
	type AnalyticsSource,
	addDays,
	type IsoDate,
	type ReportStore,
} from "@fnb/reports";
import type { DigestRecord } from "./source";

export const DEMO_DIGEST_DAYS = 14;
export const DEMO_CORRECTED_INDEX = 2;
export const DEMO_CORRECTION_NET = 85_000;
export const DEMO_DIGEST_OWNER = "demo-owner";
export const DEMO_DIGEST_CHANNEL = "demo-dest-bot";

const RENDER = {
	channel: "zalo_bot",
	appBaseUrl: null,
	timeZone: DEMO_TIME_ZONE,
	currencyCode: "VND",
} as const;

export interface DemoDigestInput {
	readonly source: AnalyticsSource;
	readonly stores: readonly ReportStore[];
	readonly asOf: IsoDate;
	readonly now: Date;
}

function utcInstant(day: IsoDate, hoursAfterMidnight: number): string {
	return new Date(
		Date.parse(`${addDays(day, 1)}T00:00:00+07:00`) +
			hoursAfterMidnight * 3_600_000,
	).toISOString();
}

export function demoDue(
	stores: readonly ReportStore[],
	businessDate: IsoDate,
): DueDigest {
	return {
		tenantId: DEMO_TENANT_ID,
		businessDate,
		scopeKey: "0".repeat(32),
		storeIds: stores.map((store) => store.id),
		allStores: true,
		trigger: "settled",
		runAs: DEMO_DIGEST_OWNER,
		channelIds: [DEMO_DIGEST_CHANNEL],
		storeFacts: stores.map((store) => ({
			storeId: store.id,
			openingMinutes: null,
			closeAt: utcInstant(businessDate, 0),
			lastShiftClosedAt: null,
			openShifts: 0,
			settledAt: utcInstant(businessDate, 0.5),
			dayEnded: true,
		})),
	};
}

export async function demoDigestModel(
	input: DemoDigestInput,
	businessDate: IsoDate,
): Promise<DigestModel> {
	return buildDigestModel(
		{
			due: demoDue(input.stores, businessDate),
			stores: input.stores,
			rules: defaultRuleSet(),
			openAlerts: [],
			appBaseUrl: null,
			now: input.now,
		},
		recordingSource(input.source),
	);
}

function correctionOf(model: DigestModel): string | null {
	if (model.totals.net === null) return null;
	const before: DigestModel = {
		...model,
		totals: { ...model.totals, net: model.totals.net - DEMO_CORRECTION_NET },
	};
	return (
		renderCorrection(correctionDelta(before, model), model, RENDER)?.text ??
		null
	);
}

export async function buildDemoDigests(
	input: DemoDigestInput,
): Promise<DigestRecord[]> {
	const records: DigestRecord[] = [];
	for (let index = 0; index < DEMO_DIGEST_DAYS; index += 1) {
		const businessDate = addDays(input.asOf, -(index + 1));
		const model = await demoDigestModel(input, businessDate);
		const sentAt = utcInstant(businessDate, 1);
		const correction =
			index === DEMO_CORRECTED_INDEX ? correctionOf(model) : null;
		records.push({
			id: `demo-digest-${index + 1}`,
			businessDate,
			storeIds: input.stores.map((store) => store.id),
			allStores: true,
			dataState: model.dataState,
			revision: correction === null ? 0 : 1,
			builtAt: sentAt,
			net: model.totals.net,
			invoices: model.totals.invoices,
			deliveries: [
				{
					messageId: `demo-digest-message-${index + 1}`,
					channelId: DEMO_DIGEST_CHANNEL,
					kind: "digest",
					status: "sent",
					sentAt,
					body: renderDigest(model, RENDER).text,
				},
				...(correction === null
					? []
					: [
							{
								messageId: `demo-digest-correction-${index + 1}`,
								channelId: DEMO_DIGEST_CHANNEL,
								kind: "digest_correction" as const,
								status: "sent" as const,
								sentAt: utcInstant(businessDate, 7),
								body: correction,
							},
						]),
			],
		});
	}
	return records;
}
