import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { CounterEnvironment } from "../env";
import {
	adoptKeysOfBefore,
	counterKeys,
	DEFAULT_SYSTEM_ID,
	forgetKeysOfBefore,
	forgetSignInOfBefore,
	guardedFetch,
	installedCounterFolders,
	issuerOf,
	type KeyOwner,
	memberValue,
	savedMember,
	tokenIssuer,
} from "./counter-keys";
import {
	callbackOf,
	finishLogin,
	LoginError,
	type Member,
	pairLogin,
	pinLogin,
	type SessionAnswer,
	type SignInMethods,
	signInMethods,
	startLogin,
} from "./zalo-login";

type Owned = Pick<CounterEnvironment, "systemId" | "brand">;

/** Whose counter this build is: its system and its brand, which name its storage and bind what it saves. */
function ownerOf(environment: Owned): KeyOwner {
	return {
		systemId: environment.systemId ?? DEFAULT_SYSTEM_ID,
		brand: environment.brand,
	};
}

/**
 * The keys of this counter (lib/counter-keys.ts): the session, the member and the chosen store, under names of its
 * system and its brand, so another shop's counter on the same origin keeps its own.
 */
export function keysOf(environment: Owned) {
	const owner = ownerOf(environment);
	return counterKeys(owner.systemId, owner.brand);
}

export type Blocked = Extract<
	SessionAnswer,
	{ status: "unpaired" | "notice_required" }
>;

export type AuthState =
	| { readonly phase: "loading" }
	| { readonly phase: "signed-out"; readonly error?: string }
	| {
			readonly phase: "blocked";
			readonly answer: Blocked;
			readonly error?: string;
	  }
	| {
			readonly phase: "signed-in";
			readonly member: Member;
			readonly userId: string;
	  };

export interface SessionValue {
	readonly state: AuthState;
	readonly client: SupabaseClient;
	readonly environment: CounterEnvironment;
	signIn(): Promise<void>;
	/** ADR-087: the email and PIN sign-in; a refusal is thrown as a LoginError for the screen to name */
	signInWithPin(email: string, pin: string): Promise<void>;
	/** ADR-087: the sign-ins this counter offers */
	signInMethods(): Promise<SignInMethods>;
	pair(input: {
		readonly pairingCode: string | null;
		readonly noticeShownAt: string | null;
	}): Promise<void>;
	/** Ends the session on this device; `reason` is shown on the sign-in screen. */
	signOut(reason?: string): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function createCounterClient(
	environment: CounterEnvironment,
): SupabaseClient {
	const keys = keysOf(environment);
	return createClient(environment.supabaseUrl, environment.publishableKey, {
		auth: {
			persistSession: true,
			autoRefreshToken: true,
			detectSessionInUrl: false,
			storageKey: keys.auth,
		},
		global: { fetch: guardedFetch(environment) },
	});
}

/** The device a counter starts on: its storage, the app shells it keeps and the folder the build is served from. */
export interface CounterDevice {
	readonly storage: Storage;
	readonly caches: Pick<CacheStorage, "keys" | "open"> | undefined;
	readonly folder: string;
}

function thisDevice(): CounterDevice {
	let caches: CacheStorage | undefined;
	try {
		caches = globalThis.caches;
	} catch {
		caches = undefined;
	}
	return {
		storage: safeStorage("local"),
		caches,
		folder: import.meta.env.BASE_URL,
	};
}

/**
 * The counter's client, made once the keys of before are settled (lib/counter-keys.ts): a sign-in saved before the
 * names carried the brand is taken over once, and only on a device that shows no other counter of before on the
 * origin, so a till never starts as the member another shop's till saved. The client is made after, because it reads
 * its key at once. `onKeysSettled` is called once that question is answered, whatever the answer and before the client
 * is made: from then on the build's worker may keep its app shell, which is the device's record of the counters that
 * ran here (asked for earlier, a new counter's own worker could put its folder there before the question is read).
 * A sign-in of before that nobody will take over is then removed, without the start waiting for it.
 */
export async function openCounterClient(
	environment: CounterEnvironment,
	device: CounterDevice = thisDevice(),
	onKeysSettled?: () => void,
): Promise<SupabaseClient> {
	const build = {
		...ownerOf(environment),
		issuer: issuerOf(environment.supabaseUrl),
		folder: device.folder,
	};
	// the device is asked once per start, by whichever of the two questions needs it first
	let asked: Promise<readonly string[] | null> | null = null;
	const installed = () => {
		asked ??= installedCounterFolders(device.caches);
		return asked;
	};
	await adoptKeysOfBefore(device.storage, build, installed);
	void forgetKeysOfBefore(device.storage, build, installed);
	onKeysSettled?.();
	return createCounterClient(environment);
}

function readMember(
	storage: Storage,
	environment: CounterEnvironment,
): { member: Member; userId: string } | null {
	const saved = savedMember(
		storage,
		keysOf(environment).member,
		ownerOf(environment),
	);
	return saved === null
		? null
		: { member: saved.member as Member, userId: saved.userId };
}

function safeStorage(kind: "local" | "session"): Storage {
	try {
		return kind === "local" ? window.localStorage : window.sessionStorage;
	} catch {
		const memory = new Map<string, string>();
		return {
			get length() {
				return memory.size;
			},
			clear: () => memory.clear(),
			getItem: (key) => memory.get(key) ?? null,
			key: (index) => [...memory.keys()][index] ?? null,
			removeItem: (key) => void memory.delete(key),
			setItem: (key, value) => void memory.set(key, value),
		};
	}
}

/**
 * The session of the counter. Its client is made after the keys of before are settled, which asks the device's cache
 * storage: `loading` is drawn for that moment (a client given by a test is used as it is), and `failed` when the
 * client cannot be made at all (an API address that is no address), so a build that is set up wrongly says so instead
 * of waiting for ever. `onKeysSettled` is called once, when the keys of before are settled (openCounterClient).
 */
export function SessionProvider({
	environment,
	client: given,
	device,
	loading = null,
	failed = null,
	onKeysSettled,
	children,
}: {
	readonly environment: CounterEnvironment;
	readonly client?: SupabaseClient;
	/** the device the counter starts on; the browser's own when left out */
	readonly device?: CounterDevice;
	readonly loading?: ReactNode;
	readonly failed?: ReactNode;
	readonly onKeysSettled?: (() => void) | undefined;
	readonly children: ReactNode;
}) {
	const [opened, setOpened] = useState<SupabaseClient | "failed" | null>(null);
	// one client per provider: a second run of the effect (React's strict mode) waits for the same one
	const opening = useRef<Promise<SupabaseClient> | null>(null);
	const startedOn = useRef(device);
	const whenSettled = useRef(onKeysSettled);
	useEffect(() => {
		if (given !== undefined) return;
		let live = true;
		opening.current ??= openCounterClient(
			environment,
			startedOn.current,
			whenSettled.current,
		);
		opening.current.then(
			(client) => {
				if (live) setOpened(client);
			},
			() => {
				if (live) setOpened("failed");
			},
		);
		return () => {
			live = false;
		};
	}, [given, environment]);
	const client = given ?? opened;
	if (client === "failed") return <>{failed}</>;
	if (client === null) return <>{loading}</>;
	return (
		<OpenSession environment={environment} client={client}>
			{children}
		</OpenSession>
	);
}

function OpenSession({
	environment,
	client,
	children,
}: {
	readonly environment: CounterEnvironment;
	readonly client: SupabaseClient;
	readonly children: ReactNode;
}) {
	const [state, setState] = useState<AuthState>({ phase: "loading" });
	const started = useRef(false);
	// the email and PIN of a sign-in waiting for the staff notice, kept in memory only until it is accepted
	const pinPending = useRef<{ email: string; pin: string } | null>(null);
	const local = useMemo(() => safeStorage("local"), []);
	const tab = useMemo(() => safeStorage("session"), []);

	const accept = useCallback(
		async (answer: SessionAnswer) => {
			if (answer.status !== "bound") {
				setState({ phase: "blocked", answer });
				return;
			}
			const { data, error } = await client.auth.setSession({
				access_token: answer.access_token,
				refresh_token: answer.refresh_token,
			});
			const userId = data.user?.id ?? data.session?.user.id;
			if (error !== null || userId === undefined) {
				setState({ phase: "signed-out", error: "session" });
				return;
			}
			local.setItem(
				keysOf(environment).member,
				memberValue(ownerOf(environment), answer.member, userId),
			);
			setState({ phase: "signed-in", member: answer.member, userId });
		},
		[client, local, environment],
	);

	useEffect(() => {
		if (started.current) return;
		started.current = true;
		const callback = callbackOf(window.location.search);
		if (callback !== null) {
			window.history.replaceState(
				null,
				"",
				`${window.location.pathname}${window.location.hash}`,
			);
			if ("error" in callback) {
				setState({ phase: "signed-out", error: "denied" });
				return;
			}
			finishLogin(environment, callback, { storage: tab })
				.then(accept)
				.catch((error: unknown) =>
					setState({
						phase: "signed-out",
						error: error instanceof LoginError ? error.code : "failed",
					}),
				);
			return;
		}
		client.auth
			.getSession()
			.then(({ data }) => {
				// the member this counter saved (never another brand's or another system's) for the session its own Auth
				// issued: anything else is signed out
				const stored = readMember(local, environment);
				if (
					data.session !== null &&
					stored !== null &&
					stored.userId === data.session.user.id &&
					tokenIssuer(data.session.access_token) ===
						issuerOf(environment.supabaseUrl)
				) {
					setState({
						phase: "signed-in",
						member: stored.member,
						userId: stored.userId,
					});
				} else {
					setState({ phase: "signed-out" });
				}
			})
			.catch(() => setState({ phase: "signed-out" }));
	}, [accept, client, environment, local, tab]);

	useEffect(() => {
		const { data } = client.auth.onAuthStateChange((event, session) => {
			if (
				event === "SIGNED_OUT" ||
				(event === "TOKEN_REFRESHED" && session === null)
			) {
				setState((current) =>
					current.phase === "signed-in"
						? { phase: "signed-out", error: "expired" }
						: current,
				);
			}
		});
		return () => data.subscription.unsubscribe();
	}, [client]);

	const value = useMemo<SessionValue>(
		() => ({
			state,
			client,
			environment,
			async signIn() {
				const address = await startLogin(environment, {
					location: window.location,
					basePath: import.meta.env.BASE_URL,
					storage: tab,
				});
				window.location.assign(address);
			},
			async signInWithPin(email, pin) {
				const answer = await pinLogin(environment, { email, pin });
				pinPending.current = answer.status === "bound" ? null : { email, pin };
				await accept(answer);
			},
			signInMethods() {
				return signInMethods(environment);
			},
			async pair({ pairingCode, noticeShownAt }) {
				if (state.phase !== "blocked") return;
				const notice =
					noticeShownAt !== null && state.answer.notice !== undefined
						? { version: state.answer.notice.version, shownAt: noticeShownAt }
						: null;
				try {
					const pending = pinPending.current;
					if (state.answer.ticket === undefined) {
						if (pending === null) {
							setState({ phase: "signed-out", error: "expired" });
							return;
						}
						const answer = await pinLogin(environment, { ...pending, notice });
						if (answer.status === "bound") pinPending.current = null;
						await accept(answer);
						return;
					}
					await accept(
						await pairLogin(environment, {
							ticket: state.answer.ticket,
							pairingCode,
							notice,
						}),
					);
				} catch (error) {
					setState({
						phase: "blocked",
						answer: state.answer,
						error: error instanceof LoginError ? error.code : "failed",
					});
				}
			},
			async signOut(reason) {
				pinPending.current = null;
				local.removeItem(keysOf(environment).member);
				// the same person's sign-in of before goes too: signing out leaves no session of theirs on the device
				if (state.phase === "signed-in")
					forgetSignInOfBefore(
						local,
						{
							systemId: ownerOf(environment).systemId,
							issuer: issuerOf(environment.supabaseUrl),
						},
						state.userId,
					);
				try {
					await client.auth.signOut({ scope: "local" });
				} catch {
					// the session is gone on this device either way
				}
				setState(
					reason === undefined
						? { phase: "signed-out" }
						: { phase: "signed-out", error: reason },
				);
			},
		}),
		[state, client, environment, accept, local, tab],
	);

	return (
		<SessionContext.Provider value={value}>{children}</SessionContext.Provider>
	);
}

export function useSession(): SessionValue {
	const value = useContext(SessionContext);
	if (value === null) throw new Error("useSession needs a SessionProvider");
	return value;
}

/** The signed-in member; only for screens behind the sign-in gate. */
export function useMember(): {
	readonly member: Member;
	readonly userId: string;
} {
	const { state } = useSession();
	if (state.phase !== "signed-in")
		throw new Error("useMember needs a signed-in member");
	return { member: state.member, userId: state.userId };
}

export function isManager(member: Member): boolean {
	return member.role === "owner" || member.role === "manager";
}
