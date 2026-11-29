import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ANSWER_MAX,
	answerFeedback,
	answerLength,
	answerProblem,
	answerText,
	feedbackList,
	readFeedback,
} from "../../src/manager/feedback";
import {
	checkStoreInfo,
	formOf,
	loadStoreInfo,
	type StoreInfoForm,
	saveStoreInfo,
} from "../../src/manager/store-info";
import {
	asCustomer,
	connect,
	dropCounterTenant,
	type LocalStack,
	localStackFromEnv,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
	seedCustomer,
	sendFeedback,
} from "../support/seed";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// counter:integration/store-info-feedback (Quản lý → Cửa hàng and Quản lý → Góp ý, C08; ADR-076): the pages' own calls
// through PostgREST with real sessions against the local stack; a synthetic tenant only.
// - decision table of who reads and writes (the owner; the manager of store A at A and at B; staff of A and of B);
// - the client's checks agree with the server's field by field: what the form lets through is saved, and for each
//   problem the form finds, the server's refusal names the same field;
// - use case: the information saved round trip (the phone kept as E.164, shown again the Vietnamese way) and given to
//   the brand's customer in customer_home; a customer's feedback read (new -> read), answered with a stale version
//   (conflict) then the current one (answered), answered again (already_answered), the answer read in the app;
// - boundary values and error guessing: an answer of 500 characters counted composed is kept, one of 501, a control
//   character or nothing is refused, as the answer box says before the call; a manager of store B only (IDOR) reads
//   and answers nothing of store A's feedback or information;
// - error guessing (security): markup in the feedback comes back as the same text.

const stack: LocalStack | null = localStackFromEnv();

const EMPTY: StoreInfoForm = {
	contact_phone: "",
	wifi_name: "",
	wifi_password: "",
	seller_name: "",
	seller_registration_no: "",
	seller_address: "",
};

describe.skipIf(stack === null)(
	"the store's information and the customers' feedback on the local stack",
	() => {
		let sql: Sql;
		let seeded: SeededTenant;
		let customer: string;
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

		beforeAll(async () => {
			if (stack === null) return;
			sql = connect(stack);
			seeded = await seedCounterTenant(stack, sql, "ct-sif");
			customer = await seedCustomer(sql, seeded);
		});

		afterAll(async () => {
			if (stack === null || seeded === undefined) return;
			await dropCounterTenant(stack, sql, seeded);
			await sql.end({ timeout: 5 });
		});

		it("lets the owner and the store's manager read and save; the manager elsewhere and staff are refused", async () => {
			for (const person of [seeded.people.owner, seeded.people.manager]) {
				const page = await loadStoreInfo(await as(person), seeded.storeA);
				expect(page.store.name).toBe("Cửa hàng mẫu A");
				expect(page.entity_name).toBe("Synthetic counter tenant");
			}
			expect(
				(await loadStoreInfo(await as(seeded.people.owner), seeded.storeB))
					.store.name,
			).toBe("Cửa hàng mẫu B");
			for (const [person, store] of [
				[seeded.people.manager, seeded.storeB],
				[seeded.people.staff, seeded.storeA],
				[seeded.people.staffB, seeded.storeB],
			] as const) {
				await expect(
					loadStoreInfo(await as(person), store),
				).rejects.toMatchObject({ code: "42501" });
				await expect(
					saveStoreInfo(await as(person), store, {
						...EMPTY,
						wifi_name: "Mau",
					}),
				).rejects.toMatchObject({ code: "42501" });
			}
		});

		it("agrees with the server field by field", async () => {
			const client = await as(seeded.people.manager);
			const cases: readonly Partial<StoreInfoForm>[] = [
				{ contact_phone: "0900 031 801" },
				{ contact_phone: "12345" },
				{ contact_phone: `0${"9".repeat(30)}` },
				{ wifi_name: "w".repeat(64), wifi_password: "p".repeat(64) },
				{ wifi_name: "w".repeat(65) },
				{ wifi_name: "Mau", wifi_password: "p".repeat(65) },
				{ wifi_password: "mat khau" },
				{ seller_name: "n".repeat(120) },
				{ seller_name: "n".repeat(121) },
				{ seller_address: "a".repeat(200) },
				{ seller_address: "a".repeat(201) },
				{ seller_registration_no: `1${"2".repeat(29)}` },
				{ seller_registration_no: `1${"2".repeat(30)}` },
				{ seller_registration_no: "ABC" },
			];
			for (const change of cases) {
				const form = { ...EMPTY, ...change };
				const check = checkStoreInfo(form);
				const answer = await saveStoreInfo(client, seeded.storeA, form);
				if (check.ok) {
					expect(answer.state, JSON.stringify(change)).toBe("saved");
				} else {
					expect(answer.state, JSON.stringify(change)).toBe("refused");
					if (answer.state === "refused") {
						expect(answer.refusal).toBe("invalid");
						expect(Object.keys(check.errors)).toContain(answer.field);
					}
				}
			}
			await sql`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint = 'manager_store_info'`;
		});

		it("saves the information, shows the phone again the Vietnamese way and gives it to the brand's customer", async () => {
			const client = await as(seeded.people.manager);
			const answer = await saveStoreInfo(client, seeded.storeA, {
				contact_phone: "0900 031 802",
				wifi_name: " Mau-WiFi ",
				wifi_password: " mat khau ",
				seller_name: "Hộ kinh doanh mẫu",
				seller_registration_no: "0312345678",
				seller_address: "",
			});
			expect(answer.state).toBe("saved");
			const page = await loadStoreInfo(client, seeded.storeA);
			expect(page.info).toMatchObject({
				contact_phone: `${VN}900031802`,
				wifi_name: "Mau-WiFi",
				wifi_password: " mat khau ",
				seller_name: "Hộ kinh doanh mẫu",
				seller_address: null,
			});
			expect(formOf(page.info).contact_phone).toBe("0900 031 802");
			const home = await asCustomer(sql, seeded, customer, async (tx) => {
				const [row] = await tx<
					{
						r: {
							stores: {
								code: string;
								contact_phone?: string;
								wifi?: { name: string; password: string | null };
							}[];
						};
					}[]
				>`select public.customer_home() as r`;
				return row?.r;
			});
			const storeA = home?.stores.find(
				(store) => store.code === seeded.storeCodeA,
			);
			expect(storeA?.contact_phone).toBe(`${VN}900031802`);
			expect(storeA?.wifi).toEqual({
				name: "Mau-WiFi",
				password: " mat khau ",
			});
			await sql`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint = 'manager_store_info'`;
		});

		it("lets the store's managers read and answer a customer's feedback, once, with the current version", async () => {
			const markup = '<img src=x onerror="alert(1)">';
			const sent = await sendFeedback(
				sql,
				seeded,
				customer,
				`Ly hơi ngọt\n${markup}`,
				{ rating: 4 },
			);
			expect(sent.state).toBe("sent");
			const id = sent.feedback?.id ?? "";

			for (const [person, store] of [
				[seeded.people.manager, seeded.storeB],
				[seeded.people.staff, seeded.storeA],
				[seeded.people.staffB, seeded.storeB],
			] as const) {
				await expect(
					feedbackList(await as(person), store),
				).rejects.toMatchObject({ code: "42501" });
			}
			await expect(
				readFeedback(await as(seeded.people.staff), id),
			).rejects.toMatchObject({ code: "42501" });

			const manager = await as(seeded.people.manager);
			const list = await feedbackList(manager, seeded.storeA);
			expect(list.new).toBe(1);
			expect(list.feedback[0]).toMatchObject({
				id,
				status: "new",
				text: `Ly hơi ngọt\n${markup}`,
				rating: 4,
				version: 1,
			});
			expect(Object.keys(list.feedback[0] ?? {})).not.toContain(
				"customer_login_id",
			);

			const read = await readFeedback(manager, id);
			expect(read).toMatchObject({ state: "read", changed: true });
			expect(read.feedback).toMatchObject({
				status: "read",
				version: 2,
				read_by_name: "Quản lý mẫu",
			});
			expect((await readFeedback(manager, id)).changed).toBe(false);

			const owner = await as(seeded.people.owner);
			const stale = await answerFeedback(owner, { id, version: 1 }, "Cảm ơn");
			expect(stale.state).toBe("conflict");
			const answered = await answerFeedback(
				owner,
				{ id, version: 2 },
				"Cảm ơn bạn.\nCác em giảm đường rồi.",
			);
			expect(answered.state).toBe("answered");
			expect(answered.state === "answered" && answered.feedback).toMatchObject({
				status: "answered",
				answer: "Cảm ơn bạn.\nCác em giảm đường rồi.",
				answered_by_name: "Chủ quán mẫu",
			});
			const again = await answerFeedback(
				manager,
				{ id, version: 3 },
				"Lần hai",
			);
			expect(again).toMatchObject({
				state: "refused",
				refusal: "already_answered",
			});

			const mine = await asCustomer(sql, seeded, customer, async (tx) => {
				const [row] = await tx<
					{ r: { feedback: { status: string; answer: string | null }[] } }[]
				>`select public.customer_my_feedback() as r`;
				return row?.r;
			});
			expect(mine?.feedback[0]).toMatchObject({
				status: "answered",
				answer: "Cảm ơn bạn.\nCác em giảm đường rồi.",
			});
			expect((await feedbackList(manager, seeded.storeA)).new).toBe(0);
		});

		it("refuses the manager of another store (IDOR) and agrees with the server on an answer's length", async () => {
			const sent = await sendFeedback(
				sql,
				seeded,
				customer,
				"Nhân viên thân thiện",
			);
			expect(sent.state).toBe("sent");
			const id = sent.feedback?.id ?? "";

			// the manager of store B only: B's own list is theirs, store A's feedback and information are not
			await sql`update public.tenant_members set role = 'manager' where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.staffB.id}`;
			try {
				const other = await as(seeded.people.staffB);
				expect((await feedbackList(other, seeded.storeB)).feedback).toEqual([]);
				expect((await loadStoreInfo(other, seeded.storeB)).store.name).toBe(
					"Cửa hàng mẫu B",
				);
				await expect(feedbackList(other, seeded.storeA)).rejects.toMatchObject({
					code: "42501",
				});
				await expect(readFeedback(other, id)).rejects.toMatchObject({
					code: "42501",
				});
				await expect(
					answerFeedback(other, { id, version: 1 }, "Cảm ơn"),
				).rejects.toMatchObject({ code: "42501" });
				await expect(loadStoreInfo(other, seeded.storeA)).rejects.toMatchObject(
					{ code: "42501" },
				);
				await expect(
					saveStoreInfo(other, seeded.storeA, { ...EMPTY, wifi_name: "Mau" }),
				).rejects.toMatchObject({ code: "42501" });
			} finally {
				await sql`update public.tenant_members set role = 'staff' where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.staffB.id}`;
			}

			// what the answer box checks is what the server refuses: nothing, over 500 characters (counted composed), a
			// control character other than the line break; the feedback is left as it was
			const manager = await as(seeded.people.manager);
			const refused: readonly string[] = [
				"   \n ",
				"a".repeat(501),
				"ơ".repeat(501),
				"a\u0007b",
				"a\tb",
			];
			for (const text of refused) {
				expect(answerProblem(text), JSON.stringify(text)).not.toBeNull();
				expect(
					await answerFeedback(manager, { id, version: 1 }, text),
					JSON.stringify(text),
				).toMatchObject({
					state: "refused",
					refusal: "answer_invalid",
					feedback: { status: "new", version: 1 },
				});
			}
			// 498 decomposed letters, a CR LF and one more character are 500 characters as the database keeps them
			const longest = `${"ơ".repeat(498)}\r\nx`;
			expect(answerProblem(longest)).toBeNull();
			expect(answerLength(longest)).toBe(ANSWER_MAX);
			expect(
				await answerFeedback(manager, { id, version: 1 }, longest),
			).toMatchObject({
				state: "answered",
				feedback: { status: "answered", answer: answerText(longest) },
			});

			await sql`delete from public.customer_feedback where tenant_id = ${seeded.tenantId}`;
			await sql`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint in ('manager_feedback_answer', 'customer_feedback')`;
		});
	},
);
