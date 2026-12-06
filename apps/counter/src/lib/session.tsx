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
	counterKeys,
	DEFAULT_SYSTEM_ID,
	guardedFetch,
	issuerOf,
	migrateCounterKeys,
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

/** The keys of this counter's system (lib/counter-keys.ts): the session, the member and the chosen store. */
export function keysOf(environment: Pick<CounterEnvironment, "systemId">) {
	return counterKeys(environment.systemId ?? DEFAULT_SYSTEM_ID);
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
	// the keys of before move once to this system's, when the session saved there is this system's
	migrateCounterKeys(
		safeStorage("local"),
		keys,
		issuerOf(environment.supabaseUrl),
	);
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

function readMember(
	storage: Storage,
	key: string,
): { member: Member; userId: string } | null {
	try {
		const raw = storage.getItem(key);
		if (raw === null) return null;
		const value = JSON.parse(raw) as { member?: Member; userId?: string };
		if (value.member === undefined || typeof value.userId !== "string")
			return null;
		return { member: value.member, userId: value.userId };
	} catch {
		return null;
	}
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

export function SessionProvider({
	environment,
	client: given,
	children,
}: {
	readonly environment: CounterEnvironment;
	readonly client?: SupabaseClient;
	readonly children: ReactNode;
}) {
	const client = useMemo(
		() => given ?? createCounterClient(environment),
		[given, environment],
	);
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
				JSON.stringify({ member: answer.member, userId }),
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
				const stored = readMember(local, keysOf(environment).member);
				if (
					data.session !== null &&
					stored !== null &&
					stored.userId === data.session.user.id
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
