import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import {
	forgetEveryStoredSession,
	forgetStoredSession,
	type SystemClientLoader,
	tokenClaim,
} from "../lib/supabase";
import type { SystemEntry } from "../lib/systems";

export type SessionStatus = "loading" | "signed-out" | "signed-in";

export interface SessionState {
	status: SessionStatus;
	session: Session | null;
	recovering: boolean;
	expired: boolean;
}

export interface SystemSlot extends SessionState {
	readonly client: SupabaseClient | null;
	readonly clientFailed: boolean;
	/** the client has been asked for (the active system, or one the switcher opened) */
	readonly loaded: boolean;
}

/** How long a recovery link lets its session set a new password without the current one. */
export const RECOVERY_LIMIT_MS = 15 * 60 * 1000;
const RECOVERY_KEY_PREFIX = "fnb.recovery.";

/**
 * The login and the session a state belongs to: the user's id and the access token's `session_id`, which a token
 * refresh keeps and a new sign-in changes. Empty after the slash when the token names no session.
 */
export function loginMark(session: Session): string {
	const token =
		typeof session.access_token === "string" ? session.access_token : "";
	return `${session.user.id}/${tokenClaim(token, "session_id") ?? ""}`;
}

/**
 * A recovery link's session may set a new password without the current one (new-password-page.tsx). That state ends
 * when the password, or anything else of the user, was changed (USER_UPDATED reaches every tab of the browser), and
 * when the session is no longer the one the link made: another login, or a new sign-in of the same login. Events
 * that only repeat the same session (a token refresh, the tab shown again) keep it.
 */
function isRecovering(
	event: AuthChangeEvent,
	session: Session,
	previous: SessionState,
): boolean {
	if (event === "PASSWORD_RECOVERY") return true;
	if (event === "USER_UPDATED" || !previous.recovering) return false;
	return (
		previous.session !== null &&
		loginMark(previous.session) === loginMark(session)
	);
}

export function nextSessionState(
	previous: SessionState,
	event: AuthChangeEvent,
	session: Session | null,
	signingOut: boolean,
): SessionState {
	if (session) {
		return {
			status: "signed-in",
			session,
			recovering: isRecovering(event, session, previous),
			expired: false,
		};
	}
	return {
		status: "signed-out",
		session: null,
		recovering: false,
		expired:
			!signingOut && (previous.status === "signed-in" || previous.expired),
	};
}

export function stateOf(
	session: Session | null,
	recovering: boolean,
): SessionState {
	return session
		? { status: "signed-in", session, recovering, expired: false }
		: {
				status: "signed-out",
				session: null,
				recovering: false,
				expired: false,
			};
}

const NOT_LOADED: SystemSlot = {
	status: "loading",
	session: null,
	recovering: false,
	expired: false,
	client: null,
	clientFailed: false,
	loaded: false,
};

export interface SystemSessionsHooks {
	/** the signed-in user of a system changed (another login, or none): drop that system's cached data */
	onUserChange(systemId: string): void;
}

interface RecoveryMark {
	readonly login: string;
	readonly until: number;
}

function tabStorage(): Storage | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

function readRecoveryMark(id: string): RecoveryMark | null {
	try {
		const value: unknown = JSON.parse(
			tabStorage()?.getItem(`${RECOVERY_KEY_PREFIX}${id}`) ?? "null",
		);
		const mark = value as { login?: unknown; until?: unknown } | null;
		return typeof mark?.login === "string" && typeof mark.until === "number"
			? { login: mark.login, until: mark.until }
			: null;
	} catch {
		return null;
	}
}

function writeRecoveryMark(id: string, mark: RecoveryMark | null): void {
	try {
		const key = `${RECOVERY_KEY_PREFIX}${id}`;
		if (mark === null) tabStorage()?.removeItem(key);
		else tabStorage()?.setItem(key, JSON.stringify(mark));
	} catch {
		return;
	}
}

/**
 * The sessions of every listed system, outside React so it can be tested and shared: one client per system (its own
 * storage key, lib/supabase.ts), loaded on first use; only the active system refreshes its token. A change in one
 * system never touches another's state, storage or cache.
 */
export class SystemSessions {
	private readonly slots = new Map<string, SystemSlot>();
	private readonly loads = new Map<string, Promise<SupabaseClient | null>>();
	private readonly userIds = new Map<string, string | null>();
	private readonly signingOut = new Set<string>();
	private readonly recoveries = new Map<string, RecoveryMark>();
	private readonly recoveryTimers = new Map<
		string,
		ReturnType<typeof setTimeout>
	>();
	private readonly listeners = new Set<() => void>();
	private activeId: string | null = null;
	private version = 0;

	constructor(
		readonly systems: readonly SystemEntry[],
		private readonly loadClient: SystemClientLoader,
		private readonly hooks: SystemSessionsHooks,
	) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getVersion = (): number => this.version;

	system(id: string): SystemEntry | undefined {
		return this.systems.find((system) => system.id === id);
	}

	slot(id: string): SystemSlot {
		return this.slots.get(id) ?? NOT_LOADED;
	}

	private set(id: string, change: Partial<SystemSlot>): void {
		this.slots.set(id, { ...this.slot(id), ...change });
		this.version += 1;
		for (const listener of this.listeners) listener();
	}

	private noteUser(id: string, session: Session | null): void {
		const userId = session?.user.id ?? null;
		const known = this.userIds.has(id);
		const previous = this.userIds.get(id);
		this.userIds.set(id, userId);
		if (known && previous !== userId) this.hooks.onUserChange(id);
	}

	/** Loads a system's client once and follows its session; resolves to the client, or null if it failed. */
	ensure(id: string): Promise<SupabaseClient | null> {
		const pending = this.loads.get(id);
		if (pending) return pending;
		const system = this.system(id);
		if (system === undefined) return Promise.resolve(null);
		this.set(id, { loaded: true });
		const load = this.loadClient(system).then(
			(client) => {
				this.follow(id, client);
				return client;
			},
			() => {
				this.set(id, { ...stateOf(null, false), clientFailed: true });
				return null;
			},
		);
		this.loads.set(id, load);
		return load;
	}

	private follow(id: string, client: SupabaseClient): void {
		this.set(id, { client });
		this.applyRefresh(id, client);
		client.auth.onAuthStateChange((event, session) => {
			this.noteUser(id, session);
			const byUser = this.signingOut.has(id);
			if (session) this.signingOut.delete(id);
			const previous = this.slot(id);
			const next = nextSessionState(previous, event, session, byUser);
			// the page was loaded again inside a recovery: this tab's mark says so, for the same session only
			const restored =
				previous.status === "loading" &&
				event !== "USER_UPDATED" &&
				session !== null &&
				this.restoresRecovery(id, session);
			this.set(
				id,
				this.limitRecovery(id, event, {
					...next,
					recovering: next.recovering || restored,
				}),
			);
		});
		void client.auth.getSession().then(({ data }) => {
			this.noteUser(id, data.session);
			if (this.slot(id).status === "loading") {
				const restored =
					data.session !== null && this.restoresRecovery(id, data.session);
				this.set(
					id,
					this.limitRecovery(id, null, stateOf(data.session, restored)),
				);
			}
		});
	}

	/** This tab's saved mark of a recovery, when it is this session's and its time is not over. */
	private restoresRecovery(id: string, session: Session): boolean {
		const mark = readRecoveryMark(id);
		return (
			mark !== null &&
			mark.login === loginMark(session) &&
			Date.now() < mark.until
		);
	}

	/**
	 * Gives a recovery its time limit (RECOVERY_LIMIT_MS from the link, kept over a reload in this tab's own storage,
	 * which no other tab reads; auth-js sends PASSWORD_RECOVERY to the browser's other open tabs of the same storage key,
	 * so each of them starts its own mark at about the same moment, and the recovery stays inside that browser and session) and ends it when the time is over; the mark and the timer go when the recovery does.
	 */
	private limitRecovery(
		id: string,
		event: AuthChangeEvent | null,
		state: SessionState,
	): SessionState {
		if (!state.recovering || state.session === null) {
			this.forgetRecovery(id);
			return state.recovering ? { ...state, recovering: false } : state;
		}
		const now = Date.now();
		const login = loginMark(state.session);
		const held = this.recoveries.get(id) ?? readRecoveryMark(id);
		const mark =
			event === "PASSWORD_RECOVERY" || held === null || held.login !== login
				? { login, until: now + RECOVERY_LIMIT_MS }
				: held;
		if (now >= mark.until) {
			this.forgetRecovery(id);
			return { ...state, recovering: false };
		}
		if (this.recoveries.get(id) !== mark) {
			this.recoveries.set(id, mark);
			writeRecoveryMark(id, mark);
			clearTimeout(this.recoveryTimers.get(id));
			this.recoveryTimers.set(
				id,
				setTimeout(() => this.finishRecovery(id), mark.until - now),
			);
		}
		return state;
	}

	private forgetRecovery(id: string): void {
		clearTimeout(this.recoveryTimers.get(id));
		this.recoveryTimers.delete(id);
		if (this.recoveries.delete(id) || readRecoveryMark(id) !== null) {
			writeRecoveryMark(id, null);
		}
	}

	/**
	 * Whether a system's recovery still lets a new password be set, asked at the moment of saving: a timer does not
	 * run while the device sleeps, so the clock is read again here, and a recovery whose time is over ends.
	 */
	recoveryOpen(id: string): boolean {
		if (!this.slot(id).recovering) return false;
		const mark = this.recoveries.get(id);
		if (mark !== undefined && Date.now() < mark.until) return true;
		this.finishRecovery(id);
		return false;
	}

	private applyRefresh(id: string, client: SupabaseClient): void {
		if (id === this.activeId) void client.auth.startAutoRefresh();
		else void client.auth.stopAutoRefresh();
	}

	/** Makes a system the active one: its client loads and refreshes; every other client stops refreshing. */
	activate(id: string | null): void {
		if (id === this.activeId) return;
		this.activeId = id;
		for (const system of this.systems) {
			const client = this.slot(system.id).client;
			if (client) this.applyRefresh(system.id, client);
		}
		if (id !== null) void this.ensure(id);
	}

	/**
	 * Hands a `?code=` from the address to the one system it was sent for. A code another system issued, or one with no
	 * verifier on this device, fails here and signs nobody in (security S2); the caller says so on the page.
	 */
	async exchange(
		id: string,
		code: string,
		flowId: string | null = null,
	): Promise<boolean> {
		const client = await this.ensure(id);
		if (!client) return false;
		try {
			// with the id of the reset request the code answers, only that request's verifier is tried and used up
			const { error } =
				flowId === null
					? await client.auth.exchangeCodeForSession(code)
					: await client.auth.exchangeCodeForSession(code, { flowId });
			return error === null;
		} catch {
			return false;
		}
	}

	finishRecovery(id: string): void {
		this.forgetRecovery(id);
		if (this.slot(id).recovering) this.set(id, { recovering: false });
	}

	/** Signs one system out (as before the list: everywhere for that login), and removes its stored session. */
	async signOut(
		id: string,
		scope: "global" | "local" = "global",
	): Promise<void> {
		const system = this.system(id);
		if (system === undefined) return;
		const client = await this.ensure(id);
		this.signingOut.add(id);
		if (client) await client.auth.signOut({ scope });
		forgetStoredSession(system);
		this.hooks.onUserChange(id);
	}

	/** Signs every system out on this device (scope local per client), then clears every `fnb.auth.*` key. */
	async signOutAll(): Promise<void> {
		await Promise.all(
			this.systems.map((system) => this.signOut(system.id, "local")),
		);
		forgetEveryStoredSession();
	}
}
