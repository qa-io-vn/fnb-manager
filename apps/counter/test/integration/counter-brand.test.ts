import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BRAND_NAME_MAX, counterBrandName } from "../../src/lib/counter-brand";
import { RpcError, rpc } from "../../src/lib/rpc";
import {
	connect,
	dropCounterTenant,
	type LocalStack,
	localStackFromEnv,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
} from "../support/seed";

// counter:integration/counter-brand (the top bar's brand name; migration counter_brand): the counter's own call through
// PostgREST with real sessions against the local stack; synthetic tenants only.
// - decision table of who is told the name at store A (the owner with every store, the manager of A, the staff member of
//   A, another staff member of A) and who is refused (staff of B, the manager and staff elsewhere, a signed-out caller,
//   another tenant's owner), with the same code (42501) for a foreign store and one that does not exist;
// - the reason for the function: the staff member reads no row of `brands` while the manager does, yet both are told the
//   name; the answer holds the display name and nothing else of the brand;
// - use case: the owner edits the name in the settings (an update of the brand's row, as the web app does) and the next
//   call answers the new one, to every role, with quotes and script-like words as they were typed, a one-character name and one of
//   80 characters whole; another tenant's brand with another name is never answered to this tenant;
// - state transitions: a store taken off its brand answers null (the counter shows no name) and the brand put back
//   answers the name again.

const stack: LocalStack | null = localStackFromEnv();
const ABSENT_STORE = "00000000-0000-4000-8000-0000000000ff";

describe.skipIf(stack === null)(
	"the brand's name for the counter's top bar on the local stack",
	() => {
		let sql: Sql;
		let seeded: SeededTenant;
		let other: SeededTenant;
		const clients = new Map<string, SupabaseClient>();

		function fresh(): SupabaseClient {
			return createClient(
				stack?.supabaseUrl ?? "",
				stack?.publishableKey ?? "",
				{
					auth: { persistSession: false, autoRefreshToken: false },
				},
			);
		}

		async function as(person: SeededPerson): Promise<SupabaseClient> {
			const held = clients.get(person.id);
			if (held !== undefined) return held;
			const client = fresh();
			const { error } = await client.auth.signInWithPassword({
				email: person.email,
				password: person.password,
			});
			if (error !== null) throw error;
			clients.set(person.id, client);
			return client;
		}

		/** The code of a refusal, or null when the call was answered. */
		async function refusal(
			person: SeededPerson | null,
			store: string,
		): Promise<string | null> {
			const client = person === null ? fresh() : await as(person);
			try {
				await counterBrandName(client, store);
				return null;
			} catch (error) {
				if (error instanceof RpcError) return error.code;
				throw error;
			}
		}

		async function rename(name: string): Promise<void> {
			// as the web app's settings do: the owner updates the brand's row under RLS
			const { data, error } = await (await as(seeded.people.owner))
				.from("brands")
				.update({ display_name: name })
				.eq("id", seeded.brandId)
				.select("display_name");
			if (error !== null) throw error;
			expect(data).toEqual([{ display_name: name }]);
		}

		beforeAll(async () => {
			if (stack === null) return;
			sql = connect(stack);
			seeded = await seedCounterTenant(stack, sql, "ct-brn");
			other = await seedCounterTenant(stack, sql, "ct-brn2");
			await sql`update public.brands set display_name = 'Thương hiệu thứ hai' where id = ${other.brandId}`;
		});

		afterAll(async () => {
			if (stack === null) return;
			if (seeded !== undefined) await dropCounterTenant(stack, sql, seeded);
			if (other !== undefined) await dropCounterTenant(stack, sql, other);
			await sql.end({ timeout: 5 });
		});

		it("tells the owner, the store's manager and its staff the brand's name, each through their own session", async () => {
			for (const person of [
				seeded.people.owner,
				seeded.people.manager,
				seeded.people.staff,
				seeded.people.staff2,
			]) {
				expect(
					await counterBrandName(await as(person), seeded.storeA),
					person.name,
				).toBe("Synthetic brand");
			}
			// the owner has every store; the brand holds both
			expect(
				await counterBrandName(await as(seeded.people.owner), seeded.storeB),
			).toBe("Synthetic brand");
			expect(
				await counterBrandName(await as(seeded.people.staffB), seeded.storeB),
			).toBe("Synthetic brand");
		});

		it("refuses a member outside the store's scope with 42501, and says no more for a store that does not exist", async () => {
			for (const [person, store] of [
				[seeded.people.manager, seeded.storeB],
				[seeded.people.staff, seeded.storeB],
				[seeded.people.staffB, seeded.storeA],
				[seeded.people.owner, ABSENT_STORE],
				[seeded.people.staff, ABSENT_STORE],
			] as const) {
				expect(await refusal(person, store), `${person.name} at ${store}`).toBe(
					"42501",
				);
			}
		});

		it("refuses a caller who is not signed in, and another tenant's owner at this tenant's store, and the reverse", async () => {
			expect(await refusal(null, seeded.storeA)).toBe("42501");
			expect(await refusal(other.people.owner, seeded.storeA)).toBe("42501");
			expect(await refusal(seeded.people.owner, other.storeA)).toBe("42501");
			expect(await refusal(other.people.staff, seeded.storeA)).toBe("42501");
			// the other tenant's own staff is told the other tenant's brand name, never this tenant's
			expect(
				await counterBrandName(await as(other.people.staff), other.storeA),
			).toBe("Thương hiệu thứ hai");
			expect(
				await counterBrandName(await as(seeded.people.staff), seeded.storeA),
			).toBe("Synthetic brand");
		});

		it("answers a staff member who cannot read the table: the function is the one way to the name", async () => {
			const staff = await as(seeded.people.staff);
			const manager = await as(seeded.people.manager);
			const staffRows = await staff.from("brands").select("id, display_name");
			expect(staffRows.error).toBeNull();
			expect(staffRows.data).toEqual([]);
			const managerRows = await manager.from("brands").select("display_name");
			expect(managerRows.data).toEqual([{ display_name: "Synthetic brand" }]);
			expect(await counterBrandName(staff, seeded.storeA)).toBe(
				"Synthetic brand",
			);
		});

		it("answers the display name and nothing else of the brand", async () => {
			const answer = await rpc<unknown>(
				await as(seeded.people.staff),
				"counter_brand",
				{ p_store: seeded.storeA },
			);
			expect(answer).toEqual({ display_name: "Synthetic brand" });
			const text = JSON.stringify(answer);
			for (const secret of [seeded.brandId, seeded.zaloAppId, "brand-1"]) {
				expect(text).not.toContain(secret);
			}
		});

		it("shows the owner's edit at the next call, to every role: quotes and script-like words as typed, one character, 80 characters whole", async () => {
			// since ADR-081 a brand name holds no < or > (brands_display_name_plain): quotes, an ampersand and an attribute stand in
			const markup = "Trà & 'quote' \"x\" onerror=alert(1)";
			for (const name of [
				"Thương hiệu đã đổi",
				markup,
				"Q",
				"Đ".repeat(BRAND_NAME_MAX),
			]) {
				await rename(name);
				for (const person of [
					seeded.people.owner,
					seeded.people.manager,
					seeded.people.staff,
				]) {
					const told = await counterBrandName(await as(person), seeded.storeA);
					// the counter cleans the text of runs of spaces and control characters; these names have none
					expect(told, `${person.name} told ${name.slice(0, 20)}`).toBe(name);
				}
			}
			await rename("Synthetic brand");
		});

		it("refuses a name the table does not allow, so the counter never receives one longer than 80 characters", async () => {
			const owner = await as(seeded.people.owner);
			for (const bad of ["", "x".repeat(BRAND_NAME_MAX + 1), "a\nb"]) {
				const { error } = await owner
					.from("brands")
					.update({ display_name: bad })
					.eq("id", seeded.brandId);
				expect(error, JSON.stringify(bad.slice(0, 10))).not.toBeNull();
			}
			expect(
				await counterBrandName(await as(seeded.people.staff), seeded.storeA),
			).toBe("Synthetic brand");
		});

		it("lets a manager or staff member change nothing through the name call or the table", async () => {
			for (const person of [seeded.people.manager, seeded.people.staff]) {
				const client = await as(person);
				const { data } = await client
					.from("brands")
					.update({ display_name: "Không được đổi" })
					.eq("id", seeded.brandId)
					.select("id");
				expect(data ?? []).toEqual([]);
			}
			const [row] = await sql<{ display_name: string }[]>`
				select display_name from public.brands where id = ${seeded.brandId}`;
			expect(row?.display_name).toBe("Synthetic brand");
		});

		it("answers null for a store that no brand holds, and the name again once a brand holds it", async () => {
			const staffB = await as(seeded.people.staffB);
			await sql`update public.brands set store_ids = array[${seeded.storeA}::uuid] where id = ${seeded.brandId}`;
			try {
				expect(await counterBrandName(staffB, seeded.storeB)).toBeNull();
				expect(
					await rpc<unknown>(staffB, "counter_brand", {
						p_store: seeded.storeB,
					}),
				).toBeNull();
				expect(
					await counterBrandName(await as(seeded.people.staff), seeded.storeA),
				).toBe("Synthetic brand");
			} finally {
				await sql`update public.brands set store_ids = array[${seeded.storeA}::uuid, ${seeded.storeB}::uuid] where id = ${seeded.brandId}`;
			}
			expect(await counterBrandName(staffB, seeded.storeB)).toBe(
				"Synthetic brand",
			);
		});

		it("answers the first brand by key for a store that two brands hold", async () => {
			const second = crypto.randomUUID();
			await sql`insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
				values (${second}, ${seeded.tenantId}, 'brand-2', 'Thương hiệu hai', array[${seeded.storeA}::uuid])`;
			try {
				expect(
					await counterBrandName(await as(seeded.people.staff), seeded.storeA),
				).toBe("Synthetic brand");
			} finally {
				await sql`delete from public.brands where id = ${second}`;
			}
		});
	},
);
