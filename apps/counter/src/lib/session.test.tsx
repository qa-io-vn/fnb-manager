import type { SupabaseClient } from "@supabase/supabase-js";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CounterEnvironment } from "../env";
import {
	counterKeys,
	LEGACY_KEYS,
	memberValue,
	type SavedKeys,
	systemKeys,
} from "./counter-keys";
import {
	type CounterDevice,
	createCounterClient,
	SessionProvider,
	useSession,
} from "./session";

// counter:component/session-two-shops: two shops' counters served from two folders of ONE origin share the origin's
// storage. The real session provider and the real supabase-js client start on one storage, as two tills of the two
// builds do on one device, with no network (a sign-in already saved is never sent anywhere to be read).
// - decision table (the main one): same origin x same or another system x same or another brand x the names the
//   sign-in was saved under (this build's, or the names of before: the system's alone, the first builds') x what the
//   device shows of the counters installed on the origin. A till starts signed in only as the member its own brand's
//   counter saved, or the one a counter of before saved on a device that shows no other counter of before;
// - state transitions: a sign-in of before is taken over at the first start and is still there at the next; one that
//   was not taken over is never taken over later, and is removed once both counters of the device have settled or
//   its person signs out; signing out at one counter leaves the other signed in; the keys of before are settled
//   before the worker may keep the app shell and before the session is read;
// - error guessing (security): a member value forged under this counter's name for another brand, a session of
//   another system's Auth under this counter's names (two systems that both left their id out), a member of another
//   person than the session's; an API address that is no address (the start says it failed, it does not wait).

const ORIGIN = "https://shops.example.com";
const FOLDER_A = "/shop-a-quay/";
const FOLDER_B = "/shop-b-quay/";
const SYSTEMS = {
	p1: "https://p1.example.com",
	p2: "https://p2.example.com",
} as const;
type System = keyof typeof SYSTEMS;

function environmentOf(
	system: System,
	brand: string,
	systemId: string = system,
): CounterEnvironment {
	const supabaseUrl = SYSTEMS[system];
	return {
		supabaseUrl,
		publishableKey: `sb_publishable_${system}`,
		sessionUrl: `${supabaseUrl}/functions/v1/counter-session`,
		checkoutUrl: `${supabaseUrl}/functions/v1/checkout-order`,
		brand,
		systemId,
		signInMethods: "pin",
	};
}

function token(payload: Record<string, unknown>): string {
	const part = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	return `${part({ alg: "HS256" })}.${part(payload)}.signature`;
}

const FAR = Math.floor(Date.UTC(2099, 0, 1) / 1000);

/** A session as supabase-js keeps it, issued by a system's Auth for a person, valid long after the test. */
function sessionOf(system: System, userId: string): string {
	return JSON.stringify({
		access_token: token({
			iss: `${SYSTEMS[system]}/auth/v1`,
			sub: userId,
			exp: FAR,
			role: "authenticated",
		}),
		refresh_token: `refresh-${userId}`,
		token_type: "bearer",
		expires_in: 3600,
		expires_at: FAR,
		user: { id: userId, aud: "authenticated", role: "authenticated" },
	});
}

function memberOf(name: string) {
	return {
		display_name: name,
		role: "staff",
		stores: ["Cửa hàng mẫu"],
		store_ids: ["11111111-0000-4000-8000-000000000001"],
		tenant_id: "11111111-0000-4000-8000-0000000000aa",
	};
}

/** What a build of today saves at a sign-in: under its own names, the member bound to its system and brand. */
function saveSignIn(
	environment: CounterEnvironment,
	system: System,
	userId: string,
	name: string,
): void {
	const owner = {
		systemId: environment.systemId ?? "default",
		brand: environment.brand,
	};
	const keys = counterKeys(owner.systemId, owner.brand);
	window.localStorage.setItem(keys.auth, sessionOf(system, userId));
	window.localStorage.setItem(
		keys.member,
		memberValue(owner, memberOf(name), userId),
	);
}

/** What a build of before saved: under names without a brand, the member with no system and no brand beside it. */
function saveSignInOfBefore(
	names: SavedKeys,
	system: System,
	userId: string,
	name: string,
): void {
	window.localStorage.setItem(names.auth, sessionOf(system, userId));
	window.localStorage.setItem(
		names.member,
		JSON.stringify({ member: memberOf(name), userId }),
	);
	window.localStorage.setItem(names.store, memberOf(name).store_ids[0] ?? "");
}

/** The device a till starts on: the origin's storage, the app shells of the counters installed, and its folder. */
function deviceOf(
	folder: string,
	installed: readonly string[] | null,
): CounterDevice {
	return {
		storage: window.localStorage,
		folder,
		caches:
			installed === null
				? undefined
				: {
						keys: async () => ["fnb-counter-shell-v1", "manager-shell-v1"],
						open: async (name: string) =>
							({
								keys: async () =>
									(name === "fnb-counter-shell-v1" ? installed : ["/"]).map(
										(path) =>
											({ url: `${ORIGIN}${path}index.html` }) as Request,
									),
							}) as unknown as Cache,
					},
	};
}

const clients = new Set<SupabaseClient>();

function Probe() {
	const { state, client, signOut } = useSession();
	clients.add(client);
	return (
		<>
			<p data-testid="till">
				{state.phase === "signed-in"
					? `signed in: ${state.member.display_name}`
					: state.phase}
			</p>
			<button type="button" data-testid="leave" onClick={() => void signOut()}>
				sign out
			</button>
		</>
	);
}

/** Starts a till of a build on the device and answers what it settled as: who is signed in, or "signed-out". */
async function startTill(
	environment: CounterEnvironment,
	device: CounterDevice,
): Promise<string> {
	cleanup();
	render(
		<SessionProvider
			environment={environment}
			device={device}
			loading={<p data-testid="till">loading</p>}
		>
			<Probe />
		</SessionProvider>,
	);
	await waitFor(() =>
		expect(screen.getByTestId("till").textContent).not.toBe("loading"),
	);
	return screen.getByTestId("till").textContent ?? "";
}

const sent = vi.fn(async () => {
	throw new Error("a saved sign-in is read without the network");
});

beforeEach(() => {
	window.localStorage.clear();
	sent.mockClear();
	vi.stubGlobal("fetch", sent);
});

afterEach(async () => {
	cleanup();
	for (const client of clients) await client.auth.stopAutoRefresh();
	clients.clear();
	vi.unstubAllGlobals();
});

const SHOP_A = environmentOf("p1", "brand-1");
const SHOP_B = environmentOf("p1", "brand-2");

describe("two counters on one origin: a sign-in saved under a build's own names", () => {
	// decision table: the system and the brand of the build that starts, against the build that saved the sign-in
	it.each<[string, string, CounterEnvironment]>([
		[
			"the same system and brand",
			"signed in: Nhân viên A",
			environmentOf("p1", "brand-1"),
		],
		["another brand of the same system", "signed-out", SHOP_B],
		[
			"a brand whose key begins the same",
			"signed-out",
			environmentOf("p1", "brand-10"),
		],
		[
			"the same brand key on another system",
			"signed-out",
			environmentOf("p2", "brand-1"),
		],
		["another system and brand", "signed-out", environmentOf("p2", "brand-2")],
	])("%s starts %s", async (_, expected, starting) => {
		saveSignIn(SHOP_A, "p1", "user-a", "Nhân viên A");
		const before = { ...window.localStorage };
		await expect(startTill(starting, deviceOf(FOLDER_B, []))).resolves.toBe(
			expected,
		);
		// the till that saved it keeps every key it had
		for (const [key, value] of Object.entries(before)) {
			expect(window.localStorage.getItem(key), key).toBe(value);
		}
		expect(sent).not.toHaveBeenCalled();
	});

	it("keeps each shop's till signed in as its own member, whichever starts first", async () => {
		saveSignIn(SHOP_A, "p1", "user-a", "Nhân viên A");
		saveSignIn(SHOP_B, "p1", "user-b", "Nhân viên B");
		const both = [FOLDER_A, FOLDER_B];
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed in: Nhân viên B",
		);
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed in: Nhân viên A",
		);
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed in: Nhân viên B",
		);
	});

	it("signing out at one shop's till leaves the other shop's signed in", async () => {
		saveSignIn(SHOP_A, "p1", "user-a", "Nhân viên A");
		saveSignIn(SHOP_B, "p1", "user-b", "Nhân viên B");
		const both = [FOLDER_A, FOLDER_B];
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed in: Nhân viên A",
		);
		fireEvent.click(screen.getByTestId("leave"));
		await waitFor(() =>
			expect(screen.getByTestId("till")).toHaveTextContent("signed-out"),
		);
		expect(
			window.localStorage.getItem(counterKeys("p1", "brand-1").member),
		).toBeNull();
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed in: Nhân viên B",
		);
	});
});

describe("two counters on one origin: a sign-in saved under the names of before", () => {
	const BEFORE = { system: systemKeys("p1"), first: LEGACY_KEYS } as const;

	// decision table: the names of before x the system that issued the session x the brand of the build that starts x
	// the counters the device shows. "Shop A" is the till that saved the sign-in; its folder is the first one.
	it.each<
		[
			string,
			keyof typeof BEFORE,
			System,
			string,
			CounterEnvironment,
			string,
			readonly string[] | null,
		]
	>([
		[
			"the one shop of its origin, the system's names",
			"system",
			"p1",
			"signed in: Nhân viên A",
			SHOP_A,
			FOLDER_A,
			[FOLDER_A],
		],
		[
			"the one shop of its origin, the first builds' names",
			"first",
			"p1",
			"signed in: Nhân viên A",
			SHOP_A,
			FOLDER_A,
			[FOLDER_A],
		],
		[
			"the other shop's till on a device that installed both",
			"system",
			"p1",
			"signed-out",
			SHOP_B,
			FOLDER_B,
			[FOLDER_A, FOLDER_B],
		],
		[
			"the shop's own till on a device that installed both",
			"system",
			"p1",
			"signed-out",
			SHOP_A,
			FOLDER_A,
			[FOLDER_A, FOLDER_B],
		],
		[
			"a new shop's till opened for the first time where the other shop is signed in",
			"system",
			"p1",
			"signed-out",
			SHOP_B,
			FOLDER_B,
			[FOLDER_A],
		],
		[
			"a new shop's till, the first builds' names",
			"first",
			"p1",
			"signed-out",
			SHOP_B,
			FOLDER_B,
			[FOLDER_A],
		],
		[
			"a device with no record of its counters",
			"system",
			"p1",
			"signed-out",
			SHOP_A,
			FOLDER_A,
			null,
		],
		[
			"a session another system issued, the same brand key",
			"first",
			"p2",
			"signed-out",
			SHOP_A,
			FOLDER_A,
			[FOLDER_A],
		],
	])(
		"%s (%s names, issued by %s): %s",
		async (_, names, issuedBy, expected, starting, folder, installed) => {
			saveSignInOfBefore(BEFORE[names], issuedBy, "user-a", "Nhân viên A");
			const before = { ...window.localStorage };
			await expect(
				startTill(starting, deviceOf(folder, installed)),
			).resolves.toBe(expected);
			if (expected === "signed-out") {
				// nothing of before is changed or removed, and nothing of it sits under this build's names
				for (const [key, value] of Object.entries(before)) {
					expect(window.localStorage.getItem(key), key).toBe(value);
				}
				const own = counterKeys(starting.systemId ?? "", starting.brand);
				expect(window.localStorage.getItem(own.auth)).toBeNull();
				expect(window.localStorage.getItem(own.member)).toBeNull();
				expect(window.localStorage.getItem(own.store)).toBeNull();
			} else {
				// the migration path of a one-shop origin: the keys of before are now this counter's, the store with them
				const own = counterKeys("p1", "brand-1");
				expect(window.localStorage.getItem(own.store)).toBe(
					memberOf("x").store_ids[0],
				);
				expect(window.localStorage.getItem(BEFORE[names].auth)).toBeNull();
				expect(window.localStorage.getItem(BEFORE[names].member)).toBeNull();
			}
			expect(sent).not.toHaveBeenCalled();
		},
	);

	it("a till signed in before the update stays signed in at every later start, and under React's strict mode", async () => {
		saveSignInOfBefore(systemKeys("p1"), "p1", "user-a", "Nhân viên A");
		cleanup();
		render(
			<StrictMode>
				<SessionProvider
					environment={SHOP_A}
					device={deviceOf(FOLDER_A, [FOLDER_A])}
				>
					<Probe />
				</SessionProvider>
			</StrictMode>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("till")).toHaveTextContent(
				"signed in: Nhân viên A",
			),
		);
		// later the origin gets a second shop's counter: the first shop's till still starts signed in
		for (const installed of [[FOLDER_A], [FOLDER_A, FOLDER_B], null]) {
			await expect(
				startTill(SHOP_A, deviceOf(FOLDER_A, installed)),
			).resolves.toBe("signed in: Nhân viên A");
		}
		// and the second shop's till never does
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_A, FOLDER_B])),
		).resolves.toBe("signed-out");
	});

	it("a new shop's till opened first on the device leaves the first shop's till its sign-in", async () => {
		saveSignInOfBefore(systemKeys("p1"), "p1", "user-a", "Nhân viên A");
		// the second shop's counter was never on this device: it starts signed out and is new here
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_A])),
		).resolves.toBe("signed-out");
		// its worker has kept its shell by the time the first shop's till starts with its new build
		const both = [FOLDER_A, FOLDER_B];
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed in: Nhân viên A",
		);
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed-out",
		);
	});

	it("a sign-in of before that the other shop's till left alone is taken over by neither till later", async () => {
		saveSignInOfBefore(systemKeys("p1"), "p1", "user-a", "Nhân viên A");
		const both = [FOLDER_A, FOLDER_B];
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed-out",
		);
		// the first shop's till has still to settle: the sign-in of before may be its own, and stays
		expect(window.localStorage.getItem(systemKeys("p1").auth)).not.toBeNull();
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed-out",
		);
		// even when the device later shows one counter only
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_B])),
		).resolves.toBe("signed-out");
	});
});

describe("a sign-in of before that neither till takes over (security: its session does not stay on the device)", () => {
	const before = systemKeys("p1");
	const both = [FOLDER_A, FOLDER_B];
	const leftOfBefore = () =>
		Object.keys({ ...window.localStorage })
			.filter(
				(key) => !/^fnb-counter-(auth|member|store|keys)\.p1\.brand-/.test(key),
			)
			.sort();

	// state transitions: saved, left alone while a counter has still to settle, removed once both have
	it("is removed once both counters of the device have settled, and each till still starts signed out", async () => {
		saveSignInOfBefore(before, "p1", "user-a", "Nhân viên A");
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed-out",
		);
		// a second start of the same till changes nothing: the first shop's has still to settle
		await expect(startTill(SHOP_B, deviceOf(FOLDER_B, both))).resolves.toBe(
			"signed-out",
		);
		expect(leftOfBefore()).toEqual([before.auth, before.member, before.store]);
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed-out",
		);
		await waitFor(() => expect(leftOfBefore()).toEqual([]));
		expect(Object.keys({ ...window.localStorage }).sort()).toEqual([
			counterKeys("p1", "brand-1").settled,
			counterKeys("p1", "brand-2").settled,
		]);
		for (const [shop, folder] of [
			[SHOP_A, FOLDER_A],
			[SHOP_B, FOLDER_B],
		] as const) {
			await expect(startTill(shop, deviceOf(folder, both))).resolves.toBe(
				"signed-out",
			);
		}
		expect(sent).not.toHaveBeenCalled();
	});

	it("is removed at a later start of the till that settled first, once the other has settled", async () => {
		saveSignInOfBefore(before, "p1", "user-a", "Nhân viên A");
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed-out",
		);
		// the second shop's till settles in another tab, which this one never sees start
		window.localStorage.setItem(
			counterKeys("p1", "brand-2").settled,
			JSON.stringify({ keys: "shared", folder: FOLDER_B, fresh: false }),
		);
		expect(leftOfBefore()).toHaveLength(3);
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed-out",
		);
		await waitFor(() => expect(leftOfBefore()).toEqual([]));
	});

	it("is never removed from under a till that took it over, nor is a till's own sign-in", async () => {
		saveSignInOfBefore(before, "p1", "user-a", "Nhân viên A");
		saveSignIn(SHOP_B, "p1", "user-b", "Nhân viên B");
		// the second shop's counter is new to the device (its shell is not kept yet), the first shop's is of before
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_A])),
		).resolves.toBe("signed in: Nhân viên B");
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, both))).resolves.toBe(
			"signed in: Nhân viên A",
		);
		for (const [shop, folder, member] of [
			[SHOP_B, FOLDER_B, "Nhân viên B"],
			[SHOP_A, FOLDER_A, "Nhân viên A"],
		] as const) {
			await expect(startTill(shop, deviceOf(folder, both))).resolves.toBe(
				`signed in: ${member}`,
			);
		}
	});

	// decision table: the person of the sign-in of before x the person who signs out, on a device with no record (where
	// no start ever removes it)
	it("goes when its person signs out of the counter, and another person's stays", async () => {
		saveSignIn(SHOP_A, "p1", "user-a", "Nhân viên A");
		saveSignInOfBefore(before, "p1", "user-a", "Nhân viên A");
		saveSignInOfBefore(LEGACY_KEYS, "p1", "user-b", "Nhân viên B");
		await expect(startTill(SHOP_A, deviceOf(FOLDER_A, null))).resolves.toBe(
			"signed in: Nhân viên A",
		);
		expect(window.localStorage.getItem(before.auth)).not.toBeNull();
		fireEvent.click(screen.getByTestId("leave"));
		await waitFor(() =>
			expect(screen.getByTestId("till")).toHaveTextContent("signed-out"),
		);
		expect(leftOfBefore()).toEqual([
			LEGACY_KEYS.auth,
			LEGACY_KEYS.member,
			LEGACY_KEYS.store,
		]);
	});
});

describe("the start of the counter's session", () => {
	/** a device whose cache storage counts how often it is asked */
	function countingDevice(folder: string, installed: readonly string[]) {
		const device = deviceOf(folder, installed);
		const caches = device.caches as NonNullable<CounterDevice["caches"]>;
		const asked = vi.fn(() => caches.keys());
		const counting: CounterDevice = {
			...device,
			caches: { ...caches, keys: asked },
		};
		return { device: counting, asked };
	}

	// state transition: the keys of before are settled first, then the worker may keep the app shell (which is the
	// device's record of the counters that ran here), then the client is made
	it("says once that the keys of before are settled, after they are and before the session is read, under strict mode too", async () => {
		const settledKey = counterKeys("p1", "brand-2").settled;
		const seen: (string | null)[] = [];
		const onKeysSettled = vi.fn(() => {
			seen.push(window.localStorage.getItem(settledKey));
			seen.push(screen.getByTestId("till").textContent);
		});
		render(
			<StrictMode>
				<SessionProvider
					environment={SHOP_B}
					device={deviceOf(FOLDER_B, [FOLDER_A])}
					loading={<p data-testid="till">loading</p>}
					onKeysSettled={onKeysSettled}
				>
					<Probe />
				</SessionProvider>
			</StrictMode>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("till")).toHaveTextContent("signed-out"),
		);
		expect(onKeysSettled).toHaveBeenCalledTimes(1);
		// a counter that is new to the device has said so by then: its own worker cannot have put its folder there first
		expect(seen).toEqual([
			JSON.stringify({ keys: "none", folder: FOLDER_B, fresh: true }),
			"loading",
		]);
	});

	it("asks the device once per start, whichever of its two questions needs the answer", async () => {
		saveSignInOfBefore(systemKeys("p1"), "p1", "user-a", "Nhân viên A");
		const first = countingDevice(FOLDER_A, [FOLDER_A, FOLDER_B]);
		await expect(startTill(SHOP_A, first.device)).resolves.toBe("signed-out");
		expect(first.asked).toHaveBeenCalledTimes(1);
		// a later start asks only because a sign-in of before is still there
		const later = countingDevice(FOLDER_A, [FOLDER_A, FOLDER_B]);
		await expect(startTill(SHOP_A, later.device)).resolves.toBe("signed-out");
		await waitFor(() => expect(later.asked).toHaveBeenCalledTimes(1));
		window.localStorage.clear();
		window.localStorage.setItem(
			counterKeys("p1", "brand-1").settled,
			JSON.stringify({ keys: "none", folder: FOLDER_A, fresh: false }),
		);
		const clean = countingDevice(FOLDER_A, [FOLDER_A]);
		await expect(startTill(SHOP_A, clean.device)).resolves.toBe("signed-out");
		expect(clean.asked).not.toHaveBeenCalled();
	});

	// error guessing: a build whose API address is no address (the client cannot be made)
	it.each(["not an address", "ftp//x", " "])(
		"draws that it failed, not the loading line for ever, when the client cannot be made (API address %j)",
		async (supabaseUrl) => {
			const onKeysSettled = vi.fn();
			const unhandled = vi.fn();
			process.on("unhandledRejection", unhandled);
			try {
				render(
					<SessionProvider
						environment={{ ...SHOP_A, supabaseUrl }}
						device={deviceOf(FOLDER_A, [FOLDER_A])}
						loading={<p data-testid="till">loading</p>}
						failed={<p data-testid="till">failed</p>}
						onKeysSettled={onKeysSettled}
					>
						<Probe />
					</SessionProvider>,
				);
				await waitFor(() =>
					expect(screen.getByTestId("till")).toHaveTextContent("failed"),
				);
				// the keys of before were settled all the same, so the worker may keep the shell
				expect(onKeysSettled).toHaveBeenCalledTimes(1);
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(unhandled).not.toHaveBeenCalled();
			} finally {
				process.off("unhandledRejection", unhandled);
			}
		},
	);

	it("a client that is given is used as it is: nothing is settled and nothing is said", async () => {
		const onKeysSettled = vi.fn();
		saveSignInOfBefore(systemKeys("p1"), "p1", "user-a", "Nhân viên A");
		const saved = { ...window.localStorage };
		render(
			<SessionProvider
				environment={SHOP_A}
				client={createCounterClient(SHOP_A)}
				onKeysSettled={onKeysSettled}
			>
				<Probe />
			</SessionProvider>,
		);
		await waitFor(() =>
			expect(screen.getByTestId("till")).toHaveTextContent("signed-out"),
		);
		expect(onKeysSettled).not.toHaveBeenCalled();
		expect({ ...window.localStorage }).toEqual(saved);
	});
});

describe("a saved value that is not this counter's (security)", () => {
	it("a member forged under this counter's name for another brand reads as signed out", async () => {
		const keys = counterKeys("p1", "brand-2");
		window.localStorage.setItem(keys.auth, sessionOf("p1", "user-a"));
		window.localStorage.setItem(
			keys.member,
			memberValue(
				{ systemId: "p1", brand: "brand-1" },
				memberOf("Nhân viên A"),
				"user-a",
			),
		);
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_B])),
		).resolves.toBe("signed-out");
	});

	it("a member of before copied under this counter's name, with no system and no brand, reads as signed out", async () => {
		const keys = counterKeys("p1", "brand-2");
		window.localStorage.setItem(keys.auth, sessionOf("p1", "user-a"));
		window.localStorage.setItem(
			keys.member,
			JSON.stringify({ member: memberOf("Nhân viên A"), userId: "user-a" }),
		);
		await expect(
			startTill(SHOP_B, deviceOf(FOLDER_B, [FOLDER_B])),
		).resolves.toBe("signed-out");
	});

	it("two systems that both left their id out: a session of the other system's Auth reads as signed out", async () => {
		// both builds name their storage "default" and their brand "brand-1": the names are the same
		const first = environmentOf("p1", "brand-1", "default");
		const second = environmentOf("p2", "brand-1", "default");
		saveSignIn(first, "p1", "user-a", "Nhân viên A");
		await expect(
			startTill(second, deviceOf(FOLDER_B, [FOLDER_A, FOLDER_B])),
		).resolves.toBe("signed-out");
		await expect(
			startTill(first, deviceOf(FOLDER_A, [FOLDER_A, FOLDER_B])),
		).resolves.toBe("signed in: Nhân viên A");
		expect(sent).not.toHaveBeenCalled();
	});

	it("a member saved for another person than the session's reads as signed out", async () => {
		const keys = counterKeys("p1", "brand-1");
		window.localStorage.setItem(keys.auth, sessionOf("p1", "user-b"));
		window.localStorage.setItem(
			keys.member,
			memberValue(
				{ systemId: "p1", brand: "brand-1" },
				memberOf("Nhân viên A"),
				"user-a",
			),
		);
		await expect(
			startTill(SHOP_A, deviceOf(FOLDER_A, [FOLDER_A])),
		).resolves.toBe("signed-out");
	});
});
