import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { RpcError } from "../../src/lib/rpc";
import {
	brandToImport,
	counterMenu,
	importMenuFromPos,
} from "../../src/menu/menu-api";
import {
	asCustomer,
	connect,
	dropCounterTenant,
	dropImportBrand,
	IMPORT_STORE_NAME,
	type LocalStack,
	localStackFromEnv,
	MARKUP_ITEM,
	type SeededImportBrand,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
	seedImportBrand,
} from "../support/seed";

// counter:integration/menu-import (ADR-060): the app's own call of the owner's one-time import of the brand's menu
// from the POS catalogue, against the real function and RLS of the local stack through PostgREST, each person signed
// in with a real session; a synthetic tenant with a second brand whose menu is empty and whose POS has items.
// - use case: the owner finds the brand to fill from the counter's own menu answer (counter_menu names the brand
//   covering the store), imports, and the menu answers the items; the customer's menu lists them; the record says who;
// - decision table of the server's answer, by caller x brand state: an owner of every store x empty menu (imported);
//   x already imported (already_imported, as data); x a menu with items (menu_not_empty, as data); a manager, staff, an
//   owner without every store of the brand, someone not signed in (42501, nothing written); a store of another brand
//   (22023);
// - boundary values of the owner's scope: every store (null), exactly the brand's stores, all but one (refused);
// - equivalence of the catalogue: a POS with items (counts, hidden beer, sizes, prices, options) and a POS with none
//   (an import of nothing that still uses the one import: said as it is);
// - state: two calls at once import once; a refusal writes nothing; the answer carries no id or name;
// - security (error guessing): the server's refusal of a non-owner holds without the hidden button, markup in a POS
//   name is stored and answered as text.

const stack: LocalStack | null = localStackFromEnv();

describe.skipIf(stack === null)(
	"the owner's import of the menu on the local stack",
	() => {
		let sql: Sql;
		let seeded: SeededTenant;
		let brand: SeededImportBrand;
		const clients = new Map<string, SupabaseClient>();

		async function as(person: SeededPerson): Promise<SupabaseClient> {
			const held = clients.get(person.id);
			if (held !== undefined) return held;
			const client = createClient(
				stack?.supabaseUrl ?? "",
				stack?.publishableKey ?? "",
				{ auth: { persistSession: false, autoRefreshToken: false } },
			);
			const { error } = await client.auth.signInWithPassword({
				email: person.email,
				password: person.password,
			});
			if (error !== null) throw error;
			clients.set(person.id, client);
			return client;
		}

		const refusalOf = async (work: Promise<unknown>): Promise<string> => {
			try {
				await work;
				return "ok";
			} catch (error) {
				return error instanceof RpcError ? error.code : "error";
			}
		};

		const rows = async (table: string, id: string) =>
			(
				await sql<{ n: number }[]>`
					select count(*)::int as n from ${sql(`public.${table}`)} where brand_id = ${id}`
			)[0]?.n ?? 0;

		beforeAll(async () => {
			if (stack === null) return;
			sql = connect(stack);
			seeded = await seedCounterTenant(stack, sql, "ct-mi");
		});

		afterAll(async () => {
			if (stack === null || seeded === undefined) return;
			await dropCounterTenant(stack, sql, seeded);
			await sql.end({ timeout: 5 });
		});

		beforeEach(async () => {
			if (stack === null) return;
			brand = await seedImportBrand(sql, seeded);
		});

		afterEach(async () => {
			if (stack === null || brand === undefined) return;
			await dropImportBrand(sql, brand);
			await sql`update public.tenant_members set store_ids = null where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.owner.id}`;
		});

		it("the owner finds the brand to fill in the counter's own menu answer, imports it once and the menu answers the items", async () => {
			const owner = await as(seeded.people.owner);
			const before = await counterMenu(owner, brand.storeId);
			expect(before.items).toEqual([]);
			expect(brandToImport(before)).toBe(brand.brandId);

			const answer = await importMenuFromPos(
				owner,
				brand.brandId,
				brand.storeId,
			);
			expect(answer).toEqual({ state: "imported", counts: brand.counts });

			const after = await counterMenu(owner, brand.storeId);
			expect(brandToImport(after)).toBeNull();
			// the beer is kept hidden; the other four are on sale, sorted by category then name
			expect(after.items.map((item) => item.name).sort()).toEqual(
				["Bánh mì", "Cà phê đen", "Trà sữa", MARKUP_ITEM].sort(),
			);
			const tea = after.items.find((item) => item.name === "Trà sữa");
			expect(
				tea?.sizes.map((size) => [size.label, size.price, size.is_default]),
			).toEqual([
				["M", 35_000, true],
				["L", 42_000, false],
			]);
			expect(tea?.option_group_ids).toHaveLength(1);
			// the store's own list price wins over the POS item's
			const coffee = after.items.find((item) => item.name === "Cà phê đen");
			expect(coffee?.sizes[0]?.price).toBe(31_000);
			expect(after.option_groups.map((group) => group.name)).toEqual([
				"Topping",
			]);
			const [record] = await sql<
				{
					imported_by: string;
					counts: Record<string, number>;
					store_id: string;
				}[]
			>`select imported_by::text, counts, store_id::text from public.menu_imports where brand_id = ${brand.brandId}`;
			expect(record?.imported_by).toBe(seeded.people.owner.id);
			expect(record?.store_id).toBe(brand.storeId);
			expect(record?.counts).toEqual(brand.counts);
		});

		it("lists the imported items on the customer's menu of the store", async () => {
			const owner = await as(seeded.people.owner);
			await importMenuFromPos(owner, brand.brandId, brand.storeId);
			// the customer app of the import brand: its Zalo App and a customer who signed in to it
			const appId = randomUUID();
			const customer = randomUUID();
			await sql`insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
				values (${appId}, ${seeded.tenantId}, ${brand.brandId}, ${`${seeded.slug}-import-app`}, 'ZALO_APP_SECRET_BRAND_2', 'active')`;
			await sql`insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
				values (${customer}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
					${`${seeded.slug}-customer-${customer.slice(0, 8)}@example.com`},
					${sql.json({ kind: "customer", tenant_id: seeded.tenantId } as never)})`;
			await sql`insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
				values (${seeded.tenantId}, ${appId}, ${`${seeded.slug}-cust-${customer.slice(0, 8)}`}, ${customer})`;
			const menu = await asCustomer(sql, seeded, customer, async (tx) => {
				const [row] = await tx<
					{ menu: { categories?: { items: { name: string }[] }[] } }[]
				>`select app.customer_menu(${brand.storeCode}, null, now()) as menu`;
				return row?.menu ?? {};
			});
			const names = (menu.categories ?? []).flatMap((category) =>
				category.items.map((item) => item.name),
			);
			expect(names).toContain("Trà sữa");
			expect(names).toContain("Bánh mì");
			// the hidden beer is not offered
			expect(names).not.toContain("Bia lon");
		});

		it("answers the counts and a menu version, and no id or name", async () => {
			const owner = await as(seeded.people.owner);
			const { data } = await owner.rpc("import_menu_from_pos", {
				p_brand: brand.brandId,
				p_store: brand.storeId,
			});
			expect(Object.keys(data as object).sort()).toEqual([
				"counts",
				"menu_version",
				"state",
			]);
			expect(JSON.stringify(data)).not.toContain(brand.brandId);
			expect(JSON.stringify(data)).not.toContain(IMPORT_STORE_NAME);
		});

		it("refuses a second import as data and writes nothing more", async () => {
			const owner = await as(seeded.people.owner);
			await importMenuFromPos(owner, brand.brandId, brand.storeId);
			const items = await rows("menu_items", brand.brandId);
			expect(items).toBe(brand.counts.items);
			expect(
				await importMenuFromPos(owner, brand.brandId, brand.storeId),
			).toEqual({ state: "refused", refusal: "already_imported" });
			expect(await rows("menu_items", brand.brandId)).toBe(items);
			expect(await rows("menu_imports", brand.brandId)).toBe(1);
		});

		it("refuses a brand that has items on its menu as data", async () => {
			const owner = await as(seeded.people.owner);
			// the seeded brand has a menu of its own and was never imported
			expect(
				await importMenuFromPos(owner, seeded.brandId, seeded.storeA),
			).toEqual({ state: "refused", refusal: "menu_not_empty" });
			expect(await rows("menu_imports", seeded.brandId)).toBe(0);
			expect(await rows("menu_items", seeded.brandId)).toBe(3);
		});

		it("two calls at once import once: the other one is told it was imported", async () => {
			const owner = await as(seeded.people.owner);
			const answers = await Promise.all([
				importMenuFromPos(owner, brand.brandId, brand.storeId),
				importMenuFromPos(owner, brand.brandId, brand.storeId),
			]);
			expect(answers.map((answer) => answer.state).sort()).toEqual([
				"imported",
				"refused",
			]);
			expect(answers.find((answer) => answer.state === "refused")).toEqual({
				state: "refused",
				refusal: "already_imported",
			});
			expect(await rows("menu_items", brand.brandId)).toBe(brand.counts.items);
			expect(await rows("menu_imports", brand.brandId)).toBe(1);
		});

		it.each([
			["manager", "manager"],
			["staff", "staff"],
			["staff of another store", "staffB"],
		] as const)(
			"refuses a %s with 42501 and writes nothing",
			async (_name, who) => {
				const client = await as(seeded.people[who]);
				expect(
					await refusalOf(
						importMenuFromPos(client, brand.brandId, brand.storeId),
					),
				).toBe("42501");
				// the seeded brand too: the role decides, not the store's menu
				expect(
					await refusalOf(
						importMenuFromPos(client, seeded.brandId, seeded.storeA),
					),
				).toBe("42501");
				expect(await rows("menu_imports", brand.brandId)).toBe(0);
				expect(await rows("menu_items", brand.brandId)).toBe(0);
			},
		);

		it("refuses someone who is not signed in", async () => {
			const anonymous = createClient(
				stack?.supabaseUrl ?? "",
				stack?.publishableKey ?? "",
				{ auth: { persistSession: false, autoRefreshToken: false } },
			);
			const code = await refusalOf(
				importMenuFromPos(anonymous, brand.brandId, brand.storeId),
			);
			expect(["42501", "unknown"]).toContain(code);
			expect(code).not.toBe("ok");
			expect(await rows("menu_imports", brand.brandId)).toBe(0);
		});

		it("takes an owner of exactly the brand's stores, and refuses an owner who lacks one of them", async () => {
			const owner = await as(seeded.people.owner);
			// the seeded brand covers stores A and B: an owner of A alone does not hold every store of it
			await sql`update public.tenant_members set store_ids = array[${seeded.storeA}::uuid] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.owner.id}`;
			expect(
				await refusalOf(
					importMenuFromPos(owner, seeded.brandId, seeded.storeA),
				),
			).toBe("42501");
			// an owner of A and B holds every store of the seeded brand: the server goes on to the menu's state
			await sql`update public.tenant_members set store_ids = array[${seeded.storeA}::uuid, ${seeded.storeB}::uuid] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.owner.id}`;
			expect(
				await importMenuFromPos(owner, seeded.brandId, seeded.storeA),
			).toEqual({ state: "refused", refusal: "menu_not_empty" });
			// an owner of the import brand's one store imports it
			await sql`update public.tenant_members set store_ids = array[${brand.storeId}::uuid] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.owner.id}`;
			expect(
				await importMenuFromPos(owner, brand.brandId, brand.storeId),
			).toMatchObject({ state: "imported" });
		});

		it("refuses a store that is not the brand's with 22023", async () => {
			const owner = await as(seeded.people.owner);
			expect(
				await refusalOf(importMenuFromPos(owner, brand.brandId, seeded.storeA)),
			).toBe("22023");
			expect(
				await refusalOf(
					importMenuFromPos(owner, seeded.brandId, brand.storeId),
				),
			).toBe("22023");
			expect(await rows("menu_imports", brand.brandId)).toBe(0);
		});

		it("imports a POS with nothing to sell as an import of nothing that still uses the one import", async () => {
			await dropImportBrand(sql, brand);
			brand = await seedImportBrand(sql, seeded, { catalogue: false });
			const owner = await as(seeded.people.owner);
			expect(
				await importMenuFromPos(owner, brand.brandId, brand.storeId),
			).toEqual({ state: "imported", counts: brand.counts });
			expect(
				await importMenuFromPos(owner, brand.brandId, brand.storeId),
			).toEqual({ state: "refused", refusal: "already_imported" });
		});

		it("stores a POS item name that is markup as it is, for the screens to write as text", async () => {
			const owner = await as(seeded.people.owner);
			await importMenuFromPos(owner, brand.brandId, brand.storeId);
			const [row] = await sql<{ name: string }[]>`
				select name from public.menu_items where brand_id = ${brand.brandId} and name = ${MARKUP_ITEM}`;
			expect(row?.name).toBe(MARKUP_ITEM);
		});
	},
);
