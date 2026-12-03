import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresClient } from "@fnb/sync/postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { capture } from "../support/capture.js";

// Repo split step 7 on the local stack: fnb system identify, the skew check and
// fnb shop up's system-identity guard against a real database. The stack is
// identified as p1 (the id is written once; a stack that already holds another
// id skips this suite). Synthetic shop folders live in a temporary folder
// outside the repository.

const DATABASE_URL = process.env.DATABASE_URL;
const ENABLED = process.env.SHOP_INTEGRATION === "1" && Boolean(DATABASE_URL);
const FIXTURE_PREFIX = "shop-up-it-";

interface Result {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

async function fnb(argv: readonly string[]): Promise<Result> {
	const out = capture();
	const code = await runCli(
		argv,
		{ DATABASE_URL: DATABASE_URL ?? "" },
		{ streams: out.streams, loadEnvFile: false },
	);
	return { code, stdout: out.stdout(), stderr: out.stderr() };
}

function shopFiles(
	directory: string,
	name: string,
	manifest: Record<string, unknown>,
	zalo?: unknown,
): string {
	const folder = join(directory, name);
	mkdirSync(join(folder, "zalo"), { recursive: true });
	const system = String(manifest.system);
	writeFileSync(join(folder, "shop.json"), JSON.stringify(manifest));
	writeFileSync(
		join(folder, "secrets.names.json"),
		JSON.stringify({
			secrets: [
				{ name: "SUPABASE_DB_URL", store: `environment:system-${system}` },
			],
		}),
	);
	if (zalo !== undefined) {
		writeFileSync(join(folder, "zalo", "brand-1.json"), JSON.stringify(zalo));
	}
	return folder;
}

describe.skipIf(!ENABLED)(
	"fnb system and fnb shop up on the local stack",
	() => {
		let sql: Sql;
		let directory: string;
		let identified = true;
		const suffix = randomBytes(4).toString("hex");
		const slug = `${FIXTURE_PREFIX}${suffix}`;
		const missingSlug = `${FIXTURE_PREFIX}${suffix}-none`;
		const store = `${FIXTURE_PREFIX}${suffix}-store-1`;
		let tenantId = "";

		const manifest = (overrides: Record<string, unknown>) => ({
			brandKey: "brand-1",
			tenantSlug: slug,
			system: "p1",
			systemHost: true,
			codeRef: "main",
			status: "active",
			modes: ["table"],
			pos: "native",
			origins: { manager: null, counter: null, order: null, website: null },
			zalo: { config: "brand-1.json", copy: null, counterCopy: null },
			...overrides,
		});
		const zalo = {
			brand: "brand-1",
			name: "Quán Thử Một",
			stores: [store],
			zalo_app: {
				id: `synthetic-app-${suffix}`,
				secret_name: "ZALO_APP_SECRET_BRAND_1",
				status: "disabled",
			},
		};

		async function brandCount(): Promise<number> {
			const [row] = await sql<{ count: number }[]>`
			select count(*)::integer as count from public.brands where tenant_id = ${tenantId}::uuid
		`;
			return row?.count ?? -1;
		}

		async function systemId(): Promise<string | null> {
			const [row] = await sql<{ id: string | null }[]>`
			select public.app_capabilities() -> 'system' ->> 'id' as id
		`;
			return row?.id ?? null;
		}

		beforeAll(async () => {
			sql = createPostgresClient(DATABASE_URL ?? "", {
				maxConnections: 2,
				applicationName: "shop-up-it",
			});
			const current = await systemId();
			identified = current === null || current === "p1";
			await sql`
			delete from public.tenants
			where slug like ${`${FIXTURE_PREFIX}%`} and created_at < now() - interval '1 hour'
		`;
			const [tenant] = await sql<{ id: string }[]>`
			insert into public.tenants (slug, name) values (${slug}, ${`Shop up fixture ${suffix}`})
			returning id::text as id
		`;
			tenantId = tenant?.id ?? "";
			const [account] = await sql<{ id: string }[]>`
			insert into public.pos_accounts (tenant_id, connector, account_key, display_name)
			values (${tenantId}::uuid, 'mock', ${`${FIXTURE_PREFIX}${suffix}-account`}, 'Synthetic account')
			returning id::text as id
		`;
			await sql`
			insert into public.stores (tenant_id, pos_account_id, external_id, name)
			values (${tenantId}::uuid, ${account?.id ?? ""}::uuid, ${store}, 'Synthetic store 1')
		`;
			directory = mkdtempSync(join(tmpdir(), "shop-up-it-"));
		}, 60_000);

		afterAll(async () => {
			if (sql !== undefined) {
				await sql`delete from public.tenants where slug = ${slug}`;
				await sql.end();
			}
			if (directory !== undefined) {
				rmSync(directory, { recursive: true, force: true });
			}
		});

		it("identifies the stack as p1 once, and refuses to make it p2", async (context) => {
			if (!identified) context.skip();
			const first = await fnb(["system", "identify", "--system", "p1"]);
			expect(first.code, first.stderr).toBe(0);
			const again = await fnb(["system", "identify", "--system", "p1"]);
			expect(again.stdout).toContain("already identified, nothing changed");
			const other = await fnb(["system", "identify", "--system", "p2"]);
			expect(other.code).toBe(1);
			expect(other.stderr).toContain(
				"this database is system p1 and cannot become p2",
			);
			expect(await systemId()).toBe("p1");
		});

		it("the database refuses a change of id even past the CLI", async (context) => {
			if (!identified) context.skip();
			await expect(sql`select app.set_system_id('p2')`).rejects.toThrow(
				/this system is p1 already and cannot become p2/,
			);
			await expect(
				sql`update app.system_info set system_id = 'p2'`,
			).rejects.toThrow(/stays p1/);
		});

		it("the skew check passes as p1 at the code's schema, strictly, and fails as p2", async (context) => {
			if (!identified) context.skip();
			const same = await fnb([
				"system",
				"capabilities",
				"--system",
				"p1",
				"--strict",
			]);
			expect(same.code, same.stdout + same.stderr).toBe(0);
			const other = await fnb(["system", "capabilities", "--system", "p2"]);
			expect(other.code).toBe(1);
			expect(other.stderr).toContain("points at another system");
		});

		it("refuses a shop whose manifest says p2 against this p1 database, and writes nothing", async (context) => {
			if (!identified) context.skip();
			const folder = shopFiles(
				directory,
				"guest-p2",
				manifest({ system: "p2", status: "planned" }),
				zalo,
			);
			const run = await fnb(["shop", "up", "--shop", folder]);
			expect(run.code).toBe(1);
			expect(run.stderr).toContain(
				"refused: the connected database is system p1, but this shop lives on p2",
			);
			expect(await brandCount()).toBe(0);
		});

		it("stops --apply at a tenant that does not exist, before the Zalo rows", async (context) => {
			if (!identified) context.skip();
			const folder = shopFiles(
				directory,
				"no-tenant",
				manifest({ tenantSlug: missingSlug }),
				zalo,
			);
			const run = await fnb([
				"shop",
				"up",
				"--shop",
				folder,
				"--apply",
				"--only",
				"rows,zalo",
			]);
			expect(run.code).toBe(1);
			expect(run.stderr).toContain("stopped at rows");
		});

		it("applies the Zalo rows of a p1 shop on p1, and a second run changes nothing", async (context) => {
			if (!identified) context.skip();
			const folder = shopFiles(directory, "host-p1", manifest({}), zalo);
			const dry = await fnb([
				"shop",
				"up",
				"--shop",
				folder,
				"--only",
				"rows,zalo",
			]);
			expect(dry.code, dry.stderr).toBe(0);
			expect(dry.stdout).toContain("zalo: would set the brand-1 Zalo rows");
			expect(await brandCount()).toBe(0);

			const first = await fnb([
				"shop",
				"up",
				"--shop",
				folder,
				"--apply",
				"--only",
				"rows,zalo",
			]);
			expect(first.code, first.stdout + first.stderr).toBe(0);
			expect(first.stdout).toContain("the connected database is system p1");
			expect(await brandCount()).toBe(1);

			const second = await fnb([
				"shop",
				"up",
				"--shop",
				folder,
				"--apply",
				"--only",
				"rows,zalo",
			]);
			expect(second.code).toBe(0);
			expect(second.stdout).toContain("unchanged");
			expect(await brandCount()).toBe(1);
		});
	},
);
