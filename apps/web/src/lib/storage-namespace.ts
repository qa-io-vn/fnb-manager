/**
 * The active system's namespace for local data that belongs to one system (data packs, owner notes, export
 * tallies): "" for the system that was the single project before (today's keys), `<id>.` for another listed system,
 * so a pack read from one system is never offered while another is active. The session provider sets it.
 */
let current = "";

export function setStorageNamespace(namespace: string): void {
	current = namespace;
}

export function storageNamespace(): string {
	return current;
}
