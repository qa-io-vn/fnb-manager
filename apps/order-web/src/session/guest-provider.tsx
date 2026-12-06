import {
	type Failure,
	failureOf,
	type Load,
	type PlatformStorage,
} from "@fnb/ordering";
import { createRestClient, RestError } from "@fnb/zalo-mini";
import { type CustomerLegal, readCustomerLegal } from "@fnb/zalo-mini/loyalty";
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
import type { OrderWebEnvironment } from "../env";
import { clearBrandData } from "../storage";
import {
	canProve,
	DELIVERY_WANT,
	DEVICE_KEY,
	type GateWant,
	type GuestMode,
	type GuestSession,
	type GuestTable,
	type MintResult,
	mintGuestSession,
	nextStep,
	readStoredSession,
	refreshGuestSession,
	SESSION_KEY,
	storedDevice,
	storeSession,
} from "./guest-session";

// The guest's session as the page lives it (ADR-086): idle until a store is chosen; connecting while the kept session
// is refreshed or the gate (delivery, or table with a card's token) is passed; ready with a session; refused (the gate is closed for this store now:
// not taking deliveries, the mode not offered, the store unknown, the device blocked); later (a limit); failed (the
// network or the server); forgotten (the guest cleared this device's data: nothing is minted again until they ask).

export type GuestState =
	| { readonly status: "idle" }
	| { readonly status: "connecting" }
	| { readonly status: "ready"; readonly session: GuestSession }
	| {
			readonly status: "refused";
			readonly refusal: string;
			readonly ordering: Readonly<Record<string, unknown>> | null;
	  }
	| {
			readonly status: "later";
			readonly refusal: string;
			readonly retryAt: number;
	  }
	| { readonly status: "failed"; readonly reason: "network" | "server" }
	| { readonly status: "forgotten"; readonly outcome: ForgetOutcome };

export type ForgetOutcome =
	| {
			readonly server: "done";
			readonly blanked: number;
			readonly waiting: number;
	  }
	/** there was no session to ask the shop with: only this device was cleared */
	| { readonly server: "none" }
	| { readonly server: "failed" };

export interface GuestValue {
	readonly state: GuestState;
	readonly store: string | null;
	/** the build's mode: the gate it passes */
	readonly mode: GuestMode;
	/** a table guest's table (its token and the server's names) while the session is ready */
	readonly table: GuestTable | null;
	/**
	 * opens the session for a store (the kept one when it still holds, else through the gate); a table build passes
	 * the table gate with the token of a card scanned now, and without one only re-opens a kept session whose gate holds
	 * (refused gate_expired otherwise: "Quét lại mã QR trên bàn")
	 */
	connect(store: string, tableToken?: string | null): void;
	/**
	 * passes the gate again with the session as proof (after gate_expired); answers whether it is open again. A table
	 * guest cannot: the table's card must be scanned again (false)
	 */
	regate(): Promise<boolean>;
	/** tries the last connection again */
	retry(): void;
	/** a failed data call: the failure to tell, and a refresh where the token ended */
	recover(error: unknown): Failure;
	readonly legal: Load<CustomerLegal>;
	reloadLegal(): void;
	/** "Xoá dữ liệu trên máy này": the shop forgets the contacts, the session ends, every key of the brand goes */
	forget(): Promise<ForgetOutcome>;
	/** counts each forget, so the ordering state below starts afresh */
	readonly generation: number;
}

const GuestContext = createContext<GuestValue | null>(null);

export function useGuest(): GuestValue {
	const value = useContext(GuestContext);
	if (value === null) throw new Error("useGuest needs a GuestProvider");
	return value;
}

function mintState(
	result: Exclude<MintResult, { kind: "ok" }>,
	now: number,
): GuestState {
	switch (result.kind) {
		case "refused":
			return {
				status: "refused",
				refusal: result.refusal,
				ordering: result.ordering,
			};
		case "later":
			return {
				status: "later",
				refusal: result.refusal,
				retryAt: now + result.retryAfterSeconds * 1000,
			};
		case "failed":
			return { status: "failed", reason: result.reason };
	}
}

/** a table guest without a fresh gate and no card scanned now: "Quét lại mã QR trên bàn" */
const RESCAN: GuestState = {
	status: "refused",
	refusal: "gate_expired",
	ordering: null,
};

const browserFetch: typeof fetch = (input, init) => fetch(input, init);
const sincePageOpened = (): number =>
	typeof performance === "undefined" ? 0 : performance.now();

export function GuestProvider({
	brand,
	mode = "delivery",
	environment,
	storage,
	children,
	now = Date.now,
	send = browserFetch,
	pageStart = sincePageOpened,
}: {
	readonly brand: string;
	/** the gate this build passes (its entry mode) */
	readonly mode?: GuestMode;
	readonly environment: OrderWebEnvironment;
	/** the brand's localStorage (prefixed) */
	readonly storage: PlatformStorage;
	readonly children: ReactNode;
	readonly now?: () => number;
	readonly send?: typeof fetch;
	/** ms since the page opened (sent as elapsed_ms) */
	readonly pageStart?: () => number;
}) {
	const [state, setState] = useState<GuestState>({ status: "idle" });
	const [store, setStore] = useState<string | null>(null);
	const [generation, setGeneration] = useState(0);
	const busy = useRef<Promise<GuestState> | null>(null);
	const lastToken = useRef<string | null>(null);
	const wantOf = useCallback(
		(token: string | null): GateWant =>
			mode === "table" ? { mode: "table", token } : DELIVERY_WANT,
		[mode],
	);
	const live = useRef(true);
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);

	const settle = useCallback((next: GuestState) => {
		if (live.current) setState(next);
		return next;
	}, []);

	/** passes the gate (with the kept session as proof when it can prove the guest) */
	const gate = useCallback(
		async (
			code: string,
			kept: GuestSession | null,
			want: GateWant,
		): Promise<GuestState> => {
			if (want.mode === "table" && want.token === null) return RESCAN;
			let proof = kept;
			if (proof !== null && !canProve(proof, now())) {
				const refreshed = await refreshGuestSession(
					environment.supabaseUrl,
					environment.publishableKey,
					proof.refreshToken,
					send,
				);
				proof =
					refreshed.kind === "ok"
						? {
								...proof,
								accessToken: refreshed.accessToken,
								refreshToken: refreshed.refreshToken,
								expiresAt: refreshed.expiresAt,
							}
						: null;
			}
			const result = await mintGuestSession(
				environment.sessionUrl,
				{
					store: code,
					device: storedDevice(storage),
					elapsedMs: pageStart(),
					proof: proof?.accessToken ?? null,
					tableToken: want.mode === "table" ? want.token : null,
				},
				now,
				send,
			);
			if (result.kind !== "ok") return mintState(result, now());
			storage.setItem(DEVICE_KEY, result.device);
			storeSession(storage, result.session);
			return { status: "ready", session: result.session };
		},
		[environment, storage, now, send, pageStart],
	);

	const open = useCallback(
		async (
			code: string,
			force: boolean,
			token: string | null,
		): Promise<GuestState> => {
			const want = wantOf(token);
			const kept = readStoredSession(storage.getItem(SESSION_KEY));
			const step = force ? "gate" : nextStep(kept, code, now(), want);
			if (step === "rescan") return RESCAN;
			if (step === "use" && kept !== null)
				return { status: "ready", session: kept };
			if (step === "refresh" && kept !== null) {
				const refreshed = await refreshGuestSession(
					environment.supabaseUrl,
					environment.publishableKey,
					kept.refreshToken,
					send,
				);
				if (refreshed.kind === "ok") {
					const session: GuestSession = {
						...kept,
						accessToken: refreshed.accessToken,
						refreshToken: refreshed.refreshToken,
						expiresAt: refreshed.expiresAt,
					};
					storeSession(storage, session);
					return { status: "ready", session };
				}
				if (refreshed.kind === "failed")
					return { status: "failed", reason: "network" };
				// the refresh token ended (24 h after the last gate): a new guest through the gate
				storeSession(storage, null);
				return gate(code, null, want);
			}
			return gate(code, kept, want);
		},
		[storage, now, environment, send, gate, wantOf],
	);

	const run = useCallback(
		(
			code: string,
			force: boolean,
			token: string | null,
		): Promise<GuestState> => {
			if (busy.current !== null) return busy.current;
			setState((previous) =>
				previous.status === "ready" && !force
					? previous
					: { status: "connecting" },
			);
			const work = open(code, force, token)
				.catch((): GuestState => ({ status: "failed", reason: "server" }))
				.then(settle)
				.finally(() => {
					busy.current = null;
				});
			busy.current = work;
			return work;
		},
		[open, settle],
	);

	const connect = useCallback(
		(code: string, tableToken: string | null = null) => {
			setStore(code);
			lastToken.current = tableToken;
			void run(code, false, tableToken);
		},
		[run],
	);

	const retry = useCallback(() => {
		if (store !== null) void run(store, false, lastToken.current);
	}, [store, run]);

	const regate = useCallback(async (): Promise<boolean> => {
		// a table's gate needs its card scanned again: the token kept is never sent through the gate a second time
		if (store === null || mode === "table") return false;
		const next = await run(store, true, null);
		return next.status === "ready";
	}, [store, run, mode]);

	const recover = useCallback(
		(error: unknown): Failure => {
			// an access token that ended while the page was open: refresh it (the kept gate still holds)
			if (error instanceof RestError && error.status === 401 && store !== null)
				void run(store, false, null);
			return failureOf(error);
		},
		[store, run],
	);

	const session = state.status === "ready" ? state.session : null;
	const [legal, setLegal] = useState<Load<CustomerLegal>>({
		status: "loading",
	});
	const [legalAttempt, setLegalAttempt] = useState(0);
	useEffect(() => {
		if (session === null) return;
		void legalAttempt;
		let current = true;
		setLegal((previous) =>
			previous.status === "ready" ? previous : { status: "loading" },
		);
		createRestClient({
			url: environment.supabaseUrl,
			publishableKey: environment.publishableKey,
			accessToken: session.accessToken,
		})
			.rpc("customer_ordering_legal")
			.then(
				(answer) => {
					if (current)
						setLegal({ status: "ready", data: readCustomerLegal(answer) });
				},
				(error: unknown) => {
					if (current)
						setLegal({ status: "failed", failure: failureOf(error) });
				},
			);
		return () => {
			current = false;
		};
	}, [session, environment, legalAttempt]);
	const reloadLegal = useCallback(
		() => setLegalAttempt((count) => count + 1),
		[],
	);

	const forget = useCallback(async (): Promise<ForgetOutcome> => {
		let outcome: ForgetOutcome = { server: "none" };
		if (session !== null) {
			try {
				const answer = (await createRestClient({
					url: environment.supabaseUrl,
					publishableKey: environment.publishableKey,
					accessToken: session.accessToken,
				}).rpc("customer_forget_my_contact")) as Record<string, unknown>;
				outcome = {
					server: "done",
					blanked: typeof answer?.blanked === "number" ? answer.blanked : 0,
					waiting: typeof answer?.waiting === "number" ? answer.waiting : 0,
				};
			} catch {
				outcome = { server: "failed" };
			}
			// signs out at Auth too (the refresh tokens of this session end); a failure changes nothing on the device
			await send(`${environment.supabaseUrl}/auth/v1/logout?scope=local`, {
				method: "POST",
				headers: {
					apikey: environment.publishableKey,
					authorization: `Bearer ${session.accessToken}`,
				},
				credentials: "omit",
				referrerPolicy: "no-referrer",
			}).catch(() => undefined);
		}
		let local: Storage | null = null;
		let tab: Storage | null = null;
		try {
			local = window.localStorage;
			tab = window.sessionStorage;
		} catch {
			// a browser without storage kept nothing
		}
		clearBrandData(brand, [local, tab]);
		setLegal({ status: "loading" });
		setGeneration((count) => count + 1);
		settle({ status: "forgotten", outcome });
		return outcome;
	}, [session, environment, brand, send, settle]);

	const table = session?.table ?? null;
	const value = useMemo<GuestValue>(
		() => ({
			state,
			store,
			mode,
			table,
			connect,
			regate,
			retry,
			recover,
			legal,
			reloadLegal,
			forget,
			generation,
		}),
		[
			state,
			store,
			mode,
			table,
			connect,
			regate,
			retry,
			recover,
			legal,
			reloadLegal,
			forget,
			generation,
		],
	);
	return (
		<GuestContext.Provider value={value}>{children}</GuestContext.Provider>
	);
}
