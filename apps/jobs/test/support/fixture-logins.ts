import { randomBytes, randomUUID } from "node:crypto";
import type postgres from "postgres";

const AUTH_INSTANCE_ID = "00000000-0000-0000-0000-000000000000";
export const FIXTURE_LOGIN_PREFIX = "it-";
export const FIXTURE_PASSWORD_PREFIX = "it-datapack-";

export interface FixtureLogin {
	readonly userId: string;
	readonly email: string;
	readonly password: string;
	readonly remove: () => Promise<void>;
}

function fixtureEmail(role: string, hex: string): string {
	return `${FIXTURE_LOGIN_PREFIX}${role}-${hex}@example.com`;
}

export function randomPassword(): string {
	return `${FIXTURE_PASSWORD_PREFIX}${randomBytes(12).toString("hex")}`;
}

export async function setKnownPassword(
	sql: postgres.Sql,
	userId: string,
	password: string,
): Promise<void> {
	const rows = await sql`
		update auth.users
		set encrypted_password = extensions.crypt(${password}, extensions.gen_salt('bf')), updated_at = now()
		where id = ${userId}::uuid and email like ${`${FIXTURE_LOGIN_PREFIX}%@example.com`}
		returning id
	`;
	if (rows.length !== 1) {
		throw new Error("setKnownPassword changes a fixture login only");
	}
}

export async function addFixtureLogin(
	sql: postgres.Sql,
	tenantId: string,
	role: string,
	hex: string = randomBytes(4).toString("hex"),
	storeIds: readonly string[] | null = null,
): Promise<FixtureLogin> {
	const userId = randomUUID();
	const email = fixtureEmail(role, hex);
	const password = randomPassword();
	await sql`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token, is_sso_user, is_anonymous)
		values (${AUTH_INSTANCE_ID}, ${userId}, 'authenticated', 'authenticated', ${email}, extensions.crypt(${password}, extensions.gen_salt('bf')), now(), '{"provider": "email", "providers": ["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '', '', '', '', '', false, false)`;
	await sql`insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
		values (${randomUUID()}, ${userId}, ${userId}, 'email', jsonb_build_object('sub', ${userId}::text, 'email', ${email}::text, 'email_verified', true, 'phone_verified', false), now(), now(), now())`;
	await sql`insert into public.tenant_members (tenant_id, user_id, role, store_ids)
		values (${tenantId}, ${userId}, ${role}::public.tenant_role, ${storeIds === null ? null : [...storeIds]}::uuid[])`;
	return {
		userId,
		email,
		password,
		remove: async () => {
			await sql`delete from auth.users where id = ${userId}::uuid and email = ${email}`;
		},
	};
}

export function addPublisherLogin(
	sql: postgres.Sql,
	tenantId: string,
	hex?: string,
): Promise<FixtureLogin> {
	return addFixtureLogin(sql, tenantId, "publisher", hex);
}
