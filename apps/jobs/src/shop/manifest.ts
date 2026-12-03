import { z } from "zod";

// A shop folder (a private repository of the owner's workspace, linked at
// docs/private/shops/<brand-key>) describes one shop: shop.json says which
// system it runs on and how it is wired, secrets.names.json lists the NAMES of
// its secrets and where each is stored. Values never belong in either file:
// they live in GitHub Environment secrets and in Supabase. The check below is
// public and runs on synthetic fixtures in CI; the owner runs it on the real
// folders. Its messages name the file and the field, never the value, so that a
// value that should not be there is not printed into a log either.

export const SHOP_FILE = "shop.json";
export const SECRET_NAMES_FILE = "secrets.names.json";

export const SHOP_STATUSES = ["active", "planned"] as const;
export const SHOP_MODES = ["delivery", "table", "takeaway", "pickup"] as const;
export const SHOP_POS = ["ipos", "native", "none"] as const;
export const ORIGIN_KEYS = ["manager", "counter", "order", "website"] as const;

/** A system id: p1, p2 … p99. */
export const SYSTEM_ID = /^p[1-9][0-9]?$/;
const BRAND_KEY = /^brand-[1-9][0-9]?$/;
const TENANT_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CODE_REF = /^(?:main|release-[A-Za-z0-9._-]{1,40}|[0-9a-f]{7,40})$/;
const JSON_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.json$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,99}$/;
const STORE =
	/^(?:repository|supabase-functions|local|environment:system-p[1-9][0-9]?)$/;
const ENVIRONMENT_STORE = /^environment:(system-p[1-9][0-9]?)$/;

const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/; // a long base64 run

// What a secret value looks like. A names file and a manifest hold names and
// wiring, so any string shaped like one of these is refused.
const SECRET_SHAPES: readonly RegExp[] = [
	/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, // a JWT
	/\b(?:sb_secret_|sb_publishable_|sk_live_|sk_test_|ghp_|gho_|ghs_|github_pat_|xox[abp]-|AKIA)[A-Za-z0-9_-]{6,}/,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/,
	/(?<![0-9a-f])[0-9a-f]{32,}(?![0-9a-f])/i, // a hex key or digest
	LONG_RUN,
	/postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/, // a connection string with a password
];

/** True when the text looks like a secret value rather than a name or a note. */
export function looksLikeSecret(text: string): boolean {
	return SECRET_SHAPES.some((shape) => {
		if (shape !== LONG_RUN) return shape.test(text);
		// A long run is a key only when it mixes upper case, lower case and
		// digits: an UPPER_SNAKE name with a digit (NOTIFY_BOT_TOKEN_BRAND_1)
		// and a snake_case word are not.
		for (const match of text.matchAll(new RegExp(LONG_RUN.source, "g"))) {
			const run = match[0];
			if (/[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run)) {
				return true;
			}
		}
		return false;
	});
}

// What an identifier, address or link looks like. The names file says where a
// secret is stored, so a note may not carry a URL, an email, a phone, a UUID or
// a long numeric id (a Zalo app or user id): those belong in shop.json (links)
// or nowhere.
const IDENTIFIER_SHAPES: readonly RegExp[] = [
	/[a-z][a-z0-9+.-]*:\/\//i, // any URL
	/\bwww\./i,
	/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // an email
	/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, // a UUID
	/(?<!\d)\d{6,}(?!\d)/, // a long numeric id or a phone
	/\+\d{2}[\d\s.-]{7,}/, // a phone with a country code
	/\b[a-z0-9-]+\.(?:vn|com|net|org|io|app|dev|co)\b/i, // a domain
];

export function looksLikeIdentifier(text: string): boolean {
	return IDENTIFIER_SHAPES.some((shape) => shape.test(text));
}

const secretFree = (field: string) =>
	z.string().refine((text) => !looksLikeSecret(text), {
		message: `${field} looks like a secret value; only names belong here`,
	});

const httpsUrl = z
	.string()
	.max(200)
	.refine(
		(text) => {
			try {
				const url = new URL(text);
				return (
					url.protocol === "https:" &&
					url.username === "" &&
					url.password === "" &&
					url.search === "" &&
					url.hash === ""
				);
			} catch {
				return false;
			}
		},
		{
			message:
				"must be an https:// URL without user, password, query or fragment",
		},
	)
	.refine((text) => !looksLikeSecret(text), {
		message: "looks like it carries a secret value",
	});

const note = secretFree("a note")
	.max(300)
	.refine((text) => !looksLikeIdentifier(text), {
		message:
			"a note may not hold a URL, domain, email, phone or id; put links in shop.json",
	});

export const shopManifestSchema = z
	.object({
		brandKey: z.string().regex(BRAND_KEY, "must be brand-<n>"),
		tenantSlug: z
			.string()
			.regex(TENANT_SLUG, "must be a lower-case slug")
			.nullable(),
		system: z.string().regex(SYSTEM_ID, "is not a system id (p1, p2 …)"),
		systemHost: z.boolean(),
		codeRef: z
			.string()
			.regex(CODE_REF, "must be main, release-<name> or a commit")
			.nullable(),
		status: z.enum(SHOP_STATUSES),
		modes: z.array(z.enum(SHOP_MODES)).max(SHOP_MODES.length),
		pos: z.enum(SHOP_POS),
		origins: z
			.object({
				manager: httpsUrl.nullable(),
				counter: httpsUrl.nullable(),
				order: httpsUrl.nullable(),
				website: httpsUrl.nullable(),
			})
			.strict(),
		zalo: z
			.object({
				config: z.string().regex(JSON_FILE_NAME).nullable(),
				copy: z.string().regex(JSON_FILE_NAME).nullable(),
				counterCopy: z.string().regex(JSON_FILE_NAME).nullable(),
			})
			.strict(),
		todo: z.array(note).max(20).optional(),
	})
	.strict()
	.superRefine((shop, context) => {
		if (new Set(shop.modes).size !== shop.modes.length) {
			context.addIssue({
				code: "custom",
				path: ["modes"],
				message: "names a mode twice",
			});
		}
		if (shop.status === "active" && shop.modes.length === 0) {
			context.addIssue({
				code: "custom",
				path: ["modes"],
				message: "an active shop needs at least one mode",
			});
		}
		if (shop.status === "active" && shop.tenantSlug === null) {
			context.addIssue({
				code: "custom",
				path: ["tenantSlug"],
				message: "an active shop needs its tenant slug",
			});
		}
		const seen = new Map<string, string>();
		for (const key of ORIGIN_KEYS) {
			const value = shop.origins[key];
			if (value === null) continue;
			const normal = normalOrigin(value);
			const first = seen.get(normal);
			if (first !== undefined) {
				context.addIssue({
					code: "custom",
					path: ["origins", key],
					message: `is the same address as origins.${first}`,
				});
			} else {
				seen.set(normal, key);
			}
		}
	});

export type ShopManifest = z.infer<typeof shopManifestSchema>;

export const secretNamesSchema = z
	.object({
		secrets: z
			.array(
				z
					.object({
						name: secretFree("a secret name").regex(
							SECRET_NAME,
							"must be an UPPER_SNAKE secret name",
						),
						store: z
							.string()
							.regex(
								STORE,
								"must be repository, supabase-functions, local or environment:system-p<n>",
							),
						note: note.optional(),
					})
					.strict(),
			)
			.max(200),
	})
	.strict()
	.superRefine((file, context) => {
		const seen = new Set<string>();
		file.secrets.forEach((secret, index) => {
			const key = `${secret.name}@${secret.store}`;
			if (seen.has(key)) {
				context.addIssue({
					code: "custom",
					path: ["secrets", index, "name"],
					message: "is listed twice",
				});
			}
			seen.add(key);
		});
	});

export type SecretNames = z.infer<typeof secretNamesSchema>;

export function normalOrigin(url: string): string {
	try {
		const parsed = new URL(url);
		const path = parsed.pathname.replace(/\/+$/, "");
		return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}`;
	} catch {
		return url;
	}
}

export interface ShopProblem {
	readonly file: string;
	readonly field: string;
	readonly message: string;
}

function issuesOf(file: string, error: z.ZodError): ShopProblem[] {
	return error.issues.map((issue) => ({
		file,
		field: issue.path.length === 0 ? "(file)" : issue.path.join("."),
		// zod's own messages for enums and types can quote the value it got;
		// keep only messages that are ours or that quote nothing.
		message: safeMessage(issue),
	}));
}

function safeMessage(issue: z.core.$ZodIssue): string {
	switch (issue.code) {
		case "invalid_type":
			return `must be ${issue.expected}`;
		case "invalid_value":
			return `must be one of ${issue.values.map(String).join(", ")}`;
		case "unrecognized_keys":
			return `has unknown field(s) ${issue.keys.join(", ")}`;
		case "too_big":
			return `is too long (at most ${String(issue.maximum)})`;
		case "too_small":
			return `is too short (at least ${String(issue.minimum)})`;
		case "invalid_format":
			return issue.message?.startsWith("Invalid") === false
				? issue.message
				: "has the wrong shape";
		default:
			return issue.message;
	}
}

export interface ParsedShop {
	readonly manifest: ShopManifest | null;
	readonly secrets: SecretNames | null;
	readonly problems: ShopProblem[];
}

function parseJson(
	file: string,
	text: string,
): { value: unknown; problems: ShopProblem[] } {
	try {
		return { value: JSON.parse(text) as unknown, problems: [] };
	} catch {
		return {
			value: undefined,
			problems: [{ file, field: "(file)", message: "is not valid JSON" }],
		};
	}
}

export interface CheckOptions {
	/** The systems deployed now (config/systems.json). */
	readonly deployedSystems: readonly string[];
}

/** Checks one shop folder's two files, given as text. */
export function checkShopFiles(
	shopText: string,
	secretsText: string,
	options: CheckOptions,
): ParsedShop {
	const problems: ShopProblem[] = [];
	let manifest: ShopManifest | null = null;
	let secrets: SecretNames | null = null;

	const shopJson = parseJson(SHOP_FILE, shopText);
	problems.push(...shopJson.problems);
	if (shopJson.problems.length === 0) {
		const parsed = shopManifestSchema.safeParse(shopJson.value);
		if (parsed.success) manifest = parsed.data;
		else problems.push(...issuesOf(SHOP_FILE, parsed.error));
	}

	const secretsJson = parseJson(SECRET_NAMES_FILE, secretsText);
	problems.push(...secretsJson.problems);
	if (secretsJson.problems.length === 0) {
		const parsed = secretNamesSchema.safeParse(secretsJson.value);
		if (parsed.success) secrets = parsed.data;
		else problems.push(...issuesOf(SECRET_NAMES_FILE, parsed.error));
	}

	if (
		manifest !== null &&
		manifest.status === "active" &&
		!options.deployedSystems.includes(manifest.system)
	) {
		problems.push({
			file: SHOP_FILE,
			field: "system",
			message:
				"is not a deployed system (config/systems.json); a shop on a system that does not exist yet stays planned",
		});
	}
	if (manifest !== null && secrets !== null) {
		const own = `system-${manifest.system}`;
		secrets.secrets.forEach((secret, index) => {
			const environment = ENVIRONMENT_STORE.exec(secret.store)?.[1];
			if (environment !== undefined && environment !== own) {
				problems.push({
					file: SECRET_NAMES_FILE,
					field: `secrets.${index}.store`,
					message: `names another system's environment; this shop's secrets go in ${own}`,
				});
			}
		});
	}
	return { manifest, secrets, problems };
}

/** Problems that only show across shops: one brand key or one address twice. */
export function crossShopProblems(
	shops: readonly { readonly label: string; readonly manifest: ShopManifest }[],
): ShopProblem[] {
	const problems: ShopProblem[] = [];
	const brands = new Map<string, string>();
	const origins = new Map<string, string>();
	for (const { label, manifest } of shops) {
		const firstBrand = brands.get(manifest.brandKey);
		if (firstBrand !== undefined) {
			problems.push({
				file: `${label}/${SHOP_FILE}`,
				field: "brandKey",
				message: `is also the brand key of ${firstBrand}`,
			});
		} else {
			brands.set(manifest.brandKey, label);
		}
		// Every shop shares the one manager page, so only the shop's own
		// addresses must be unique.
		for (const key of ["counter", "order", "website"] as const) {
			const value = manifest.origins[key];
			if (value === null) continue;
			const normal = normalOrigin(value);
			const first = origins.get(normal);
			if (first !== undefined && first.split("#")[0] !== label) {
				problems.push({
					file: `${label}/${SHOP_FILE}`,
					field: `origins.${key}`,
					message: `is also an address of ${first.split("#")[0]}`,
				});
			} else if (first === undefined) {
				origins.set(normal, `${label}#${key}`);
			}
		}
	}
	return problems;
}

export function problemLines(problems: readonly ShopProblem[]): string[] {
	return problems.map(
		(problem) => `${problem.file}: ${problem.field} ${problem.message}`,
	);
}
