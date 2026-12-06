import { useOrdering } from "@fnb/ordering";
import { useGuest } from "../session/guest-provider";

/** The table's name as the server gave it: the ordering data's (customer_table), else the gate's. */
export function useTableLabel(): string | null {
	const { table } = useOrdering();
	const guest = useGuest();
	if (table?.state === "ok") return table.label;
	return guest.table?.label ?? null;
}
