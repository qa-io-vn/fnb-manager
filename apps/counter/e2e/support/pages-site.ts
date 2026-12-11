import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import {
	E2E_PAGES_PORT,
	PAGES_BEFORE_MARK,
	PAGES_BUILD_COOKIE,
	PAGES_BUILD_OF_BEFORE,
	PAGES_COUNTER_PATH,
	PAGES_REPOSITORY_PATH,
	PAGES_SECOND_BRAND,
	PAGES_SECOND_COUNTER_PATH,
} from "./ports";

/**
 * The Pages stand-in of the counter's end-to-end suite (issue #334): it builds the counter with the base path it has
 * on GitHub Pages next to the manager app ("/<repository>/counter/"), checks the bundle for secrets, puts the build in
 * a site folder beside a stand-in for the manager app, and serves that folder the way a Pages project site serves its
 * artifact. It is what `pnpm exec playwright test --project=pages-chromium` starts; nothing here reaches the network.
 * A second build of the counter, for another brand of the same system, sits in a folder beside the first: two shops'
 * counters on one origin, which share the origin's storage (two-counters.pages.spec.ts).
 *
 * What it copies from GitHub Pages, because the suite relies on it:
 * - only the repository's folder is served ("/<repository>/"); any other path is a 404;
 * - files are static: a folder gets its index.html, a folder asked for without the last slash is answered with a 301 to
 *   the address with it, a path that is not a file is a 404 (never the app's index.html: that would hide a missing
 *   asset), and a 404.html at the site's root, when the artifact has one, is the body of every 404;
 * - nothing outside the artifact can be read, whatever the path (dot segments, encoded slashes and backslashes are 404).
 * The artifact has no 404.html: both apps route on the hash, so a path is always a real file.
 *
 * One thing it adds, to stand for a deploy over time: a browser that carries the cookie PAGES_BUILD_COOKIE with the
 * value "before" is answered, in the second counter's folder, with a build of before: the service worker byte for byte
 * as it was shipped until the storage keys carried the brand (worker-of-before.js) and a page of its own that asks for
 * it. Without the cookie the same addresses answer the build of today, so taking the cookie away is the deploy.
 * The build is the deploy's: neutral (COUNTER_NEUTRAL_BRAND=1), so it carries no shop name at all.
 */

const appRoot = resolve(import.meta.dirname, "..", "..");
const siteRoot = join(appRoot, "node_modules", ".cache", "e2e-pages-site");
/** the counters of the site: the folder of each in the artifact, the base path it is built for and its brand */
const COUNTERS = [
	{ folder: "counter", basePath: PAGES_COUNTER_PATH, brand: "brand-1" },
	{
		folder: "counter-two",
		basePath: PAGES_SECOND_COUNTER_PATH,
		brand: PAGES_SECOND_BRAND,
	},
] as const;
const TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".webmanifest": "application/manifest+json",
	".json": "application/json",
	".png": "image/png",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
};

/** What the second counter's folder answers to a browser that is still on the deploy of before: its page and its worker. */
function buildOfBefore(): ReadonlyMap<
	string,
	{ readonly type: string; readonly body: string }
> {
	const page = {
		type: TYPES[".html"] ?? "text/html",
		body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Counter, a build of before</title></head><body><main id="${PAGES_BEFORE_MARK}">Counter, a build of before</main><script>window.addEventListener("load", () => { void navigator.serviceWorker?.register("./sw.js", { scope: "./" }); });</script></body></html>\n`,
	};
	return new Map([
		[PAGES_SECOND_COUNTER_PATH, page],
		[`${PAGES_SECOND_COUNTER_PATH}index.html`, page],
		[
			`${PAGES_SECOND_COUNTER_PATH}sw.js`,
			{
				type: TYPES[".js"] ?? "text/javascript",
				body: readFileSync(
					join(import.meta.dirname, "worker-of-before.js"),
					"utf8",
				),
			},
		],
	]);
}

const BEFORE = buildOfBefore();
const CARRIES_BEFORE = new RegExp(
	`(?:^|;\\s*)${PAGES_BUILD_COOKIE}=${PAGES_BUILD_OF_BEFORE}(?:;|$)`,
);

function build(): void {
	mkdirSync(siteRoot, { recursive: true });
	for (const counter of COUNTERS) {
		const counterOut = join(siteRoot, counter.folder);
		const environment: NodeJS.ProcessEnv = {
			...process.env,
			VITE_BASE_PATH: counter.basePath,
			VITE_BRAND_KEY: counter.brand,
			// the deploy's build shows no invented shop name: the sign-in screen has a line without a brand
			COUNTER_NEUTRAL_BRAND: "1",
		};
		// the CI build is the neutral one: a brand's file named in the shell is not read
		delete environment.COUNTER_APP_CONFIG;
		execFileSync(
			process.execPath,
			[
				join(appRoot, "node_modules", "vite", "bin", "vite.js"),
				"build",
				"--outDir",
				counterOut,
				"--emptyOutDir",
			],
			{ cwd: appRoot, env: environment, stdio: "inherit" },
		);
		execFileSync(
			process.execPath,
			[join(appRoot, "scripts", "check-bundle.mjs"), counterOut],
			{ cwd: appRoot, stdio: "inherit" },
		);
	}
	// the manager app's stand-in: a page of its own at the root of the repository's folder
	writeFileSync(
		join(siteRoot, "index.html"),
		'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Manager app stand-in</title></head><body><main id="manager-stand-in">Manager app stand-in</main></body></html>\n',
	);
}

type Resolved =
	| { readonly kind: "file"; readonly path: string }
	| { readonly kind: "redirect"; readonly location: string }
	| { readonly kind: "missing" };

/** The file a request path names in the artifact, as a static host decides it. */
function resolveRequest(pathname: string): Resolved {
	if (`${pathname}/` === PAGES_REPOSITORY_PATH) {
		return { kind: "redirect", location: PAGES_REPOSITORY_PATH };
	}
	if (!pathname.startsWith(PAGES_REPOSITORY_PATH)) return { kind: "missing" };
	const rest = pathname.slice(PAGES_REPOSITORY_PATH.length).split("/");
	const trailingSlash = rest[rest.length - 1] === "";
	const names = trailingSlash ? rest.slice(0, -1) : rest;
	const decoded: string[] = [];
	for (const name of names) {
		let text: string;
		try {
			text = decodeURIComponent(name);
		} catch {
			return { kind: "missing" };
		}
		if (text === "" || text === "." || text === ".." || /[\\/\0]/.test(text)) {
			return { kind: "missing" };
		}
		decoded.push(text);
	}
	const path = join(siteRoot, ...decoded);
	if (path !== siteRoot && !path.startsWith(`${siteRoot}${sep}`)) {
		return { kind: "missing" };
	}
	if (!existsSync(path)) return { kind: "missing" };
	if (statSync(path).isDirectory()) {
		if (!trailingSlash) {
			// the address is the one that was asked for plus a slash: it starts with the repository's folder and names a
			// real folder, so it can only lead further into the artifact
			return { kind: "redirect", location: `${pathname}/` };
		}
		const index = join(path, "index.html");
		return existsSync(index)
			? { kind: "file", path: index }
			: { kind: "missing" };
	}
	return trailingSlash ? { kind: "missing" } : { kind: "file", path };
}

async function notFound(): Promise<string> {
	const custom = join(siteRoot, "404.html");
	return existsSync(custom)
		? await readFile(custom, "utf8")
		: "<!doctype html><title>404</title><h1>File not found</h1>\n";
}

function serve(): void {
	const server = createServer((request, response) => {
		void (async () => {
			const method = request.method ?? "GET";
			if (method !== "GET" && method !== "HEAD") {
				response.writeHead(405, { allow: "GET, HEAD" });
				response.end();
				return;
			}
			// the path as sent, up to the query: never parsed as an address, so "//host/…" is just a path
			const pathname = (request.url ?? "/").split(/[?#]/)[0] ?? "/";
			const before = CARRIES_BEFORE.test(request.headers.cookie ?? "")
				? BEFORE.get(pathname)
				: undefined;
			if (before !== undefined) {
				response.writeHead(200, {
					"content-type": before.type,
					"cache-control": "no-cache",
				});
				response.end(method === "HEAD" ? undefined : before.body);
				return;
			}
			const found = resolveRequest(pathname);
			if (found.kind === "redirect") {
				response.writeHead(301, { location: found.location });
				response.end();
				return;
			}
			if (found.kind === "missing") {
				const page = await notFound();
				response.writeHead(404, {
					"content-type": TYPES[".html"] ?? "text/html",
					"cache-control": "no-cache",
				});
				response.end(method === "HEAD" ? undefined : page);
				return;
			}
			const body = await readFile(found.path);
			response.writeHead(200, {
				"content-type":
					TYPES[extname(found.path)] ?? "application/octet-stream",
				"cache-control": "no-cache",
			});
			response.end(method === "HEAD" ? undefined : body);
		})().catch(() => {
			response.writeHead(500);
			response.end();
		});
	});
	server.listen(E2E_PAGES_PORT, "127.0.0.1", () => {
		console.log(
			`pages stand-in on http://127.0.0.1:${E2E_PAGES_PORT}${PAGES_REPOSITORY_PATH}`,
		);
	});
}

build();
serve();
