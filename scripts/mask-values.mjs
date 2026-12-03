#!/usr/bin/env node
// Masks the values of the named environment variables in a GitHub Actions log before anything can print them:
// GitHub masks secrets by itself, but not repository or environment variables (vars.*), not values read from
// database rows, and not the parts of a value (the host of a URL, the project ref in its first label).
//
//   node scripts/mask-values.mjs NAME [NAME …]
//
// For each named variable that is set and not empty it prints `::add-mask::<value>`, one line per line of a
// multi-line value, and for a URL also its host and the first label of the host when that label is at least 6
// characters (a Supabase project ref). It prints nothing else, never a name beside a value, and exits 2 when
// called without a name. Outside GitHub Actions (GITHUB_ACTIONS unset) it prints nothing, so a local run cannot
// echo a value either.
import { fileURLToPath } from "node:url";

const MIN_PART = 6;

/** The strings to mask for one value. */
export function maskParts(value) {
	const parts = new Set();
	for (const line of value.split(/\r?\n/)) {
		const text = line.trim();
		if (text === "") continue;
		parts.add(text);
		let url = null;
		try {
			url = new URL(text);
		} catch {}
		if (url !== null && url.hostname !== "") {
			parts.add(url.hostname);
			const first = url.hostname.split(".")[0];
			if (first.length >= MIN_PART) parts.add(first);
			if (url.username.length >= MIN_PART) {
				parts.add(decodeURIComponent(url.username));
				for (const piece of decodeURIComponent(url.username).split(".")) {
					if (piece.length >= MIN_PART) parts.add(piece);
				}
			}
		}
	}
	return [...parts];
}

export function maskLines(names, env) {
	const lines = [];
	for (const name of names) {
		const value = env[name];
		if (typeof value !== "string" || value === "") continue;
		for (const part of maskParts(value)) lines.push(`::add-mask::${part}`);
	}
	return lines;
}

function main(argv) {
	if (argv.length === 0) {
		console.error("usage: node scripts/mask-values.mjs NAME [NAME …]");
		process.exit(2);
	}
	if (!process.env.GITHUB_ACTIONS) return;
	for (const line of maskLines(argv, process.env))
		process.stdout.write(`${line}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2));
}
