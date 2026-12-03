import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	assertPrivateOutput,
	insideRepository,
	PathRefusedError,
	PRIVATE_FOLDER,
	realPathOf,
} from "../datapack/files.js";

// The CLI reads private input (a Zalo brand file, an OA menu, a shop folder)
// from outside the repository or from below docs/private/, where the owner's
// shop repositories are linked (docs/private/shops/<brand-key>). Through such a
// link the target lies outside the repository, so the output rule alone would
// let a command read anything in the shop repository: its .git folder, its
// ignored .local/ folder of real values, a .env file. This guard refuses those,
// refuses a path that climbs with "..", refuses a link inside a private folder
// that leads out of it, and refuses a file the public repository tracks.

export interface PrivateInputOptions {
	readonly git?: string;
}

const REFUSED_FOLDERS = new Set([".git", ".local"]);

function isEnvFile(name: string): boolean {
	const lower = name.toLowerCase();
	return (
		lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")
	);
}

function segments(path: string): string[] {
	return path.split(/[\\/]+/).filter((part) => part !== "");
}

function refusedPart(parts: readonly string[]): string | null {
	for (const part of parts) {
		if (REFUSED_FOLDERS.has(part.toLowerCase())) {
			return `leads into a ${part.toLowerCase()} folder`;
		}
	}
	const last = parts.at(-1);
	if (last !== undefined && isEnvFile(last)) return "is an environment file";
	return null;
}

function samePart(left: string | undefined, right: string): boolean {
	return process.platform === "win32"
		? left?.toLowerCase() === right
		: left === right;
}

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/** The first prefix of `parts` (from `from` segments on) that is a link. */
function firstLink(
	root: string,
	parts: readonly string[],
	from: number,
): string | null {
	for (let length = from; length <= parts.length; length += 1) {
		const prefix = join(root, ...parts.slice(0, length));
		if (isLink(prefix)) return prefix;
	}
	return null;
}

function trackedByGit(
	root: string,
	inside: string,
	git: string,
): boolean | null {
	const result = spawnSync(git, ["ls-files", "--error-unmatch", "--", inside], {
		cwd: root,
		stdio: "ignore",
		windowsHide: true,
	});
	if (result.error !== undefined) return null;
	return result.status === 0;
}

/**
 * Returns the real path of a private input, or throws PathRefusedError.
 * `path` is the path as the user gave it (relative to `base`).
 */
export function assertPrivateInput(
	path: string,
	base: string,
	rootDir: string,
	options: PrivateInputOptions = {},
): string {
	if (segments(path).includes("..")) {
		throw new PathRefusedError(path, 'climbs with ".."');
	}
	const lexical = resolve(base, path);
	const root = realPathOf(rootDir);
	const lexicalRoot = resolve(rootDir);
	const lexicalParts = segments(lexical);
	const byName = refusedPart(lexicalParts);
	if (byName !== null) throw new PathRefusedError(path, byName);

	const target = realPathOf(lexical);
	const realByName = refusedPart(segments(target));
	if (realByName !== null) throw new PathRefusedError(path, realByName);

	// Below docs/private/, the first link on the way (docs/private/shops/brand-3,
	// or an alias such as docs/private/zalo) may lead to the owner's folder,
	// but nothing further down may lead out of that folder.
	const insideLexical =
		insideRepository(lexical, lexicalRoot) ?? insideRepository(lexical, root);
	if (insideLexical !== null && insideLexical !== "") {
		const parts = insideLexical.split(sep);
		const link =
			samePart(parts[0], PRIVATE_FOLDER[0]) &&
			samePart(parts[1], PRIVATE_FOLDER[1])
				? firstLink(lexicalRoot, parts, PRIVATE_FOLDER.length + 1)
				: null;
		if (link !== null && link !== lexical) {
			const entry = realPathOf(link);
			const within = relative(entry, target);
			if (
				within === ".." ||
				within.startsWith(`..${sep}`) ||
				isAbsolute(within)
			) {
				throw new PathRefusedError(
					path,
					"follows a link that leads out of its private folder",
				);
			}
		}
	}

	assertPrivateOutput(lexical, rootDir, options);

	const inside = insideRepository(target, root);
	if (inside !== null && inside !== "") {
		const tracked = trackedByGit(
			root,
			inside.split(sep).join("/"),
			options.git ?? "git",
		);
		if (tracked !== false) {
			throw new PathRefusedError(
				path,
				tracked === null
					? "is inside the repository, and git could not confirm that it does not track the file"
					: "is a file the repository tracks",
			);
		}
	}
	return target;
}

/** The folder a relative path starts from: where the command was typed. */
export function inputBase(env: {
	readonly INIT_CWD?: string | undefined;
}): string {
	return env.INIT_CWD?.trim() ? env.INIT_CWD : process.cwd();
}

/**
 * Resolves a --file argument through assertPrivateInput and turns a refusal
 * into the usage message of the option, with the reason (never the path).
 */
export function privateInputFile(
	option: string,
	file: string,
	env: { readonly INIT_CWD?: string | undefined },
	rootDir: string,
	makeError: (message: string) => Error,
): string {
	try {
		return assertPrivateInput(file, inputBase(env), rootDir);
	} catch (error) {
		if (error instanceof PathRefusedError) {
			throw makeError(
				`${option} must be kept outside the repository or below docs/private/ (it ${error.reason})`,
			);
		}
		throw error;
	}
}
