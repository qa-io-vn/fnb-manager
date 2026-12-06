import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import {
	E2E_FRAMER_PORT,
	E2E_SESSION_PORT,
	SEEDED_FILE,
	SITE_ORIGIN,
} from "./ports";
import {
	connect,
	dropShop,
	hasWebOrdering,
	raiseLimits,
	restoreLimits,
	seedShop,
} from "./seed";

// The ordering site's end-to-end stack: the synthetic shop on a local Supabase stack (scripts/with-local-stack.mjs gives
// its loopback addresses), the real web-order-session function run by Deno against it with a synthetic key, and a page
// of another origin that frames the site. Nothing here reaches the cloud, Zalo, iPOS or a payment provider. Without a
// local stack, or on a stack without the web ordering back end, the suite is skipped (and says why).

export function denoPath(): string {
	if (process.env.DENO !== undefined && process.env.DENO !== "")
		return process.env.DENO;
	const local = join(
		process.env.LOCALAPPDATA ?? "",
		"fnb-deno",
		"2.7.3",
		"deno.exe",
	);
	return existsSync(local) ? local : "deno";
}

export function runSessionFunction(
	environment: Readonly<Record<string, string>>,
	port: number = E2E_SESSION_PORT,
): {
	child: ChildProcess;
	output: string[];
} {
	const functionDir = join(
		import.meta.dirname,
		"..",
		"..",
		"..",
		"..",
		"supabase",
		"functions",
		"web-order-session",
	);
	const output: string[] = [];
	const child = spawn(
		denoPath(),
		[
			"run",
			"--allow-net=127.0.0.1,localhost",
			"--allow-env",
			"--no-prompt",
			"--config",
			join(functionDir, "deno.json"),
			join(functionDir, "index.ts"),
		],
		{
			env: {
				PATH: process.env.PATH ?? "",
				SystemRoot: process.env.SystemRoot ?? "",
				USERPROFILE: process.env.USERPROFILE ?? "",
				LOCALAPPDATA: process.env.LOCALAPPDATA ?? "",
				DENO_DIR:
					process.env.DENO_DIR ??
					join(process.env.LOCALAPPDATA ?? "", "fnb-deno", "2.7.3"),
				NO_COLOR: "1",
				DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`,
				...environment,
			},
			windowsHide: true,
		},
	);
	child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
	child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
	return { child, output };
}

export async function waitForFunction(
	url: string,
	running: { child: ChildProcess; output: string[] },
): Promise<void> {
	for (let attempt = 0; attempt < 240; attempt += 1) {
		if (running.child.exitCode !== null)
			throw new Error(
				`web-order-session exited: ${running.output.slice(-5).join(" | ")}`,
			);
		try {
			// a request from no allowed origin is refused with the function's own status: it is up
			const response = await fetch(url, {
				method: "POST",
				body: "{}",
				headers: { "content-type": "application/json" },
			});
			if (response.status === 403) return;
		} catch {
			// not up yet
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(
		`web-order-session did not start: ${running.output.slice(-5).join(" | ")}`,
	);
}

/** A page of another origin that puts the site in a frame (the clickjacking case). */
export function serveFramer(
	page = `${SITE_ORIGIN}/#/giao-hang`,
	port: number = E2E_FRAMER_PORT,
): Promise<Server> {
	const server = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		response.end(
			`<!doctype html><title>framer</title><iframe id="site" src="${page}" width="390" height="700"></iframe>`,
		);
	});
	return new Promise((resolve, reject) => {
		server.on("error", reject);
		server.listen(port, "127.0.0.1", () => resolve(server));
	});
}

export default async function globalSetup(): Promise<() => Promise<void>> {
	const cacheDir = join(import.meta.dirname, "..", ".cache");
	mkdirSync(cacheDir, { recursive: true });
	const seededPath = join(cacheDir, SEEDED_FILE);
	const supabaseUrl = process.env.SUPABASE_URL ?? "";
	const databaseUrl = process.env.ORDER_WEB_DATABASE_URL ?? "";
	const secretKey = process.env.SUPABASE_SECRET_KEY ?? "";
	if (
		process.env.ORDER_WEB_LOCAL_STACK !== "1" ||
		supabaseUrl === "" ||
		databaseUrl === "" ||
		secretKey === ""
	) {
		writeFileSync(
			seededPath,
			JSON.stringify({
				skip: "no local stack (run through scripts/with-local-stack.mjs)",
			}),
		);
		return async () => undefined;
	}
	const sql = connect(databaseUrl);
	if (!(await hasWebOrdering(sql))) {
		await sql.end();
		writeFileSync(
			seededPath,
			JSON.stringify({
				skip: "the local stack lacks the web ordering migrations (2A, 2D)",
			}),
		);
		return async () => undefined;
	}
	const shop = await seedShop(sql, SITE_ORIGIN);
	const limits = await raiseLimits(sql);
	const running = runSessionFunction({
		SUPABASE_URL: supabaseUrl,
		SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }),
		WEB_ORDER_ORIGINS: `${SITE_ORIGIN}=${shop.brandId}`,
		WEB_ORDER_KEY: randomBytes(32).toString("hex"),
		WEB_ORDER_PROXY_HOPS: "0",
		// loopback origins are taken only on a local stack
		ZALO_LOCAL_DEV: "1",
	});
	const framer = await serveFramer();
	const cleanUp = async () => {
		running.child.kill();
		framer.close();
		await restoreLimits(sql, limits);
		await dropShop(sql, SITE_ORIGIN);
		await sql.end();
	};
	try {
		await waitForFunction(`http://127.0.0.1:${E2E_SESSION_PORT}`, running);
	} catch (error) {
		await cleanUp();
		throw error;
	}
	writeFileSync(seededPath, JSON.stringify({ skip: null, shop }));
	return cleanUp;
}
