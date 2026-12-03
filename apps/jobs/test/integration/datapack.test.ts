import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildDataPack,
	type CanonicalValue,
	canonicalJson,
	comparePackTexts,
	type DataPack,
	type DataPackRequest,
	lintPlan,
	planLintCodeOf,
	planRecord,
	sha256Hex,
} from "@fnb/datapack";
import { miniPack, samplePlan } from "@fnb/datapack/testing";
import { createRpcReportSource, type RpcClient } from "@fnb/reports";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { findRepositoryRoot } from "../../src/config/env-file.js";
import { withReportSnapshot } from "../../src/datapack/snapshot.js";
import { capture } from "../support/capture.js";
import { addFixtureLogin, addPublisherLogin } from "../support/fixture-logins.js";

const ROOT = findRepositoryRoot();
const ENABLED = process.env.DATAPACK_INTEGRATION === "1";
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SUPABASE_URL = process.env.SUPABASE_URL ?? "";
const PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
const FIXTURES = join(
	ROOT,
	"packages",
	"datapack",
	"test",
	"fixtures",
	"plans",
);
const GOLDEN_PACK = join(
	ROOT,
	"packages",
	"datapack",
	"test",
	"fixtures",
	"demo-pack.json",
);
const LOOPBACK = /^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost|\[::1\]):/;

interface Login {
	readonly userId: string;
	readonly email: string;
	readonly password: string;
}

let sql: postgres.Sql;
let scratch: string;
let pack: DataPack;
let tenantId: string;
let owner: Login;
let publisher: Login;
let planText: string;
const plansBefore = { count: 0 };

async function insertLogin(role: string, hex: string): Promise<Login> {
	return role === "publisher"
		? addPublisherLogin(sql, tenantId, hex)
		: addFixtureLogin(sql, tenantId, role, hex);
}

async function signedIn(login: Login): Promise<SupabaseClient> {
	const client = createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
		auth: { persistSession: false, autoRefreshToken: false },
	});
	const { error } = await client.auth.signInWithPassword({
		email: login.email,
		password: login.password,
	});
	if (error) throw error;
	return client;
}

async function fnb(argv: string[], login: Login) {
	const io = capture();
	const code = await runCli(
		argv,
		{
			SUPABASE_URL,
			SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
			FNB_PUBLISHER_EMAIL: login.email,
			FNB_PUBLISHER_PASSWORD: login.password,
			DATABASE_URL:
				"postgresql://postgres:synthetic-never-used@127.0.0.1:1/postgres",
			SUPABASE_SECRET_KEY: "synthetic-secret-never-used",
		},
		{ streams: io.streams, loadEnvFile: false, rootDir: ROOT },
	);
	return { code, stdout: io.stdout(), stderr: io.stderr() };
}

function shiftDays(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

function write(name: string, text: string): string {
	const path = join(scratch, name);
	writeFileSync(path, text);
	return path;
}

async function planCount(): Promise<number> {
	const [row] =
		await sql`select count(*)::int as n from public.strategy_reports where tenant_id = ${tenantId}`;
	return row?.n ?? 0;
}

describe.skipIf(!ENABLED)(
	"fnb datapack and publish-plan on the local stack",
	() => {
		beforeAll(async () => {
			if (!LOOPBACK.test(DATABASE_URL))
				throw new Error("DATAPACK_INTEGRATION needs a loopback DATABASE_URL");
			if (SUPABASE_URL === "" || PUBLISHABLE_KEY === "")
				throw new Error(
					"DATAPACK_INTEGRATION needs SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY",
				);
			sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });
			scratch = mkdtempSync(join(tmpdir(), "fnb-datapack-it-"));
			pack = miniPack();
			const [store] =
				await sql`select tenant_id from public.stores where id = ${pack.request.stores[0]?.id ?? ""}`;
			if (store === undefined)
				throw new Error("the mini pack's stores are not seeded");
			tenantId = store.tenant_id;
			const [tenant] =
				await sql`select slug from public.tenants where id = ${tenantId}`;
			if (!String(tenant?.slug).startsWith("demo-"))
				throw new Error(
					"the mini pack's stores must belong to the seeded demo tenant",
				);
			const hex = randomBytes(4).toString("hex");
			owner = await insertLogin("owner", hex);
			publisher = await insertLogin("publisher", hex);
			planText = samplePlan(pack);
			plansBefore.count = await planCount();
		});

		afterAll(async () => {
			if (sql === undefined) return;
			const hash =
				planText === undefined
					? null
					: await sha256Hex(lintPlan(planText, pack).normalized);
			if (hash !== null)
				await sql`delete from public.strategy_reports where tenant_id = ${tenantId} and content_sha256 = ${hash}`;
			await sql`delete from auth.users where email like 'it-owner-%@example.com' or email like 'it-publisher-%@example.com'`;
			await sql.end();
			rmSync(scratch, { recursive: true, force: true });
		});

		it("scenario 1: the browser and the command line build the same pack byte for byte apart from the timestamp, with equal rows per call; the publisher builds none and reads no sales (#144)", async () => {
			const storeIds = pack.request.stores.map((store) => store.id);
			const [anchor] = await sql`
				select to_char(max(business_date), 'YYYY-MM-DD') as as_of from public.invoices where tenant_id = ${tenantId}
			`;
			const asOf = String(anchor?.as_of);
			const request: DataPackRequest = {
				storeIds,
				asOf,
				horizon: "90d",
				language: "vi",
				focus: "doanh thu buổi sáng",
				ownerNote: null,
				sample: false,
			};
			const browserClient = await signedIn(owner);
			const browser = await buildDataPack(request, {
				source: createRpcReportSource(browserClient as unknown as RpcClient),
				clock: { now: () => new Date("2030-01-01T00:00:00.000Z") },
				fence: async () => {
					const { data, error } = await browserClient.rpc("pack_fence", {
						store_ids: storeIds,
					});
					if (error) throw error;
					return String(data);
				},
			});
			const direct = await withReportSnapshot(sql, owner.userId, (source) =>
				buildDataPack(request, {
					source,
					clock: { now: () => new Date("2030-01-02T00:00:00.000Z") },
					fence: null,
				}),
			);
			const compared = await comparePackTexts(browser.text, direct.text);
			expect(compared.valid).toBe(true);
			expect(compared.identical_apart_from_generated_at).toBe(true);
			expect(compared.pack_id_equal).toBe(true);
			expect(compared.tables_differing).toEqual([]);
			expect(browser.text).not.toBe(direct.text);
			expect(browser.calls.length).toBeGreaterThan(10);
			const rowsByKey = (calls: typeof browser.calls) =>
				new Map(calls.map((call) => [call.key, JSON.stringify(call.rows)]));
			const browserRows = rowsByKey(browser.calls);
			const directRows = rowsByKey(direct.calls);
			expect([...directRows.keys()].sort()).toEqual(
				[...browserRows.keys()].sort(),
			);
			for (const [key, rows] of browserRows) {
				expect(directRows.get(key), key).toBe(rows);
			}
			expect(
				browser.calls.some((call) => call.rows.length > 0),
			).toBe(true);

			const browserFile = write("browser-pack.json", browser.text);
			const cliFile = join(scratch, "cli-pack.json");
			const cliEnvironment = {
				DATABASE_URL,
				SUPABASE_URL,
				SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
				SUPABASE_SECRET_KEY: "synthetic-secret-never-used",
			};
			const [tenantRow] =
				await sql`select slug from public.tenants where id = ${tenantId}`;
			const slug = String(tenantRow?.slug);
			const cliArgs = (member: string, out: string) => [
				"datapack",
				"--tenant",
				slug,
				...storeIds.flatMap((id) => ["--store", id]),
				"--member",
				member,
				"--as-of",
				asOf,
				"--horizon",
				"90d",
				"--language",
				"vi",
				"--focus",
				"doanh thu buổi sáng",
				"--out",
				out,
			];
			const io = capture();
			const code = await runCli(cliArgs(owner.email, cliFile), cliEnvironment, {
				streams: io.streams,
				loadEnvFile: false,
				rootDir: ROOT,
			});
			expect(code, io.stderr()).toBe(0);
			const cliText = readFileSync(cliFile, "utf8");
			const againstCli = await comparePackTexts(browser.text, cliText);
			expect(againstCli.identical_apart_from_generated_at).toBe(true);
			expect(againstCli.pack_id_equal).toBe(true);
			const check = capture();
			const checked = await runCli(
				["datapack", "--check", browserFile, "--against", cliFile],
				cliEnvironment,
				{ streams: check.streams, loadEnvFile: false, rootDir: ROOT },
			);
			expect(checked, check.stderr()).toBe(0);

			const refusedIo = capture();
			const refused = await runCli(
				cliArgs(publisher.email, join(scratch, "publisher-pack.json")),
				cliEnvironment,
				{ streams: refusedIo.streams, loadEnvFile: false, rootDir: ROOT },
			);
			expect(refused).toBe(1);
			expect(refusedIo.stderr()).toContain("reads no figures");
			const publisherClient = await signedIn(publisher);
			const { data: publisherRows, error: publisherError } =
				await publisherClient.rpc("period_summary", {
					store_ids: storeIds,
					from_date: asOf,
					to_date: asOf,
				});
			const salesRows = (
				(publisherRows as { invoices?: number }[] | null) ?? []
			).filter((row) => Number(row.invoices ?? 0) > 0);
			expect(publisherError === null ? salesRows : []).toEqual([]);
			const { data: ownerRows } = await browserClient.rpc("period_summary", {
				store_ids: storeIds,
				from_date: shiftDays(asOf, -27),
				to_date: asOf,
			});
			expect(
				((ownerRows as { invoices?: number }[] | null) ?? []).some(
					(row) => Number(row.invoices ?? 0) > 0,
				),
			).toBe(true);
		});

		it("scenario 2: the publisher publishes and republishes; the owner reads the plan and the publisher does not; rejections, a direct insert and the owner's login are refused", async () => {
			const packPath = write(
				"pack.json",
				canonicalJson(pack as unknown as CanonicalValue),
			);
			const planPath = write("plan.md", planText);
			const first = await fnb(
				["publish-plan", "--plan", planPath, "--pack", packPath],
				publisher,
			);
			expect(first.code, first.stderr).toBe(0);
			expect(first.stdout).toContain("publish-plan: published");
			const again = await fnb(
				["publish-plan", "--plan", planPath, "--pack", packPath],
				publisher,
			);
			expect(again.code).toBe(0);
			expect(again.stdout).toContain("already published");
			expect(await planCount()).toBe(plansBefore.count + 1);

			const ownerClient = await signedIn(owner);
			const { data: ownerRows } = await ownerClient
				.from("strategy_reports")
				.select("id,generated_via");
			expect(ownerRows?.some((row) => row.generated_via === "skill")).toBe(
				true,
			);
			const publisherClient = await signedIn(publisher);
			const { data: publisherRows } = await publisherClient
				.from("strategy_reports")
				.select("id");
			expect(publisherRows).toEqual([]);
			const { data: sales } = await publisherClient
				.from("invoices")
				.select("id")
				.limit(1);
			expect(sales ?? []).toEqual([]);
			const { error: insertError } = await publisherClient
				.from("strategy_reports")
				.insert({
					tenant_id: tenantId,
					store_ids: pack.request.stores.map((store) => store.id),
					horizon: "90d",
					language: "vi",
					generated_via: "skill",
					title: "Planted",
					content_markdown: "x",
				});
			expect(insertError?.code).toBe("42501");

			for (const [name, code] of [
				["missing-section.md", "section_missing:7"],
				["unknown-kpi.md", "kpi_unknown:net_sales"],
			] as const) {
				const refused = await fnb(
					[
						"publish-plan",
						"--plan",
						join(FIXTURES, name),
						"--pack",
						GOLDEN_PACK,
					],
					publisher,
				);
				expect(refused.code).toBe(3);
				expect(refused.stdout).toContain(code);
			}
			const guarded = await fnb(
				["publish-plan", "--plan", planPath, "--pack", packPath],
				owner,
			);
			expect(guarded.code).toBe(1);
			expect(guarded.stderr).toContain("data member");
			expect(await planCount()).toBe(plansBefore.count + 1);

			const record = planRecord(
				lintPlan(planText, pack).plan as NonNullable<
					ReturnType<typeof lintPlan>["plan"]
				>,
				pack,
				lintPlan(planText, pack),
				"pasted",
			);
			const { error: rpcError } = await publisherClient.rpc(
				"publish_strategy_plan",
				{
					...record,
					p_content_markdown: record.p_content_markdown.replace(
						/## 7\. [^\n]+\n/,
						"",
					),
				},
			);
			expect(rpcError?.code).toBe("22023");
			expect(rpcError?.details).toContain("section_missing:7");
		});

		it("scenario 4: the lint and the SQL validators give the same codes for the structural fixtures built on the mini pack", async () => {
			const base = samplePlan(pack);
			const variants: Record<string, string> = {
				clean: base,
				no_section_7: base.replace(/## 7\. [^\n]+\n/, ""),
				no_sections_7_9: base
					.replace(/## 7\. [^\n]+\n/, "")
					.replace(/## 9\. [^\n]+\n/, ""),
				four_initiatives: base.replace(/### Sáng kiến 5:[\s\S]*?(?=\n## )/, ""),
				unknown_kpi: base.replaceAll("avg_ticket", "net_sales"),
				untracked_kpi: base.replaceAll("avg_ticket", "void_rate"),
				no_front_matter: base.slice(base.indexOf("\n---\n") + 5),
			};
			const SQL_CHECKED = new Set([
				"front_matter_missing",
				"section_missing",
				"initiatives_count",
				"kpi_unknown",
				"kpi_untracked",
				"kpis_count",
			]);
			for (const [name, text] of Object.entries(variants)) {
				const lint = lintPlan(text, pack);
				const fromLint = lint.issues
					.filter((issue) => SQL_CHECKED.has(planLintCodeOf(issue.code) ?? ""))
					.map((issue) => issue.code.replace(/^kpi_untracked:/, "kpi_unknown:"))
					.sort();
				const normalized = lint.normalized;
				const front = normalized.startsWith("---\n")
					? (JSON.parse(
							normalized.slice(4, normalized.indexOf("\n---\n", 3)),
						) as {
							kpis?: Record<string, { target: number; initiatives: number[] }>;
						})
					: null;
				const kpis = Object.fromEntries(
					Object.entries(front?.kpis ?? {}).map(([id, kpi]) => [
						id,
						{
							scope: "ALL",
							store_ids: pack.request.stores.map((store) => store.id),
							baseline: kpi.target + 1,
							target: kpi.target,
							lo: null,
							hi: null,
							initiatives: kpi.initiatives,
							due_on: pack.calendar.horizon.to,
							window_days: 28,
						},
					]),
				);
				const [row] =
					await sql`select app.plan_structure_errors(${normalized}, 'vi') as structure,
				app.plan_kpi_errors(${sql.json(kpis)}::jsonb, ${pack.request.stores.map((store) => store.id)}::uuid[]) as kpi`;
				const structure = (row?.structure ?? []) as string[];
				const fromSql = [
					...structure,
					...(structure.includes("front_matter_missing")
						? []
						: ((row?.kpi ?? []) as string[])),
				]
					.filter((code) => SQL_CHECKED.has(code.split(":")[0] ?? ""))
					.sort();
				expect({ name, codes: fromSql }).toEqual({ name, codes: fromLint });
			}
			expect(readFileSync(GOLDEN_PACK, "utf8").length).toBeGreaterThan(0);
		});
	},
);
