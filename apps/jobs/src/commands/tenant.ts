import { assertTimezone } from "@fnb/core";
import { createAuthUser, type NewUserMode } from "../admin/auth-users.js";
import {
	findAuthUserId,
	findTenant,
	insertTenant,
	LEGAL_FORMS,
	type LegalForm,
	requireTenant,
	TENANT_ROLES,
	type TenantInput,
	type TenantRole,
	tenantDifferences,
	upsertMember,
} from "../admin/tenants.js";
import {
	type CommandContext,
	flag,
	type OptionValues,
	requiredString,
	stringOption,
	UsageError,
} from "../context.js";
import { backendTarget, describeEndpoint } from "./backend-target.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
export const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function countryFromLocale(locale: string): string {
	const region = locale.split(/[-_]/)[1];
	if (!region || !/^[A-Za-z]{2}$/.test(region)) {
		throw new UsageError(
			"--locale must carry a two-letter region, for example vi-VN",
		);
	}
	return region.toUpperCase();
}

export function tenantName(context: CommandContext, slug: string): string {
	return context.output.ci ? "the tenant" : slug;
}

export function tenantInput(values: OptionValues): TenantInput {
	const slug = requiredString(values, "slug");
	if (!SLUG_PATTERN.test(slug)) {
		throw new UsageError(
			"--slug must be 2–63 lower-case letters, digits or hyphens",
		);
	}
	const currency = (stringOption(values, "currency") ?? "VND").toUpperCase();
	if (!/^[A-Z]{3}$/.test(currency)) {
		throw new UsageError("--currency must be a three-letter ISO 4217 code");
	}
	const timezone = stringOption(values, "timezone") ?? "Asia/Ho_Chi_Minh";
	try {
		assertTimezone(timezone);
	} catch {
		throw new UsageError(`--timezone "${timezone}" is not an IANA time zone`);
	}
	const legalForm = stringOption(values, "legal-form") ?? "unknown";
	if (!(LEGAL_FORMS as readonly string[]).includes(legalForm)) {
		throw new UsageError(
			`--legal-form must be one of ${LEGAL_FORMS.join(", ")}`,
		);
	}
	return {
		slug,
		name: requiredString(values, "name"),
		country_code: countryFromLocale(stringOption(values, "locale") ?? "vi-VN"),
		currency_code: currency,
		timezone,
		legal_form: legalForm as LegalForm,
	};
}

async function createTenant(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const input = tenantInput(values);
	const { sql } = context.services.db();
	const created = await insertTenant(sql, input);
	const name = tenantName(context, input.slug);
	if (created) {
		context.output.line(`tenant created: ${name}`);
		return 0;
	}
	const existing = await findTenant(sql, input.slug);
	if (!existing) {
		throw new Error("tenant insert neither created nor found a row");
	}
	const differences = tenantDifferences(existing, input);
	if (differences.length === 0) {
		context.output.line(
			`tenant unchanged: ${name} already exists with these settings`,
		);
		return 0;
	}
	context.output.error(
		`tenant ${name} already exists with different ${differences.join(", ")}; nothing was changed`,
	);
	return 1;
}

/**
 * Printed after an invitation. Supabase cannot send an invitation with PKCE, so its link returns with tokens in the
 * address, and the manager page takes no token from an address (ADR-088): the link confirms the e-mail and nothing
 * more.
 */
export const INVITE_NOTE =
	'the invitation link confirms the address but signs nobody in: on the sign-in screen of the manager page the member chooses "Quên mật khẩu?" and sets a password from that second e-mail';

/**
 * Printed instead of creating a login when the database and SUPABASE_URL are two different backends: the login would
 * be created in one system and its membership written in the other. With two systems run from one machine that is one
 * wrong line in a .env.
 */
export const TWO_BACKENDS =
	"the database and SUPABASE_URL belong to two different backends (two projects, or the local stack and a remote project), so the login would be created in one system and its membership in the other; nothing was changed. Point both at the system of this member";

/**
 * Which variable the database address was read from and what kind of backend it is, never the address itself.
 * Outside CI DATABASE_URL is read before SUPABASE_DB_URL, a .env file included, so a SUPABASE_DB_URL exported for
 * another system is silently not the database this command writes to: the line lets the owner see that at once.
 */
function databaseLine(context: CommandContext): string | null {
	try {
		const target = backendTarget(context.env);
		return `database: read from ${target.databaseVariable} (${describeEndpoint(target.database)})`;
	} catch {
		return null;
	}
}

/** True when both addresses are known and differ; an environment without one of them is not judged here. */
function twoBackends(context: CommandContext): boolean {
	try {
		return backendTarget(context.env).problem !== null;
	} catch {
		return false;
	}
}

function newUserMode(
	context: CommandContext,
	values: OptionValues,
): NewUserMode | null {
	const password =
		stringOption(values, "password") ?? context.env.FNB_MEMBER_PASSWORD;
	if (password !== undefined && flag(values, "invite")) {
		throw new UsageError("pass either a password or --invite, not both");
	}
	if (password !== undefined) {
		if (password.length < 12) {
			throw new UsageError(
				"the member password must be at least 12 characters",
			);
		}
		return { kind: "password", password };
	}
	return flag(values, "invite") ? { kind: "invite" } : null;
}

async function addMember(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const slug = requiredString(values, "tenant");
	const email = requiredString(values, "email").trim();
	if (!EMAIL_PATTERN.test(email)) {
		throw new UsageError("--email is not an e-mail address");
	}
	const role = requiredString(values, "role");
	if (!(TENANT_ROLES as readonly string[]).includes(role)) {
		throw new UsageError(`--role must be one of ${TENANT_ROLES.join(", ")}`);
	}
	const mode = newUserMode(context, values);
	const database = databaseLine(context);
	if (database !== null) context.output.line(database);
	const { sql } = context.services.db();
	const tenant = await requireTenant(sql, slug, context.output.ci);
	const who = context.output.ci ? "the member" : email;
	let userId = await findAuthUserId(sql, email);
	if (userId) {
		context.output.line(
			`login exists for ${who}${mode?.kind === "password" ? "; its password was left unchanged (a login meant to be new exists already: check that the database above is this member's system)" : ""}`,
		);
	} else {
		if (!mode) {
			throw new UsageError(
				"no login exists for this e-mail: pass --password, set FNB_MEMBER_PASSWORD or use --invite",
			);
		}
		if (twoBackends(context)) {
			context.output.error(TWO_BACKENDS);
			return 1;
		}
		userId = await createAuthUser(
			context.services.supabaseAdmin(),
			email,
			mode,
		);
		context.output.line(
			mode.kind === "invite"
				? `invitation sent to ${who}`
				: `login created for ${who}`,
		);
		if (mode.kind === "invite") context.output.line(INVITE_NOTE);
	}
	const change = await upsertMember(sql, tenant.id, userId, role as TenantRole);
	context.output.line(
		`membership ${change}: ${who} is ${role} of ${tenantName(context, tenant.slug)}`,
	);
	return 0;
}

export const tenantCommands: CommandSpec[] = [
	{
		path: ["tenant", "create"],
		summary: "Create a tenant (idempotent)",
		usage:
			"fnb tenant create --name <name> --slug <slug> [--currency VND] [--locale vi-VN] [--timezone Asia/Ho_Chi_Minh] [--legal-form <form>]",
		options: {
			...HELP_OPTION,
			name: { type: "string" },
			slug: { type: "string" },
			currency: { type: "string" },
			locale: { type: "string" },
			timezone: { type: "string" },
			"legal-form": { type: "string" },
		},
		details: [
			"Needs DATABASE_URL (or SUPABASE_DB_URL).",
			"--locale sets the tenant country code from its region (vi-VN gives VN).",
			`--legal-form is one of ${LEGAL_FORMS.join(", ")}; default unknown.`,
			"Re-running with the same values changes nothing; different values for an existing slug are refused.",
		],
		run: createTenant,
	},
	{
		path: ["tenant", "add-member"],
		summary: "Give a login a role in a tenant, creating the login when missing",
		usage:
			"fnb tenant add-member --tenant <slug> --email <address> --role owner|manager|staff|viewer|publisher [--password <p> | --invite]",
		options: {
			...HELP_OPTION,
			tenant: { type: "string" },
			email: { type: "string" },
			role: { type: "string" },
			password: { type: "string" },
			invite: { type: "boolean" },
		},
		details: [
			"Needs DATABASE_URL (or SUPABASE_DB_URL), and SUPABASE_URL plus SUPABASE_SECRET_KEY when the login has to be created.",
			"Outside CI, DATABASE_URL is read before SUPABASE_DB_URL, also when it comes from the .env file: for another system than the .env's, give that system's DATABASE_URL on the command line. The first line of the output names the variable that was read.",
			"The tenant must exist in that system first (fnb tenant create with the same values).",
			"A missing login is created with --password or the FNB_MEMBER_PASSWORD variable (preferred: it stays out of shell history). The password has 12 characters or more. No e-mail is sent: the member signs in on the manager page with that password and can replace it there at ?system=<id>#/mat-khau-moi.",
			'--invite sends the invitation e-mail of Supabase instead. Its link confirms the address but signs nobody in on the manager page, so the member then sets a password with "Quên mật khẩu?" on the sign-in screen (a second e-mail).',
			"Where the manager page lists several systems, the member opens it with ?system=<id> to sign in to this system.",
			"A login is not created when the database and SUPABASE_URL are two different backends (two projects, or the local stack and a remote project): a login and its membership belong to one system.",
			'An existing login keeps its password; re-running only changes the role. "login exists" for a login you meant to create means the command read a database that already has it.',
		],
		run: addMember,
	},
];
