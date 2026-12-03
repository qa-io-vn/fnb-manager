// fnb loyalty launch-check on the local stack (#282): the command's real query path, which the unit tests stub: the
// tenant found by slug and by brand key, app.loyalty_launch_check read as the DB-URL role with the uuid cast, and the
// driver's types for ready and missing. Techniques: state transition of a synthetic tenant from red (nothing decided,
// two active stores without a rail or a configured e-invoice status) to green (the decisions stored, a decided
// programme, both texts published, a rail and a configured status for each active store); equivalence partitions of
// the target (--tenant, --brand); and error guessing on identifiers in CI output (the slug never printed with CI set).
import { randomBytes } from "node:crypto";
import { createPostgresClient } from "@fnb/sync/postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { capture } from "../support/capture.js";

const DATABASE_URL = process.env.DATABASE_URL;

async function fnb(
	argv: readonly string[],
	extra: Readonly<Record<string, string>> = {},
) {
	const out = capture();
	const code = await runCli(
		["loyalty", "launch-check", ...argv],
		{ DATABASE_URL: DATABASE_URL ?? "", ...extra },
		{ streams: out.streams, loadEnvFile: false },
	);
	return { code, stdout: out.stdout(), stderr: out.stderr() };
}

describe.skipIf(!DATABASE_URL)(
	"fnb loyalty launch-check on the local stack",
	() => {
		let sql: Sql;
		const slug = `it-launch-${randomBytes(4).toString("hex")}`;
		let tenantId = "";
		let storeIds: string[] = [];
		let brandKey = "";

		beforeAll(async () => {
			sql = createPostgresClient(DATABASE_URL ?? "", {
				maxConnections: 1,
			}) as unknown as Sql;
			const [tenant] = await sql<{ id: string }[]>`
				insert into public.tenants (slug, name, country_code)
				values (${slug}, 'IT launch check', 'VN') returning id::text as id
			`;
			tenantId = tenant?.id ?? "";
			const [account] = await sql<{ id: string }[]>`
				insert into public.pos_accounts (tenant_id, connector, account_key, display_name)
				values (${tenantId}::uuid, 'mock', ${`${slug}-account`}, 'IT account') returning id::text as id
			`;
			const stores = await sql<{ id: string }[]>`
				insert into public.stores (tenant_id, pos_account_id, external_id, code, name, active, e_invoice_status)
				select ${tenantId}::uuid, ${account?.id ?? ""}::uuid, ${slug} || '-' || n, 'ITL' || n, 'IT store ' || n,
					n < 3, 'unknown'::public.e_invoice_status
				from generate_series(1, 3) as n
				returning id::text as id
			`;
			storeIds = stores.map((store) => store.id);
			// A brand key no other tenant holds, so --brand finds this tenant alone.
			const [free] = await sql<{ key: string }[]>`
				select 'brand-' || n as key from generate_series(100, 999) as n
				where not exists (select 1 from public.brands b where b.brand_key = 'brand-' || n)
				order by random() limit 1
			`;
			brandKey = free?.key ?? "";
			await sql`
				insert into public.brands (tenant_id, brand_key, display_name, store_ids)
				values (${tenantId}::uuid, ${brandKey}, 'IT brand', ${storeIds}::uuid[])
			`;
		});

		afterAll(async () => {
			if (sql) {
				await sql`delete from public.tenants where slug = ${slug}`;
				await sql.end({ timeout: 5 });
			}
		});

		it("is red for a tenant with nothing decided, by slug and by brand key, and lists the missing kinds", async () => {
			for (const target of [
				["--tenant", slug],
				["--brand", brandKey],
			]) {
				const result = await fnb(target);
				expect(result.stderr).toBe("");
				expect(result.code).toBe(1);
				const missing = result.stdout
					.split("\n")
					.filter((line) => line.startsWith(`${slug}: missing: `));
				expect(missing).toEqual([
					`${slug}: missing: the loyalty programme's notification decision (an open programme, none pending)`,
					`${slug}: missing: the cross-border decision (gate G3)`,
					`${slug}: missing: the data-protection-officer decision`,
					`${slug}: missing: a published privacy notice`,
					`${slug}: missing: published Mini App terms with the programme`,
					`${slug}: missing: a loyalty rail for every active store (2)`,
					`${slug}: missing: a configured e-invoice status for every active store (2)`,
					`${slug}: missing: the Supabase Pro plan, or gate G4 recorded by the owner`,
				]);
				expect(result.stdout).toContain(
					`${slug}: ready: at least one active store`,
				);
				expect(result.stdout).toContain(
					`${slug}: launch check red: 8 of 9 items missing`,
				);
			}
		});

		it("numbers the tenant instead of naming it when CI is set", async () => {
			const result = await fnb(["--brand", brandKey], { CI: "1" });
			expect(result.code).toBe(1);
			expect(result.stdout).toContain("tenant 1: launch check red");
			expect(result.stdout).not.toContain(slug);
			expect(result.stdout).not.toContain(tenantId);
		});

		it("turns green once every decision, text, rail and e-invoice status is in place", async () => {
			await sql`
				insert into public.legal_decisions (tenant_id, cross_border, cross_border_filed_on, dpo, dpo_role, hosting_plan)
				values (${tenantId}::uuid, 'dossier_filed', date '2026-11-30', 'appointed', 'owner', 'g4_recorded')
			`;
			await sql`
				insert into public.loyalty_programmes (tenant_id, name, starts_on, status, notification_decision, notification_basis)
				values (${tenantId}::uuid, 'IT programme', date '2026-12-01', 'active', 'not_required', 'Synthetic basis')
			`;
			await sql`
				insert into public.legal_documents (tenant_id, kind, version, title, body_markdown, status, published_at)
				select ${tenantId}::uuid, k::public.legal_document_kind, 'v1', 'IT text', 'IT text', 'published', now()
				from unnest(array['privacy_notice', 'mini_app_terms']) as k
			`;
			// One active store still without a rail keeps the check red, with the count.
			await sql`
				insert into public.coupon_rails (tenant_id, store_id, rail, active_from)
				values (${tenantId}::uuid, ${storeIds[0] ?? ""}::uuid, 'pos_payment_discount', now() - interval '1 day')
			`;
			await sql`
				update public.stores set e_invoice_status = 'configured'
				where tenant_id = ${tenantId}::uuid and active
			`;
			const almost = await fnb(["--tenant", slug]);
			expect(almost.code).toBe(1);
			expect(almost.stdout).toContain(
				`${slug}: missing: a loyalty rail for every active store`,
			);
			expect(almost.stdout).toContain("launch check red: 1 of 9 items");

			await sql`
				insert into public.coupon_rails (tenant_id, store_id, rail, active_from)
				values (${tenantId}::uuid, ${storeIds[1] ?? ""}::uuid, 'pos_payment_discount', now() - interval '1 day')
			`;
			for (const target of [
				["--tenant", slug],
				["--brand", brandKey],
			]) {
				const result = await fnb(target);
				expect(result.stderr).toBe("");
				expect(result.code).toBe(0);
				expect(result.stdout).not.toContain(": missing: ");
				expect(result.stdout).toContain(
					`${slug}: launch check green: the customer Mini App may be published`,
				);
			}
		});
	},
);
