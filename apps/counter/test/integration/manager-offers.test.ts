import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RpcError } from "../../src/lib/rpc";
import {
	approveOffer,
	checkCodeDraft,
	checkOfferDraft,
	createOffer,
	createPromoCode,
	EMPTY_CODE,
	EMPTY_DRAFT,
	managerOffers,
	newRequestId,
	type OfferDraftInput,
	type OffersPage,
	switchOffer,
} from "../../src/manager/offers";
import {
	connect,
	createLogin,
	dropCounterTenant,
	type LocalStack,
	localStackFromEnv,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
	seedCustomer,
} from "../support/seed";

// counter:integration/manager-offers (Quản lý → Ưu đãi, S13; ADR-075): the page's own calls through PostgREST with
// real sessions against the local stack; a synthetic tenant only.
// - decision table of who reads and writes (the owner and a manager with every store; a manager of one store, staff
//   and an unknown offer refused 42501; only the owner approves);
// - the client's checks agree with the server's field by field: what the form lets through the server saves, and for
//   each problem the form finds, the server's refusal names the same field (the cap of 50 % among them);
// - use case: a draft by the manager, approved by the owner, switched on, a code made by the server and claimed by a
//   customer in the app's way; the list then counts the customer and the claim, and never holds the code;
// - the strict readers read every real answer.

const stack: LocalStack | null = localStackFromEnv();

describe.skipIf(stack === null)(
	"the managers' offers on the local stack",
	() => {
		let sql: Sql;
		let seeded: SeededTenant;
		let chief: SeededPerson;
		const clients = new Map<string, SupabaseClient>();

		async function as(person: SeededPerson): Promise<SupabaseClient> {
			const held = clients.get(person.id);
			if (held !== undefined) return held;
			const client = createClient(
				stack?.supabaseUrl ?? "",
				stack?.publishableKey ?? "",
				{
					auth: { persistSession: false, autoRefreshToken: false },
				},
			);
			const { error } = await client.auth.signInWithPassword({
				email: person.email,
				password: person.password,
			});
			if (error !== null) throw error;
			clients.set(person.id, client);
			return client;
		}

		async function claim(
			customer: string,
			code: string,
		): Promise<{ state: string; refusal: string | null }> {
			return await sql.begin(async (tx) => {
				await tx`select set_config('request.jwt.claims', ${JSON.stringify({
					sub: customer,
					role: "authenticated",
					app_metadata: { kind: "customer", tenant_id: seeded.tenantId },
				})}, true)`;
				const [row] = await tx<
					{ r: { state: string; refusal: string | null } }[]
				>`
				select app.customer_claim_code(${code}, now()) as r`;
				if (row === undefined) throw new Error("no answer");
				return row.r;
			});
		}

		async function context(client: SupabaseClient) {
			const page = await managerOffers(client, seeded.storeA);
			return {
				page,
				check: (input: Partial<OfferDraftInput>) =>
					checkOfferDraft(
						{ ...EMPTY_DRAFT, ...input },
						{
							today: page.today,
							capPercent: page.cap_percent,
							menu: new Set(page.menu.map((item) => item.id)),
							brandStores: new Set(page.stores.map((store) => store.id)),
						},
					),
			};
		}

		beforeAll(async () => {
			if (stack === null) return;
			sql = connect(stack);
			seeded = await seedCounterTenant(stack, sql, "ct-mo");
			// a manager with every store: the role that manages offers beside the owner
			const email = `${seeded.slug}-chief@example.com`;
			const password = `pw-${randomBytes(12).toString("hex")}`;
			const id = await createLogin(stack, email, password);
			await sql`insert into public.tenant_members (tenant_id, user_id, role, store_ids) values (${seeded.tenantId}, ${id}, 'manager', null)`;
			await sql`insert into public.staff_roster (tenant_id, display_name, role, store_ids, status, user_id, paired_at)
			values (${seeded.tenantId}, 'Quản lý chung', 'manager', null, 'active', ${id}, now())`;
			chief = {
				id,
				email,
				password,
				zaloId: `${seeded.slug}-zalo-chief`,
				name: "Quản lý chung",
			};
		});

		afterAll(async () => {
			if (stack === null || seeded === undefined) return;
			await dropCounterTenant(stack, sql, seeded);
			await sql.end({ timeout: 5 });
		});

		it("lets the owner and a manager with every store read the offers; a manager of one store and staff are refused", async () => {
			for (const person of [seeded.people.owner, chief]) {
				const page = await managerOffers(await as(person), seeded.storeA);
				expect(page.brand.id).toBe(seeded.brandId);
				expect(page.cap_percent).toBe(50);
				expect(page.weekly_cap).toBeGreaterThanOrEqual(1);
				expect(page.menu.map((item) => item.name)).toEqual(
					expect.arrayContaining(["Cà phê sữa", "Trà đào"]),
				);
			}
			expect(
				(await managerOffers(await as(seeded.people.owner), seeded.storeA))
					.may_approve,
			).toBe(true);
			expect(
				(await managerOffers(await as(chief), seeded.storeA)).may_approve,
			).toBe(false);
			for (const person of [seeded.people.manager, seeded.people.staff]) {
				await expect(
					managerOffers(await as(person), seeded.storeA),
				).rejects.toMatchObject({ code: "42501" });
			}
		});

		it("agrees with the server field by field: what the form lets through is saved, what it refuses the server refuses on the same field", async () => {
			const client = await as(chief);
			const { page, check } = await context(client);
			const coffee =
				page.menu.find((item) => item.name === "Cà phê sữa")?.id ?? "";
			const cases: readonly Partial<OfferDraftInput>[] = [
				{ kind: "percent_off", name: "Giảm 50", percent: "50" },
				{ kind: "percent_off", name: "Giảm 51", percent: "51" },
				{
					kind: "amount_off",
					name: "Giảm nửa",
					amount: "10.000",
					minBill: "20.000",
				},
				{
					kind: "amount_off",
					name: "Quá nửa",
					amount: "10.001",
					minBill: "20.000",
				},
				{ kind: "amount_off", name: "Không đơn tối thiểu", amount: "5.000" },
				{ kind: "free_item", name: "Không món" },
				{
					kind: "free_upgrade",
					name: "Lên cỡ",
					items: [coffee],
					windowOn: true,
					windowDays: [1, 2, 3, 4, 5],
					windowFrom: "07:00",
					windowTo: "10:00",
				},
				{
					kind: "percent_off",
					name: "Hết hôm qua",
					percent: "10",
					validUntil: "2020-01-01",
				},
				{
					kind: "percent_off",
					name: "Ngày 366",
					percent: "10",
					validDays: "366",
				},
				{
					kind: "percent_off",
					name: "Khung giờ ngược",
					percent: "10",
					windowOn: true,
					windowDays: [1],
					windowFrom: "11:00",
					windowTo: "10:00",
				},
			];
			for (const input of cases) {
				const local = check(input);
				const fields = Object.keys(local.problems);
				// the server is asked with what the form would send, or, when the form refuses, with the raw values it holds
				const raw = local.request ?? {
					kind: input.kind,
					name: input.name,
					description: null,
					percent:
						input.percent === undefined ? undefined : Number(input.percent),
					amount:
						input.amount === undefined
							? undefined
							: Number(input.amount.replace(/\./g, "")),
					min_bill:
						input.minBill === undefined
							? 0
							: Number(input.minBill.replace(/\./g, "")),
					items: input.items ?? null,
					valid_until: input.validUntil ?? null,
					valid_days:
						input.validDays === undefined ? 30 : Number(input.validDays),
					per_customer: 1,
					window:
						input.windowOn === true
							? {
									days: input.windowDays,
									from: input.windowFrom,
									to: input.windowTo,
								}
							: null,
					stores: null,
				};
				const answer = await createOffer(client, seeded.storeA, {
					request_id: newRequestId(),
					...raw,
				} as never);
				if (fields.length === 0) {
					expect(answer.state, input.name).toBe("created");
					expect(answer.offer?.state, input.name).toBe("draft");
				} else {
					expect(answer.state, input.name).toBe("refused");
					expect(fields, input.name).toContain(answer.field);
					expect(answer.refusal, input.name).toBe(
						(local.problems as Record<string, string>)[answer.field ?? ""],
					);
				}
			}
		});

		it("runs an offer's life: drafted, approved by the owner only, on, a code made once and claimed by a customer", async () => {
			const manager = await as(chief);
			const owner = await as(seeded.people.owner);
			const { check } = await context(manager);
			const request = check({
				kind: "amount_off",
				name: "Chào khách mới",
				amount: "5.000",
				minBill: "20.000",
			}).request;
			expect(request).not.toBeNull();
			const requestId = newRequestId();
			const created = await createOffer(manager, seeded.storeA, {
				request_id: requestId,
				...(request as NonNullable<typeof request>),
			});
			expect(created).toMatchObject({ state: "created", replayed: false });
			const id = created.offer?.id ?? "";
			const again = await createOffer(manager, seeded.storeA, {
				request_id: requestId,
				...(request as NonNullable<typeof request>),
			});
			expect(again).toMatchObject({ state: "created", replayed: true });
			expect(again.offer?.id).toBe(id);

			expect((await switchOffer(manager, id, true)).refusal).toBe(
				"needs_approval",
			);
			await expect(approveOffer(manager, id)).rejects.toMatchObject({
				code: "42501",
			});
			await expect(
				approveOffer(await as(seeded.people.staff), id),
			).rejects.toBeInstanceOf(RpcError);
			expect((await approveOffer(owner, id)).state).toBe("off");
			expect((await switchOffer(manager, id, true)).state).toBe("running");

			const code = checkCodeDraft(
				{ ...EMPTY_CODE, label: "Tờ rơi tháng 12", totalLimit: "100" },
				Date.now(),
			).request;
			const made = await createPromoCode(
				manager,
				id,
				code as NonNullable<typeof code>,
			);
			expect(made.state).toBe("created");
			expect(made.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
			const text = made.code ?? "";

			const customer = await seedCustomer(sql, seeded);
			expect(await claim(customer, text.toLowerCase())).toMatchObject({
				state: "claimed",
			});

			const raw = await manager.rpc("manager_offers", {
				p_store: seeded.storeA,
			});
			expect(JSON.stringify(raw.data)).not.toContain(text);
			const page: OffersPage = await managerOffers(manager, seeded.storeA);
			const offer = page.offers.find((one) => one.id === id);
			expect(offer).toMatchObject({
				state: "running",
				approved_by_name: "Chủ quán mẫu",
				created_by_name: "Quản lý chung",
			});
			expect(offer?.usage).toMatchObject({
				issued: 1,
				available: 1,
				holders: 1,
			});
			expect(offer?.codes[0]).toMatchObject({
				label: "Tờ rơi tháng 12",
				claimed: 1,
				total_limit: 100,
				state: "live",
			});
			const [stored] = await sql<
				{ code_hash: string }[]
			>`select code_hash from public.promo_codes where id = ${made.promo?.id ?? ""}`;
			expect(stored?.code_hash).toMatch(/^[0-9a-f]{64}$/);
			expect(stored?.code_hash).not.toContain(text);

			expect((await switchOffer(manager, id, false)).state).toBe("off");
			expect(await claim(await seedCustomer(sql, seeded), text)).toMatchObject({
				state: "refused",
				refusal: "invalid",
			});
		});

		it("refuses staff, a manager of one store and an unknown offer every write (42501)", async () => {
			const staff = await as(seeded.people.staff);
			const storeManager = await as(seeded.people.manager);
			const owner = await as(seeded.people.owner);
			const { check } = await context(owner);
			const request = check({ kind: "percent_off", name: "Thử", percent: "10" })
				.request as NonNullable<ReturnType<typeof check>["request"]>;
			for (const client of [staff, storeManager]) {
				await expect(
					createOffer(client, seeded.storeA, {
						request_id: newRequestId(),
						...request,
					}),
				).rejects.toMatchObject({
					code: "42501",
				});
			}
			const unknown = "aaaaaaaa-0000-4000-8000-0000000000ff";
			await expect(switchOffer(owner, unknown, true)).rejects.toMatchObject({
				code: "42501",
			});
			await expect(
				createPromoCode(owner, unknown, {
					label: "X",
					starts_at: null,
					ends_at: null,
					total_limit: null,
					per_login_limit: 1,
				}),
			).rejects.toMatchObject({
				code: "42501",
			});
		});
	},
);
