import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RpcError, rpc } from "../../src/lib/rpc";
import {
	checkZone,
	checkZoneValues,
	deliveryWarnings,
	deliveryWriteError,
	EMPTY_ZONE_FORM,
	insertZone,
	loadOrderingSettings,
	loadZones,
	saveDeliveryOn,
	updateZone,
	type ZoneValues,
} from "../../src/manager/delivery-settings";
import {
	act,
	deliveryAct,
	deliveryShippers,
	orderDetail,
	recordPayment,
	refund,
	refundable,
	refundMethod,
	refundOffer,
	refundOwed,
	refundToSettle,
} from "../../src/orders/api";
import {
	applyBoard,
	closedOrders,
	deliverable,
	deliveryStep,
	EMPTY_BOARD,
	laneOrders,
} from "../../src/orders/board-model";
import {
	checkFailureReason,
	moneyHeld,
	telHref,
} from "../../src/orders/delivery";
import type { BoardAnswer, Order } from "../../src/orders/types";
import type { ShiftReconciliation } from "../../src/shift/api";
import {
	counterAttempt,
	dropPaymentRows,
	settleTransfer,
	vietqrProvider,
} from "../support/payment-exceptions";
import {
	allowDelivery,
	COFFEE_M,
	connect,
	createLogin,
	DEFAULT_ZONE,
	dropCounterTenant,
	type LocalStack,
	localStackFromEnv,
	restoreDelivery,
	type SeededPerson,
	type SeededTenant,
	seedCounterTenant,
	seedDelivery,
	TEA,
} from "../support/seed";

// counter:integration/delivery (ADR-078): the counter's own delivery calls against the real RPCs and RLS of the local
// stack, each person signed in with a real session; a synthetic tenant only, the customer's order placed the app's way.
// - decision table of the settings writes (who × what × which store): the owner and a manager of the store switch
//   delivery on and off and add, edit and switch zones; staff, a viewer and a manager of another store write nothing
//   (an update RLS skips touches no row, said as 42501; an insert RLS refuses is 42501); staff and a viewer read the
//   zones, the other store's manager reads none;
// - boundary values agreeing with the server: what the form refuses (a name of 61, a fee of 1,000,001, 4 minutes, 51
//   areas, an area of 61, an area twice in another case) the table refuses too (23514), what it takes the table
//   takes (60, 1,000,000, 5 and 240 minutes, 50 areas, fee 0); two active zones with one name are 23505 and the form
//   says so first; a switched-off zone may share it;
// - state transition of a delivery through the counter's calls: accepted → preparing → ready (done) → out for delivery
//   (the person who pressed it is the shipper; another from the roster; one of another store refused) → delivered only
//   once paid (payment_required, then cash on shift) → completed; and → delivery_failed (a reason with a phone number
//   refused 22023 as the client refuses it, then a reason), the payment refused on it; "complete" refused for a
//   delivery; the queue's model fed the real answers;
// - state transition of the money (the review's migration): a paid delivery fails → refund_pending with a due refund of
//   what it held ("delivery failed: <code>"), settled by counter_refund as the dialog settles it (shift_required off
//   shift, then succeeded on shift) → refunded; a manager's part refund on the way → partially_refunded → "Đã giao";
// - equivalence partition of the payment method (the second review's migration): a delivery paid at the door by the
//   counter's VietQR (checkout_begin, then the bank's news through checkout_settle) fails → its due refund goes back by
//   the shop's own transfer: counter_refund records it succeeded at once, with no shift (never cash), the order is
//   refunded; on the refunder's shift it is listed as vietqr_refunds outside the drawer, the drawer's figures unmoved;
// - state transition of owed refunds (the third review): a delivered order paid with the Zalo wallet owes two part
//   refunds the provider failed; the counter's next one (refundOffer) is what counter_refund settles, one a call, staff
//   refused (manager_required), the rest offered once the order is read again, no refund row added; then, beside a
//   wallet refund pending with the provider, a manager refunds what is left and the server refuses one dong more
//   (amount_over_refundable with the same figure), staff offered nothing and refused;
// - privacy (the contact window via counter_order): the board never carries the address, receiver or phone; the order
//   shows them while open and 24 hours after it ended (visible_until), masked after, blanked once purged; staff of
//   another store read nothing (42501).

const stack: LocalStack | null = localStackFromEnv();

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";
const ADDRESS = 'Số 12 ngõ Mẫu, <script>alert("x")</script> & phố "Mẫu"?#1';
const RECEIVER = "Chị Mẫu Một";

describe.skipIf(stack === null)("delivery at the counter", () => {
	let sql: Sql;
	let seeded: SeededTenant;
	let viewer: SeededPerson;
	let managerB: SeededPerson;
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

	/** Another member of the tenant with a login (a viewer, a manager of store B), gone with the tenant. */
	async function member(
		key: string,
		role: "viewer" | "manager",
		stores: readonly string[] | null,
	): Promise<SeededPerson> {
		const email = `${seeded.slug}-${key}@example.com`;
		const password = `pw-${randomBytes(12).toString("hex")}`;
		const id = await createLogin(stack as LocalStack, email, password);
		await sql`insert into public.tenant_members (tenant_id, user_id, role, store_ids)
			values (${seeded.tenantId}, ${id}, ${role}, ${stores === null ? null : [...stores]}::uuid[])`;
		return { id, email, password, zaloId: `${key}-zalo`, name: key };
	}

	async function openShift(userId: string): Promise<void> {
		await sql`delete from public.staff_shifts where user_id = ${userId} and status <> 'closed'`;
		await sql`insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
			values (${seeded.tenantId}, ${seeded.storeA}, ${userId}, (now() at time zone 'Asia/Ho_Chi_Minh')::date, now() - interval '1 minute', 0)`;
	}

	async function refusalCode(run: () => Promise<unknown>): Promise<string> {
		try {
			await run();
			return "written";
		} catch (error) {
			return error instanceof RpcError ? error.code : "error";
		}
	}

	async function delivery(): Promise<{ id: string; total: number }> {
		return await seedDelivery(sql, seeded, {
			zone: zoneId,
			address: ADDRESS,
			receiverName: RECEIVER,
			receiverPhone: "0912 345 678",
			note: "Gọi trước 5 phút",
			expectedTotal: COFFEE_M + DEFAULT_ZONE.fee,
		});
	}

	/** An order moved to ready by the counter's own calls. */
	async function ready(client: SupabaseClient, id: string): Promise<Order> {
		let order = await orderDetail(client, id);
		for (const step of ["start", "done"] as const) {
			const answer = await act(client, order, step);
			expect(answer.state, step).toBe("ok");
			order = answer.order;
		}
		expect(order.status).toBe("ready");
		return order;
	}

	let zoneId = "";

	beforeAll(async () => {
		if (stack === null) return;
		sql = connect(stack);
		seeded = await seedCounterTenant(stack, sql, "ct-it");
		viewer = await member("viewer", "viewer", null);
		managerB = await member("managerb", "manager", [seeded.storeB]);
	});

	beforeEach(async () => {
		if (stack === null) return;
		await restoreDelivery(sql, seeded);
		[zoneId = ""] = await allowDelivery(sql, seeded);
	});

	afterAll(async () => {
		if (stack === null || seeded === undefined) return;
		await dropCounterTenant(stack, sql, seeded);
		await sql.end({ timeout: 5 });
	});

	it("the owner and a manager of the store switch delivery and write zones; staff, a viewer and another store's manager write nothing", async () => {
		const owner = await as(seeded.people.owner);
		const manager = await as(seeded.people.manager);
		const staff = await as(seeded.people.staff);
		const viewing = await as(viewer);
		const otherManager = await as(managerB);

		// the owner switches delivery off and on again
		const settings = await loadOrderingSettings(owner, seeded.storeA);
		expect(settings?.paymentMethods).toEqual(["counter"]);
		const types = [...(settings?.orderTypes ?? [])];
		expect(types).toEqual(["table", "takeaway", "delivery"]);
		expect(await saveDeliveryOn(owner, seeded.storeA, types, false)).toEqual([
			"table",
			"takeaway",
		]);
		expect(
			await saveDeliveryOn(manager, seeded.storeA, ["table", "takeaway"], true),
		).toEqual(["table", "takeaway", "delivery"]);

		// staff read no settings row; their write, a viewer's and another store's manager's touch nothing
		expect(await loadOrderingSettings(staff, seeded.storeA)).toBeNull();
		for (const [who, client] of [
			["staff", staff],
			["viewer", viewing],
			["manager of B", otherManager],
		] as const)
			expect(
				await refusalCode(() =>
					saveDeliveryOn(client, seeded.storeA, ["table", "takeaway"], false),
				),
				who,
			).toBe("42501");
		const [still] = await sql<{ order_types: string[] }[]>`
			select order_types from public.store_ordering_settings where store_id = ${seeded.storeA}`;
		expect(still?.order_types).toEqual(["table", "takeaway", "delivery"]);

		// a manager adds a free zone and edits it; the owner switches it off and on
		const zones = await loadZones(manager, seeded.storeA);
		const free = checkZone(
			{
				...EMPTY_ZONE_FORM,
				name: "Phường Mẫu 2",
				areas: "Phố Mẫu Hai\nNgõ Mẫu 3",
				fee: "0",
				eta: "45",
			},
			{ zones, editing: null },
		);
		if (!free.ok) throw new Error(JSON.stringify(free.errors));
		const added = await insertZone(
			manager,
			{ tenantId: seeded.tenantId, storeId: seeded.storeA },
			free.value,
		);
		expect(added).toMatchObject({
			name: "Phường Mẫu 2",
			area_names: ["Phố Mẫu Hai", "Ngõ Mẫu 3"],
			fee: 0,
			free_from: null,
			min_order: 0,
			eta_minutes: 45,
			active: true,
			sort_order: 1,
		});
		const edited = await updateZone(manager, added.id, {
			...free.value,
			fee: 10_000,
			free_from: 150_000,
			min_order: 50_000,
		});
		expect(edited).toMatchObject({
			fee: 10_000,
			free_from: 150_000,
			min_order: 50_000,
		});
		expect((await updateZone(owner, added.id, { active: false })).active).toBe(
			false,
		);
		expect((await updateZone(owner, added.id, { active: true })).active).toBe(
			true,
		);

		// staff and a viewer read the zones; the other store's manager reads none of them
		expect((await loadZones(staff, seeded.storeA)).length).toBe(2);
		expect((await loadZones(viewing, seeded.storeA)).length).toBe(2);
		expect(await loadZones(otherManager, seeded.storeA)).toEqual([]);

		// nobody else writes a zone: an insert RLS refuses, an update it skips
		for (const [who, client] of [
			["staff", staff],
			["viewer", viewing],
			["manager of B", otherManager],
		] as const) {
			expect(
				await refusalCode(() =>
					insertZone(
						client,
						{ tenantId: seeded.tenantId, storeId: seeded.storeA },
						{ ...free.value, name: `Khu ${who}` },
					),
				),
				who,
			).toBe("42501");
			expect(
				await refusalCode(() =>
					updateZone(client, added.id, { active: false }),
				),
				who,
			).toBe("42501");
		}
		try {
			await insertZone(
				staff,
				{ tenantId: seeded.tenantId, storeId: seeded.storeA },
				free.value,
			);
		} catch (error) {
			expect(deliveryWriteError(error)).toBe("deliverySettings.error.scope");
		}
		const [count] = await sql<{ n: number }[]>`
			select count(*)::int as n from public.delivery_zones where store_id = ${seeded.storeA}`;
		expect(count?.n).toBe(2);
	});

	it("the form's bounds are the table's: what it refuses the table refuses (23514, 23505), what it takes the table takes", async () => {
		const manager = await as(seeded.people.manager);
		const scope = { tenantId: seeded.tenantId, storeId: seeded.storeA };
		const base: ZoneValues = {
			name: "Khu biên",
			area_names: ["Nơi Mẫu"],
			fee: 0,
			free_from: null,
			min_order: 0,
			eta_minutes: 5,
			sort_order: 5,
		};
		const refused: readonly [string, Partial<ZoneValues>][] = [
			["name of 61", { name: "N".repeat(61) }],
			["fee of 1,000,001", { fee: 1_000_001 }],
			["fee of -1", { fee: -1 }],
			["4 minutes", { eta_minutes: 4 }],
			["241 minutes", { eta_minutes: 241 }],
			["no area", { area_names: [] }],
			[
				"51 areas",
				{ area_names: Array.from({ length: 51 }, (_, i) => `Nơi ${i + 1}`) },
			],
			["an area of 61", { area_names: ["A".repeat(61)] }],
			["an area twice", { area_names: ["Nơi Mẫu", "nơi mẫu"] }],
			["free from 100,000,001", { free_from: 100_000_001 }],
			["a minimum of 100,000,001", { min_order: 100_000_001 }],
		];
		for (const [what, change] of refused) {
			const value = { ...base, ...change };
			// the client says no …
			expect(Object.keys(checkZoneValues(value)).length, what).toBeGreaterThan(
				0,
			);
			// … and so does the table
			const code = await refusalCode(() =>
				insertZone(manager, scope, { ...value, name: `${value.name}` }),
			);
			expect(code, what).toBe("23514");
		}
		const taken: readonly [string, Partial<ZoneValues>][] = [
			["name of 60", { name: "N".repeat(60) }],
			[
				"fee of 1,000,000, 240 minutes, 50 areas of 60",
				{
					name: "Khu lớn",
					fee: 1_000_000,
					eta_minutes: 240,
					area_names: Array.from(
						{ length: 50 },
						(_, i) => `${String(i).padStart(2, "0")}${"A".repeat(58)}`,
					),
					free_from: 100_000_000,
					min_order: 100_000_000,
				},
			],
		];
		for (const [what, change] of taken) {
			const value = { ...base, ...change };
			expect(checkZoneValues(value), what).toEqual({});
			expect((await insertZone(manager, scope, value)).name, what).toBe(
				value.name,
			);
		}
		// two active zones of one name: the form says so first, the unique index refuses it (23505)
		const zones = await loadZones(manager, seeded.storeA);
		const twin = checkZone(
			{
				...EMPTY_ZONE_FORM,
				name: DEFAULT_ZONE.name.toUpperCase(),
				areas: "Nơi khác",
			},
			{ zones, editing: null },
		);
		expect(twin.ok).toBe(false);
		if (!twin.ok)
			expect(twin.errors.name?.key).toBe("deliverySettings.error.nameTaken");
		try {
			await insertZone(manager, scope, {
				...base,
				name: DEFAULT_ZONE.name.toUpperCase(),
			});
			throw new Error("accepted");
		} catch (error) {
			expect(error instanceof RpcError && error.code).toBe("23505");
			expect(deliveryWriteError(error)).toBe(
				"deliverySettings.error.duplicate",
			);
		}
		// a switched-off zone may share the name; switching it on is the 23505 again
		const off = await insertZone(manager, scope, {
			...base,
			name: "Khu trùng",
		});
		await updateZone(manager, off.id, { active: false });
		const second = await insertZone(manager, scope, {
			...base,
			name: "khu TRÙNG",
		});
		expect(second.active).toBe(true);
		expect(
			await refusalCode(() => updateZone(manager, off.id, { active: true })),
		).toBe("23505");
		// on with no active zone: the warning the page shows
		await sql`update public.delivery_zones set active = false where store_id = ${seeded.storeA}`;
		expect(
			deliveryWarnings(
				(await loadOrderingSettings(manager, seeded.storeA)) ?? {
					orderTypes: [],
					paymentMethods: [],
				},
				await loadZones(manager, seeded.storeA),
			),
		).toEqual(["noActiveZone"]);
		// without the counter among the ways to pay the store offers no delivery either (app.delivery_offered): the
		// page says so beside the zone warning
		await sql`update public.store_ordering_settings set payment_methods = array['vietqr'] where store_id = ${seeded.storeA}`;
		try {
			expect(
				deliveryWarnings(
					(await loadOrderingSettings(manager, seeded.storeA)) ?? {
						orderTypes: [],
						paymentMethods: [],
					},
					await loadZones(manager, seeded.storeA),
				),
			).toEqual(["noActiveZone", "noCounterPayment"]);
		} finally {
			await sql`update public.store_ordering_settings set payment_methods = array['counter'] where store_id = ${seeded.storeA}`;
		}
	});

	it("a delivery goes ready → out (its shipper the person who pressed it) → paid → delivered, the board never carrying the contact", async () => {
		const staff = await as(seeded.people.staff);
		const first = await rpc<BoardAnswer>(staff, "counter_board", {
			p_store: seeded.storeA,
			p_cursor: 0,
		});
		let board = applyBoard(EMPTY_BOARD, first, Date.now());
		const placed = await delivery();
		expect(placed.total).toBe(COFFEE_M + DEFAULT_ZONE.fee);

		const next = await rpc<BoardAnswer>(staff, "counter_board", {
			p_store: seeded.storeA,
			p_cursor: board.cursor,
		});
		const onBoard = next.orders.find((order) => order.id === placed.id);
		expect(onBoard).toMatchObject({
			type: "delivery",
			status: "accepted",
			payment_status: "unpaid",
			delivery_fee: DEFAULT_ZONE.fee,
			total: COFFEE_M + DEFAULT_ZONE.fee,
			delivery: {
				zone_id: zoneId,
				zone_name: DEFAULT_ZONE.name,
				fee: DEFAULT_ZONE.fee,
				eta_minutes: 30,
			},
		});
		// the board never carries the address, the receiver or the phone
		const text = JSON.stringify(next);
		for (const secret of ["ngõ Mẫu", RECEIVER, "912345678", "Gọi trước"])
			expect(text).not.toContain(secret);
		expect(onBoard).not.toHaveProperty("delivery_contact.address");
		board = applyBoard(board, next, Date.now());
		expect(board.fresh).toEqual([placed.id]);

		const readyOrder = await ready(staff, placed.id);
		expect(deliveryStep(readyOrder)).toBe("out_for_delivery");
		// "Hoàn thành" is never a delivery's
		const complete = await act(staff, readyOrder, "complete");
		expect(complete).toMatchObject({
			state: "refused",
			refusal: "not_allowed",
		});

		const out = await deliveryAct(staff, readyOrder, "out_for_delivery");
		expect(out.state).toBe("ok");
		expect(out.order.status).toBe("out_for_delivery");
		expect(out.order.delivery?.shipper?.name).toBe(seeded.people.staff.name);
		expect(out.order.delivery?.out_for_delivery_at).not.toBeNull();
		expect(out.order.delivery?.eta_at).not.toBeNull();
		// the same step again is a replay, not a second departure
		const again = await deliveryAct(staff, readyOrder, "out_for_delivery");
		expect(again).toMatchObject({ state: "ok", replayed: true });

		const moving = await rpc<BoardAnswer>(staff, "counter_board", {
			p_store: seeded.storeA,
			p_cursor: board.cursor,
		});
		expect(moving.counts.out_for_delivery).toBe(1);
		expect(moving.counts.unpaid).toBe(1);
		board = applyBoard(board, moving, Date.now());
		expect(laneOrders(board, "delivering").map((order) => order.id)).toEqual([
			placed.id,
		]);

		// "Đã giao" waits for the money; cash needs the person's shift
		const early = await deliveryAct(staff, out.order, "delivered");
		expect(early).toMatchObject({
			state: "refused",
			refusal: "payment_required",
		});
		const offShift = await recordPayment(staff, out.order, "cash");
		expect(offShift.refusal).toBe("shift_required");
		await openShift(seeded.people.staff.id);
		const paid = await recordPayment(staff, out.order, "cash");
		expect(paid.state).toBe("paid");
		const done = await deliveryAct(staff, paid.order, "delivered");
		expect(done.state).toBe("ok");
		expect(done.order.status).toBe("completed");

		// the contact: visible with visible_until 24 hours after the end
		const detail = await orderDetail(staff, placed.id);
		expect(detail.delivery_contact?.state).toBe("visible");
		if (detail.delivery_contact?.state !== "visible") throw new Error("hidden");
		expect(detail.delivery_contact.address).toBe(ADDRESS);
		expect(detail.delivery_contact.receiver_name).toBe(RECEIVER);
		expect(detail.delivery_contact.receiver_phone).toBe(`${VN}912345678`);
		expect(telHref(detail.delivery_contact.receiver_phone)).toBe(
			`tel:${VN}912345678`,
		);
		expect(
			Date.parse(detail.delivery_contact.visible_until ?? "") -
				Date.parse(detail.completed_at ?? ""),
		).toBe(24 * 3_600_000);
	});

	it("another shipper from the roster, one of another store refused; a failure refused with a phone, then recorded; no payment after it", async () => {
		const staff = await as(seeded.people.staff);
		const shippers = await deliveryShippers(staff, seeded.storeA);
		const [me] = await sql<{ id: string }[]>`
			select id from public.staff_roster where user_id = ${seeded.people.staff.id}`;
		const [barista] = await sql<{ id: string }[]>`
			select id from public.staff_roster where user_id = ${seeded.people.staff2.id}`;
		const [elsewhere] = await sql<{ id: string }[]>`
			select id from public.staff_roster where user_id = ${seeded.people.staffB.id}`;
		expect(shippers.me).toBe(me?.id);
		const names = shippers.shippers.map((shipper) => shipper.name);
		expect(names).toContain(seeded.people.staff2.name);
		expect(names).not.toContain(seeded.people.staffB.name);

		const placed = await delivery();
		const readyOrder = await ready(staff, placed.id);
		const unknown = await deliveryAct(staff, readyOrder, "out_for_delivery", {
			shipper: elsewhere?.id ?? "",
		});
		expect(unknown).toMatchObject({
			state: "refused",
			refusal: "shipper_unknown",
		});
		const out = await deliveryAct(staff, readyOrder, "out_for_delivery", {
			shipper: barista?.id ?? "",
		});
		expect(out.order.delivery?.shipper?.name).toBe(seeded.people.staff2.name);

		// the words of "other" with a phone number: the client refuses it as the server does (22023)
		const words = "Khách bảo gọi 0912 345 678";
		const check = checkFailureReason("other", words);
		expect(check).toEqual({ ok: false, error: "phone" });
		expect(
			await refusalCode(() =>
				deliveryAct(staff, out.order, "delivery_failed", {
					reason: `other:${words}`,
				}),
			),
		).toBe("22023");
		const long = checkFailureReason("other", "x".repeat(101));
		expect(long).toEqual({ ok: false, error: "tooLong" });
		expect(
			await refusalCode(() =>
				deliveryAct(staff, out.order, "delivery_failed", {
					reason: `other:${"x".repeat(101)}`,
				}),
			),
		).toBe("22023");
		const ok = checkFailureReason("other", `${"x".repeat(99)}y`);
		if (!ok.ok) throw new Error("refused");
		const failed = await deliveryAct(staff, out.order, "delivery_failed", {
			reason: ok.code,
		});
		expect(failed.state).toBe("ok");
		expect(failed.order.status).toBe("delivery_failed");
		expect(failed.order.delivery?.failed_reason).toBe("other");
		const detail = await orderDetail(staff, placed.id);
		const event = detail.timeline?.find(
			(each) => each.action === "delivery_failed",
		);
		expect(event?.reason_text).toBe(`${"x".repeat(99)}y`);

		// no payment on a failed delivery; the board counts it among the day's closed orders
		await openShift(seeded.people.staff.id);
		const pay = await recordPayment(staff, failed.order, "cash");
		expect(pay).toMatchObject({ state: "refused", refusal: "delivery_failed" });
		const board = await rpc<BoardAnswer>(staff, "counter_board", {
			p_store: seeded.storeA,
			p_cursor: 0,
		});
		expect(board.counts.delivery_failed_today).toBe(1);
		const state = applyBoard(EMPTY_BOARD, board, Date.now());
		expect(closedOrders(state).map((order) => order.id)).toContain(placed.id);
		const again = await deliveryAct(staff, failed.order, "delivered");
		expect(again).toMatchObject({
			state: "refused",
			refusal: "already_failed",
		});
	});

	it("a paid delivery fails with its money owed back, settled by the due refund; a VietQR still open holds the failure; a delivery is cancelled as outside the area, a table order never is", async () => {
		const staff = await as(seeded.people.staff);
		await openShift(seeded.people.staff.id);
		const placed = await delivery();
		const out = (
			await deliveryAct(
				staff,
				await ready(staff, placed.id),
				"out_for_delivery",
			)
		).order;
		const paid = await recordPayment(staff, out, "cash");
		expect(paid.state).toBe("paid");
		const held = await orderDetail(staff, placed.id);
		expect(moneyHeld(held)).toBe(placed.total);
		const failed = await deliveryAct(staff, paid.order, "delivery_failed", {
			reason: "refused",
		});
		expect(failed.state).toBe("ok");
		expect(failed.order).toMatchObject({
			status: "delivery_failed",
			payment_status: "refund_pending",
		});
		const [due] = await sql<
			{ status: string; amount: number; reason: string }[]
		>`
			select status::text as status, amount::int as amount, reason from public.order_refunds where order_id = ${placed.id}`;
		expect(due).toEqual({
			status: "due",
			amount: placed.total,
			reason: "delivery failed: refused",
		});
		// what the detail says is owed is what the due refund holds
		const owing = await orderDetail(staff, placed.id);
		expect(owing.money?.refund_open).toBe(placed.total);
		expect(refundable(owing)).toBe(placed.total);
		// the due refund as the dialog settles it: cash needs the person's shift, so a member off shift is refused …
		const offShift = await as(seeded.people.staff2);
		await sql`delete from public.staff_shifts where user_id = ${seeded.people.staff2.id} and status <> 'closed'`;
		const noShift = await refund(
			offShift,
			placed.id,
			placed.total,
			"Giao không thành công: Khách không nhận đơn",
		);
		expect(noShift).toMatchObject({
			state: "refused",
			refusal: "shift_required",
		});
		// … a staff member on shift settles it in full, and the order is refunded
		const settled = await refund(
			staff,
			placed.id,
			placed.total,
			"Giao không thành công: Khách không nhận đơn",
		);
		expect(settled.state).toBe("succeeded");
		expect(settled.order).toMatchObject({
			status: "delivery_failed",
			payment_status: "refunded",
		});
		const [refunded] = await sql<{ status: string }[]>`
			select status::text as status from public.order_refunds where order_id = ${placed.id}`;
		expect(refunded?.status).toBe("succeeded");
		expect(moneyHeld(await orderDetail(staff, placed.id))).toBe(0);

		// a VietQR still open at the door holds the failure too
		const second = await delivery();
		const away = (
			await deliveryAct(
				staff,
				await ready(staff, second.id),
				"out_for_delivery",
			)
		).order;
		await sql`insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, idempotency_key, recorded_by, requested_at)
			values (${seeded.tenantId}, ${seeded.storeA}, ${second.id}, 'vietqr', ${second.total}, 'pending', 'vietqr',
				${`ct-${randomBytes(6).toString("hex")}`}, ${seeded.people.staff.id}, now())`;
		const pending = await deliveryAct(staff, away, "delivery_failed", {
			reason: "not_reachable",
		});
		expect(pending).toMatchObject({
			state: "refused",
			refusal: "payment_pending",
		});

		const third = await delivery();
		const accepted = await orderDetail(staff, third.id);
		const cancelled = await act(
			staff,
			accepted,
			"cancel",
			"outside_delivery_area",
		);
		expect(cancelled.state).toBe("ok");
		expect(cancelled.order.cancel_reason).toBe("outside_delivery_area");
		// a table order is never "outside the delivery area" (22023), and a delivery step on it is not_delivery
		const counter = await rpc<{ order: Order }>(staff, "counter_create_order", {
			p_store: seeded.storeA,
			p_request: {
				request_id: crypto.randomUUID(),
				type: "takeaway",
				lines: [{ size: seeded.sizes.tea, qty: 1, options: [] }],
				expected_total: TEA,
			},
		});
		expect(
			await refusalCode(() =>
				act(staff, counter.order, "cancel", "outside_delivery_area"),
			),
		).toBe("22023");
		expect(
			(await deliveryAct(staff, counter.order, "out_for_delivery")).refusal,
		).toBe("not_delivery");
		// a version that moved since (the payment, the failure) is a conflict that hands back the current order
		const stale = await deliveryAct(staff, out, "delivered");
		expect(stale.state).toBe("conflict");
		expect(stale.order.version).toBe(
			(await orderDetail(staff, placed.id)).version,
		);
	});

	it("'Đã giao' closes a delivery a manager partly refunded on its way, and refuses one whose refund is still open", async () => {
		const staff = await as(seeded.people.staff);
		const manager = await as(seeded.people.manager);
		await openShift(seeded.people.staff.id);
		await openShift(seeded.people.manager.id);
		const placed = await delivery();
		const out = (
			await deliveryAct(
				staff,
				await ready(staff, placed.id),
				"out_for_delivery",
			)
		).order;
		const paid = await recordPayment(staff, out, "cash");
		expect(paid.state).toBe("paid");
		// a part handed back at the door (a missing item, say): only a manager refunds a part
		const part = await refund(staff, placed.id, 10_000, "Thiếu món");
		expect(part).toMatchObject({
			state: "refused",
			refusal: "manager_required",
		});
		const partial = await refund(manager, placed.id, 10_000, "Thiếu món");
		expect(partial.state).toBe("succeeded");
		expect(partial.order.payment_status).toBe("partially_refunded");
		const current = await orderDetail(staff, placed.id);
		expect(deliverable(current)).toBe(true);
		const done = await deliveryAct(staff, current, "delivered");
		expect(done.state).toBe("ok");
		expect(done.order).toMatchObject({
			status: "completed",
			payment_status: "partially_refunded",
		});
	});

	it("a delivery paid by VietQR at the door then failed is refunded by the shop's own transfer: succeeded at once, no shift, listed outside the drawer", async () => {
		const provider = await vietqrProvider(
			sql,
			seeded.tenantId,
			seeded.brandId,
			seeded.storeA,
		);
		try {
			const staff = await as(seeded.people.staff);
			const offShift = await as(seeded.people.staff2);
			const manager = await as(seeded.people.manager);
			await sql`delete from public.staff_shifts where user_id = ${seeded.people.staff2.id} and status <> 'closed'`;

			/** A delivery on its way paid by the counter's VietQR, then failed: its due refund goes back by transfer. */
			const failedByVietQr = async () => {
				const placed = await delivery();
				await deliveryAct(
					staff,
					await ready(staff, placed.id),
					"out_for_delivery",
				);
				const reference = await counterAttempt(
					sql,
					seeded.people.staff.id,
					placed.id,
				);
				const settled = await settleTransfer(
					sql,
					provider,
					placed.total,
					reference,
				);
				expect(settled.outcome).toBe("confirmed");
				const paid = await orderDetail(staff, placed.id);
				expect(paid.payment_status).toBe("paid");
				expect(refundMethod(paid)).toBe("vietqr");
				const failed = await deliveryAct(staff, paid, "delivery_failed", {
					reason: "refused",
				});
				expect(failed.order.payment_status).toBe("refund_pending");
				const owing = await orderDetail(staff, placed.id);
				expect(refundToSettle(owing)).toBe(placed.total);
				expect(refundMethod(owing)).toBe("vietqr");
				return placed;
			};

			// off shift: a VietQR refund needs none, and it is done at once (the shop transferred it back)
			const first = await failedByVietQr();
			const done = await refund(
				offShift,
				first.id,
				first.total,
				"Giao không thành công: Khách không nhận đơn",
			);
			expect(done.state).toBe("succeeded");
			expect(done.order.payment_status).toBe("refunded");
			const [row] = await sql<{ status: string; method: string }[]>`
				select status::text as status, method from public.order_refunds where order_id = ${first.id}`;
			expect(row).toEqual({ status: "succeeded", method: "vietqr" });
			expect(refundToSettle(await orderDetail(staff, first.id))).toBe(0);

			// on a shift: listed as the shop's transfers back outside the drawer; the drawer's figures do not move
			await openShift(seeded.people.staff2.id);
			const [shift] = await sql<{ id: string }[]>`
				select id from public.staff_shifts where user_id = ${seeded.people.staff2.id} and status = 'open'`;
			const read = async () =>
				(
					await rpc<{ reconciliation: ShiftReconciliation }>(
						manager,
						"staff_shift_reconciliation",
						{ p_shift: shift?.id ?? "" },
					)
				).reconciliation;
			const before = await read();
			const second = await failedByVietQr();
			const again = await refund(
				offShift,
				second.id,
				second.total,
				"Giao không thành công: Khách không nhận đơn",
			);
			expect(again.state).toBe("succeeded");
			const after = await read();
			expect(after.not_in_drawer.vietqr_refunds).toEqual({
				count: (before.not_in_drawer.vietqr_refunds?.count ?? 0) + 1,
				total: (before.not_in_drawer.vietqr_refunds?.total ?? 0) + second.total,
			});
			expect(after.cash_refunds).toEqual(before.cash_refunds);
			expect(after.expected_cash).toBe(before.expected_cash);
			expect(after.not_in_drawer.card_refunds).toEqual(
				before.not_in_drawer.card_refunds,
			);
		} finally {
			await dropPaymentRows(sql, seeded.tenantId);
		}
	});

	it("owed refunds are settled one at a time as counter_refund picks them, never their sum; beside a pending wallet refund a manager refunds what is left", async () => {
		const staff = await as(seeded.people.staff);
		const manager = await as(seeded.people.manager);
		await openShift(seeded.people.staff.id);
		await openShift(seeded.people.manager.id);
		// a delivery paid with the Zalo wallet (the succeeded payment as the provider's confirmation writes it), delivered
		const placed = await delivery();
		await deliveryAct(staff, await ready(staff, placed.id), "out_for_delivery");
		await sql`insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, provider_ref,
				idempotency_key, requested_at, settled_at)
			values (${seeded.tenantId}, ${seeded.storeA}, ${placed.id}, 'zalo_checkout', ${placed.total}, 'succeeded', 'zalo_checkout',
				${`syn-${randomBytes(6).toString("hex")}`}, ${`ct-${randomBytes(6).toString("hex")}`}, now(), now())`;
		await sql`select app.order_settle_payment_status(${placed.id}::uuid, now())`;
		const delivered = await deliveryAct(
			staff,
			await orderDetail(staff, placed.id),
			"delivered",
		);
		expect(delivered.order).toMatchObject({
			status: "completed",
			payment_status: "paid",
		});
		// two part refunds sent back through the wallet, each failed by the provider (the payments job's seam)
		for (const amount of [10_000, 7_000]) {
			const sent = await refund(manager, placed.id, amount, "Thiếu món");
			expect(sent.state).toBe("pending");
			await sql`select app.checkout_refund_confirm(${sent.refund_id ?? ""}::uuid, false, null, 'timeout', now())`;
		}

		// the card says all that is owed; "Hoàn tiền" offers the next one, the oldest the provider failed, in cash
		const owing = await orderDetail(manager, placed.id);
		expect(owing.payment_status).toBe("refund_pending");
		expect(refundOwed(owing)).toBe(17_000);
		expect(refundToSettle(owing)).toBe(10_000);
		expect(refundMethod(owing)).toBe("cash");
		expect(refundOffer(owing, true)).toBe(10_000);
		// staff, even on shift, may not settle a refund the provider failed
		expect(
			await refund(staff, placed.id, refundOffer(owing, false), "Trả lại"),
		).toMatchObject({ state: "refused", refusal: "manager_required" });
		const first = await refund(
			manager,
			placed.id,
			refundOffer(owing, true),
			"Ví hoàn lỗi, trả tiền mặt",
		);
		expect(first).toMatchObject({ state: "succeeded", amount: 10_000 });
		// read again: what is left is offered, until nothing is owed
		const left = await orderDetail(manager, placed.id);
		expect(left.payment_status).toBe("refund_pending");
		expect(refundOwed(left)).toBe(7_000);
		expect(refundOffer(left, true)).toBe(7_000);
		const second = await refund(
			manager,
			placed.id,
			refundOffer(left, true),
			"Ví hoàn lỗi, trả tiền mặt",
		);
		expect(second).toMatchObject({ state: "succeeded", amount: 7_000 });
		// each failed refund was settled in cash; no new refund was recorded beside them
		expect(
			await sql<{ status: string; method: string; amount: number }[]>`
				select status, method, amount::int as amount from public.order_refunds where order_id = ${placed.id}
				order by requested_at, id`,
		).toEqual([
			{ status: "succeeded", method: "cash", amount: 10_000 },
			{ status: "succeeded", method: "cash", amount: 7_000 },
		]);
		const settled = await orderDetail(manager, placed.id);
		expect(settled.payment_status).toBe("partially_refunded");
		expect(refundOffer(settled, true)).toBe(placed.total - 17_000);
		expect(refundOffer(settled, false)).toBe(0);

		// a wallet refund pending with the provider: a manager still refunds what is left beyond it, and not a dong more
		const sent = await refund(manager, placed.id, 5_000, "Thiếu đá");
		expect(sent.state).toBe("pending");
		const waiting = await orderDetail(manager, placed.id);
		expect(waiting.payment_status).toBe("refund_pending");
		expect(refundToSettle(waiting)).toBe(0);
		const offer = refundOffer(waiting, true);
		expect(offer).toBe(placed.total - 17_000 - 5_000);
		expect(refundOffer(await orderDetail(staff, placed.id), false)).toBe(0);
		expect(await refund(staff, placed.id, offer, "Trả lại")).toMatchObject({
			state: "refused",
			refusal: "manager_required",
		});
		expect(
			await refund(manager, placed.id, offer + 1, "Trả lại"),
		).toMatchObject({
			state: "refused",
			refusal: "amount_over_refundable",
			refundable: offer,
		});
		const rest = await refund(manager, placed.id, offer, "Trả lại");
		expect(rest.state).toBe("pending");
		expect(refundOffer(await orderDetail(manager, placed.id), true)).toBe(0);
	});

	it("the contact is visible while open and 24 hours after, masked after, blanked once purged; another store's staff read nothing", async () => {
		const staff = await as(seeded.people.staff);
		const placed = await delivery();
		const open = await orderDetail(staff, placed.id);
		expect(open.delivery_contact).toEqual({
			state: "visible",
			address: ADDRESS,
			note: "Gọi trước 5 phút",
			receiver_name: RECEIVER,
			receiver_phone: `${VN}912345678`,
			visible_until: null,
		});
		const cancelled = await act(staff, open, "cancel", "customer_request");
		expect(cancelled.state).toBe("ok");
		const ended = await orderDetail(staff, placed.id);
		expect(ended.delivery_contact?.state).toBe("visible");

		// 25 hours after the end: masked, the initial and the last three digits only
		await sql`update public.orders set cancelled_at = now() - interval '25 hours' where id = ${placed.id}`;
		const masked = await orderDetail(staff, placed.id);
		expect(masked.delivery_contact).toEqual({
			state: "masked",
			receiver_name_hint: "C…",
			receiver_phone_hint: "…678",
		});
		expect(JSON.stringify(masked)).not.toContain("ngõ Mẫu");

		// blanked as the purge blanks it (only this order: the shared stack holds other tenants' orders)
		await sql`update app.order_deliveries set address = null, note = null, receiver_name = null, receiver_phone = null,
			blanked_at = now() where order_id = ${placed.id}`;
		const blanked = await orderDetail(staff, placed.id);
		expect(blanked.delivery_contact).toEqual({ state: "blanked" });

		// staff of store B, the other store's manager: refused like an unknown order
		const other = await as(seeded.people.staffB);
		const otherManager = await as(managerB);
		expect(await refusalCode(() => orderDetail(other, placed.id))).toBe(
			"42501",
		);
		expect(await refusalCode(() => orderDetail(otherManager, placed.id))).toBe(
			"42501",
		);
		expect(
			await refusalCode(() =>
				deliveryShippers(other, seeded.storeA).then(() => "ok"),
			),
		).toBe("42501");
	});
});
