import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import type { MessageKey } from "../../i18n";
import { useReadyTenantScope } from "../../state/tenant-scope";
import { useSettingsSourceState } from "../settings-source-context";
import { type SettingsWriteCode, writeCodeOf } from "../source";
import type { OrderingSource } from "./source";

export const ORDERING_QUERY_ROOT = "ordering";

export type OrderingRead =
	| "brands"
	| "menu"
	| "settings"
	| "closures"
	| "storeItems"
	| "tables"
	| "qrLinks";

export function orderingQueryKey(
	tenantId: string,
	read: OrderingRead,
	...parts: readonly string[]
) {
	return [ORDERING_QUERY_ROOT, tenantId, read, ...parts] as const;
}

export async function invalidateOrdering(
	queryClient: QueryClient,
	tenantId: string,
	reads: readonly OrderingRead[],
): Promise<void> {
	await queryClient.invalidateQueries({
		predicate: (query) =>
			query.queryKey[0] === ORDERING_QUERY_ROOT &&
			query.queryKey[1] === tenantId &&
			reads.includes(query.queryKey[2] as OrderingRead),
	});
}

export type OrderingSourceState =
	| { readonly status: "loading" }
	| { readonly status: "failed" }
	| { readonly status: "unavailable" }
	| { readonly status: "ready"; readonly source: OrderingSource };

/** The ordering source: unavailable in the demo, which has no online menu or tables. */
export function useOrderingSource(): OrderingSourceState {
	const state = useSettingsSourceState();
	if (state.status === "loading") return { status: "loading" };
	if (state.status === "failed") return { status: "failed" };
	const ordering = state.ordering;
	return ordering === undefined || ordering === null
		? { status: "unavailable" }
		: { status: "ready", source: ordering };
}

function useOrderingRead<T>(
	read: OrderingRead,
	parts: readonly string[],
	load: (source: OrderingSource, tenantId: string) => Promise<T>,
	enabled = true,
) {
	const state = useOrderingSource();
	const { tenant } = useReadyTenantScope();
	const source = state.status === "ready" ? state.source : null;
	return useQuery({
		queryKey: orderingQueryKey(tenant.id, read, ...parts),
		queryFn: () => {
			if (source === null) throw new Error("ordering source not ready");
			return load(source, tenant.id);
		},
		enabled: source !== null && enabled,
	});
}

export function useOrderingBrands() {
	return useOrderingRead("brands", [], (source, tenantId) =>
		source.brands(tenantId),
	);
}

export function useOnlineMenu(brandId: string | null) {
	return useOrderingRead(
		"menu",
		[brandId ?? ""],
		(source, tenantId) => source.menu(tenantId, brandId ?? ""),
		brandId !== null,
	);
}

export function useStoreSettings(storeId: string | null) {
	return useOrderingRead(
		"settings",
		[storeId ?? ""],
		(source) => source.storeSettings(storeId ?? ""),
		storeId !== null,
	);
}

export function useClosures(storeId: string | null) {
	return useOrderingRead(
		"closures",
		[storeId ?? ""],
		(source) => source.closures(storeId ?? ""),
		storeId !== null,
	);
}

export function useStoreItems(storeId: string | null) {
	return useOrderingRead(
		"storeItems",
		[storeId ?? ""],
		(source) => source.storeItems(storeId ?? ""),
		storeId !== null,
	);
}

export function useStoreTables(storeId: string | null) {
	return useOrderingRead(
		"tables",
		[storeId ?? ""],
		(source) => source.tables(storeId ?? ""),
		storeId !== null,
	);
}

/** The table links carry the tokens: read only when the owner opens the cards, never cached beyond the page. */
export function useTableQrLinks(storeId: string | null, enabled: boolean) {
	return useOrderingRead(
		"qrLinks",
		[storeId ?? ""],
		(source) => source.tableQrLinks(storeId ?? ""),
		storeId !== null && enabled,
	);
}

export const ORDERING_ERROR_KEYS: Readonly<
	Record<SettingsWriteCode, MessageKey>
> = {
	forbidden: "settings.ordering.error.forbidden",
	duplicate: "settings.ordering.error.duplicate",
	invalid: "settings.ordering.error.invalid",
	frozen: "settings.ordering.error.invalid",
	network: "settings.ordering.error.network",
};

export type ActionOutcome<Result> =
	| { readonly ok: true; readonly value: Result }
	| { readonly ok: false };

export interface OrderingAction<Args, Result> {
	readonly run: (args: Args) => Promise<ActionOutcome<Result>>;
	readonly busy: boolean;
	readonly errorCode: SettingsWriteCode | null;
	readonly errorKey: MessageKey | null;
	readonly done: boolean;
	readonly reset: () => void;
}

/**
 * One write of the ordering pages: runs it on the live source, refreshes the reads it touches, and keeps the
 * outcome (busy, the refusal in words, done) for the control that started it.
 */
export function useOrderingAction<Args, Result>(
	write: (
		source: OrderingSource,
		tenantId: string,
		args: Args,
	) => Promise<Result>,
	touches: readonly OrderingRead[],
	errorKeyOf: (
		code: SettingsWriteCode,
		error: unknown,
	) => MessageKey | null = () => null,
): OrderingAction<Args, Result> {
	const state = useOrderingSource();
	const { tenant } = useReadyTenantScope();
	const queryClient = useQueryClient();
	const [failure, setFailure] = useState<{
		code: SettingsWriteCode;
		key: MessageKey;
	} | null>(null);
	const mutation = useMutation<Result, unknown, Args>({
		mutationFn: async (args) => {
			if (state.status !== "ready")
				throw new Error("ordering source not ready");
			return write(state.source, tenant.id, args);
		},
		onSettled: () => invalidateOrdering(queryClient, tenant.id, touches),
	});
	return {
		busy: mutation.isPending,
		errorCode: failure?.code ?? null,
		errorKey: failure?.key ?? null,
		done: mutation.isSuccess,
		reset: () => {
			setFailure(null);
			mutation.reset();
		},
		run: async (args) => {
			setFailure(null);
			try {
				return { ok: true, value: await mutation.mutateAsync(args) };
			} catch (error) {
				const code = writeCodeOf(error);
				setFailure({
					code,
					key: errorKeyOf(code, error) ?? ORDERING_ERROR_KEYS[code],
				});
				return { ok: false };
			}
		},
	};
}
