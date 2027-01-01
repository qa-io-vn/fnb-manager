import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemEntry } from "../lib/systems";
import { RECOVERY_LIMIT_MS, SystemSessions } from "./system-sessions";

function system(id: string): SystemEntry {
	return {
		id,
		label: id,
		url: `https://${id}.supabase.co`,
		publishableKey: `sb_publishable_${id}xxxxxxxx`,
		defaultTenantId: null,
		accent: null,
		legacy: false,
	};
}

const sessionOf = (userId: string) =>
	({ user: { id: userId } }) as unknown as Session;

function fakeClient(initial: Session | null = null) {
	let listener: (event: AuthChangeEvent, session: Session | null) => void =
		() => undefined;
	let current = initial;
	const emit = (event: AuthChangeEvent, session: Session | null) => {
		current = session;
		listener(event, session);
	};
	const auth = {
		onAuthStateChange: vi.fn(
			(callback: (event: AuthChangeEvent, session: Session | null) => void) => {
				listener = callback;
				return { data: { subscription: { unsubscribe: () => undefined } } };
			},
		),
		getSession: vi.fn(async () => ({ data: { session: current } })),
		startAutoRefresh: vi.fn(async () => undefined),
		stopAutoRefresh: vi.fn(async () => undefined),
		signOut: vi.fn(async () => {
			emit("SIGNED_OUT", null);
			return { error: null };
		}),
		exchangeCodeForSession: vi.fn(async (code: string) => {
			if (code !== "good") return { error: new Error("no verifier") };
			emit("PASSWORD_RECOVERY", sessionOf("recovering"));
			return { error: null };
		}),
	};
	return { client: { auth } as unknown as SupabaseClient, auth, emit };
}

function setUp(sessions: Record<string, Session | null>) {
	const fakes = Object.fromEntries(
		Object.entries(sessions).map(([id, session]) => [id, fakeClient(session)]),
	);
	const systems = Object.keys(sessions).map(system);
	const onUserChange = vi.fn();
	const store = new SystemSessions(
		systems,
		async (entry) => {
			const fake = fakes[entry.id];
			if (!fake) throw new Error("no client");
			return fake.client;
		},
		{ onUserChange },
	);
	return { store, fakes, onUserChange };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	window.localStorage.clear();
	window.sessionStorage.clear();
});

describe("SystemSessions: state transitions per system (tests 1.13)", () => {
	it("loads only the active system's client, and starts only its refresh", async () => {
		const { store, fakes } = setUp({ p1: sessionOf("a"), p2: sessionOf("b") });
		store.activate("p1");
		await settle();
		expect(store.slot("p1")).toMatchObject({
			status: "signed-in",
			loaded: true,
		});
		expect(store.slot("p2")).toMatchObject({
			status: "loading",
			loaded: false,
		});
		expect(fakes.p1?.auth.startAutoRefresh).toHaveBeenCalled();
		expect(fakes.p2?.auth.onAuthStateChange).not.toHaveBeenCalled();
	});

	it("switching stops the old system's refresh and starts the new one's; both sessions stay", async () => {
		const { store, fakes } = setUp({ p1: sessionOf("a"), p2: sessionOf("b") });
		store.activate("p1");
		await settle();
		store.activate("p2");
		await settle();
		expect(fakes.p1?.auth.stopAutoRefresh).toHaveBeenCalled();
		expect(fakes.p2?.auth.startAutoRefresh).toHaveBeenCalled();
		store.activate("p1");
		await settle();
		expect(store.slot("p1").session?.user.id).toBe("a");
		expect(store.slot("p2").session?.user.id).toBe("b");
	});

	it("signed-out → signed-in → expired (not by the user) → signed-in again", async () => {
		const { store, fakes } = setUp({ p1: null });
		store.activate("p1");
		await settle();
		expect(store.slot("p1").status).toBe("signed-out");
		fakes.p1?.emit("SIGNED_IN", sessionOf("a"));
		expect(store.slot("p1").status).toBe("signed-in");
		fakes.p1?.emit("TOKEN_REFRESHED", sessionOf("a"));
		expect(store.slot("p1").status).toBe("signed-in");
		fakes.p1?.emit("SIGNED_OUT", null);
		expect(store.slot("p1")).toMatchObject({
			status: "signed-out",
			expired: true,
		});
		fakes.p1?.emit("SIGNED_IN", sessionOf("a"));
		expect(store.slot("p1")).toMatchObject({
			status: "signed-in",
			expired: false,
		});
	});

	it("S6: sign-out of one system keeps the other signed in, and clears only its own cache", async () => {
		const { store, fakes, onUserChange } = setUp({
			p1: sessionOf("a"),
			p2: sessionOf("b"),
		});
		store.activate("p1");
		await store.ensure("p2");
		await settle();
		window.localStorage.setItem("fnb.auth.p1", "x");
		window.localStorage.setItem("fnb.auth.p2", "x");
		onUserChange.mockClear();
		await store.signOut("p2");
		expect(store.slot("p2")).toMatchObject({
			status: "signed-out",
			expired: false,
		});
		expect(store.slot("p1").status).toBe("signed-in");
		expect(fakes.p1?.auth.signOut).not.toHaveBeenCalled();
		expect(window.localStorage.getItem("fnb.auth.p2")).toBeNull();
		expect(window.localStorage.getItem("fnb.auth.p1")).toBe("x");
		expect(onUserChange.mock.calls.every(([id]) => id === "p2")).toBe(true);
	});

	it("a different login in one system clears that system's cache only", async () => {
		const { store, fakes, onUserChange } = setUp({
			p1: sessionOf("a"),
			p2: sessionOf("b"),
		});
		store.activate("p1");
		await store.ensure("p2");
		await settle();
		onUserChange.mockClear();
		fakes.p2?.emit("SIGNED_IN", sessionOf("c"));
		expect(onUserChange).toHaveBeenCalledExactlyOnceWith("p2");
		fakes.p2?.emit("TOKEN_REFRESHED", sessionOf("c"));
		expect(onUserChange).toHaveBeenCalledOnce();
	});

	it("sign-out of all signs every system out on this device and clears every fnb.auth key", async () => {
		const { store, fakes } = setUp({ p1: sessionOf("a"), p2: sessionOf("b") });
		store.activate("p1");
		await settle();
		window.localStorage.setItem("fnb.auth.p1", "x");
		window.localStorage.setItem("fnb.auth.old", "x");
		await store.signOutAll();
		expect(fakes.p1?.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
		expect(fakes.p2?.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
		expect(store.slot("p1").status).toBe("signed-out");
		expect(store.slot("p2").status).toBe("signed-out");
		expect(window.localStorage.getItem("fnb.auth.old")).toBeNull();
	});

	it("recovery in system 2 while system 1 is signed in changes only system 2", async () => {
		const { store, fakes } = setUp({ p1: sessionOf("a"), p2: null });
		store.activate("p1");
		await settle();
		expect(await store.exchange("p2", "good")).toBe(true);
		expect(store.slot("p2")).toMatchObject({
			status: "signed-in",
			recovering: true,
		});
		expect(store.slot("p1").session?.user.id).toBe("a");
		expect(fakes.p1?.auth.exchangeCodeForSession).not.toHaveBeenCalled();
		store.finishRecovery("p2");
		expect(store.slot("p2").recovering).toBe(false);
	});

	it("hands the code to Auth with the id of the reset request it answers, and without one when the link has none (decision table)", async () => {
		const { store, fakes } = setUp({ p1: null });
		expect(await store.exchange("p1", "good", "aaaaaaaabbbbbbbb")).toBe(true);
		expect(fakes.p1?.auth.exchangeCodeForSession).toHaveBeenLastCalledWith(
			"good",
			{ flowId: "aaaaaaaabbbbbbbb" },
		);
		expect(await store.exchange("p1", "good")).toBe(true);
		expect(fakes.p1?.auth.exchangeCodeForSession).toHaveBeenLastCalledWith(
			"good",
		);
	});

	it("error guessing: an exchange that throws signs nobody in and is reported as failed", async () => {
		const { store, fakes } = setUp({ p1: null });
		fakes.p1?.auth.exchangeCodeForSession.mockRejectedValueOnce(
			new TypeError("offline"),
		);
		expect(await store.exchange("p1", "good")).toBe(false);
		await settle();
		expect(store.slot("p1").status).toBe("signed-out");
	});

	it("S2: a code the named system cannot exchange signs nobody in", async () => {
		const { store, fakes } = setUp({ p1: null, p2: null });
		expect(await store.exchange("p1", "code-of-p2")).toBe(false);
		await settle();
		expect(store.slot("p1").status).toBe("signed-out");
		expect(store.slot("p2").loaded).toBe(false);
		expect(fakes.p2?.auth.exchangeCodeForSession).not.toHaveBeenCalled();
	});

	it("an unlisted system has no client and no exchange", async () => {
		const { store } = setUp({ p1: null });
		expect(await store.ensure("p9")).toBeNull();
		expect(await store.exchange("p9", "good")).toBe(false);
	});

	it("a client that fails to load leaves that system failed and the other untouched", async () => {
		const onUserChange = vi.fn();
		const good = fakeClient(sessionOf("a"));
		const store = new SystemSessions(
			[system("p1"), system("p2")],
			async (entry) => {
				if (entry.id === "p2") throw new Error("offline");
				return good.client;
			},
			{ onUserChange },
		);
		store.activate("p1");
		await store.ensure("p2");
		await settle();
		expect(store.slot("p2")).toMatchObject({
			status: "signed-out",
			clientFailed: true,
		});
		expect(store.slot("p1").status).toBe("signed-in");
	});
});

/**
 * The recovery of a reset link inside the store (ADR-088). ISTQB state transitions: recovering → over by time, by a
 * change in another tab, by a reload (kept, in this tab only) and by a sign-out; boundary values of the time limit
 * (one millisecond before it, and at it); security: the mark of a recovery is this tab's, belongs to one session,
 * and another login or a later session never inherits it.
 */
describe("SystemSessions: a recovery has a time limit and survives a reload of its own tab only", () => {
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value)).replace(/=+$/, "");
	const linked = (userId: string, sessionId: string) =>
		({
			access_token: `${encode({ alg: "HS256" })}.${encode({ session_id: sessionId })}.c2ln`,
			user: { id: userId },
		}) as unknown as Session;
	const MARK = "fnb.recovery.p1";

	async function recovering(session = linked("a", "from-link")) {
		const setup = setUp({ p1: null });
		setup.store.activate("p1");
		await settle();
		setup.fakes.p1?.emit("PASSWORD_RECOVERY", session);
		expect(setup.store.slot("p1").recovering).toBe(true);
		return setup;
	}

	it("ends by itself when its time is over, and tells the page (state transition: recovering → over)", async () => {
		vi.useFakeTimers();
		const store = new SystemSessions([system("p1")], async () => fake.client, {
			onUserChange: vi.fn(),
		});
		const fake = fakeClient(null);
		store.activate("p1");
		await vi.advanceTimersByTimeAsync(0);
		fake.emit("PASSWORD_RECOVERY", linked("a", "from-link"));
		const heard = vi.fn();
		store.subscribe(heard);
		await vi.advanceTimersByTimeAsync(RECOVERY_LIMIT_MS - 1);
		expect(store.slot("p1").recovering).toBe(true);
		expect(heard).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(store.slot("p1")).toMatchObject({
			status: "signed-in",
			recovering: false,
		});
		expect(heard).toHaveBeenCalledTimes(1);
		expect(window.sessionStorage.getItem(MARK)).toBeNull();
	});

	it.each([
		["one millisecond before the limit", RECOVERY_LIMIT_MS - 1, true],
		["at the limit", RECOVERY_LIMIT_MS, false],
	])(
		"boundary, asked at the moment of saving %s: open is %s (the clock is read, a sleeping device's timer is not trusted)",
		async (_name, later, open) => {
			const start = Date.now();
			const clock = vi.spyOn(Date, "now").mockReturnValue(start);
			const { store } = await recovering();
			clock.mockReturnValue(start + later);
			expect(store.recoveryOpen("p1")).toBe(open);
			expect(store.slot("p1").recovering).toBe(open);
		},
	);

	it("boundary of a recovery's time: an event of the same session after the limit ends it too (the tab shown again after the device slept)", async () => {
		const start = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		const { store, fakes } = await recovering();
		clock.mockReturnValue(start + RECOVERY_LIMIT_MS);
		fakes.p1?.emit("SIGNED_IN", linked("a", "from-link"));
		expect(store.slot("p1")).toMatchObject({
			status: "signed-in",
			recovering: false,
		});
	});

	it("security: USER_UPDATED broadcast by another tab ends it here, and the mark goes with it", async () => {
		const { store, fakes } = await recovering();
		expect(window.sessionStorage.getItem(MARK)).not.toBeNull();
		fakes.p1?.emit("USER_UPDATED", linked("a", "from-link"));
		expect(store.slot("p1").recovering).toBe(false);
		expect(store.recoveryOpen("p1")).toBe(false);
		expect(window.sessionStorage.getItem(MARK)).toBeNull();
	});

	it("a reload of the tab keeps the recovery for the rest of its time (state transition: recovering → reloaded)", async () => {
		const start = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		await recovering();
		// the page is loaded again: a new store, the session read from storage, this tab's mark still there
		clock.mockReturnValue(start + 60_000);
		const again = setUp({ p1: linked("a", "from-link") });
		again.store.activate("p1");
		await settle();
		expect(again.store.slot("p1")).toMatchObject({
			status: "signed-in",
			recovering: true,
		});
		// the limit still counts from the link, not from the reload
		clock.mockReturnValue(start + RECOVERY_LIMIT_MS);
		expect(again.store.recoveryOpen("p1")).toBe(false);
	});

	it("the first event after a reload restores it as well as the first read does (decision table: which comes first)", async () => {
		await recovering();
		// auth-js reports the stored session with its first event, here before the first read has answered
		const fresh = setUp({ p1: linked("a", "from-link") });
		fresh.fakes.p1?.auth.getSession.mockReturnValueOnce(new Promise(() => {}));
		await fresh.store.ensure("p1");
		expect(fresh.store.slot("p1").status).toBe("loading");
		fresh.fakes.p1?.emit("INITIAL_SESSION", linked("a", "from-link"));
		expect(fresh.store.slot("p1")).toMatchObject({
			status: "signed-in",
			recovering: true,
		});
	});

	it.each([
		["another login", linked("b", "from-link")],
		["a later session of the same login", linked("a", "by-password")],
	])(
		"security: after a reload %s does not inherit the recovery, and the mark is dropped",
		async (_name, session) => {
			await recovering();
			const again = setUp({ p1: session });
			again.store.activate("p1");
			await settle();
			expect(again.store.slot("p1")).toMatchObject({
				status: "signed-in",
				recovering: false,
			});
			expect(window.sessionStorage.getItem(MARK)).toBeNull();
		},
	);

	it("security: a reload after the limit asks for the current password again", async () => {
		const start = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		await recovering();
		clock.mockReturnValue(start + RECOVERY_LIMIT_MS);
		const again = setUp({ p1: linked("a", "from-link") });
		again.store.activate("p1");
		await settle();
		expect(again.store.slot("p1").recovering).toBe(false);
	});

	it("error guessing: a mark that is not this app's JSON is ignored", async () => {
		window.sessionStorage.setItem(MARK, "{not json");
		const { store } = setUp({ p1: linked("a", "from-link") });
		store.activate("p1");
		await settle();
		expect(store.slot("p1").recovering).toBe(false);
	});

	it("state transition, recovering → signed out: the recovery ends and its mark is removed; a recovery of system 2 is not system 1's", async () => {
		const { store, fakes } = await recovering();
		fakes.p1?.emit("SIGNED_OUT", null);
		expect(store.slot("p1").recovering).toBe(false);
		expect(window.sessionStorage.getItem(MARK)).toBeNull();
		const two = setUp({ p1: linked("a", "s1"), p2: null });
		two.store.activate("p2");
		await settle();
		two.fakes.p2?.emit("PASSWORD_RECOVERY", linked("a", "from-link"));
		await two.store.ensure("p1");
		await settle();
		expect(two.store.slot("p2").recovering).toBe(true);
		expect(two.store.slot("p1").recovering).toBe(false);
		expect(window.sessionStorage.getItem("fnb.recovery.p2")).not.toBeNull();
		expect(window.sessionStorage.getItem(MARK)).toBeNull();
	});
});
