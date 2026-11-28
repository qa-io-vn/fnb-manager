import { createTranslator } from "@fnb/zalo-mini/i18n/translate";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import vi from "../../src/i18n/vi.json";
import { rpc } from "../../src/lib/rpc";
import { offerWords } from "../../src/orders/order-bits";
import type { BoardAnswer, Order } from "../../src/orders/types";
import { ticketOf } from "../../src/print/ticket";
import {
	connect,
	dropCounterTenant,
	issueVoucher,
	type LocalStack,
	localStackFromEnv,
	placeCustomerOrder,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
	seedCustomer,
	TEA,
} from "../support/seed";

// counter:integration/offers (C13 at the counter, ADR-074; GA-029 "staff see the discount"): the counter's own calls
// against the real RPCs and RLS of the local stack, each person signed in with a real session; a synthetic tenant only.
// - use case: a customer's order placed with a voucher reaches counter_board and counter_order with its subtotal, its
//   offer (kind, name, amount) and the discounted total; the ticket and the detail word it the same; "Đã thu" takes the
//   discounted total, completion uses the voucher, and a cancellation gives another order's voucher back;
// - security: staff of another store read none of it (42501).

const stack: LocalStack | null = localStackFromEnv();
const t = createTranslator(vi);

describe.skipIf(stack === null)("a voucher's discount at the counter", () => {
	let sql: Sql;
	let seeded: SeededTenant;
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

	async function voucherState(id: string): Promise<string> {
		const [row] = await sql<
			{ status: string }[]
		>`select status from public.offer_vouchers where id = ${id}`;
		return row?.status ?? "none";
	}

	beforeAll(async () => {
		if (stack === null) return;
		sql = connect(stack);
		seeded = await seedCounterTenant(stack, sql, "ct-of");
		await sql`insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
			values (${seeded.tenantId}, ${seeded.storeA}, ${seeded.people.staff.id}, (now() at time zone 'Asia/Ho_Chi_Minh')::date, now() - interval '1 minute', 0)`;
	});

	afterAll(async () => {
		if (stack === null || seeded === undefined) return;
		await dropCounterTenant(stack, sql, seeded);
		await sql.end({ timeout: 5 });
	});

	it("the board and the detail carry the offer and the discounted total; the ticket and the detail word it alike", async () => {
		const customer = await seedCustomer(sql, seeded);
		const voucher = await issueVoucher(sql, seeded, customer, {
			name: "Ưu đãi mẫu",
			amount: 5000,
			minBill: 20000,
		});
		const placed = await placeCustomerOrder(sql, seeded, customer, {
			table: seeded.tables.t2,
			lines: [{ size: seeded.sizes.tea, qty: 1 }],
			expectedTotal: TEA - 5000,
			voucher,
		});
		expect(placed.state).toBe("placed");
		const id = placed.order?.id ?? "";
		const staff = await as(seeded.people.staff);
		const board = await rpc<BoardAnswer>(staff, "counter_board", {
			p_store: seeded.storeA,
			p_cursor: 0,
		});
		const onBoard = board.orders.find((order) => order.id === id);
		expect(onBoard).toMatchObject({
			subtotal: TEA,
			discount_amount: 5000,
			total: TEA - 5000,
			offer: { kind: "voucher", name: "Ưu đãi mẫu", amount: 5000 },
		});
		const detail = await rpc<Order>(staff, "counter_order", { p_order: id });
		expect(offerWords(detail, t)).toBe("Ưu đãi Ưu đãi mẫu");
		const ticket = ticketOf(
			detail,
			{ brand: "Synthetic", store: "A", printedAt: new Date() },
			t,
		).lines.map((line) => line.text);
		expect(ticket).toContain("Ưu đãi Ưu đãi mẫu: −5.000đ");
		expect(ticket).toContain("Tổng cộng: 34.000đ");
		expect(await voucherState(voucher)).toBe("held");

		const paid = await rpc<{ state: string }>(staff, "counter_record_payment", {
			p_order: id,
			p_method: "cash",
			p_amount: TEA - 5000,
			p_expected_version: detail.version,
		});
		expect(paid.state).toBe("paid");
		for (const action of ["start", "done", "complete"]) {
			const now = await rpc<Order>(staff, "counter_order", { p_order: id });
			await rpc(staff, "counter_order_act", {
				p_order: id,
				p_action: action,
				p_expected_version: now.version,
				p_reason: null,
			});
		}
		expect(await voucherState(voucher)).toBe("used");
	});

	it("staff cancelling an order give its voucher back to the customer", async () => {
		const customer = await seedCustomer(sql, seeded);
		const voucher = await issueVoucher(sql, seeded, customer, {
			name: "Ưu đãi hai",
			amount: 5000,
			minBill: 20000,
		});
		const placed = await placeCustomerOrder(sql, seeded, customer, {
			table: seeded.tables.t2,
			lines: [{ size: seeded.sizes.tea, qty: 1 }],
			expectedTotal: TEA - 5000,
			voucher,
		});
		const id = placed.order?.id ?? "";
		const staff = await as(seeded.people.staff);
		const detail = await rpc<Order>(staff, "counter_order", { p_order: id });
		await rpc(staff, "counter_order_act", {
			p_order: id,
			p_action: "cancel",
			p_expected_version: detail.version,
			p_reason: "store_busy",
		});
		expect(await voucherState(voucher)).toBe("available");
	});

	it("staff of another store read none of it", async () => {
		const customer = await seedCustomer(sql, seeded);
		const voucher = await issueVoucher(sql, seeded, customer, {
			name: "Ưu đãi ba",
			amount: 5000,
			minBill: 20000,
		});
		const placed = await placeCustomerOrder(sql, seeded, customer, {
			table: seeded.tables.t2,
			lines: [{ size: seeded.sizes.tea, qty: 1 }],
			expectedTotal: TEA - 5000,
			voucher,
		});
		const other = await as(seeded.people.staffB);
		await expect(
			rpc(other, "counter_order", { p_order: placed.order?.id ?? "" }),
		).rejects.toMatchObject({ code: "42501" });
	});
});
