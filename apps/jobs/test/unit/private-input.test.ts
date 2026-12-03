import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import { PathRefusedError } from "../../src/datapack/files.js";
import { assertPrivateInput } from "../../src/shop/paths.js";
import { capture } from "../support/capture.js";

// ISTQB design for the private-input guard (repo split step 4): a shop
// repository linked at docs/private/shops/<brand-key> is readable, but not its
// .git or .local folders, not an environment file, not a path that climbs with
// "..", not a link that leads out of the linked folder, and not a file the
// public repository tracks. Valid and invalid classes, each refusal on its own.

const DIRECTORY_LINK = process.platform === "win32" ? "junction" : "dir";

let scratch: string;
let repository: string;
let shop: string;
let elsewhere: string;

function git(cwd: string, ...args: string[]): void {
	const run = spawnSync("git", args, { cwd, stdio: "ignore" });
	if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
}

function write(path: string, text = "{}\n"): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

beforeAll(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "fnb-private-input-")));
	repository = join(scratch, "public");
	shop = join(scratch, "shop-repo");
	elsewhere = join(scratch, "elsewhere");
	mkdirSync(repository, { recursive: true });
	git(repository, "init", "-q");
	write(join(repository, ".gitignore"), "docs/private/\n");
	write(join(repository, "package.json"));
	write(join(repository, "docs", "private", "tracked.json"));
	write(join(repository, "docs", "private", "own.json"));
	git(
		repository,
		"add",
		"-f",
		".gitignore",
		"package.json",
		"docs/private/tracked.json",
	);

	mkdirSync(shop, { recursive: true });
	git(shop, "init", "-q");
	write(join(shop, "shop.json"));
	write(join(shop, "zalo", "brand-3.json"));
	write(join(shop, ".local", ".env"), "X=1\n");
	write(join(shop, ".local", "notes.json"));
	write(join(shop, "x.env"), "X=1\n");
	write(join(shop, ".env.local"), "X=1\n");
	write(join(shop, "zalo", "Prod.ENV"), "X=1\n");
	write(join(elsewhere, "secret.json"));
	symlinkSync(elsewhere, join(shop, "zalo", "escape"), DIRECTORY_LINK);

	mkdirSync(join(repository, "docs", "private", "shops"), { recursive: true });
	symlinkSync(
		shop,
		join(repository, "docs", "private", "shops", "brand-3"),
		DIRECTORY_LINK,
	);
	symlinkSync(
		join(shop, ".git"),
		join(repository, "docs", "private", "git-alias"),
		DIRECTORY_LINK,
	);
});

afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function verdict(path: string, git?: string): string {
	try {
		assertPrivateInput(
			path,
			repository,
			repository,
			git === undefined ? {} : { git },
		);
		return "allowed";
	} catch (error) {
		if (error instanceof PathRefusedError) return error.reason;
		throw error;
	}
}

const LINKED = "docs/private/shops/brand-3";

describe("valid inputs", () => {
	it("reads a file of the linked shop and returns its real path", () => {
		expect(
			assertPrivateInput(`${LINKED}/zalo/brand-3.json`, repository, repository),
		).toBe(join(shop, "zalo", "brand-3.json"));
	});

	it("reads the linked folder itself, a file outside the repository and an ignored file of docs/private", () => {
		expect(verdict(LINKED)).toBe("allowed");
		expect(verdict(join(shop, "shop.json"))).toBe("allowed");
		expect(verdict("docs/private/own.json")).toBe("allowed");
	});
});

describe("refused: folders and files that hold secrets or history", () => {
	it.each([
		[`${LINKED}/.git/config`, "leads into a .git folder"],
		[`${LINKED}/.GIT/config`, "leads into a .git folder"],
		[`${LINKED}/.local/notes.json`, "leads into a .local folder"],
		[`${LINKED}/.local/.env`, "leads into a .local folder"],
		[`${LINKED}/x.env`, "is an environment file"],
		[`${LINKED}/.env.local`, "is an environment file"],
		[`${LINKED}/zalo/Prod.ENV`, "is an environment file"],
		["<shop>/.git/HEAD", "leads into a .git folder"],
	])("%s: %s", (path, reason) => {
		expect(verdict(path.replace("<shop>", shop))).toBe(reason);
	});

	it("refuses a .git folder reached through an innocent-looking link", () => {
		expect(verdict("docs/private/git-alias/config")).toBe(
			"leads into a .git folder",
		);
	});
});

describe("refused: traversal and links that lead out", () => {
	it.each([
		`${LINKED}/../../../package.json`,
		`${LINKED}/zalo/../shop.json`,
		"..\\public\\docs\\private\\own.json",
	])('refuses "%s" because it climbs with ".."', (path) => {
		expect(verdict(path)).toBe('climbs with ".."');
	});

	it("refuses a link inside the shop folder that leads out of it", () => {
		expect(verdict(`${LINKED}/zalo/escape/secret.json`)).toBe(
			"follows a link that leads out of its private folder",
		);
	});
});

describe("refused: files of the public repository", () => {
	it("refuses a tracked file below docs/private, although git ignores the folder", () => {
		expect(verdict("docs/private/tracked.json")).toBe(
			"is a file the repository tracks",
		);
	});

	it("refuses a tracked file outside docs/private", () => {
		expect(verdict("package.json")).toContain("not below docs/private/");
	});

	it("refuses a file of docs/private when git cannot answer", () => {
		expect(verdict("docs/private/own.json", "no-such-git-binary")).toContain(
			"git could not confirm",
		);
	});
});

describe("the CLI refuses before it connects, naming the reason and not the path", () => {
	it.each([
		[
			"zalo",
			"config",
			"set",
			"--tenant",
			"t",
			"--file",
			`${LINKED}/.local/notes.json`,
		],
		[
			"zalo",
			"oa-menu",
			"set",
			"--tenant",
			"t",
			"--brand",
			"brand-3",
			"--file",
			`${LINKED}/x.env`,
		],
		["shop", "check", "--shop", `${LINKED}/.git`],
	])("%s %s", async (...argv) => {
		const out = capture();
		const code = await runCli(
			argv,
			{ INIT_CWD: repository },
			{ streams: out.streams, loadEnvFile: false, rootDir: repository },
		);
		expect(code).toBe(2);
		expect(out.stderr()).toMatch(
			/must be kept outside the repository or below docs\/private\/ \(it (leads into a \.(git|local) folder|is an environment file)\)/,
		);
		expect(out.stderr()).not.toContain(shop);
	});
});
