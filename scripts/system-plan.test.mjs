// node --test scripts/system-plan.test.mjs: the plan job of the per-system workflows (repo split step 6), with the
// p1-only sync guard: the iPOS sync never gets a leg on another system. Equivalence classes of systems files and
// --system values, boundaries of the system id, and the sync guard against every way of asking for p2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	IPOS_SYSTEMS,
	PlanError,
	parseSystems,
	planMatrix,
} from "./system-plan.mjs";

const SCRIPT = fileURLToPath(new URL("./system-plan.mjs", import.meta.url));
const P1 = { id: "p1", environment: "system-p1" };
const P2 = { id: "p2", environment: "system-p2" };
const TWO = [P1, P2];

function refused(run, pattern) {
	assert.throws(
		run,
		(error) => error instanceof PlanError && pattern.test(error.message),
	);
}

// p2 joined on 2026-12-03 (step 8 of the repo split): every workflow gets both legs, the iPOS sync p1 only
test("the tracked systems file plans p1 and p2, and the sync p1 alone", () => {
	const systems = parseSystems(
		readFileSync(
			fileURLToPath(new URL("../config/systems.json", import.meta.url)),
			"utf8",
		),
	);
	for (const workflow of ["backup", "notify", "migrate", "zalo-tokens"]) {
		assert.deepEqual(planMatrix(systems, { workflow }), { include: TWO });
	}
	assert.deepEqual(planMatrix(systems, { workflow: "sync" }), {
		include: [P1],
	});
});

test("with two systems every workflow but sync gets both legs, and --system narrows to one", () => {
	assert.deepEqual(planMatrix(TWO, { workflow: "notify" }), { include: TWO });
	assert.deepEqual(planMatrix(TWO, { workflow: "notify", system: "p2" }), {
		include: [P2],
	});
	assert.deepEqual(planMatrix(TWO, { workflow: "migrate", system: "p1" }), {
		include: [P1],
	});
	assert.deepEqual(planMatrix(TWO, { workflow: "notify", system: "" }), {
		include: TWO,
	});
});

test("sync never gets a leg on a system without iPOS (the p1-only guard)", () => {
	assert.deepEqual(IPOS_SYSTEMS, ["p1"]);
	assert.deepEqual(planMatrix(TWO, { workflow: "sync" }), { include: [P1] });
	assert.deepEqual(planMatrix(TWO, { workflow: "sync", system: "all" }), {
		include: [P1],
	});
	assert.deepEqual(planMatrix(TWO, { workflow: "sync", system: "p1" }), {
		include: [P1],
	});
	refused(
		() => planMatrix(TWO, { workflow: "sync", system: "p2" }),
		/only on the iPOS system/,
	);
	refused(
		() => planMatrix([P2], { workflow: "sync" }),
		/no system to run sync on/,
	);
	for (let n = 2; n <= 99; n += 1) {
		const other = { id: `p${n}`, environment: `system-p${n}` };
		assert.deepEqual(planMatrix([P1, other], { workflow: "sync" }).include, [
			P1,
		]);
	}
});

test("an undeployed or malformed --system is refused", () => {
	refused(
		() => planMatrix([P1], { workflow: "notify", system: "p2" }),
		/not a deployed system/,
	);
	for (const system of ["p0", "p100", "P1", "prod", "p1 ", "all,p1"]) {
		refused(
			() => planMatrix(TWO, { workflow: "notify", system }),
			/must be all or a system id/,
		);
	}
	refused(() => planMatrix(TWO, { workflow: "" }), /--workflow is required/);
});

test("a systems file with a brand, a wrong environment, an id twice, no system or broken JSON is refused", () => {
	for (const text of [
		'{"systems":[{"id":"p1","environment":"system-p1","brands":["brand-1"]}]}',
		'{"systems":[{"id":"p1","environment":"system-p2"}]}',
		'{"systems":[{"id":"p1","environment":"system-p1"},{"id":"p1","environment":"system-p1"}]}',
		'{"systems":[]}',
		'{"systems":[{"id":"p1","environment":"system-p1"}],"pos":{"p1":"ipos"}}',
		"{",
	]) {
		assert.throws(() => parseSystems(text), PlanError, text);
	}
});

test("the script writes the matrix to GITHUB_OUTPUT and exits 1 on a refused system, 2 without --workflow", () => {
	const folder = mkdtempSync(join(tmpdir(), "system-plan-"));
	try {
		const output = join(folder, "output");
		const ok = spawnSync(process.execPath, [SCRIPT, "--workflow", "sync"], {
			env: { ...process.env, GITHUB_OUTPUT: output },
			encoding: "utf8",
		});
		assert.equal(ok.status, 0, ok.stderr);
		assert.equal(
			readFileSync(output, "utf8"),
			'matrix={"include":[{"id":"p1","environment":"system-p1"}]}\n',
		);
		const p2 = spawnSync(
			process.execPath,
			[SCRIPT, "--workflow", "sync", "--system", "p2"],
			{
				encoding: "utf8",
			},
		);
		assert.equal(p2.status, 1);
		assert.match(p2.stderr, /only on the iPOS system/);
		assert.equal(spawnSync(process.execPath, [SCRIPT]).status, 2);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});
