export interface BuildEnv {
	readonly VITE_SYSTEMS?: string | undefined;
	readonly VITE_SUPABASE_URL?: string | undefined;
	readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string | undefined;
}
export interface BuildSystem {
	readonly url: string;
	readonly publishableKey: string;
	readonly defaultTenantId: string | null;
}
export declare function isPublishableKey(key: unknown): boolean;
export declare function buildSystems(env: BuildEnv): BuildSystem[];
export declare function legacySystem(env: BuildEnv): {
	readonly listed: number;
	readonly single: boolean;
	readonly index: number | null;
	readonly keyDiffers: boolean;
};
export declare function systemsReport(env: BuildEnv): {
	readonly warning: boolean;
	readonly line: string;
};
