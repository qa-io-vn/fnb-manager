import { useMemo } from "react";
import { storeNameRewrite, type TextRewrite } from "../data/shown-names";
import { useReadyTenantScope } from "./tenant-scope";

/**
 * Text written before a store was renamed (a sent alert, a digest, a plan) with each renamed store's iPOS name swapped
 * for the name the app shows now (ADR-081). Built from every store the member reads, closed ones too, since the owner
 * may rename a closed store and old text still names it.
 */
export function useStoreNameRewrite(): TextRewrite {
	const { namedStores } = useReadyTenantScope();
	return useMemo(() => storeNameRewrite(namedStores), [namedStores]);
}
