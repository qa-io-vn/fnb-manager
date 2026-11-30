import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useReducer, useRef } from "react";
import { useReadyTenantScope } from "../../state/tenant-scope";
import { invalidateSettings } from "../queries";
import { useSettingsSourceState } from "../settings-source-context";
import { SettingsWriteError } from "../source";
import { IMPORT_IDLE, type ImportFlowState, importFlow } from "./menu-import";

export interface MenuImportFlow {
	readonly state: ImportFlowState;
	/** opens the confirmation for one store; nothing is sent */
	ask(storeId: string): void;
	/** closes the confirmation (or a failure) without a call; ignored while the call runs */
	cancel(): void;
	/** the one call; a second press while it runs, however fast, sends nothing */
	confirm(): Promise<void>;
}

/**
 * The owner's import of one brand's menu: the flow of `importFlow`, one call of import_menu_from_pos per confirmation,
 * and the tenant's settings read again after every answer (the brand's menu state, the preview), since the import may
 * have run even when its answer was lost.
 */
export function useMenuImport(brandId: string): MenuImportFlow {
	const [state, dispatch] = useReducer(importFlow, IMPORT_IDLE);
	const sourceState = useSettingsSourceState();
	const { tenant } = useReadyTenantScope();
	const queryClient = useQueryClient();
	// a second click lands before the first one's render disables the button: the ref answers it at once
	const running = useRef(false);
	const ask = useCallback(
		(storeId: string) => dispatch({ type: "ask", storeId }),
		[],
	);
	const cancel = useCallback(() => {
		if (!running.current) dispatch({ type: "cancel" });
	}, []);
	const confirm = useCallback(async () => {
		if (running.current) return;
		if (state.step !== "confirming" && state.step !== "failed") return;
		running.current = true;
		const storeId = state.storeId;
		dispatch({ type: "confirm" });
		try {
			if (sourceState.status !== "ready") {
				throw new SettingsWriteError("network");
			}
			const answer = await sourceState.source.importBrandMenu(
				tenant.id,
				brandId,
				storeId,
			);
			dispatch({ type: "answered", answer });
		} catch (error) {
			dispatch({ type: "threw", error });
		} finally {
			running.current = false;
			await invalidateSettings(queryClient, tenant.id);
		}
	}, [brandId, queryClient, sourceState, state, tenant.id]);
	return { state, ask, cancel, confirm };
}
