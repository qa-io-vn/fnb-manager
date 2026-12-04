import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import {
	checkShopFiles,
	crossShopProblems,
	looksLikeIdentifier,
	looksLikeSecret,
	type ShopManifest,
	shopManifestSchema,
} from "../../src/shop/manifest.js";
import { parseSystems } from "../../src/shop/systems.js";
import { capture } from "../support/capture.js";

// ISTQB design: equivalence classes of valid and invalid manifests and names
// files, boundaries (empty and duplicate modes, one address twice, system ids at
// the edge of the pattern), and security cases (a secret-shaped value in a names
// file, a URL, email, phone or id in a note, a message that would echo a value).

const FIXTURES = resolve(import.meta.dirname, "../fixtures/shops");
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const DEPLOYED = { deployedSystems: ["p1"] };

function fixture(brand: string, file: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(FIXTURES, brand, file), "utf8"));
}

const SHOP_1 = fixture("brand-1", "shop.json");
const NAMES_1 = fixture("brand-1", "secrets.names.json");

function check(
	shop: Record<string, unknown>,
	names: unknown = NAMES_1,
	deployed = DEPLOYED,
) {
	return checkShopFiles(JSON.stringify(shop), JSON.stringify(names), deployed);
}

function fields(result: ReturnType<typeof check>): string[] {
	return result.problems.map((problem) => `${problem.file}:${problem.field}`);
}

function namesWith(entry: Record<string, unknown>) {
	return { secrets: [entry] };
}

// Values that must never come back in a message. They are put together at run
// time so that the public-safety scan and gitleaks do not take this file for a
// leak.
const SECRET_JWT = [
	"eyJ",
	"hbGciOiJIUzI1NiJ9.",
	"ey",
	"Jyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJl",
].join("");
const SECRET_KEY = ["sb_", "secret_Zq81mXvT0pLw3nKd9"].join("");
const SECRET_HEX = "9f2c".repeat(8);
const SECRET_RUN = ["Ab3dEf6hIj9kLm2nOp", "5qRs8tUv1wXy4zZ7"].join("");

describe("shop.json: valid equivalence classes", () => {
	it("accepts the active brand-1 fixture (p1, iPOS, delivery)", () => {
		expect(check(SHOP_1).problems).toEqual([]);
	});

	it("accepts the planned brand-3 fixture on a system that is not deployed yet", () => {
		const result = check(
			fixture("brand-3", "shop.json"),
			fixture("brand-3", "secrets.names.json"),
		);
		expect(result.problems).toEqual([]);
		expect(result.manifest?.system).toBe("p2");
	});

	it("accepts a planned stub with no mode, no tenant and no address", () => {
		const stub = {
			...SHOP_1,
			brandKey: "brand-4",
			tenantSlug: null,
			system: "p2",
			systemHost: false,
			codeRef: null,
			status: "planned",
			modes: [],
			pos: "none",
			origins: { manager: null, counter: null, order: null, website: null },
			zalo: { config: null, copy: null, counterCopy: null },
		};
		expect(check(stub, { secrets: [] }).problems).toEqual([]);
	});

	it("accepts every mode once (the upper boundary)", () => {
		const all = {
			...SHOP_1,
			modes: ["delivery", "table", "takeaway", "pickup"],
		};
		expect(check(all).problems).toEqual([]);
	});

	it.each(["main", "release-2", "release-web-1", "abc1234", "a".repeat(40)])(
		"accepts the code ref %s",
		(codeRef) => {
			expect(check({ ...SHOP_1, codeRef }).problems).toEqual([]);
		},
	);
});

describe("shop.json: invalid equivalence classes and boundaries", () => {
	it.each([
		["p0", "below the range"],
		["p100", "above the range"],
		["P1", "upper case"],
		["prod", "not an id"],
		["", "empty"],
	])("refuses the system id %j (%s)", (system) => {
		expect(fields(check({ ...SHOP_1, system }))).toContain("shop.json:system");
	});

	it("refuses an active shop on a system missing from config/systems.json", () => {
		const result = check({ ...SHOP_1, system: "p2" }, { secrets: [] });
		expect(result.problems).toEqual([
			expect.objectContaining({
				field: "system",
				message: expect.stringContaining("not a deployed system"),
			}),
		]);
	});

	it("refuses a missing brand key and a brand key of the wrong shape", () => {
		const { brandKey: _drop, ...missing } = SHOP_1;
		expect(fields(check(missing))).toContain("shop.json:brandKey");
		for (const brandKey of ["brand-0", "Brand-1", "brand-", "shop-1"]) {
			expect(fields(check({ ...SHOP_1, brandKey }))).toContain(
				"shop.json:brandKey",
			);
		}
	});

	it("refuses a status other than active or planned", () => {
		for (const status of ["live", "ACTIVE", "", null]) {
			expect(fields(check({ ...SHOP_1, status }))).toContain(
				"shop.json:status",
			);
		}
	});

	it("refuses an active shop with no mode (lower boundary) and a mode twice", () => {
		expect(fields(check({ ...SHOP_1, modes: [] }))).toEqual([
			"shop.json:modes",
		]);
		expect(fields(check({ ...SHOP_1, modes: ["table", "table"] }))).toEqual([
			"shop.json:modes",
		]);
		expect(fields(check({ ...SHOP_1, modes: ["drive-in"] }))).toEqual([
			"shop.json:modes.0",
		]);
	});

	it("refuses an active shop without its tenant slug", () => {
		expect(fields(check({ ...SHOP_1, tenantSlug: null }))).toEqual([
			"shop.json:tenantSlug",
		]);
	});

	it("refuses one address twice, also with a different case or trailing slash", () => {
		const origins = {
			manager: "https://manager.example.com",
			counter: "https://MANAGER.example.com/",
			order: null,
			website: null,
		};
		expect(fields(check({ ...SHOP_1, origins }))).toEqual([
			"shop.json:origins.counter",
		]);
	});

	it.each([
		"http://manager.example.com",
		"https://user:pass@example.com",
		"https://manager.example.com/?key=1",
		"manager.example.com",
		"javascript:alert(1)",
	])("refuses the address %s", (manager) => {
		const origins = { ...(SHOP_1.origins as object), manager };
		expect(fields(check({ ...SHOP_1, origins }))).toContain(
			"shop.json:origins.manager",
		);
	});

	it("refuses an unknown field, at the top and inside origins", () => {
		expect(fields(check({ ...SHOP_1, password: "x" }))).toEqual([
			"shop.json:(file)",
		]);
		const origins = { ...(SHOP_1.origins as object), admin: null };
		expect(fields(check({ ...SHOP_1, origins }))).toEqual([
			"shop.json:origins",
		]);
	});

	it("refuses a Zalo file name with a folder or traversal", () => {
		for (const config of ["../brand-1.json", "zalo/brand-1.json", "brand-1"]) {
			const zalo = { ...(SHOP_1.zalo as object), config };
			expect(fields(check({ ...SHOP_1, zalo }))).toEqual([
				"shop.json:zalo.config",
			]);
		}
	});

	it("reports a file that is not JSON", () => {
		const result = checkShopFiles("{", "[]", DEPLOYED);
		expect(fields(result)).toEqual([
			"shop.json:(file)",
			"secrets.names.json:(file)",
		]);
	});
});

describe("secrets.names.json", () => {
	it("refuses a secret stored in another system's environment", () => {
		const result = check(
			SHOP_1,
			namesWith({ name: "SUPABASE_DB_URL", store: "environment:system-p2" }),
		);
		expect(fields(result)).toEqual(["secrets.names.json:secrets.0.store"]);
	});

	it("refuses a name listed twice in one store, and accepts it in two stores", () => {
		const twice = {
			secrets: [
				{ name: "IPOS_APP_KEY", store: "environment:system-p1" },
				{ name: "IPOS_APP_KEY", store: "environment:system-p1" },
			],
		};
		expect(fields(check(SHOP_1, twice))).toEqual([
			"secrets.names.json:secrets.1.name",
		]);
		expect(check(SHOP_1, NAMES_1).problems).toEqual([]);
	});

	it("refuses an unknown store and an unknown field", () => {
		expect(
			fields(check(SHOP_1, namesWith({ name: "X_KEY", store: "vault" }))),
		).toEqual(["secrets.names.json:secrets.0.store"]);
		expect(
			fields(
				check(
					SHOP_1,
					namesWith({ name: "X_KEY", store: "repository", value: "x" }),
				),
			),
		).toEqual(["secrets.names.json:secrets.0"]);
	});

	it.each([
		["a JWT", SECRET_JWT],
		["a Supabase secret key", SECRET_KEY],
		["a 32-hex key", SECRET_HEX],
		["a mixed base64 run", SECRET_RUN],
	])(
		"refuses %s in the name field and in the note, and never echoes it",
		async (_label, value) => {
			for (const entry of [
				{ name: value, store: "repository" },
				{ name: "X_KEY", store: "repository", note: value },
			]) {
				const result = check(SHOP_1, namesWith(entry));
				expect(result.problems.length).toBeGreaterThan(0);
				expect(JSON.stringify(result.problems)).not.toContain(value);
			}
		},
	);

	it.each([
		["a URL", "see https://dashboard.example.com"],
		["a domain", "set at shop.example.vn"],
		["an email", "ask owner@example.com"],
		["a phone", "call +84 912 345 678"],
		["a long numeric id", "app 1234567890123456"],
		["a UUID", "row 11111111-2222-3333-4444-555555555555"],
	])("refuses %s in a note", (_label, note) => {
		const result = check(
			SHOP_1,
			namesWith({ name: "X_KEY", store: "repository", note }),
		);
		expect(fields(result)).toEqual(["secrets.names.json:secrets.0.note"]);
		expect(JSON.stringify(result.problems)).not.toContain(note);
	});

	it("refuses a secret-shaped value in shop.json's todo", () => {
		expect(fields(check({ ...SHOP_1, todo: [SECRET_KEY] }))).toEqual([
			"shop.json:todo.0",
		]);
	});
});

describe("secret and identifier shapes", () => {
	it.each([
		"SUPABASE_DB_URL",
		"NOTIFY_TELEGRAM_BOT_TOKEN_BRAND_12_LONG_ENOUGH",
		"zalo_app_secret_brand_one_long_enough_name",
		"the function's copy",
	])("does not take the name or note %s for a secret", (text) => {
		expect(looksLikeSecret(text)).toBe(false);
	});

	it("takes a database URL with a password for a secret", () => {
		expect(
			looksLikeSecret("postgresql://postgres:hunter2@example.com:5432/x"),
		).toBe(true);
	});

	it.each(["one entry per POS account", "brand-1.copy.json", "p2 only"])(
		"does not take %s for an identifier",
		(text) => {
			expect(looksLikeIdentifier(text)).toBe(false);
		},
	);
});

describe("across shops", () => {
	const one = shopManifestSchema.parse(SHOP_1) as ShopManifest;

	it("refuses one brand key in two shops", () => {
		expect(
			crossShopProblems([
				{ label: "a", manifest: one },
				{ label: "b", manifest: one },
			]).map((problem) => `${problem.file}:${problem.field}`),
		).toEqual([
			"b/shop.json:brandKey",
			"b/shop.json:origins.counter",
			"b/shop.json:origins.website",
		]);
	});

	it("lets every shop share the manager page", () => {
		const three: ShopManifest = {
			...one,
			brandKey: "brand-3",
			origins: { ...one.origins, counter: null, website: null },
		};
		expect(
			crossShopProblems([
				{ label: "a", manifest: one },
				{ label: "b", manifest: three },
			]),
		).toEqual([]);
	});
});

describe("config/systems.json", () => {
	it("reads the tracked file: p1 and p2", () => {
		const text = readFileSync(
			join(REPO_ROOT, "config", "systems.json"),
			"utf8",
		);
		expect(parseSystems(text).systems).toEqual([
			{ id: "p1", environment: "system-p1" },
			{ id: "p2", environment: "system-p2" },
		]);
	});

	it.each([
		['{"systems":[]}', "no system"],
		[
			'{"systems":[{"id":"p1","environment":"system-p2"}]}',
			"a wrong environment",
		],
		[
			'{"systems":[{"id":"p1","environment":"system-p1"},{"id":"p1","environment":"system-p1"}]}',
			"an id twice",
		],
		[
			'{"systems":[{"id":"p1","environment":"system-p1","brands":["brand-1"]}]}',
			"a brand list",
		],
		["{", "broken JSON"],
	])("refuses %s (%s)", (text) => {
		expect(() => parseSystems(text)).toThrow(/config\/systems.json/);
	});
});

describe("fnb shop check", () => {
	const made: string[] = [];
	afterEach(() => {
		for (const dir of made.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});

	function outsideCopy(
		brand: string,
		edit?: (shop: Record<string, unknown>) => void,
	) {
		const dir = mkdtempSync(join(tmpdir(), "fnb-shop-"));
		made.push(dir);
		cpSync(join(FIXTURES, brand), dir, { recursive: true });
		if (edit) {
			const shop = fixture(brand, "shop.json");
			edit(shop);
			writeFileSync(join(dir, "shop.json"), JSON.stringify(shop));
		}
		return dir;
	}

	async function run(argv: string[], env: Record<string, string> = {}) {
		const out = capture();
		const code = await runCli(
			argv,
			{ ...env },
			{
				streams: out.streams,
				loadEnvFile: false,
				rootDir: REPO_ROOT,
			},
		);
		return { code, stdout: out.stdout(), stderr: out.stderr() };
	}

	it("passes the two synthetic fixtures together", async () => {
		const result = await run([
			"shop",
			"check",
			"--shop",
			join(FIXTURES, "brand-1"),
			"--shop",
			join(FIXTURES, "brand-3"),
		]);
		expect(result.stderr).toBe("");
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("brand-1, system p1, active");
		expect(result.stdout).toContain("brand-3, system p2, planned");
	});

	it("fails on two shops with one brand key, and numbers the shops in CI", async () => {
		const copy = outsideCopy("brand-3", (shop) => {
			shop.brandKey = "brand-1";
		});
		const result = await run(
			["shop", "check", "--shop", join(FIXTURES, "brand-1"), "--shop", copy],
			{ CI: "true" },
		);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain(
			"shop 2/shop.json: brandKey is also the brand key of shop 1",
		);
		expect(result.stdout).not.toContain(copy);
	});

	it("fails on a planted token and does not print it", async () => {
		const dir = outsideCopy("brand-1");
		writeFileSync(
			join(dir, "secrets.names.json"),
			JSON.stringify(
				namesWith({ name: "X_KEY", store: "repository", note: SECRET_KEY }),
			),
		);
		const result = await run(["shop", "check", "--shop", dir]);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain("secrets.0.note");
		expect(result.stdout + result.stderr).not.toContain(SECRET_KEY);
	});

	it("reports missing files", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fnb-shop-empty-"));
		made.push(dir);
		const result = await run(["shop", "check", "--shop", dir]);
		expect(result.code).toBe(1);
		expect(result.stdout).toContain("shop.json: (file) is missing");
	});

	it("refuses a tracked folder of the repository that is not the fixtures", async () => {
		const result = await run([
			"shop",
			"check",
			"--shop",
			join(REPO_ROOT, "config"),
		]);
		expect(result.code).toBe(2);
		expect(result.stderr).toContain(
			"--shop must be kept outside the repository or below docs/private/",
		);
	});

	it("needs --shop", async () => {
		expect((await run(["shop", "check"])).code).toBe(2);
	});
});
