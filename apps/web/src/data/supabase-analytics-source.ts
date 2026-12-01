import {
	createRpcReportSource,
	type ReportSource,
	type RpcClient,
} from "@fnb/reports";
import type { SupabaseClient } from "@supabase/supabase-js";
import { reportNamesFor } from "./names";
import { namingRpcClient } from "./report-row-names";

export function createSupabaseAnalyticsSource(
	client: SupabaseClient,
): ReportSource {
	const rpc: RpcClient = {
		rpc: (fn, args) => client.rpc(fn, args),
	};
	// the rows carry the names the app shows: catalogue item names, cashier labels, the stores' shown names
	return createRpcReportSource(
		namingRpcClient(rpc, reportNamesFor(client)),
		"supabase",
	);
}
