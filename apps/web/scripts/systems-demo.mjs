/**
 * Shows the manager page over several local systems on this PC (design part 1, the shop switcher): reads each local
 * Supabase stack's address and publishable key with `supabase status`, builds VITE_SYSTEMS, and starts the dev server.
 * Loopback stacks only; nothing is sent anywhere else, and no key is printed.
 *
 *   node apps/web/scripts/systems-demo.mjs --stack p1=<stack folder> --stack p2=<stack folder> [--port 5195] [--name-tenants]
 *
 * A stack folder is the one holding `supabase/config.toml`. --name-tenants renames each stack's seeded demo tenant to
 * "Quán thử <n>" so the two shops are told apart (it writes only to those loopback databases). Sign in to each system
 * with the seeded development login (supabase/seed.sql).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(appRoot, "..", "..");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SEED_TENANT = "11111111-1111-4111-8111-111111111111";

function parseArguments(argv) {
	const stacks = [];
	let port = 5195;
	let nameTenants = false;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--stack") {
			const [id, ...rest] = (argv[++index] ?? "").split("=");
			stacks.push({ id, folder: resolve(rest.join("=")) });
		} else if (argument === "--port") {
			port = Number(argv[++index]);
		} else if (argument === "--name-tenants") {
			nameTenants = true;
		} else {
			throw new Error(`unknown argument ${argument}`);
		}
	}
	if (stacks.length < 1)
		throw new Error("give at least one --stack <id>=<folder>");
	for (const stack of stacks) {
		if (!/^[a-z0-9-]{1,16}$/.test(stack.id))
			throw new Error("a system id is 1 to 16 of a-z, 0-9, -");
		if (!existsSync(join(stack.folder, "supabase", "config.toml"))) {
			throw new Error(`no supabase/config.toml in the folder of ${stack.id}`);
		}
	}
	if (!Number.isInteger(port) || port < 1024 || port > 65535)
		throw new Error("bad --port");
	return { stacks, port, nameTenants };
}

function stackStatus(folder) {
	const cli = join(repoRoot, "node_modules", "supabase", "dist", "supabase.js");
	const result = spawnSync(process.execPath, [cli, "status", "-o", "env"], {
		cwd: folder,
		encoding: "utf8",
	});
	if (result.status !== 0)
		throw new Error("supabase status failed: is the stack started?");
	const values = Object.fromEntries(
		result.stdout
			.split(/\r?\n/)
			.map((line) => /^([A-Z_]+)="?([^"]*)"?$/.exec(line))
			.filter(Boolean)
			.map((match) => [match[1], match[2]]),
	);
	for (const name of ["API_URL", "PUBLISHABLE_KEY", "DB_URL"]) {
		if (!values[name]) throw new Error(`supabase status gave no ${name}`);
	}
	for (const name of ["API_URL", "DB_URL"]) {
		if (!LOOPBACK.has(new URL(values[name]).hostname))
			throw new Error("only a local stack can be shown");
	}
	return values;
}

async function nameTenant(databaseUrl, name) {
	const { default: postgres } = await import("postgres");
	const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
	try {
		await sql`update public.tenants set name = ${name} where id = ${SEED_TENANT}`;
	} finally {
		await sql.end({ timeout: 5 });
	}
}

const { stacks, port, nameTenants } = parseArguments(process.argv.slice(2));
const systems = [];
for (const [index, stack] of stacks.entries()) {
	const status = stackStatus(stack.folder);
	if (nameTenants) await nameTenant(status.DB_URL, `Quán thử ${index + 1}`);
	systems.push({
		id: stack.id,
		label: `Hệ thống ${index + 1}`,
		url: status.API_URL,
		publishableKey: status.PUBLISHABLE_KEY,
	});
	console.log(
		`system ${stack.id}: ${new URL(status.API_URL).host}, mail catcher at ${status.MAILPIT_URL ?? status.INBUCKET_URL ?? "(see supabase status)"}`,
	);
}
console.log(
	`open http://127.0.0.1:${port}/ and sign in to each system with the development login of supabase/seed.sql`,
);
const vite = spawn(
	process.execPath,
	[
		join(appRoot, "node_modules", "vite", "bin", "vite.js"),
		"--host",
		"127.0.0.1",
		"--port",
		String(port),
		"--strictPort",
	],
	{
		cwd: appRoot,
		stdio: "inherit",
		env: {
			...process.env,
			VITE_SYSTEMS: JSON.stringify(systems),
			VITE_SUPABASE_URL: "",
			VITE_SUPABASE_PUBLISHABLE_KEY: "",
		},
	},
);
vite.on("exit", (code) => process.exit(code ?? 0));
