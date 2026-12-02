/**
 * Whether the counter's roster row offers its lock, new-code or unlock action to the signed-in member: never on one's
 * own row, and a manager row only to an owner (#351: the server refuses everyone else with 42501 owner_only, and a
 * pairing code for a manager row would pair whoever types it as that manager).
 */
export function rosterRowActionable(
	row: { readonly role: string; readonly user_id: string | null },
	member: { readonly role: string },
	userId: string,
): boolean {
	if (row.user_id === userId) return false;
	return row.role !== "manager" || member.role === "owner";
}
