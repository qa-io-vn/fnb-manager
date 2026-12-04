import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemEntry } from "../lib/systems";
import { SystemSessions } from "./system-sessions";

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

afterEach(() => window.localStorage.clear());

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
