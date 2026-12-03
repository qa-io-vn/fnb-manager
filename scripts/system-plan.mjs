#!/usr/bin/env node
// The plan job of a per-system workflow (repo split step 6): which systems the run job's matrix covers.
//
//   node scripts/system-plan.mjs --workflow <name> [--system all|p1|p2…]
//
// It reads config/systems.json (the deployed systems: an id and the GitHub Environment of each, nothing else),
// narrows it to --system (all, the default, keeps every system), and prints `matrix=<json>` for the job's
// strategy.matrix ({"include":[{"id":"p1","environment":"system-p1"}]}), appended to $GITHUB_OUTPUT when that is set.
// The POS sync pulls from iPOS, which only system p1 has: for --workflow sync every other system is left out, and
// asking for one by name is an error. An unknown or undeployed system, an empty matrix or a broken systems file
// exits 1; a usage error exits 2. It prints system ids and Environment names only.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SYSTEM_ID = /^p[1-9][0-9]?$/;
/** The systems whose shops use iPOS: the only ones a sync leg may run on. */
export const IPOS_SYSTEMS = Object.freeze(["p1"]);
/** Workflows whose legs call the iPOS API. */
export const IPOS_WORKFLOWS = Object.freeze(["sync"]);

export class PlanError extends Error {}

export function parseSystems(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new PlanError("config/systems.json is not valid JSON");
	}
	const systems = value?.systems;
	if (
		!Array.isArray(systems) ||
		systems.length === 0 ||
		Object.keys(value).length !== 1
	) {
		throw new PlanError(
			'config/systems.json must be {"systems": [ … ]} with at least one system',
		);
	}
	const seen = new Set();
	for (const system of systems) {
		const keys = Object.keys(system ?? {})
			.sort()
			.join(",");
		if (
			keys !== "environment,id" ||
			!SYSTEM_ID.test(system.id) ||
			system.environment !== `system-${system.id}` ||
			seen.has(system.id)
		) {
			throw new PlanError(
				"config/systems.json: each system is {id: p<n>, environment: system-p<n>}, once",
			);
		}
		seen.add(system.id);
	}
	return systems.map(({ id, environment }) => ({ id, environment }));
}

export function planMatrix(systems, { workflow, system = "all" }) {
	if (typeof workflow !== "string" || workflow === "") {
		throw new PlanError("--workflow is required");
	}
	const wanted = system === "" ? "all" : system;
	if (wanted !== "all" && !SYSTEM_ID.test(wanted)) {
		throw new PlanError(
			`--system must be all or a system id, not "${wanted.slice(0, 12)}"`,
		);
	}
	let legs = systems;
	if (IPOS_WORKFLOWS.includes(workflow)) {
		if (wanted !== "all" && !IPOS_SYSTEMS.includes(wanted)) {
			throw new PlanError(
				`${workflow} runs only on the iPOS system (${IPOS_SYSTEMS.join(", ")}), not on ${wanted}`,
			);
		}
		legs = legs.filter((leg) => IPOS_SYSTEMS.includes(leg.id));
	}
	if (wanted !== "all") {
		legs = legs.filter((leg) => leg.id === wanted);
		if (legs.length === 0) {
			throw new PlanError(
				`${wanted} is not a deployed system (config/systems.json)`,
			);
		}
	}
	if (legs.length === 0) {
		throw new PlanError(`no system to run ${workflow} on`);
	}
	return { include: legs };
}

function option(argv, name) {
	const at = argv.indexOf(name);
	return at === -1 ? undefined : argv[at + 1];
}

function main(argv) {
	const workflow = option(argv, "--workflow");
	if (workflow === undefined) {
		console.error(
			"usage: node scripts/system-plan.mjs --workflow <name> [--system all|p<n>]",
		);
		process.exit(2);
	}
	try {
		const systems = parseSystems(
			readFileSync(join(ROOT, "config", "systems.json"), "utf8"),
		);
		const matrix = planMatrix(systems, {
			workflow,
			system: option(argv, "--system") ?? "all",
		});
		const line = `matrix=${JSON.stringify(matrix)}`;
		if (process.env.GITHUB_OUTPUT)
			appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
		console.log(line);
		console.log(
			`${workflow}: ${matrix.include.map((leg) => leg.id).join(", ")}`,
		);
	} catch (error) {
		if (error instanceof PlanError) {
			console.error(`system-plan: ${error.message}`);
			process.exit(1);
		}
		throw error;
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2));
}
