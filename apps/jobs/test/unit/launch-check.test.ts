// fnb loyalty launch-check (#282): techniques: a decision table of the check's answer (all ready, one item red, many
// red, a count above one) against the exit code and the lines; equivalence partitions of the target (a tenant slug, a
// brand key, both, neither, an unknown slug, an unknown brand, a brand key shared by two tenants, a key outside the
// neutral shape); the CI labelling; and error guessing on the database's answer (an unknown item, a missing or repeated
// item, ready and missing disagreeing, a negative or fractional count) and on identifiers in the output: the tenant's
// slug and id never printed under CI, and a brand key that looks like an injection refused before any query.
import { describe, expect, it, vi } from "vitest";
import {
	LAUNCH_ITEMS,
	launchCheckLines,
	launchCheckRows,
} from "../../src/commands/launch-check.js";
import {
	fakeSql,
	type QueryHandler,
	type Row,
	TENANT_ROW,
	tenantRows,
} from "../support/fake-services.js";
import { runFakeCli } from "../support/run-fake-cli.js";

vi.mock("../../src/services.js", async () => {
	const { FakeServices } = await import("../support/fake-services.js");
	return { Services: FakeServices };
});

const ITEMS = Object.keys(LAUNCH_ITEMS);

function answer(missing: Partial<Record<string, number>> = {}): Row[] {
	return ITEMS.map((item) => {
		const count = missing[item] ?? 0;
		return { item, ready: count === 0, missing: count };
	});
}

function checkRows(rows: readonly Row[]): QueryHandler {
	return (query) =>
		query.includes("app.loyalty_launch_check") ? rows : undefined;
}

function brandRows(rows: readonly Row[]): QueryHandler {
	return (query) => (query.includes("from public.brands") ? rows : undefined);
}

async function run(
	argv: readonly string[],
	handlers: readonly QueryHandler[],
	ci = true,
) {
	const sql = fakeSql(handlers);
	const result = await runFakeCli(
		argv,
		{ sql },
		{ env: ci ? { CI: "1" } : {} },
	);
	return { ...result, queries: sql.queries };
}

describe("the check's answer", () => {
	it("is read when every item is there once and agrees with itself", () => {
		expect(launchCheckRows(answer({ store_rails: 2 }))).toHaveLength(9);
	});

	it.each([
		[
			"an unknown item",
			[
				...answer().slice(1),
				{ item: "something_else", ready: true, missing: 0 },
			],
		],
		["a missing item", answer().slice(1)],
		["a repeated item", [...answer().slice(1), answer()[1] as Row]],
		[
			"ready with something missing",
			answer().map((row, index) =>
				index === 0 ? { ...row, missing: 1 } : row,
			),
		],
		[
			"not ready with nothing missing",
			answer().map((row, index) =>
				index === 0 ? { ...row, ready: false } : row,
			),
		],
		[
			"a negative count",
			answer().map((row, index) =>
				index === 0 ? { ...row, ready: false, missing: -1 } : row,
			),
		],
		[
			"a fractional count",
			answer().map((row, index) =>
				index === 0 ? { ...row, ready: false, missing: 1.5 } : row,
			),
		],
		[
			"ready as text",
			answer().map((row, index) =>
				index === 0 ? { ...row, ready: "true" } : row,
			),
		],
	])("is refused with %s", (_name, rows) => {
		expect(() => launchCheckRows(rows)).toThrow(/launch check/);
	});

	it("names each missing item by kind, with its count above one, and says red", () => {
		const lines = launchCheckLines(
			launchCheckRows(answer({ cross_border: 1, store_einvoices: 3 })),
			"tenant 1",
		);
		expect(lines).toContain(
			"tenant 1: missing: the cross-border decision (gate G3)",
		);
		expect(lines).toContain(
			"tenant 1: missing: a configured e-invoice status for every active store (3)",
		);
		expect(lines.at(-1)).toBe(
			"tenant 1: launch check red: 2 of 9 items missing; the customer Mini App is not to be published",
		);
	});

	it("says green when nothing is missing", () => {
		const lines = launchCheckLines(launchCheckRows(answer()), "tenant 1");
		expect(lines.filter((line) => line.includes("missing:"))).toEqual([]);
		expect(lines.at(-1)).toBe(
			"tenant 1: launch check green: the customer Mini App may be published",
		);
	});
});

describe("fnb loyalty launch-check", () => {
	it("exits 0 when green, printing the tenant as a number under CI", async () => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "fixture-a"],
			[tenantRows(), checkRows(answer())],
		);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("tenant 1: launch check green");
		expect(result.summary).toContain("### Loyalty launch check");
		expect(`${result.stdout}${result.stderr}${result.summary}`).not.toMatch(
			new RegExp(`${TENANT_ROW.slug}|${TENANT_ROW.id}|${TENANT_ROW.name}`),
		);
	});

	it.each(ITEMS)("exits 1 when only %s is missing", async (item) => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "fixture-a"],
			[tenantRows(), checkRows(answer({ [item]: 1 }))],
		);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain(
			`missing: ${LAUNCH_ITEMS[item as keyof typeof LAUNCH_ITEMS]}`,
		);
		expect(result.stdout).toContain("launch check red: 1 of 9");
	});

	it("names the tenant by its slug outside CI", async () => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "fixture-a"],
			[tenantRows(), checkRows(answer())],
			false,
		);
		expect(result.stdout).toContain("fixture-a: launch check green");
	});

	it("passes the tenant's id to the check as a value, never in the text", async () => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "fixture-a"],
			[tenantRows(), checkRows(answer())],
		);
		const query = result.queries.find((text) =>
			text.includes("loyalty_launch_check"),
		);
		expect(query).toBe(
			"select item, ready, missing from app.loyalty_launch_check(?::uuid)",
		);
	});

	it("finds the tenant from a brand key", async () => {
		const result = await run(
			["loyalty", "launch-check", "--brand", "brand-1"],
			[
				brandRows([{ id: "tenant-id-1", slug: "fixture-a" }]),
				checkRows(answer()),
			],
		);
		expect(result.code).toBe(0);
	});

	it.each([
		["neither a tenant nor a brand", ["loyalty", "launch-check"]],
		[
			"both",
			[
				"loyalty",
				"launch-check",
				"--tenant",
				"fixture-a",
				"--brand",
				"brand-1",
			],
		],
		[
			"a brand key outside the neutral shape",
			["loyalty", "launch-check", "--brand", "brand-1'; drop table x; --"],
		],
		[
			"a brand key with a name in it",
			["loyalty", "launch-check", "--brand", "Sample Shop"],
		],
	])("refuses %s before any query", async (_name, argv) => {
		const result = await run(argv, [tenantRows(), checkRows(answer())]);
		expect(result.code).not.toBe(0);
		expect(result.queries).toEqual([]);
	});

	it("refuses an unknown slug without echoing it under CI", async () => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "unknown-slug-371"],
			[tenantRows([]), checkRows(answer())],
		);
		expect(result.code).not.toBe(0);
		expect(`${result.stdout}${result.stderr}`).not.toContain(
			"unknown-slug-371",
		);
		expect(
			result.queries.some((text) => text.includes("loyalty_launch_check")),
		).toBe(false);
	});

	it("refuses an unknown brand and a brand key two tenants share", async () => {
		const none = await run(
			["loyalty", "launch-check", "--brand", "brand-9"],
			[brandRows([])],
		);
		expect(none.code).not.toBe(0);
		expect(none.stderr).toContain("no tenant has a brand with that key");
		const shared = await run(
			["loyalty", "launch-check", "--brand", "brand-1"],
			[
				brandRows([
					{ id: "a", slug: "fixture-a" },
					{ id: "b", slug: "fixture-b" },
				]),
			],
		);
		expect(shared.code).not.toBe(0);
		expect(shared.stderr).toContain("more than one tenant");
		expect(`${shared.stdout}${shared.stderr}`).not.toMatch(/fixture-[ab]/);
	});

	it("fails, not passes, when the database answers something it does not know", async () => {
		const result = await run(
			["loyalty", "launch-check", "--tenant", "fixture-a"],
			[tenantRows(), checkRows(answer().slice(1))],
		);
		expect(result.code).not.toBe(0);
		expect(result.stdout).not.toContain("green");
	});
});

describe("the Mini App deploy job", () => {
	it("runs the launch check for a Testing build of the customer app before building it, and stops when it is red", async () => {
		const { readFileSync } = await import("node:fs");
		const workflow = readFileSync(
			new URL(
				"../../../../.github/workflows/deploy-mini-apps.yml",
				import.meta.url,
			),
			"utf8",
		).replace(/\r\n/g, "\n");
		const gate = workflow.indexOf(
			'if [ "$STAGE" = "testing" ] && [ "$kind" = "customer" ]; then\n              if ! node apps/jobs/bin/fnb.mjs loyalty launch-check --brand "$brand"; then',
		);
		const build = workflow.indexOf('pnpm --filter "@fnb/zalo-$kind" build');
		const deploy = workflow.indexOf("zmp-cli@4.0.5 deploy");
		expect(gate).toBeGreaterThan(0);
		expect(gate).toBeLessThan(build);
		expect(build).toBeLessThan(deploy);
		expect(workflow.slice(gate, build)).toMatch(/\n\s+exit 1\n/);
	});
});
