import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	identityGuard,
	SHOP_UP_STEPS,
	selectedSteps,
} from "../../src/commands/shop-up.js";
import { parseCapabilities } from "../../src/commands/system.js";
import { fakeSql } from "../support/fake-services.js";
import { runFakeCli } from "../support/run-fake-cli.js";

vi.mock("../../src/services.js", async () => {
	const { FakeServices } = await import("../support/fake-services.js");
	return { Services: FakeServices };
});

// ISTQB design for fnb shop up (repo split step 7): the step selection
// (equivalence classes: none, one, a comma list, repeated, unknown), the
// system-identity guard (decision table: no function, no id, another id, the
// shop's id), and the command's modes (dry run without a database, dry run
// and --apply against a database that answers another system, a planned shop
// with --apply, a guest shop's migrations).

const FIXTURES = resolve(import.meta.dirname, "../fixtures/shops");
const BRAND_1 = resolve(FIXTURES, "brand-1");
const BRAND_3 = resolve(FIXTURES, "brand-3");
const LOCAL = { DATABASE_URL: "postgresql://postgres@127.0.0.1:1/postgres" };

const caps = (id: string | null, version = "20261203110000") =>
	parseCapabilities({
		schema_version: version,
		features: ["system_identity"],
		system: { id },
	});

function database(options: {
	system: string | null;
	present?: boolean;
	tenant?: boolean;
	version?: string;
}) {
	const sql = fakeSql([
		(query) =>
			query.includes("to_regprocedure")
				? [{ present: options.present ?? true }]
				: undefined,
		(query) =>
			query.includes("public.app_capabilities()")
				? [
						{
							capabilities: {
								schema_version: options.version ?? null,
								features: ["system_identity"],
								system: { id: options.system },
							},
						},
					]
				: undefined,
		(query) =>
			query.includes("from public.tenants")
				? options.tenant
					? [
							{
								id: "tenant-id-1",
								slug: "quan-mau-mot",
								name: "Fixture",
								country_code: "VN",
								currency_code: "VND",
								timezone: "Asia/Ho_Chi_Minh",
								legal_form: "unknown",
							},
						]
					: []
				: undefined,
	]);
	return { sql };
}

describe("which steps run", () => {
	it("runs every step without --only, in order", () => {
		expect(selectedSteps([])).toEqual([...SHOP_UP_STEPS]);
	});

	it("always keeps the check, and takes a comma list or a repeated --only", () => {
		expect(selectedSteps(["rows"])).toEqual(["check", "rows"]);
		expect(selectedSteps(["zalo, rows"])).toEqual(["check", "rows", "zalo"]);
		expect(selectedSteps(["zalo", "rows"])).toEqual(["check", "rows", "zalo"]);
	});

	it("refuses an unknown step", () => {
		expect(() => selectedSteps(["rows,seed"])).toThrow(/--only takes/);
	});
});

describe("the system-identity guard", () => {
	it("refuses when the manifest says p2 and the database says p1", () => {
		const verdict = identityGuard(caps("p1"), "p2");
		expect(verdict.ok).toBe(false);
		expect(verdict.line).toContain(
			"the connected database is system p1, but this shop lives on p2",
		);
	});

	it("refuses a database without an id or without app_capabilities()", () => {
		expect(identityGuard(caps(null), "p1")).toMatchObject({
			ok: false,
			line: expect.stringContaining("fnb system identify --system p1"),
		});
		expect(identityGuard(null, "p1").ok).toBe(false);
	});

	it("passes on the shop's own system", () => {
		expect(identityGuard(caps("p1"), "p1").ok).toBe(true);
	});
});

describe("fnb shop up", () => {
	it("lists the steps of a dry run without a database and changes nothing", async () => {
		const run = await runFakeCli(["shop", "up", "--shop", BRAND_1], {
			sql: fakeSql([]),
		});
		expect(run.stdout).toContain(
			"brand-1 on system p1 (active): dry run, nothing is changed",
		);
		expect(run.stdout).toContain("rows: needs the database");
		expect(run.stdout).toContain(
			"functions: run the Deploy Edge Functions workflow with system p1; the functions read ZALO_APP_SECRET_BRAND_1",
		);
		// the last step names the variable of the manager page and the Auth settings of the shop's system (ADR-088)
		expect(run.stdout).toContain(
			"web-systems: the manager page's WEB_SYSTEMS_JSON needs an entry for system p1",
		);
		expect(run.stdout).toContain(
			"that system's Auth needs the manager page's address: the Site URL with ?system=p1, an empty redirect list and the two password options (docs/go-live.md, sections 5b and 5c)",
		);
		// error guessing: the wording of before told the owner to fill a list that section 5c says to leave empty
		expect(run.stdout).not.toContain("and the redirect list");
		// the fixture has no zalo/ folder: the zalo step needs the database, so it is not reached
		expect(run.code).toBe(0);
	});

	it("refuses a dry run, before any step, when the database answers another system", async () => {
		const db = database({ system: "p1" });
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_3, "--only", "rows"],
			db,
			{ env: LOCAL },
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain(
			"refused: the connected database is system p1, but this shop lives on p2",
		);
		expect(db.sql.queries.some((q) => q.includes("public.tenants"))).toBe(
			false,
		);
	});

	it("refuses --apply when the database answers another system, and writes nothing", async () => {
		const db = database({ system: "p2", tenant: true });
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_1, "--apply", "--only", "rows,zalo"],
			db,
			{ env: LOCAL },
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain(
			"the connected database is system p2, but this shop lives on p1",
		);
		// only the two reads of app_capabilities(): no tenant lookup, no write
		expect(db.sql.queries).toHaveLength(2);
		expect(db.sql.queries.every((q) => q.includes("app_capabilities"))).toBe(
			true,
		);
	});

	it("refuses --apply against a database that has no system id", async () => {
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_1, "--apply", "--only", "rows"],
			database({ system: null }),
			{ env: LOCAL },
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("fnb system identify --system p1");
	});

	it("refuses --apply for a planned shop", async () => {
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_3, "--apply"],
			database({ system: "p2" }),
			{ env: LOCAL },
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("brand-3 is planned: set status active");
	});

	it("on the right system, finds the tenant and stops --apply at a schema behind the code", async () => {
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_1, "--apply", "--only", "rows,migrations"],
			database({ system: "p1", tenant: true, version: "20260101000000" }),
			{ env: LOCAL },
		);
		expect(run.stdout).toContain("the connected database is system p1");
		expect(run.stdout).toContain(
			"migrations: system p1 is at schema 20260101000000",
		);
		expect(run.stderr).toContain("stopped at migrations");
		expect(run.code).toBe(1);
	});

	it("a dry run on the right system reports the tenant and a zalo file that is missing", async () => {
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_1, "--only", "rows,zalo"],
			database({ system: "p1", tenant: true }),
			{ env: LOCAL },
		);
		expect(run.stdout).toContain("rows: the tenant of brand-1 exists on p1");
		expect(run.stdout).toContain(
			"zalo: zalo/brand-1.json is missing or holds no brand",
		);
		expect(run.code).toBe(1);
	});

	it("refuses a step list it does not know (usage error)", async () => {
		const run = await runFakeCli(
			["shop", "up", "--shop", BRAND_1, "--only", "seed"],
			{ sql: fakeSql([]) },
		);
		expect(run.code).toBe(2);
	});
});
