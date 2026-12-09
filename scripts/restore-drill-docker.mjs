#!/usr/bin/env node
// The restore drill in ONE throwaway Postgres container (#352, operations.md 4.10): the way on a machine where a
// second Supabase stack must not be started, such as the build machine, whose own stack holds the real tenant.
//
//   node scripts/restore-drill-docker.mjs --backup <file.tar.gz.age | its first .part-000 | a folder of one backup's parts>
//                                         --identity <age private key file> --system <id>
//                                         [--expect <counts.json>] [--counts-out <counts.json>]
//                                         [--image <image>] [--reference <container>] [--platform-sql <file>]
//                                         [--save-platform-sql <file>] [--age <age command>] [--minutes <n>]
//                                         [--keep] [--keep-on-failure]
//
// It joins the parts, decrypts (with scripts/age-node.mjs, or the command named by --age), starts the container
// `fnb_restore_drill` from the Supabase Postgres image that is already on this machine, unpacks the archive inside
// it, gives the bare database the platform's schemas from the archive, restores roles, schema, data, the migration
// history and the storage policies in one transaction with triggers off, applies the backup's pg_cron jobs, counts
// every table, compares, and removes the container. Exit 0 = PASS, 1 = FAIL, 2 = refused or wrong usage.
//
// What keeps it apart from everything else on the machine:
//   - the container has no network (--network none) and no published port: this script talks to it through
//     `docker exec` only, nothing on the machine can connect to it, and the restored copy can call nothing;
//   - the plain dump exists only inside that container, never on this disk, and goes away with it;
//   - pg_cron starts with cron.launch_active_jobs=off, so no restored job can run;
//   - the image is never pulled, and no container but the drill's own is written to. --reference reads the schema
//     of a running local stack's database (never the stack of supabase/config.toml, which holds real data);
//   - the container removes itself: `docker run --rm`, and a timer inside it stops it after --minutes (default 30)
//     even when this script was killed. Until then a killed drill leaves the container with the plain dump inside:
//     remove it with `docker rm -f -v fnb_restore_drill`.
// It prints table names and counts, never a row: see scripts/restore-drill-core.mjs.
//
// The check without production access: every table must hold exactly the rows its COPY block in the dump holds, the
// restored copy must say it is system --system, and, when the archive has a manifest (backups made since #352's
// hardening), each count must lie within what the database held just before and just after the dump, the files
// must have the recorded hashes, and the migration history, the storage policies and the pg_cron jobs must be what
// the manifest recorded. --expect adds the comparison with production counts (restore-drill.mjs --count-query).
// An archive without a manifest and without --expect is restored and reported as NOT COMPARED WITH PRODUCTION.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	appliedDefinition,
	backupParts,
	backupProblem,
	bytesOf,
	CONTAINER,
	DrillFailure,
	decrypted,
	execute,
	expectText,
	judge,
	keyProblem,
	platform,
	restore,
	SYSTEM_ID,
	unpack,
	verdictBox,
	verify,
} from "./restore-drill-core.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const LABEL = "fnb.restore-drill";
export const DEFAULT_MINUTES = 30;
const IMAGE_REPOSITORY = "public.ecr.aws/supabase/postgres";

export class Refusal extends Error {}

export function parseArgs(argv) {
	const options = {
		keep: false,
		keepOnFailure: false,
		minutes: DEFAULT_MINUTES,
	};
	const valued = {
		"--backup": "backup",
		"--identity": "identity",
		"--system": "system",
		"--expect": "expect",
		"--counts-out": "countsOut",
		"--image": "image",
		"--reference": "reference",
		"--platform-sql": "platformSql",
		"--save-platform-sql": "savePlatformSql",
		"--age": "age",
		"--minutes": "minutes",
	};
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--keep") options.keep = true;
		else if (argument === "--keep-on-failure") options.keepOnFailure = true;
		else if (argument in valued) {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new Refusal(`${argument} needs a value`);
			}
			options[valued[argument]] = value;
			index += 1;
		} else {
			throw new Refusal(`unknown argument ${argument}`);
		}
	}
	for (const [flag, name] of [
		["--backup", "backup"],
		["--identity", "identity"],
		["--system", "system"],
	]) {
		if (!options[name]) throw new Refusal(`${flag} is required`);
	}
	if (!SYSTEM_ID.test(options.system)) {
		throw new Refusal("--system must be a system id such as p1");
	}
	if (!/^\d{1,3}$/.test(`${options.minutes}`)) {
		throw new Refusal("--minutes must be a whole number of 1 to 240");
	}
	options.minutes = Number(options.minutes);
	if (options.minutes < 1 || options.minutes > 240) {
		throw new Refusal("--minutes must be a whole number of 1 to 240");
	}
	return options;
}

/** The project id of the stack this repository starts (supabase/config.toml): the stack that holds real data. */
export function ownStackId(root = ROOT) {
	const config = readFileSync(resolve(root, "supabase", "config.toml"), "utf8");
	return /^project_id = "([^"]+)"/m.exec(config)?.[1] ?? null;
}

/** Why a container cannot be the reference, or null. */
export function referenceProblem(reference, stackId) {
	if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(reference)) {
		return "--reference must be a container name";
	}
	if (
		stackId !== null &&
		reference.toLowerCase().endsWith(`_${stackId.toLowerCase()}`)
	) {
		return "that container belongs to the stack with real data; it is never a reference";
	}
	if (reference === CONTAINER)
		return "the drill's own container is no reference";
	return null;
}

/** `docker run` for the drill's container. No -p and --network none: it is reached through docker exec only. */
export function runArgs(image) {
	return [
		"run",
		"-d",
		"--rm",
		"--pull",
		"never",
		"--name",
		CONTAINER,
		"--label",
		`${LABEL}=1`,
		"--network",
		"none",
		"-e",
		"POSTGRES_PASSWORD",
		image,
		"postgres",
		"-D",
		"/etc/postgresql",
		"-c",
		"cron.launch_active_jobs=off",
	];
}

/** The timer inside the container that stops it (and so removes it) when nobody did before. */
export function timerArgs(minutes) {
	return [
		"exec",
		"-d",
		CONTAINER,
		"sh",
		"-c",
		`sleep ${minutes * 60}; kill -INT 1`,
	];
}

const docker = (args, options) => execute("docker", args, options);

async function containerState() {
	const listed = await docker([
		"ps",
		"-a",
		"--filter",
		`name=^${CONTAINER}$`,
		"--format",
		"{{.Names}}",
	]);
	if (listed.stdout.trim() === "") return "absent";
	const label = await docker([
		"inspect",
		CONTAINER,
		"--format",
		`{{index .Config.Labels "${LABEL}"}}`,
	]);
	return label.stdout.trim() === "1" ? "drill" : "foreign";
}

export async function removeContainer() {
	await docker(["rm", "-f", "-v", CONTAINER]);
	return (await containerState()) === "absent";
}

async function chooseImage(options) {
	if (options.image !== undefined) return options.image;
	if (options.reference !== undefined) {
		const image = await docker([
			"inspect",
			options.reference,
			"--format",
			"{{.Config.Image}}",
		]);
		if (image.status === 0 && image.stdout.trim() !== "") {
			return image.stdout.trim();
		}
	}
	const local = await docker([
		"images",
		IMAGE_REPOSITORY,
		"--format",
		"{{.Repository}}:{{.Tag}}",
	]);
	const images = local.stdout.split("\n").filter((line) => line !== "");
	if (images.length === 1) return images[0];
	throw new Refusal(
		images.length === 0
			? `no ${IMAGE_REPOSITORY} image is on this machine (it is never pulled here): start a local stack once, or give --image`
			: `${images.length} ${IMAGE_REPOSITORY} images are on this machine: say which with --image`,
	);
}

/** Everything that is checked before anything is started. Throws Refusal. */
async function prepare(options) {
	const version = await docker(["version", "--format", "{{.Server.Version}}"]);
	if (version.status !== 0) {
		throw new Refusal(
			version.stderr.includes("could not start")
				? "docker was not found"
				: "the Docker engine does not answer",
		);
	}
	if (!existsSync(options.identity) || !statSync(options.identity).isFile()) {
		throw new Refusal("the age key file was not found");
	}
	let parts;
	try {
		parts = backupParts(options.backup);
	} catch (error) {
		throw new Refusal(error.message);
	}
	const broken = backupProblem(parts);
	if (broken !== null) throw new Refusal(broken);
	let expect;
	if (options.expect !== undefined) {
		if (!existsSync(options.expect))
			throw new Refusal("--expect names no readable file");
		try {
			expect = expectText(readFileSync(options.expect, "utf8"));
		} catch (error) {
			throw new Refusal(error.message);
		}
	}
	let platformSql;
	if (options.platformSql !== undefined) {
		if (
			!existsSync(options.platformSql) ||
			statSync(options.platformSql).size === 0
		) {
			throw new Refusal("--platform-sql names no readable file");
		}
		platformSql = readFileSync(options.platformSql, "utf8");
	}
	if (options.reference !== undefined) {
		const problem = referenceProblem(options.reference, ownStackId());
		if (problem !== null) throw new Refusal(problem);
		const running = await docker([
			"inspect",
			options.reference,
			"--format",
			"{{.State.Running}}",
		]);
		if (running.stdout.trim() !== "true") {
			throw new Refusal("the reference container is not running");
		}
	}
	const image = await chooseImage(options);
	const present = await docker(["image", "inspect", image, "--format", "ok"]);
	if (present.status !== 0) {
		throw new Refusal(
			"that image is not on this machine (it is never pulled here)",
		);
	}
	const state = await containerState();
	if (state === "foreign") {
		throw new Refusal(
			`a container named ${CONTAINER} exists and is not a drill's; nothing was touched`,
		);
	}
	if (state === "drill") {
		console.log(
			"restore-drill: removing the container an earlier drill left behind",
		);
		if (!(await removeContainer())) {
			throw new Refusal("the earlier drill's container could not be removed");
		}
	}
	return { parts, expect, platformSql, image };
}

export async function startContainer(image, minutes) {
	const started = await docker(runArgs(image), {
		// This run's only, never printed; the container is reached through its own socket, not with it.
		env: {
			...process.env,
			POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
		},
	});
	if (started.status !== 0) {
		throw new DrillFailure("the container did not start");
	}
	await docker(timerArgs(minutes));
	for (let second = 0; second < 120; second += 1) {
		const running = await docker([
			"inspect",
			CONTAINER,
			"--format",
			"{{.State.Running}}",
		]);
		if (running.stdout.trim() !== "true") break;
		// The image first runs its setup on a server that listens on its socket only, then restarts: the database is
		// ready when the server answers on TCP inside the container (which has no network beyond its own loopback).
		const listening = await docker([
			"exec",
			CONTAINER,
			"pg_isready",
			"-q",
			"-U",
			"postgres",
			"-h",
			"127.0.0.1",
			"-p",
			"5432",
		]);
		if (listening.status !== 0) {
			await new Promise((done) => setTimeout(done, 1000));
			continue;
		}
		const answer = await docker([
			"exec",
			CONTAINER,
			"psql",
			"-U",
			"supabase_admin",
			"-d",
			"postgres",
			"-X",
			"-q",
			"-At",
			"-c",
			"select split_part(version(), ' on ', 1) || ', scheduled jobs ' || current_setting('cron.launch_active_jobs')",
		]);
		if (answer.status === 0 && answer.stdout.trim() !== "") {
			return answer.stdout.trim();
		}
		await new Promise((done) => setTimeout(done, 1000));
	}
	throw new DrillFailure(
		"the database was not ready within 120 seconds (is this the Supabase Postgres image?)",
	);
}

export async function drill(options, say = console.log) {
	const started = Date.now();
	const seconds = () => Math.round((Date.now() - started) / 1000);
	const step = (text) => say(`\n[${String(seconds()).padStart(4)}s] ${text}`);
	const prepared = await prepare(options);
	const { parts, image } = prepared;
	const source = { parts, identityFile: options.identity, age: options.age };
	say(
		`restore drill: ${basename(parts[0])}${parts.length > 1 ? ` and ${parts.length - 1} more part(s)` : ""} (${bytesOf(parts)} bytes encrypted), expected system ${options.system}`,
	);
	say(`image:         ${image}`);
	say(
		`decrypt with:  ${options.age === undefined ? "scripts/age-node.mjs" : basename(options.age)}`,
	);

	let created = false;
	let verdict = { reasons: ["no verdict was reached"] };
	const finish = async () => {
		let cleanup = "no container was started";
		const passed = verdict.reasons.length === 0;
		if (created) {
			const keep =
				(passed && options.keep) || (!passed && options.keepOnFailure);
			if (keep) {
				cleanup = `container KEPT on request, with the plain dump inside; it stops itself ${options.minutes} min after its start (remove it now: docker rm -f -v ${CONTAINER})`;
			} else if (await removeContainer()) {
				cleanup = "container removed, and the decrypted dump with it";
			} else {
				cleanup = `container NOT removed (docker rm -f -v ${CONTAINER})`;
				verdict.reasons.push("the container could not be removed");
			}
		}
		for (const line of verdictBox({ verdict, seconds: seconds(), cleanup })) {
			say(line);
		}
		return verdict.reasons.length === 0;
	};
	const interrupted = () => {
		verdict = { reasons: ["interrupted before the end"] };
		finish().finally(() => process.exit(130));
	};
	process.once("SIGINT", interrupted);
	process.once("SIGTERM", interrupted);

	try {
		// A wrong key is the failure that matters most, so it is found before a container exists.
		step("0/6 check that the key opens the backup");
		const locked = await keyProblem(source);
		if (locked !== null) throw new DrillFailure(locked);
		say("  yes: the key opens it and a gzip archive is inside");

		step(
			`1/6 start the throwaway database (${CONTAINER}, no network, no published port)`,
		);
		created = true;
		say(`  ${await startContainer(image, options.minutes)}`);
		say(
			`  it stops and removes itself after ${options.minutes} minutes whatever happens to this script`,
		);

		step(
			"2/6 join, decrypt and unpack (plain files exist only inside the container)",
		);
		const archive = await unpack({
			docker: "docker",
			container: CONTAINER,
			source: decrypted(source),
			say,
		});
		say(
			archive.manifest === null
				? "  no manifest in this archive (a backup made before the manifest existed)"
				: `  manifest: system ${archive.manifest.system_id}, schema ${/^\d+$/.test(archive.manifest.schema_version ?? "") ? archive.manifest.schema_version : "unknown"}, stamp ${/^\d{8}T\d{6}Z$/.test(archive.manifest.stamp ?? "") ? archive.manifest.stamp : "unknown"}`,
		);

		step(
			"3/6 give the database the platform's schemas the dump expects (auth, storage, ...)",
		);
		say(
			`  the dump carries rows for, but no definition of: ${archive.needed.join(" ") || "(none)"}`,
		);
		if (archive.needed.length > 0) {
			const inArchive =
				archive.files["platform-schema.sql"] !== undefined &&
				archive.files["storage-schema.sql"] !== undefined;
			let definition;
			if (inArchive) definition = { from: "archive" };
			else if (prepared.platformSql !== undefined)
				definition = { from: "file", text: prepared.platformSql };
			else if (options.reference !== undefined)
				definition = { from: "reference", container: options.reference };
			else {
				throw new DrillFailure(
					"this archive does not hold the platform's definitions (a backup made before they were added): give --reference <a running local stack's database container> or --platform-sql <a file saved with --save-platform-sql>",
				);
			}
			await platform({
				docker: "docker",
				container: CONTAINER,
				needed: archive.needed,
				definition,
				say,
			});
			if (options.savePlatformSql !== undefined) {
				writeFileSync(
					options.savePlatformSql,
					await appliedDefinition({ docker: "docker", container: CONTAINER }),
				);
				say(`  definition saved to ${basename(options.savePlatformSql)}`);
			}
		}

		step(
			"4/6 restore roles, schema, data, migration history and policies in one transaction, triggers off",
		);
		const restoreStarted = seconds();
		const restored = await restore({
			docker: "docker",
			container: CONTAINER,
			flavour: "docker",
			say,
		});
		say(`  restored in ${seconds() - restoreStarted} s`);

		step("5/6 count every table and compare");
		const facts = await verify({
			docker: "docker",
			container: CONTAINER,
			flavour: "docker",
			expect: prepared.expect,
			countsOut:
				options.countsOut === undefined
					? undefined
					: (text) => writeFileSync(options.countsOut, text),
			say,
		});
		say(
			`  like restore-drill.mjs counts it: ${facts.official_tables} tables, ${facts.official_rows} rows (public, app and auth.users)`,
		);

		step("6/6 verdict");
		verdict = judge({
			facts,
			archive,
			options: { ...options, flavour: "docker" },
			policies: restored.policies,
		});
		say(
			`  ${facts.tables} tables, ${facts.dumped} rows in the dump, ${facts.restored} rows restored, ${facts.different} table(s) different`,
		);
	} catch (error) {
		if (!(error instanceof DrillFailure)) {
			verdict = {
				reasons: [`stopped before the end (${error.code ?? error.name})`],
			};
		} else {
			verdict = { reasons: [error.message] };
		}
	}
	process.removeListener("SIGINT", interrupted);
	process.removeListener("SIGTERM", interrupted);
	return finish();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	let options;
	try {
		options = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`restore-drill: refused: ${error.message}`);
		process.exit(2);
	}
	drill(options).then(
		(passed) => process.exit(passed ? 0 : 1),
		(error) => {
			if (error instanceof Refusal) {
				console.error(`restore-drill: refused: ${error.message}`);
				process.exit(2);
			}
			console.error(`restore-drill: failed (${error.code ?? error.name})`);
			process.exit(1);
		},
	);
}
