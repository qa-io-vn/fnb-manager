import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import {
	forgetEveryStoredSession,
	forgetStoredSession,
	type SystemClientLoader,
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

function isRecovering(
	event: AuthChangeEvent,
	session: Session | null,
	previous: SessionState,
): boolean {
	return (
		event === "PASSWORD_RECOVERY" || (previous.recovering && session !== null)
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
			this.set(id, nextSessionState(this.slot(id), event, session, byUser));
		});
		void client.auth.getSession().then(({ data }) => {
			this.noteUser(id, data.session);
			if (this.slot(id).status === "loading") {
				this.set(id, stateOf(data.session, false));
			}
		});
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
	 * verifier on this device, fails here and signs nobody in (security S2).
	 */
	async exchange(id: string, code: string): Promise<boolean> {
		const client = await this.ensure(id);
		if (!client) return false;
		const { error } = await client.auth.exchangeCodeForSession(code);
		return error === null;
	}

	finishRecovery(id: string): void {
		this.set(id, { recovering: false });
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
