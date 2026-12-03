import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	DEMO_ALERT_RULE_CATALOG,
	DEMO_GLOBAL_CHANNEL_POLICIES,
} from "../../src/index.js";
import { openConnection, type SqlConnection } from "./harness.js";

const CATALOGUE_SQL = `
select rule_key, category, delivery, default_enabled,
       default_severity::text as default_severity,
       default_roles::text[] as default_roles,
       default_params, params_schema,
       extract(epoch from default_cooldown)::float8 / 3600 as default_cooldown_hours,
       extract(epoch from remind_every)::float8 / 3600 as remind_every_hours,
       notify_on_resolve, store_scoped, sort_order
  from public.alert_rule_catalog
 order by sort_order, rule_key`;

const POLICIES_SQL = `
select channel_kind::text as channel_kind, message_class::text as message_class,
       allowed, left(window_start::text, 5) as window_start,
       left(window_end::text, 5) as window_end, max_per_day, cap_window,
       max_per_week, max_per_month, critical_bypass, label, label_position,
       opt_out_text, sender_info_required, consent_purpose::text as consent_purpose,
       requires_consent,
       extract(epoch from interaction_window)::float8 / 3600 as interaction_window_hours,
       api_send_allowed, source_note
  from public.channel_policies
 where tenant_id is null
 order by channel_kind::text, message_class::text`;

const roles = (value: unknown): string[] =>
	Array.isArray(value)
		? value.map(String)
		: String(value).replace(/[{}]/g, "").split(",").filter(Boolean);

const policyKey = (row: { channelKind: unknown; messageClass: unknown }) =>
	`${String(row.channelKind)}/${String(row.messageClass)}`;

const byKey = <T extends { channelKind: unknown; messageClass: unknown }>(
	rows: readonly T[],
): T[] =>
	[...rows].sort((left, right) =>
		policyKey(left) < policyKey(right) ? -1 : 1,
	);

const json = (value: unknown): unknown =>
	typeof value === "string" ? JSON.parse(value) : value;

const numberOrNull = (value: unknown): number | null =>
	value === null || value === undefined ? null : Number(value);

describe("the demo notification catalogue equals the migrations", () => {
	let connection: SqlConnection | null = null;

	beforeAll(async () => {
		connection = await openConnection();
	}, 600_000);

	afterAll(async () => {
		await connection?.close();
	});

	function active(): SqlConnection {
		if (connection === null)
			throw new Error("the parity database did not open");
		return connection;
	}

	it("has the rows of public.alert_rule_catalog, row by row and in sort order", async () => {
		const rows = await active().rows(CATALOGUE_SQL);
		const sql = rows.map((row) => ({
			ruleKey: row.rule_key,
			category: row.category,
			delivery: row.delivery,
			defaultEnabled: row.default_enabled,
			defaultSeverity: row.default_severity,
			defaultRoles: roles(row.default_roles),
			defaultParams: json(row.default_params),
			paramsSchema: json(row.params_schema),
			defaultCooldownHours: Number(row.default_cooldown_hours),
			remindEveryHours: numberOrNull(row.remind_every_hours),
			notifyOnResolve: row.notify_on_resolve,
			storeScoped: row.store_scoped,
			sortOrder: Number(row.sort_order),
		}));
		expect(sql.length).toBeGreaterThan(0);
		expect(DEMO_ALERT_RULE_CATALOG.map((row) => row.ruleKey)).toEqual(
			sql.map((row) => row.ruleKey),
		);
		expect([...DEMO_ALERT_RULE_CATALOG]).toEqual(sql);
	});

	it("has the global rows of public.channel_policies and no tenant row", async () => {
		const rows = await active().rows(POLICIES_SQL);
		const sql = rows.map((row) => ({
			channelKind: row.channel_kind,
			messageClass: row.message_class,
			allowed: row.allowed,
			windowStart: row.window_start ?? null,
			windowEnd: row.window_end ?? null,
			maxPerDay: numberOrNull(row.max_per_day),
			capWindow: row.cap_window,
			maxPerWeek: numberOrNull(row.max_per_week),
			maxPerMonth: numberOrNull(row.max_per_month),
			criticalBypass: row.critical_bypass,
			label: row.label ?? null,
			labelPosition: row.label_position ?? null,
			optOutText: row.opt_out_text ?? null,
			senderInfoRequired: row.sender_info_required,
			consentPurpose: row.consent_purpose ?? null,
			requiresConsent: row.requires_consent,
			interactionWindowHours: numberOrNull(row.interaction_window_hours),
			apiSendAllowed: row.api_send_allowed,
			sourceNote: row.source_note,
		}));
		expect(sql.length).toBeGreaterThan(0);
		expect(byKey(DEMO_GLOBAL_CHANNEL_POLICIES)).toEqual(byKey(sql));
	});

	it("keeps the advertising floors of the migrations in the demo: consent, no critical bypass, no send before 07:00", () => {
		for (const policy of DEMO_GLOBAL_CHANNEL_POLICIES) {
			if (policy.messageClass !== "advertising" || !policy.allowed) continue;
			expect(policy.requiresConsent).toBe(true);
			expect(policy.criticalBypass).toBe(false);
			expect(policy.windowStart !== null && policy.windowStart >= "07:00").toBe(
				true,
			);
		}
	});
});
