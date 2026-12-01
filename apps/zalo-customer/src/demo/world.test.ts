import {
	createMemoryStorage,
	createZaloCustomerSessionClient,
	RestError,
} from "@fnb/zalo-mini";
import {
	createRestLoyaltyClient,
	type LoyaltyClient,
	MAX_CLAIMS_PER_DAY,
} from "@fnb/zalo-mini/loyalty";
import { describe, expect, it } from "vitest";
import { addDays, isoDateIn } from "../data/dates";
import { failureOf } from "../data/source";
import { DEMO_PHONE_TOKEN, DEMO_POLICY_VERSION } from "./fixtures";
import {
	createDemoWorld,
	DEMO_DEFAULTS,
	DEMO_DELETION_REQUEST_ID,
	DEMO_EARLIER_DELETION_REQUEST_ID,
	type DemoSettings,
	demoSettingsFrom,
} from "./world";

const START = Date.UTC(2026, 10, 19, 3, 0, 0);

function setup(settings: Partial<DemoSettings> = {}) {
	let clock = START;
	const world = createDemoWorld({ ...DEMO_DEFAULTS, ...settings }, () => clock);
	const session = createZaloCustomerSessionClient({
		endpoint: "demo",
		brandKey: "brand-1",
		publishableKey: "demo",
		storage: createMemoryStorage(),
		getAccessToken: async () => "mock-zalo-access-token",
		fetch: world.sessionFetch,
		now: () => clock,
	});
	return {
		world,
		session,
		tick: (ms: number) => {
			clock += ms;
		},
		client: (token: string): LoyaltyClient =>
			createRestLoyaltyClient(world.rest(token)),
	};
}

const JOIN = {
	phoneToken: DEMO_PHONE_TOKEN,
	loyaltyConsent: true,
	marketingConsent: false,
	policyVersion: DEMO_POLICY_VERSION,
	screenVersion: "join-1",
	store: null,
	shownAt: START,
} as const;

describe("demo settings", () => {
	it("read the address's switches", () => {
		expect(demoSettingsFrom("")).toEqual(DEMO_DEFAULTS);
		expect(
			demoSettingsFrom(
				"?member=1&marketing=1&claims=9&dataDelay=50000&session=failed",
			),
		).toEqual({
			member: true,
			marketing: true,
			sessionFailure: true,
			sessionRefused: "never",
			claimsUsed: MAX_CLAIMS_PER_DAY,
			delayMs: 10_000,
			programme: "active",
			privacy: true,
			vouchers: false,
			stores: true,
			deletion: null,
			network: "none",
			answerDelayMs: 0,
			staffMode: false,
			bills: 0,
			orderingReason: null,
			onlinePayments: false,
			einvoiceOff: false,
			takeaway: false,
			offers: true,
			reward: false,
			delivery: "off",
			tables: true,
			stampCard: true,
			tillBill: false,
			points: true,
			storeInfo: ["phone", "wifi", "seller", "booking"],
			profileLanguage: "follow_zalo",
		});
		// C5: a stamps-only programme with points=off
		expect(demoSettingsFrom("?points=off").points).toBe(false);
		expect(demoSettingsFrom("?points=0").points).toBe(true);
		// C9: a store without table orders with tables=none; B6: the Zalo account's stamp card off with stampcard=off
		expect(demoSettingsFrom("?tables=none").tables).toBe(false);
		expect(demoSettingsFrom("?tables=0").tables).toBe(true);
		expect(demoSettingsFrom("?stampcard=off").stampCard).toBe(false);
		expect(demoSettingsFrom("?stampcard=no").stampCard).toBe(true);
		// ADR-079: the iPOS bill step with till=ipos only
		expect(demoSettingsFrom("?till=ipos").tillBill).toBe(true);
		expect(demoSettingsFrom("?till=native").tillBill).toBe(false);
		// delivery: three zones with delivery=on, one free zone with delivery=free, none otherwise
		expect(demoSettingsFrom("?delivery=on").delivery).toBe("zones");
		expect(demoSettingsFrom("?delivery=free").delivery).toBe("free");
		expect(demoSettingsFrom("?delivery=1").delivery).toBe("off");
		// C08: what the first store tells its customers (everything, nothing, or a list)
		expect(demoSettingsFrom("?info=none").storeInfo).toEqual([]);
		expect(
			demoSettingsFrom("?info=open_wifi,phone,nonsense").storeInfo,
		).toEqual(["phone", "open_wifi"]);
		expect(demoSettingsFrom("?takeaway=on").takeaway).toBe(true);
		// C13: the vouchers seeded unless offers=none, a stamp reward with reward=1
		expect(demoSettingsFrom("?offers=none").offers).toBe(false);
		expect(demoSettingsFrom("?offers=all").offers).toBe(true);
		expect(demoSettingsFrom("?reward=1").reward).toBe(true);
		expect(demoSettingsFrom("?reward=yes").reward).toBe(false);
		expect(demoSettingsFrom("?takeaway=1").takeaway).toBe(false);
		expect(demoSettingsFrom("?payments=online").onlinePayments).toBe(true);
		expect(demoSettingsFrom("?payments=all").onlinePayments).toBe(false);
		expect(demoSettingsFrom("?einvoice=off").einvoiceOff).toBe(true);
		expect(demoSettingsFrom("?einvoice=on").einvoiceOff).toBe(false);
		expect(demoSettingsFrom("?ordering=paused").orderingReason).toBe("paused");
		expect(demoSettingsFrom("?ordering=banana").orderingReason).toBeNull();
		expect(demoSettingsFrom("?net=lost-once&answerDelay=50000")).toMatchObject({
			network: "lost-once",
			answerDelayMs: 10_000,
		});
		expect(demoSettingsFrom("?net=banana").network).toBe("none");
		expect(demoSettingsFrom("?stores=none").stores).toBe(false);
		expect(demoSettingsFrom("?member=1&deletion=in_progress").deletion).toBe(
			"in_progress",
		);
		expect(demoSettingsFrom("?deletion=received").deletion).toBeNull();
		expect(demoSettingsFrom("?member=1&deletion=done").deletion).toBeNull();
		expect(demoSettingsFrom("?member=1&vouchers=1").vouchers).toBe(true);
		expect(demoSettingsFrom("?vouchers=1").vouchers).toBe(false);
		expect(demoSettingsFrom("?marketing=1").marketing).toBe(false);
		expect(demoSettingsFrom("?programme=paused&privacy=none")).toMatchObject({
			programme: "paused",
			privacy: false,
		});
		expect(demoSettingsFrom("?programme=none").programme).toBe("none");
		expect(demoSettingsFrom("?member=1&programme=none").programme).toBe(
			"active",
		);
		expect(demoSettingsFrom("?programme=draft").programme).toBe("active");
		expect(demoSettingsFrom("?session=refused").sessionRefused).toBe("always");
		expect(demoSettingsFrom("?session=refused-once").sessionRefused).toBe(
			"once",
		);
		expect(demoSettingsFrom("?session=refused-twice").sessionRefused).toBe(
			"never",
		);
		expect(demoSettingsFrom("?session=failed").sessionRefused).toBe("never");
	});

	// G-109: the cloud refusing a Zalo token it cannot check, as a state transition: refused every time, or refused
	// once and then signed in
	it("refuses the sign-in like the cloud does with a wrong App secret, always or only the first time", async () => {
		const ask = (world: ReturnType<typeof createDemoWorld>) =>
			world.sessionFetch("stand-in:zalo-session", {
				method: "POST",
				body: JSON.stringify({ kind: "customer", access_token: "t" }),
			});
		const always = createDemoWorld({
			...DEMO_DEFAULTS,
			sessionRefused: "always",
		});
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const refused = await ask(always);
			expect(refused.status).toBe(401);
			expect(await refused.json()).toEqual({
				error: "zalo_token_refused",
				request_id: "demo",
			});
		}
		const once = createDemoWorld({ ...DEMO_DEFAULTS, sessionRefused: "once" });
		expect((await ask(once)).status).toBe(401);
		const second = await ask(once);
		expect(second.status).toBe(200);
		expect((await second.json()).status).toBe("customer");
		const never = createDemoWorld(DEMO_DEFAULTS);
		expect((await ask(never)).status).toBe(200);
	});
});

describe("the demo source", () => {
	it("answers a visitor session with the home only, every answer readable by the contract", async () => {
		const demo = setup();
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		expect(state.session.customer).toEqual({
			tenantId: "00000000-0000-4000-8000-0000000000c1",
			customerId: null,
			displayName: "Khách thử",
		});
		const client = demo.client(state.session.accessToken);
		const home = await client.home();
		expect(home.stores.map((store) => store.code)).toEqual(["mau-1", "mau-2"]);
		expect(home.legal.policyVersion).toBe(DEMO_POLICY_VERSION);
		const refusal = await client.wallet().catch((error: unknown) => error);
		expect(refusal).toBeInstanceOf(RestError);
		expect(failureOf(refusal)).toBe("not-member");
		await expect(demo.client("forged").home()).rejects.toMatchObject({
			status: 401,
		});
	});

	it("joins with the welcome stamp, refuses a missing consent, an old policy and a spent phone token", async () => {
		const demo = setup();
		await demo.session.connect();
		expect(
			await demo.session.join({ ...JOIN, policyVersion: "privacy-old" }),
		).toEqual({
			ok: false,
			failure: "policy_outdated",
		});
		expect(await demo.session.join({ ...JOIN, phoneToken: "spent" })).toEqual({
			ok: false,
			failure: "phone_token_refused",
		});
		expect(await demo.session.join({ ...JOIN, store: "mau-9" })).toEqual({
			ok: false,
			failure: "unknown_store",
		});
		expect(demo.world.joined()).toBe(false);
		const joined = await demo.session.join(JOIN);
		if (!joined.ok) throw new Error("not joined");
		expect(joined.joined).toEqual({
			membershipId: "00000000-0000-4000-8000-0000000000c3",
			welcomeStamps: 1,
			alreadyMember: false,
		});
		const wallet = await demo.client(joined.session.accessToken).wallet();
		expect(wallet.stampCards[0]?.stamps).toBe(1);
		expect(
			wallet.history.map((entry) => [
				entry.kind,
				entry.state,
				entry.matchedPath,
			]),
		).toEqual([["welcome", "confirmed", "welcome"]]);
		expect(wallet.marketingConsent).toBe(false);
		const again = await demo.session.join(JOIN);
		expect(again.ok && again.joined).toEqual({
			membershipId: "00000000-0000-4000-8000-0000000000c3",
			welcomeStamps: 0,
			alreadyMember: true,
		});
	});

	it("issues a store-bound code that changes every 60 seconds and lasts 2 minutes", async () => {
		const demo = setup({ member: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		const first = await client.memberCode("mau-1");
		expect(first.refreshAt - first.issuedAt).toBe(60_000);
		expect(first.expiresAt - first.issuedAt).toBe(120_000);
		expect(first.storeName).toBe("Cửa hàng Mẫu 1");
		expect((await client.memberCode("mau-1")).code).toBe(first.code);
		expect((await client.memberCode("mau-2")).code).not.toBe(first.code);
		demo.tick(60_000);
		expect((await client.memberCode("mau-1")).code).not.toBe(first.code);
		await expect(client.memberCode("mau-9")).rejects.toMatchObject({
			code: "22023",
		});
	});

	it("matches, keeps pending and refuses claims with the server's reasons, every submission counting toward the 3 a day", async () => {
		const demo = setup({ member: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		const today = isoDateIn(START);
		const claim = (
			receiptNo: string,
			amount = 50_000,
			businessDate = today,
		) => {
			demo.tick(1000);
			return client.submitClaim({
				store: "mau-1",
				receiptNo,
				amount,
				businessDate,
			});
		};
		expect(await claim("1001", 85_000)).toMatchObject({
			state: "matched",
			claimsLeftToday: 2,
		});
		expect(await claim("01001", 85_000)).toMatchObject({
			state: "rejected",
			reason: "already_claimed",
			claimsLeftToday: 1,
		});
		expect(await claim("A2", 50_000, addDays(today, -4))).toMatchObject({
			state: "rejected",
			reason: "outside_window",
			claimsLeftToday: 0,
		});
		expect(await claim("A3")).toMatchObject({
			state: "rejected",
			reason: "daily_cap",
			claimsLeftToday: 0,
		});
		const wallet = await client.wallet();
		expect(wallet.claimsToday).toBe(4);
		expect(wallet.claims.map((entry) => [entry.state, entry.reason])).toEqual([
			["rejected", "daily_cap"],
			["rejected", "outside_window"],
			["rejected", "already_claimed"],
			["matched", null],
		]);
		expect(wallet.history[0]).toMatchObject({
			matchedPath: "receipt_claim",
			receiptNo: "1001",
		});
		await expect(
			client.submitClaim({
				store: "mau-9",
				receiptNo: "1",
				amount: 1,
				businessDate: today,
			}),
		).rejects.toMatchObject({ code: "22023" });
	});

	it("keeps an unknown receipt pending and refuses a different amount", async () => {
		const demo = setup({ member: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		const today = isoDateIn(START);
		expect(
			await client.submitClaim({
				store: "mau-1",
				receiptNo: "7777",
				amount: 30_000,
				businessDate: today,
			}),
		).toMatchObject({ state: "pending", reason: null, claimsLeftToday: 2 });
		expect(
			await client.submitClaim({
				store: "mau-1",
				receiptNo: "1001",
				amount: 80_000,
				businessDate: today,
			}),
		).toMatchObject({ state: "rejected", reason: "amount_mismatch" });
	});

	it("stops marketing and opens a deletion request", async () => {
		const demo = setup({ member: true, marketing: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		expect((await client.wallet()).marketingConsent).toBe(true);
		expect(await client.stopMarketing()).toEqual({
			marketingConsent: false,
			stoppedAt: new Date(START).toISOString(),
		});
		expect((await client.wallet()).marketingConsent).toBe(false);
		expect((await client.wallet()).deletionRequest).toBeNull();
		const request = await client.requestDeletion();
		expect(request).toEqual({
			requestId: DEMO_DELETION_REQUEST_ID,
			status: "received",
			requestedAt: new Date(START).toISOString(),
			firstResponseDueAt: "2026-11-23T03:00:00.000Z",
			completionDueAt: "2026-12-09T03:00:00.000Z",
		});
		expect(await client.requestDeletion()).toEqual(request);
		expect((await client.wallet()).deletionRequest).toEqual(request);
	});

	it("keeps a request made before a restart in the wallet, and a refused one can be asked again", async () => {
		const open = setup({ member: true, deletion: "in_progress" });
		const openState = await open.session.connect();
		if (openState.status !== "ready") throw new Error("no session");
		const openClient = open.client(openState.session.accessToken);
		const earlier = (await openClient.wallet()).deletionRequest;
		expect(earlier).toEqual({
			requestId: DEMO_EARLIER_DELETION_REQUEST_ID,
			status: "in_progress",
			requestedAt: new Date(START - 86_400_000).toISOString(),
			firstResponseDueAt: "2026-11-20T03:00:00.000Z",
			completionDueAt: "2026-12-08T03:00:00.000Z",
		});
		expect(await openClient.requestDeletion()).toEqual(earlier);
		expect(open.world.deletionRequested()).toBe(false);
		const refused = setup({ member: true, deletion: "rejected" });
		const refusedState = await refused.session.connect();
		if (refusedState.status !== "ready") throw new Error("no session");
		const refusedClient = refused.client(refusedState.session.accessToken);
		expect((await refusedClient.wallet()).deletionRequest?.status).toBe(
			"rejected",
		);
		expect(await refusedClient.requestDeletion()).toMatchObject({
			requestId: DEMO_DELETION_REQUEST_ID,
			status: "received",
		});
		expect(refused.world.deletionRequested()).toBe(true);
	});

	it("fails like a lost connection when asked to", async () => {
		const demo = setup({ sessionFailure: true });
		expect(await demo.session.connect()).toEqual({
			status: "failed",
			reason: "network",
			detail: "session fetch",
		});
	});
});

describe("the demo voucher wallet", () => {
	it("lists the rewards with what each costs and why one cannot be redeemed, holds one and returns it", async () => {
		const demo = setup({ member: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		const rewards = await client.rewards("mau-2");
		expect(
			rewards.map((reward) => [
				reward.rewardKey,
				reward.available,
				reward.unavailableReason,
				reward.stampsShort,
				reward.pointsShort,
			]),
		).toEqual([
			["free-coffee", true, null, 0, 0],
			["cookie", true, null, 0, 0],
			["size-up", false, "insufficient_stamps", 2, 0],
		]);
		expect(
			(await client.rewards("mau-1")).map((reward) => reward.rewardKey),
		).toContain("ten-percent");
		await expect(client.rewards("mau-9")).rejects.toMatchObject({
			code: "22023",
		});
		const coffee = rewards[0];
		if (coffee === undefined) throw new Error("no reward");
		const held = await client.redeem(coffee.id, "mau-2");
		if (held.outcome !== "held") throw new Error("not held");
		expect(held.voucher).toMatchObject({
			code: "K7M2Q9TX",
			qrPayload: "fnb-redeem:1:K7M2Q9TX",
			storeCode: "mau-2",
			stampsSpent: 3,
		});
		expect(held.voucher.holdExpiresAt - held.voucher.heldAt).toBe(
			24 * 3_600_000,
		);
		expect(held.stamps).toBe(0);
		expect(await client.redeem(coffee.id, "mau-2")).toMatchObject({
			outcome: "refused",
			refusal: "already_held",
		});
		const vouchers = await client.vouchers();
		expect(vouchers.map((voucher) => [voucher.state, voucher.code])).toEqual([
			["held", "K7M2Q9TX"],
		]);
		demo.tick(25 * 3_600_000);
		expect((await client.vouchers())[0]).toMatchObject({
			state: "expired",
			code: null,
		});
	});

	it("starts with a used and a returned voucher behind ?vouchers=1", async () => {
		const demo = setup({ member: true, vouchers: true });
		const state = await demo.session.connect();
		if (state.status !== "ready") throw new Error("no session");
		const client = demo.client(state.session.accessToken);
		const vouchers = await client.vouchers();
		expect(vouchers.map((voucher) => [voucher.name, voucher.state])).toEqual([
			["Tặng 1 ly cà phê sữa", "returned"],
			["Tặng bánh quy bơ", "used"],
		]);
		const wallet = await client.wallet();
		expect(wallet.stampCards[0]?.stamps).toBe(3);
		expect(wallet.points.balance).toBe(55);
		expect(
			wallet.history
				.filter((entry) => entry.kind !== "earn" && entry.kind !== "welcome")
				.map((entry) => [entry.kind, entry.reason]),
		).toEqual([
			["adjust", "redemption_released"],
			["redeem", "redemption"],
			["redeem", "redemption"],
		]);
		const cookie = (await client.rewards("mau-1")).find(
			(reward) => reward.rewardKey === "cookie",
		);
		expect(cookie?.unavailableReason).toBe("member_limit_reached");
	});
});
