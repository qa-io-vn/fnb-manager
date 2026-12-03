import type { SupabaseClient } from "@supabase/supabase-js";
import {
	anonymousClient,
	isLocalStackConfigured,
	localDate,
} from "../support/local-stack";
import {
	createNotifyFixture,
	type NotifyFixture,
} from "../support/notify-fixture";
import { expect, test } from "../support/policy-test";
import {
	type RealTenantsSnapshot,
	snapshotRealTenants,
} from "../support/real-tenants";
import {
	createSettingsFixture,
	openFixtureDatabase,
	type SettingsFixture,
	type SettingsRole,
} from "../support/settings-fixture";

// #115: every public notification function and table of Cài đặt → Cảnh báo and Bản tin, called through
// PostgREST as each login of the fixture tenant and as anon, against the owner's own destination, message
// and consent; every refused call is followed by a re-read of the rows it aimed at.

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

type Login = SettingsRole | "publisher";
type Caller = Login | "anon";

const FIXTURE_ZONE = "Asia/Ho_Chi_Minh";
const CALLERS: readonly Caller[] = [
	"owner",
	"manager",
	"store-manager",
	"staff",
	"viewer",
	"publisher",
	"anon",
];

let fixture: SettingsFixture | undefined;
let before: RealTenantsSnapshot | undefined;
let notify: NotifyFixture | undefined;
const clients: SupabaseClient[] = [];

function settings(): SettingsFixture {
	if (fixture === undefined) throw new Error("the fixture was not created");
	return fixture;
}

function dispatch(): NotifyFixture {
	if (notify === undefined)
		throw new Error("the notify fixture was not created");
	return notify;
}

test.beforeAll(async () => {
	before = await snapshotRealTenants();
	fixture = await createSettingsFixture();
	notify = await createNotifyFixture(fixture);
});

async function signOutAll(): Promise<void> {
	for (const client of clients.splice(0)) await client.auth.signOut();
}

test.afterAll(async () => {
	await signOutAll();
	await fixture?.teardown();
	await notify?.teardown();
});

async function clientAs(login: Caller): Promise<SupabaseClient> {
	let client: SupabaseClient;
	if (login === "anon") {
		return anonymousClient();
	}
	if (login === "publisher") {
		const made = await settings().addPublisher();
		client = anonymousClient();
		const { error } = await client.auth.signInWithPassword({
			email: made.email,
			password: made.password,
		});
		if (error) throw error;
	} else {
		client = await settings().clientAs(login);
	}
	clients.push(client);
	return client;
}

async function outcome(
	request: PromiseLike<{ error: { code?: string } | null }>,
): Promise<string> {
	const { error } = await request;
	return error === null ? "ok" : (error.code ?? "error");
}

async function query<T>(
	run: (sql: ReturnType<typeof openFixtureDatabase>) => Promise<T>,
): Promise<T> {
	const sql = openFixtureDatabase();
	try {
		return await run(sql);
	} finally {
		await sql.end();
	}
}

interface Targets {
	readonly ownerChannel: string;
	readonly managerChannel: string;
	readonly ownerConsent: string;
	readonly managerConsent: string;
	readonly testMessage: string;
	readonly failedDigest: string;
}

let targets: Targets | undefined;

function aimed(): Targets {
	if (targets === undefined) throw new Error("the targets were not prepared");
	return targets;
}

interface OwnerRows {
	readonly channel: {
		status: string;
		enabled: boolean;
		label: string | null;
		muted: string[];
	}[];
	readonly consents: { id: string; revoked: boolean }[];
	readonly failed: { status: string }[];
	readonly resends: number;
	readonly tests: number;
	readonly rules: number;
}

async function ownerRows(): Promise<OwnerRows> {
	const { ownerChannel, failedDigest } = aimed();
	const tenant = settings().tenantId;
	return query(async (sql) => {
		const channel = await sql<OwnerRows["channel"]>`
			select status, enabled, label, muted_rules as muted
			from public.notification_channels where id = ${ownerChannel}
		`;
		const consents = await sql<OwnerRows["consents"]>`
			select id::text, revoked_at is not null as revoked from public.consent_records
			where tenant_id = ${tenant} and purpose = 'notifications' order by id
		`;
		const failed = await sql<OwnerRows["failed"]>`
			select status from public.outbound_messages where id = ${failedDigest}
		`;
		const [counts] = await sql<
			{ resends: number; tests: number; rules: number }[]
		>`
			select
				(select count(*)::int from public.outbound_messages where resend_of = ${failedDigest}) as resends,
				(select count(*)::int from public.outbound_messages where channel_id = ${ownerChannel} and kind = 'test') as tests,
				(select count(*)::int from public.alert_rules where tenant_id = ${tenant}) as rules
		`;
		return {
			channel,
			consents,
			failed,
			resends: counts?.resends ?? -1,
			tests: counts?.tests ?? -1,
			rules: counts?.rules ?? -1,
		};
	});
}

test("through PostgREST the notification functions follow the role rules, and refused calls write nothing", async () => {
	const tenant = settings().tenantId;
	const results: Record<string, string[]> = {};
	for (const login of [
		"owner",
		"manager",
		"store-manager",
		"staff",
		"viewer",
		"publisher",
	] as const) {
		const client = await clientAs(login);
		results[login] = [
			await outcome(client.rpc("notify_overview", { p_tenant_id: tenant })),
			await outcome(
				client.from("alert_rules").insert({
					tenant_id: tenant,
					store_id: null,
					rule_key: "ticket_drop",
					enabled: false,
				}),
			),
			await outcome(
				client
					.from("notification_channels")
					.select("*")
					.eq("tenant_id", tenant),
			),
			await outcome(
				client.rpc("start_channel_link", {
					p_tenant_id: tenant,
					p_kind: "webhook",
					p_label: null,
				}),
			),
		];
	}
	expect(results).toEqual({
		owner: ["ok", "ok", "42501", "22023"],
		manager: ["ok", "42501", "42501", "22023"],
		"store-manager": ["ok", "42501", "42501", "22023"],
		staff: ["ok", "42501", "42501", "22023"],
		viewer: ["ok", "42501", "42501", "22023"],
		publisher: ["42501", "42501", "42501", "42501"],
	});
	expect(
		await outcome(
			anonymousClient().rpc("notify_overview", { p_tenant_id: tenant }),
		),
	).not.toBe("ok");
	const rows = await query(
		(sql) => sql<{ count: number }[]>`
			select count(*)::int as count from public.alert_rules where tenant_id = ${tenant}
		`,
	);
	expect(rows[0]?.count).toBe(1);
	const manager = await clientAs("manager");
	expect(
		await outcome(
			manager.from("channel_policies").insert({
				tenant_id: tenant,
				channel_kind: "zalo_bot",
				message_class: "operational",
				allowed: true,
				requires_consent: true,
				consent_purpose: "notifications",
				source_note: "e2e",
			}),
		),
	).toBe("42501");
	const owner = await clientAs("owner");
	const advertising = {
		tenant_id: tenant,
		channel_kind: "email",
		message_class: "advertising",
		allowed: true,
		window_start: "07:00",
		window_end: "22:00",
		max_per_day: 3,
		cap_window: "rolling_24h",
		critical_bypass: false,
		label: "[QC]",
		label_position: "subject",
		opt_out_text:
			"Từ chối nhận quảng cáo: bấm Hủy đăng ký, trả lời TU CHOI, hoặc gọi {hotline}.",
		sender_info_required: true,
		consent_purpose: "marketing",
		requires_consent: true,
		api_send_allowed: true,
		source_note: "e2e floor",
	};
	expect(
		await outcome(
			owner
				.from("channel_policies")
				.insert({ ...advertising, window_start: "06:00" }),
		),
	).toBe("23514");
	expect(
		await outcome(
			owner
				.from("channel_policies")
				.insert({ ...advertising, critical_bypass: true }),
		),
	).toBe("23514");
	expect(
		await outcome(
			manager.from("consent_records").insert({
				tenant_id: tenant,
				subject_type: "staff",
				subject_id: settings().logins.manager.userId,
				purpose: "notifications",
				policy_version: "ops-notifications-v1",
				channel: "web",
				granted_at: new Date().toISOString(),
				evidence: { method: "web_session" },
			}),
		),
	).toBe("42501");
	const written = await query(
		(sql) => sql<{ policies: number; consents: number }[]>`
			select
				(select count(*)::int from public.channel_policies where tenant_id = ${tenant}) as policies,
				(select count(*)::int from public.consent_records where tenant_id = ${tenant}) as consents
		`,
	);
	expect(written).toEqual([{ policies: 0, consents: 0 }]);
	await query(
		(sql) => sql`delete from public.alert_rules where tenant_id = ${tenant}`,
	);
});

test("the owner and the manager link e-mail, a digest is built for the fixture tenant and its owner's copy fails", async () => {
	const tenant = settings().tenantId;
	const owner = await clientAs("owner");
	const manager = await clientAs("manager");
	const ownerLink = await owner.rpc("start_channel_link", {
		p_tenant_id: tenant,
		p_kind: "email",
		p_label: null,
	});
	expect(ownerLink.error).toBeNull();
	const managerLink = await manager.rpc("start_channel_link", {
		p_tenant_id: tenant,
		p_kind: "email",
		p_label: null,
	});
	expect(managerLink.error).toBeNull();
	const ownerChannel = String(ownerLink.data?.channel_id ?? "");
	const managerChannel = String(managerLink.data?.channel_id ?? "");

	const today = localDate(FIXTURE_ZONE, new Date());
	const yesterday = localDate(FIXTURE_ZONE, new Date(), -1);
	expect(await dispatch().recordSyncChecks(yesterday)).toBe(2);
	const report = await dispatch().cycle({
		at: new Date(`${today}T12:00:00+07:00`),
		buildDigests: true,
		budget: { maxSends: 0 },
	});
	expect(report.get("digests_built")).toBe(1);

	const test = await owner.rpc("send_test_message", {
		p_channel_id: ownerChannel,
	});
	expect(test.error).toBeNull();
	const prepared = await query(async (sql) => {
		const [digest] = await sql<{ id: string }[]>`
			select o.id::text from public.outbound_messages o
			join public.digests d on d.id = o.digest_id
			where o.channel_id = ${ownerChannel} and o.kind = 'digest'
				and d.tenant_id = ${tenant} and d.business_date = ${yesterday}::date and d.state = 'built'
		`;
		if (digest === undefined) throw new Error("no digest message to the owner");
		// as a send that the provider refused leaves it: queued, then sending, then failed
		await sql`
			update public.outbound_messages set status = 'sending', claimed_at = now(), lease_until = now() + interval '1 minute'
			where id = ${digest.id}
		`;
		await sql`
			update public.outbound_messages set status = 'failed', last_error_code = 'e2e_refused'
			where id = ${digest.id}
		`;
		const consents = await sql<{ user_id: string; id: string }[]>`
			select subject_id::text as user_id, id::text from public.consent_records
			where tenant_id = ${tenant} and purpose = 'notifications' and revoked_at is null
		`;
		await sql`delete from app.notification_test_sends where channel_id = ${ownerChannel}`;
		return { digest: digest.id, consents };
	});
	const consentOf = (userId: string): string =>
		prepared.consents.find((row) => row.user_id === userId)?.id ?? "";
	targets = {
		ownerChannel,
		managerChannel,
		ownerConsent: consentOf(settings().logins.owner.userId),
		managerConsent: consentOf(settings().logins.manager.userId),
		testMessage: String(test.data ?? ""),
		failedDigest: prepared.digest,
	};
	expect(Object.values(targets).every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(
		true,
	);
	const rows = await ownerRows();
	expect(rows.channel).toEqual([
		{ status: "active", enabled: true, label: expect.any(String), muted: [] },
	]);
	expect(rows.failed).toEqual([{ status: "failed" }]);
	expect(rows.tests).toBe(1);
});

test("a manager can neither revoke nor re-grant a notifications consent through the table, the owner's or their own, and both stay as they were", async () => {
	const { ownerConsent, managerConsent } = aimed();
	const tenant = settings().tenantId;
	const before = await ownerRows();
	expect(before.consents.map((row) => row.revoked)).toEqual([false, false]);
	const results: Record<string, string> = {};
	for (const caller of ["manager", "store-manager", "staff", "anon"] as const) {
		const client = await clientAs(caller);
		for (const [name, id] of [
			["owner", ownerConsent],
			["own", managerConsent],
		] as const) {
			const { data, error } = await client
				.from("consent_records")
				.update({ revoked_at: new Date().toISOString() })
				.eq("id", id)
				.select("id");
			results[`${caller} revokes ${name}`] =
				error === null ? `${data?.length ?? 0} rows` : (error.code ?? "error");
		}
		results[`${caller} grants`] = await outcome(
			client.from("consent_records").insert({
				tenant_id: tenant,
				subject_type: "staff",
				subject_id: settings().logins.manager.userId,
				purpose: "notifications",
				policy_version: "ops-notifications-v1",
				channel: "web",
				granted_at: new Date().toISOString(),
				evidence: { method: "web_session" },
			}),
		);
	}
	// a restrictive policy hides every notifications consent from a browser update, so it matches no row;
	// anon holds no grant on the table at all
	expect(results).toEqual({
		"manager revokes owner": "0 rows",
		"manager revokes own": "0 rows",
		"manager grants": "42501",
		"store-manager revokes owner": "0 rows",
		"store-manager revokes own": "0 rows",
		"store-manager grants": "42501",
		"staff revokes owner": "0 rows",
		"staff revokes own": "0 rows",
		"staff grants": "42501",
		"anon revokes owner": "42501",
		"anon revokes own": "42501",
		"anon grants": "42501",
	});
	expect(await ownerRows()).toEqual(before);
});

test("every public notification function follows its role rule for every login and anon, and a refused call leaves the owner's destination, message and consent unchanged", async () => {
	const {
		ownerChannel,
		managerChannel,
		managerConsent,
		testMessage,
		failedDigest,
	} = aimed();
	const tenant = settings().tenantId;
	const owner = await clientAs("owner");
	expect(
		await outcome(
			owner.from("alert_rules").insert({
				tenant_id: tenant,
				store_id: null,
				rule_key: "ticket_drop",
				enabled: false,
			}),
		),
	).toBe("ok");
	const start = await ownerRows();
	const results: Record<string, Record<string, string>> = {};
	for (const caller of CALLERS) {
		const client = await clientAs(caller);
		await query(
			(sql) =>
				sql`delete from app.notification_test_sends where channel_id = ${ownerChannel}`,
		);
		const rules = await client.rpc("effective_alert_rules", {
			p_tenant_id: tenant,
		});
		const policies = await client.rpc("effective_channel_policies", {
			p_tenant_id: tenant,
		});
		const status = await client.rpc("notify_message_status", {
			p_message_id: testMessage,
		});
		const isOwner = caller === "owner";
		const row: Record<string, string> = {
			notify_overview: await outcome(
				client.rpc("notify_overview", { p_tenant_id: tenant }),
			),
			effective_alert_rules:
				rules.error === null
					? `ok ${
							(rules.data as { rule_key: string; source: string }[]).find(
								(rule) => rule.rule_key === "ticket_drop",
							)?.source ?? "none"
						}`
					: (rules.error.code ?? "error"),
			effective_channel_policies:
				policies.error === null
					? `ok ${(policies.data as unknown[]).length > 0 ? "rows" : "none"}`
					: (policies.error.code ?? "error"),
			notify_message_status:
				status.error === null
					? `ok ${status.data === null ? "null" : "status"}`
					: (status.error.code ?? "error"),
			send_test_message: await outcome(
				client.rpc("send_test_message", { p_channel_id: ownerChannel }),
			),
			update_destination: await outcome(
				client.rpc("update_destination", {
					p_channel_id: ownerChannel,
					p_enabled: isOwner,
					p_label: isOwner ? null : "e2e takeover",
				}),
			),
			set_my_muted_rules: await outcome(
				client.rpc("set_my_muted_rules", {
					p_channel_id: ownerChannel,
					p_muted_rules: isOwner ? [] : ["ticket_drop"],
				}),
			),
			resend_message: await outcome(
				client.rpc("resend_message", { p_message_id: failedDigest }),
			),
		};
		if (!isOwner) {
			row.remove_destination = await outcome(
				client.rpc("remove_destination", { p_channel_id: ownerChannel }),
			);
			row.stop_my_notifications = await outcome(
				client.rpc("stop_my_notifications", { p_tenant_id: tenant }),
			);
		}
		results[caller] = row;
	}
	// the owner and a manager with every store test and resend (their tenant-wide duty); only the destination's
	// member changes, mutes or removes it; a store-limited manager reads the tenant's rule override but no
	// message of another member; staff, viewer and publisher see the catalogue only; stop_my_notifications
	// only ever stops the caller's own; anon holds no grant on any of them
	const refused = {
		send_test_message: "42501",
		update_destination: "42501",
		set_my_muted_rules: "42501",
		resend_message: "42501",
		remove_destination: "42501",
	};
	const member = {
		notify_overview: "ok",
		effective_channel_policies: "ok rows",
		notify_message_status: "ok null",
		...refused,
		stop_my_notifications: "ok",
	};
	expect(results).toEqual({
		owner: {
			notify_overview: "ok",
			effective_alert_rules: "ok tenant",
			effective_channel_policies: "ok rows",
			notify_message_status: "ok status",
			send_test_message: "ok",
			update_destination: "ok",
			set_my_muted_rules: "ok",
			resend_message: "ok",
		},
		manager: {
			...member,
			effective_alert_rules: "ok tenant",
			notify_message_status: "ok status",
			send_test_message: "ok",
			resend_message: "ok",
		},
		"store-manager": { ...member, effective_alert_rules: "ok tenant" },
		staff: { ...member, effective_alert_rules: "ok catalogue" },
		viewer: { ...member, effective_alert_rules: "ok catalogue" },
		publisher: {
			...member,
			notify_overview: "42501",
			effective_alert_rules: "ok catalogue",
		},
		anon: {
			notify_overview: "42501",
			effective_alert_rules: "42501",
			effective_channel_policies: "42501",
			notify_message_status: "42501",
			...refused,
			stop_my_notifications: "42501",
		},
	});
	const after = await ownerRows();
	expect(after.channel).toEqual(start.channel);
	expect(after.failed).toEqual([{ status: "failed" }]);
	expect(after.resends).toBe(2);
	expect(after.tests).toBe(start.tests + 2);
	expect(after.rules).toBe(1);
	// the manager's own stop revoked the manager's consent and disabled their destination, nothing of the owner's
	expect(after.consents).toEqual(
		start.consents.map((row) => ({
			...row,
			revoked: row.id === managerConsent,
		})),
	);
	const managerRows = await query(
		(sql) => sql<{ status: string; enabled: boolean }[]>`
			select status, enabled from public.notification_channels where id = ${managerChannel}
		`,
	);
	expect(managerRows).toEqual([
		{ status: "disabled", enabled: expect.any(Boolean) },
	]);
});

test("the owner then removes their destination and stops their own notifications, and only their rows change", async () => {
	const { ownerChannel, managerChannel, ownerConsent } = aimed();
	const tenant = settings().tenantId;
	const owner = await clientAs("owner");
	expect(
		await outcome(
			owner.rpc("remove_destination", { p_channel_id: ownerChannel }),
		),
	).toBe("ok");
	expect(
		await outcome(owner.rpc("stop_my_notifications", { p_tenant_id: tenant })),
	).toBe("ok");
	const left = await query(
		(sql) => sql<{ id: string; revoked: boolean }[]>`
			select id::text, revoked_at is not null as revoked from public.consent_records
			where id = ${ownerConsent}
		`,
	);
	expect(left).toEqual([{ id: ownerConsent, revoked: true }]);
	const channels = await query(
		(sql) => sql<{ id: string; status: string }[]>`
			select id::text, status from public.notification_channels where tenant_id = ${tenant} order by id
		`,
	);
	expect(channels).toEqual([{ id: managerChannel, status: "disabled" }]);
});

test("teardown leaves no fixture tenant or login and every real tenant's rows and logins are as they were", async () => {
	if (before === undefined) throw new Error("no snapshot was taken");
	await signOutAll();
	await settings().teardown();
	await dispatch().teardown();
	expect(await snapshotRealTenants(before)).toEqual(before);
});
