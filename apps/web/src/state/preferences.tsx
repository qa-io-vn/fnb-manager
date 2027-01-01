import { isNamedPreset, type NamedPreset } from "@fnb/reports";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
	useState,
} from "react";
import { isLanguage, type Language } from "../i18n";
import { type IsoDate, isIsoDate, todayIn } from "../lib/business-dates";
import { type CsvDialect, DEFAULT_CSV_DIALECT, isCsvDialect } from "../lib/csv";
import { defaultPeriod, type Period, parsePeriod } from "../lib/period";
import { readStoredJson, writeStoredJson } from "../lib/storage";
import { DEFAULT_SYSTEM_ID, type SystemEntry } from "../lib/systems";

/** v2 keeps the tenant and stores per system (scopes); v1 is read once into the first system's scope (preferences-migration.ts) */
export const PREFERENCES_KEY = "fnb.preferences.v2";
export const PREFERENCES_V1_KEY = "fnb.preferences.v1";
/** the scope of the demo build, which has no system */
export const DEMO_SCOPE = "demo";
const DEFAULT_TIME_ZONE = "Asia/Ho_Chi_Minh";

export interface SystemScope {
	tenantId: string | null;
	storeIds: string[] | null;
}

export interface Preferences {
	language: Language;
	languageChosen: boolean;
	/** the system the page shows (null until the session provider picks one) */
	activeSystemId: string | null;
	/** each system's tenant and stores; tenantId and storeIds below are the active system's */
	scopes: Record<string, SystemScope>;
	tenantId: string | null;
	storeIds: string[] | null;
	period: Period;
	periodSetOn: IsoDate;
	themePreset: NamedPreset | null;
	csvDialect: CsvDialect;
}

function localToday(now: Date): IsoDate {
	return todayIn(DEFAULT_TIME_ZONE, now);
}

export function defaultPreferences(now: Date = new Date()): Preferences {
	const today = localToday(now);
	return {
		language: "vi",
		languageChosen: false,
		activeSystemId: null,
		scopes: {},
		tenantId: null,
		storeIds: null,
		period: defaultPeriod(today),
		periodSetOn: today,
		themePreset: null,
		csvDialect: DEFAULT_CSV_DIALECT,
	};
}

function isStringArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((entry) => typeof entry === "string")
	);
}

const LANGUAGE_SAVED_WITHOUT_CHOICE: Language = "vi";

export function chosenLanguageOf(
	stored: Readonly<Record<string, unknown>>,
): Language | null {
	if (!isLanguage(stored.language)) return null;
	if (stored.languageChosen === true) return stored.language;
	return stored.language === LANGUAGE_SAVED_WITHOUT_CHOICE
		? null
		: stored.language;
}

function parseScope(value: unknown): SystemScope | null {
	if (typeof value !== "object" || value === null) return null;
	const stored = value as Record<string, unknown>;
	return {
		tenantId: typeof stored.tenantId === "string" ? stored.tenantId : null,
		storeIds: isStringArray(stored.storeIds) ? stored.storeIds : null,
	};
}

const SCOPE_ID = /^[a-z0-9-]{1,16}$/;

function parseScopes(value: unknown): Record<string, SystemScope> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return {};
	const scopes: Record<string, SystemScope> = {};
	for (const [id, scope] of Object.entries(value)) {
		const parsed = SCOPE_ID.test(id) ? parseScope(scope) : null;
		if (parsed !== null) scopes[id] = parsed;
	}
	return scopes;
}

export function scopeKeyOf(preferences: Pick<Preferences, "activeSystemId">) {
	return preferences.activeSystemId ?? DEMO_SCOPE;
}

/** v2 as stored: the shared fields, the active system and the scopes; tenantId and storeIds come from the scope. */
export function parsePreferencesV2(
	value: unknown,
): Partial<Preferences> | undefined {
	const parsed = parsePreferences(value);
	if (parsed === undefined) return undefined;
	const stored = value as Record<string, unknown>;
	delete parsed.tenantId;
	delete parsed.storeIds;
	const activeSystemId =
		typeof stored.activeSystemId === "string" &&
		SCOPE_ID.test(stored.activeSystemId)
			? stored.activeSystemId
			: null;
	const scopes = parseScopes(stored.scopes);
	const scope = scopes[activeSystemId ?? DEMO_SCOPE];
	return {
		...parsed,
		activeSystemId,
		scopes,
		tenantId: scope?.tenantId ?? null,
		storeIds: scope?.storeIds ?? null,
	};
}

/** v1 (one tenant and its stores, no system) and the shared fields of v2 */
export function parsePreferences(
	value: unknown,
): Partial<Preferences> | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const stored = value as Record<string, unknown>;
	const parsed: Partial<Preferences> = {};
	const chosen = chosenLanguageOf(stored);
	if (chosen !== null) {
		parsed.language = chosen;
		parsed.languageChosen = true;
	}
	if (typeof stored.tenantId === "string") parsed.tenantId = stored.tenantId;
	if (stored.storeIds === null || isStringArray(stored.storeIds)) {
		parsed.storeIds = stored.storeIds;
	}
	const period = parsePeriod(stored.period);
	if (period) parsed.period = period;
	if (isIsoDate(stored.periodSetOn)) parsed.periodSetOn = stored.periodSetOn;
	if (
		typeof stored.themePreset === "string" &&
		isNamedPreset(stored.themePreset)
	) {
		parsed.themePreset = stored.themePreset;
	}
	if (isCsvDialect(stored.csvDialect)) parsed.csvDialect = stored.csvDialect;
	return parsed;
}

export function reanchoredToday(
	preferences: Preferences,
	now: Date,
): Preferences {
	const today = localToday(now);
	if (preferences.periodSetOn === today) return preferences;
	return {
		...preferences,
		period: { ...preferences.period, anchor: today },
		periodSetOn: today,
	};
}

export function storedPreferencesOf(
	preferences: Preferences,
): Record<string, unknown> {
	const { language, languageChosen, tenantId, storeIds, ...rest } = preferences;
	const scopes = withScope(rest.scopes, scopeKeyOf(preferences), {
		tenantId,
		storeIds,
	});
	const stored = { ...rest, scopes };
	return languageChosen ? { ...stored, language, languageChosen } : stored;
}

/** the scopes with one system's tenant and stores; a system with nothing chosen keeps no entry */
function withScope(
	scopes: Record<string, SystemScope>,
	key: string,
	scope: SystemScope,
): Record<string, SystemScope> {
	if (scope.tenantId === null && scope.storeIds === null && !(key in scopes))
		return scopes;
	return { ...scopes, [key]: scope };
}

export function withDefaultLanguage(
	preferences: Preferences,
	language: Language,
): Preferences {
	if (preferences.languageChosen || preferences.language === language) {
		return preferences;
	}
	return { ...preferences, language };
}

/** The preferences after a switch of system: the old system's scope saved, the new one's tenant and stores loaded. */
export function withActiveSystem(
	preferences: Preferences,
	systemId: string | null | undefined,
): Preferences {
	if (systemId === undefined || systemId === preferences.activeSystemId)
		return preferences;
	const scopes = withScope(preferences.scopes, scopeKeyOf(preferences), {
		tenantId: preferences.tenantId,
		storeIds: preferences.storeIds,
	});
	const scope = scopes[systemId ?? DEMO_SCOPE];
	return {
		...preferences,
		activeSystemId: systemId,
		scopes,
		tenantId: scope?.tenantId ?? null,
		storeIds: scope?.storeIds ?? null,
	};
}

function withoutSystem(change: Partial<Preferences>): Partial<Preferences> {
	const { activeSystemId: _system, scopes: _scopes, ...rest } = change;
	return rest;
}

/**
 * True on a device whose preferences were last saved by the page of one system (the active system is `default`),
 * when this build lists that project under an id of its own (the legacy entry). main.tsx then carries the saved
 * tenant and stores over to that entry before the first render (preferences-migration.ts).
 */
export function savedByTheSingleSystem(
	systems: readonly Pick<SystemEntry, "id" | "legacy">[],
): boolean {
	if (
		!systems.some((system) => system.legacy) ||
		systems.some((system) => system.id === DEFAULT_SYSTEM_ID)
	)
		return false;
	return (
		readStoredJson(
			PREFERENCES_KEY,
			(value) =>
				(value as { activeSystemId?: unknown } | null)?.activeSystemId ===
				DEFAULT_SYSTEM_ID,
		) === true
	);
}

export function loadPreferences(now: Date = new Date()): Preferences {
	return reanchoredToday(
		{
			...defaultPreferences(now),
			periodSetOn: "",
			...readStoredJson(PREFERENCES_KEY, parsePreferencesV2),
		},
		now,
	);
}

interface PreferencesContextValue {
	preferences: Preferences;
	update: (change: Partial<Preferences>) => void;
	adoptDefaultLanguage: (language: Language) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({
	children,
	initial,
}: {
	children: ReactNode;
	initial?: Preferences;
}) {
	const [preferences, setPreferences] = useState<Preferences>(
		() => initial ?? loadPreferences(),
	);
	const update = useCallback((change: Partial<Preferences>) => {
		setPreferences((previous) => {
			const next = {
				...withActiveSystem(previous, change.activeSystemId),
				...withoutSystem(change),
				...(change.language ? { languageChosen: true } : {}),
				...(change.period ? { periodSetOn: localToday(new Date()) } : {}),
			};
			writeStoredJson(PREFERENCES_KEY, storedPreferencesOf(next));
			return next;
		});
	}, []);
	const adoptDefaultLanguage = useCallback((language: Language) => {
		setPreferences((previous) => withDefaultLanguage(previous, language));
	}, []);
	const value = useMemo(
		() => ({ preferences, update, adoptDefaultLanguage }),
		[preferences, update, adoptDefaultLanguage],
	);
	return (
		<PreferencesContext.Provider value={value}>
			{children}
		</PreferencesContext.Provider>
	);
}

export function usePreferences(): PreferencesContextValue {
	const value = useContext(PreferencesContext);
	if (value === null) throw new Error("PreferencesProvider is missing");
	return value;
}
