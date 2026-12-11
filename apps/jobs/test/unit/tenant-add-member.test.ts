import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthUser } from "../../src/admin/auth-users.js";
import { INVITE_NOTE, TWO_BACKENDS } from "../../src/commands/tenant.js";
import {
	fakeSql,
	type Row,
	tenantRows,
	useSupabaseAdmin,
} from "../support/fake-services.js";
import { runFakeCli } from "../support/run-fake-cli.js";

vi.mock("../../src/services.js", async () => {
	const { FakeServices } = await import("../support/fake-services.js");
	return { Services: FakeServices };
});

// ISTQB design for the first sign-in of a member (ADR-088): a decision table of
// {the login exists or not} x {a password, an invitation, neither, both}, the
// boundary of the password length (11 refused, 12 accepted), error guessing (the
// mailer refuses the invitation) and the security cases: no e-mail and no link
// for a login created with a password, no redirect address handed to Auth for an
// invitation, and no e-mail address in CI output.

const EMAIL = "member@example.com";
const PASSWORD = "p".repeat(12);

interface AdminCall {
	readonly method: "createUser" | "inviteUserByEmail";
	readonly args: readonly unknown[];
}

function fakeAdmin(failure: string | null = null) {
	const calls: AdminCall[] = [];
	const answer = () =>
		failure === null
			? { data: { user: { id: "user-id-1" } }, error: null }
			: { data: { user: null }, error: { message: failure } };
	const client = {
		auth: {
			admin: {
				createUser: async (...args: unknown[]) => {
					calls.push({ method: "createUser", args });
					return answer();
				},
				inviteUserByEmail: async (...args: unknown[]) => {
					calls.push({ method: "inviteUserByEmail", args });
					return answer();
				},
			},
		},
	};
	return { calls, client };
}

function database(existingLogin: readonly Row[] = []) {
	return fakeSql([
		tenantRows(),
		(query) => (query.includes("from auth.users") ? existingLogin : undefined),
	]);
}

function addMember(
	extra: readonly string[],
	options: {
		env?: Record<string, string>;
		login?: readonly Row[];
		admin?: ReturnType<typeof fakeAdmin>;
	} = {},
) {
	const admin = options.admin ?? fakeAdmin();
	const sql = database(options.login);
	useSupabaseAdmin(admin.client);
	return runFakeCli(
		[
			"tenant",
			"add-member",
			"--tenant",
			"fixture-a",
			"--email",
			EMAIL,
			"--role",
			"owner",
			...extra,
		],
		{ sql },
		{ env: options.env ?? {} },
	).then((result) => ({ ...result, calls: admin.calls, queries: sql.queries }));
}

afterEach(() => useSupabaseAdmin(null));

const membershipWrites = (queries: readonly string[]) =>
	queries.filter((query) => query.includes("insert into public.tenant_members"))
		.length;

describe("fnb tenant add-member: how a member gets a first password", () => {
	it("decision table, no login and a password from FNB_MEMBER_PASSWORD: creates a confirmed login and sends no e-mail", async () => {
		const result = await addMember([], {
			env: { FNB_MEMBER_PASSWORD: PASSWORD },
		});
		expect(result.code).toBe(0);
		expect(result.calls).toEqual([
			{
				method: "createUser",
				args: [{ email: EMAIL, password: PASSWORD, email_confirm: true }],
			},
		]);
		expect(result.stdout).toContain(`login created for ${EMAIL}`);
		expect(result.stdout).toContain("membership created");
		expect(result.stdout).not.toContain(INVITE_NOTE);
		expect(result.stdout).not.toContain(PASSWORD);
		expect(membershipWrites(result.queries)).toBe(1);
	});

	it("decision table, no login and --password: does the same", async () => {
		const result = await addMember(["--password", PASSWORD]);
		expect(result.code).toBe(0);
		expect(result.calls.map((call) => call.method)).toEqual(["createUser"]);
		expect(result.stdout).not.toContain(PASSWORD);
	});

	it.each([
		[11, 2, 0],
		[12, 0, 1],
	])(
		"a password of %i characters: exit %i, %i login(s) created",
		async (length, code, created) => {
			const result = await addMember([], {
				env: { FNB_MEMBER_PASSWORD: "p".repeat(length) },
			});
			expect(result.code).toBe(code);
			expect(result.calls.length).toBe(created);
			expect(membershipWrites(result.queries)).toBe(created);
		},
	);

	it("--invite hands Auth the address alone, no redirect of the command's choosing, and says what the link does not do", async () => {
		const result = await addMember(["--invite"]);
		expect(result.code).toBe(0);
		// security: where the link returns is the system's own Site URL and allow-list, never an argument of the CLI
		expect(result.calls).toEqual([
			{ method: "inviteUserByEmail", args: [EMAIL] },
		]);
		expect(result.stdout).toContain(`invitation sent to ${EMAIL}`);
		expect(result.stdout).toContain(INVITE_NOTE);
		expect(INVITE_NOTE).toContain("signs nobody in");
		expect(INVITE_NOTE).toContain("Quên mật khẩu?");
		expect(membershipWrites(result.queries)).toBe(1);
	});

	it("an invitation the mailer refuses (its hourly limit) fails the command before any membership is written", async () => {
		const result = await addMember(["--invite"], {
			admin: fakeAdmin("email rate limit exceeded"),
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"creating the login failed: email rate limit exceeded",
		);
		expect(result.stdout).not.toContain("invitation sent");
		expect(membershipWrites(result.queries)).toBe(0);
	});

	it("decision table, neither a password nor --invite: a usage error, and Auth is not called", async () => {
		const result = await addMember([]);
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("no login exists for this e-mail");
		expect(result.calls).toEqual([]);
		expect(membershipWrites(result.queries)).toBe(0);
	});

	it("decision table, both a password and --invite: a usage error before the database is read", async () => {
		const result = await addMember(["--invite"], {
			env: { FNB_MEMBER_PASSWORD: PASSWORD },
		});
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("either a password or --invite");
		expect(result.calls).toEqual([]);
		expect(result.queries).toEqual([]);
	});

	it.each([
		["--invite", ["--invite"]],
		["a password", ["--password", PASSWORD]],
		["neither", []],
	])(
		"an existing login with %s keeps its password: no Auth call, no e-mail, only the role",
		async (_name, extra) => {
			const result = await addMember(extra, {
				login: [{ id: "user-id-9" }],
			});
			expect(result.code).toBe(0);
			expect(result.calls).toEqual([]);
			expect(result.stdout).toContain(`login exists for ${EMAIL}`);
			expect(result.stdout).not.toContain(INVITE_NOTE);
			expect(membershipWrites(result.queries)).toBe(1);
		},
	);

	it("security, equivalence partition of the output (CI): it names neither the address nor the tenant", async () => {
		const result = await addMember(["--invite"], { env: { CI: "1" } });
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("invitation sent to the member");
		expect(result.stdout).toContain(INVITE_NOTE);
		expect(result.stdout).not.toContain(EMAIL);
		expect(result.stdout).not.toContain("fixture-a");
	});

	it("use case, the owner reads the help: it says which way sends no e-mail, what the invitation does, the password's length and where the database is read from", async () => {
		const help = await runFakeCli(["help", "tenant", "add-member"], {
			sql: database(),
		});
		expect(help.code).toBe(0);
		expect(help.stdout).toContain("No e-mail is sent");
		expect(help.stdout).toContain("#/mat-khau-moi");
		expect(help.stdout).toContain("signs nobody in on the manager page");
		expect(help.stdout).toContain("?system=<id>");
		expect(help.stdout).toContain("?system=<id>#/mat-khau-moi");
		expect(help.stdout).toContain("12 characters or more");
		expect(help.stdout).toContain("Needs DATABASE_URL (or SUPABASE_DB_URL)");
		expect(help.stdout).toContain(
			"Outside CI, DATABASE_URL is read before SUPABASE_DB_URL",
		);
		expect(help.stdout).toContain("The tenant must exist in that system first");
	});
});

// With two systems run from one machine, the database of one and the Auth of the other is one wrong line in a
// .env. ISTQB: a decision table of {where the database is} x {where SUPABASE_URL is}, for a login that has to be
// created; and the case of an existing login, where Auth is not called and nothing is judged.
const REF_ONE = "a".repeat(20);
const REF_TWO = "b".repeat(20);
const poolerOf = (ref: string) =>
	`postgresql://postgres.${ref}@pooler.example:5432/postgres?sslmode=require`;
const apiOf = (ref: string) => `https://${ref}.supabase.co`;
const LOCAL_DATABASE = "postgresql://postgres@127.0.0.1:1/postgres";
const LOCAL_API = "http://127.0.0.1:54321";

describe("fnb tenant add-member: the login and the membership go to one system", () => {
	it.each([
		["one project", poolerOf(REF_ONE), apiOf(REF_ONE), true],
		["the local stack for both", LOCAL_DATABASE, LOCAL_API, true],
		[
			"a project behind its own domain (no project id to compare)",
			poolerOf(REF_ONE),
			"https://api.example",
			true,
		],
		["two projects", poolerOf(REF_ONE), apiOf(REF_TWO), false],
		[
			"a local database and a remote Auth",
			LOCAL_DATABASE,
			apiOf(REF_ONE),
			false,
		],
		["a remote database and a local Auth", poolerOf(REF_ONE), LOCAL_API, false],
	])(
		"%s: the login is created = %s",
		async (_name, databaseUrl, apiUrl, created) => {
			const result = await addMember([], {
				env: {
					FNB_MEMBER_PASSWORD: PASSWORD,
					DATABASE_URL: databaseUrl,
					SUPABASE_URL: apiUrl,
				},
			});
			expect(result.code).toBe(created ? 0 : 1);
			expect(result.calls.length).toBe(created ? 1 : 0);
			expect(membershipWrites(result.queries)).toBe(created ? 1 : 0);
			if (!created) {
				expect(result.stderr).toContain(TWO_BACKENDS);
				// the refusal names no address, project id or e-mail
				expect(result.stderr).not.toContain(REF_ONE);
				expect(result.stderr).not.toContain(REF_TWO);
				expect(result.stderr).not.toContain("pooler.example");
				expect(result.stdout).not.toContain("login created");
			}
		},
	);

	it("refuses an invitation the same way: no e-mail leaves for a member whose membership would be written elsewhere", async () => {
		const result = await addMember(["--invite"], {
			env: { DATABASE_URL: poolerOf(REF_ONE), SUPABASE_URL: apiOf(REF_TWO) },
		});
		expect(result.code).toBe(1);
		expect(result.calls).toEqual([]);
		expect(membershipWrites(result.queries)).toBe(0);
	});

	it("decision table, the login exists: the addresses are not judged, Auth is not called, only the role is written", async () => {
		const result = await addMember([], {
			env: { DATABASE_URL: poolerOf(REF_ONE), SUPABASE_URL: apiOf(REF_TWO) },
			login: [{ id: "user-id-9" }],
		});
		expect(result.code).toBe(0);
		expect(result.calls).toEqual([]);
		expect(membershipWrites(result.queries)).toBe(1);
	});
});

// The owner's PC keeps a DATABASE_URL in its .env, and outside CI that one is read before a SUPABASE_DB_URL exported
// for another system: the command then writes to the wrong database and can end with exit 0. ISTQB: a decision table
// of {CI set or not} x {which of the two variables is set}, the output of an existing login as the negative case, and
// the security case that the line names a variable and a kind of backend, never an address, a project or a password.
describe("fnb tenant add-member: the output says which database was read", () => {
	// an invented password, kept apart from the host so that no line of this file reads as an e-mail address
	const PASSWORD = "AbCdEfGh12345678";
	const LOCAL = `postgresql://postgres:${PASSWORD}@127.0.0.1:1/postgres`;
	const REMOTE = `postgresql://postgres.${REF_TWO}:${PASSWORD}@pooler.example:5432/postgres`;

	it.each([
		[
			"both set, outside CI: the .env's DATABASE_URL wins over an exported SUPABASE_DB_URL",
			{ DATABASE_URL: LOCAL, SUPABASE_DB_URL: REMOTE },
			"database: read from DATABASE_URL (the local stack)",
		],
		[
			"both set, in CI: SUPABASE_DB_URL is read first",
			{ DATABASE_URL: LOCAL, SUPABASE_DB_URL: REMOTE, CI: "1" },
			"database: read from SUPABASE_DB_URL (a remote project)",
		],
		[
			"only SUPABASE_DB_URL, outside CI",
			{ SUPABASE_DB_URL: REMOTE },
			"database: read from SUPABASE_DB_URL (a remote project)",
		],
		[
			"only DATABASE_URL, a remote one",
			{ DATABASE_URL: REMOTE },
			"database: read from DATABASE_URL (a remote project)",
		],
	])("decision table, %s", async (_name, env, line) => {
		const result = await addMember([], {
			env: { ...env, FNB_MEMBER_PASSWORD: PASSWORD },
			login: [{ id: "user-id-9" }],
		});
		expect(result.code).toBe(0);
		expect(result.stdout.split("\n")[0]).toBe(line);
		// security: a variable's name and a kind of backend, nothing of the address
		for (const secret of [
			"AbCdEfGh12345678",
			REF_TWO,
			"pooler.example",
			"127.0.0.1",
		]) {
			expect(result.stdout).not.toContain(secret);
			expect(result.stderr).not.toContain(secret);
		}
	});

	it("equivalence partition, no database address in the environment: no such line (the connection itself reports it)", async () => {
		const result = await addMember([], {
			env: { FNB_MEMBER_PASSWORD: PASSWORD },
		});
		expect(result.code).toBe(0);
		expect(result.stdout).not.toContain("database: read from");
	});

	it("error guessing, a login the owner meant to create exists already: the output says to check the database, and nothing is created", async () => {
		const result = await addMember([], {
			env: { DATABASE_URL: LOCAL, FNB_MEMBER_PASSWORD: PASSWORD },
			login: [{ id: "user-id-9" }],
		});
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(
			`login exists for ${EMAIL}; its password was left unchanged (a login meant to be new exists already: check that the database above is this member's system)`,
		);
		expect(result.stdout).not.toContain("login created");
		expect(result.calls).toEqual([]);
	});

	it("equivalence partition, an existing login and no password given: the plain line, as before", async () => {
		const result = await addMember([], { login: [{ id: "user-id-9" }] });
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(`login exists for ${EMAIL}\n`);
	});
});

describe("createAuthUser", () => {
	it("error guessing: throws with Auth's reason when no user comes back", async () => {
		const admin = fakeAdmin("User already registered");
		await expect(
			createAuthUser(admin.client as never, EMAIL, { kind: "invite" }),
		).rejects.toThrow("creating the login failed: User already registered");
	});
});
