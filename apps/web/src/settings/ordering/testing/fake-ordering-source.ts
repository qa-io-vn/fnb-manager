import { SettingsWriteError } from "../../source";
import { DEFAULT_STORE_SETTINGS } from "../rules";
import type {
	Closure,
	MenuItem,
	MenuSection,
	OrderingBrand,
	OrderingSource,
	RefreshResult,
	StoreItemAvailability,
	StoreSettings,
	StoreTable,
	TableQrLinks,
} from "../source";

export interface FakeOrderingWorld {
	brands: OrderingBrand[];
	sections: MenuSection[];
	items: MenuItem[];
	settings: Map<string, StoreSettings>;
	closures: Closure[];
	storeItems: StoreItemAvailability[];
	tables: StoreTable[];
	refresh: RefreshResult;
	missing: TableQrLinks["missing"];
	/** the calls made, as `method:argument`, for the tests to read */
	calls: string[];
	/** a method name that answers this refusal once */
	refuse: Map<string, SettingsWriteError>;
}

export type FakeOrdering = OrderingSource & { world: FakeOrderingWorld };

let counter = 0;
function nextId(): string {
	counter += 1;
	return `99999999-9999-4999-8999-${String(counter).padStart(12, "0")}`;
}

/** An in-memory ordering source for component tests: it applies writes and records each call. */
export function createFakeOrdering(
	seed: Partial<FakeOrderingWorld> = {},
): FakeOrdering {
	const world: FakeOrderingWorld = {
		brands: [],
		sections: [],
		items: [],
		settings: new Map(),
		closures: [],
		storeItems: [],
		tables: [],
		refresh: {
			state: "requested",
			refusal: null,
			requestsToday: 1,
			retryAfter: null,
		},
		missing: null,
		calls: [],
		refuse: new Map(),
		...seed,
	};
	const record = (call: string, method: string) => {
		world.calls.push(call);
		const refusal = world.refuse.get(method);
		if (refusal !== undefined) {
			world.refuse.delete(method);
			throw refusal;
		}
	};
	const token = (table: StoreTable) =>
		`${table.id.slice(0, 8)}${String(table.qrVersion).padStart(14, "0")}`.slice(
			0,
			22,
		);
	return {
		kind: "supabase",
		world,
		async brands() {
			return [...world.brands];
		},
		async menu(_tenantId, brandId) {
			return {
				sections: world.sections.filter(
					(section) => section.brandId === brandId,
				),
				items: world.items.filter((item) => item.brandId === brandId),
			};
		},
		async seedMenu(brandId) {
			record(`seedMenu:${brandId}`, "seedMenu");
			return {
				sectionsCreated: 1,
				itemsCreated: 2,
				itemsRestricted: 1,
				menuVersion: 3,
			};
		},
		async addSection(_tenantId, brandId, change) {
			record(`addSection:${change.name}`, "addSection");
			world.sections.push({
				id: nextId(),
				brandId,
				sourceItemTypeExternalId: null,
				...change,
			});
		},
		async updateSection(sectionId, change) {
			record(`updateSection:${change.name}`, "updateSection");
			world.sections = world.sections.map((section) =>
				section.id === sectionId ? { ...section, ...change } : section,
			);
		},
		async deleteSection(sectionId) {
			record(`deleteSection:${sectionId}`, "deleteSection");
			world.sections = world.sections.filter(
				(section) => section.id !== sectionId,
			);
		},
		async updateItem(itemId, change) {
			record(`updateItem:${itemId}:${change.visible}`, "updateItem");
			world.items = world.items.map((item) =>
				item.id === itemId ? { ...item, ...change } : item,
			);
		},
		async uploadPhoto(tenantId, brandId, itemId) {
			record(`uploadPhoto:${itemId}`, "uploadPhoto");
			const path = `${tenantId}/${brandId}/${nextId()}.webp`;
			world.items = world.items.map((item) =>
				item.id === itemId ? { ...item, photoPath: path } : item,
			);
			return path;
		},
		async removePhoto(itemId) {
			record(`removePhoto:${itemId}`, "removePhoto");
			world.items = world.items.map((item) =>
				item.id === itemId ? { ...item, photoPath: null } : item,
			);
		},
		photoUrl(path) {
			return `https://storage.example.com/menu-photos/${path}`;
		},
		async storeSettings(storeId) {
			return (
				world.settings.get(storeId) ?? {
					storeId,
					exists: false,
					pausedUntil: null,
					pausedReason: null,
					...DEFAULT_STORE_SETTINGS,
				}
			);
		},
		async saveStoreSettings(_tenantId, storeId, change, exists) {
			record(
				`saveStoreSettings:${storeId}:${exists ? "update" : "insert"}`,
				"saveStoreSettings",
			);
			const previous = world.settings.get(storeId);
			world.settings.set(storeId, {
				storeId,
				exists: true,
				pausedUntil: previous?.pausedUntil ?? null,
				pausedReason: previous?.pausedReason ?? null,
				...change,
			});
		},
		async setPause(storeId, minutes, reason) {
			record(`setPause:${storeId}:${minutes}:${reason ?? ""}`, "setPause");
			const pausedUntil =
				minutes === 0
					? null
					: new Date(Date.now() + minutes * 60_000).toISOString();
			const current = await this.storeSettings(storeId);
			world.settings.set(storeId, {
				...current,
				pausedUntil,
				pausedReason: reason,
			});
			return { pausedUntil };
		},
		async closures(storeId) {
			return world.closures.filter((closure) => closure.storeId === storeId);
		},
		async addClosure(_tenantId, storeId, change) {
			record(`addClosure:${change.startsOn}:${change.endsOn}`, "addClosure");
			world.closures.push({ id: nextId(), storeId, ...change });
		},
		async deleteClosure(closureId) {
			record(`deleteClosure:${closureId}`, "deleteClosure");
			world.closures = world.closures.filter(
				(closure) => closure.id !== closureId,
			);
		},
		async storeItems(storeId) {
			return world.storeItems.filter((row) => row.storeId === storeId);
		},
		async setOffered(_tenantId, change) {
			record(
				`setOffered:${change.itemExternalId}:${change.offered}:${change.existingId === null ? "insert" : "update"}`,
				"setOffered",
			);
			if (change.existingId === null) {
				world.storeItems.push({
					id: nextId(),
					storeId: change.storeId,
					posAccountId: change.posAccountId,
					itemExternalId: change.itemExternalId,
					offered: change.offered,
					soldOutUntil: null,
					priceCheckSince: null,
				});
			} else {
				world.storeItems = world.storeItems.map((row) =>
					row.id === change.existingId
						? { ...row, offered: change.offered }
						: row,
				);
			}
		},
		async requestCatalogueRefresh(posAccountId) {
			record(
				`requestCatalogueRefresh:${posAccountId}`,
				"requestCatalogueRefresh",
			);
			return world.refresh;
		},
		async tables(storeId) {
			return world.tables.filter((table) => table.storeId === storeId);
		},
		async addTable(_tenantId, storeId, change) {
			record(`addTable:${change.label}`, "addTable");
			world.tables.push({
				id: nextId(),
				storeId,
				qrVersion: 1,
				qrIssuedAt: null,
				...change,
			});
		},
		async updateTable(tableId, change) {
			record(`updateTable:${change.label}:${change.active}`, "updateTable");
			world.tables = world.tables.map((table) =>
				table.id === tableId ? { ...table, ...change } : table,
			);
		},
		async tableQrLinks(storeId) {
			record(`tableQrLinks:${storeId}`, "tableQrLinks");
			return {
				storeCode: world.missing === "store_code" ? null : "sa-1",
				miniAppId:
					world.missing === "customer_mini_app" ? null : "synthetic-app",
				missing: world.missing,
				tables: world.tables
					.filter((table) => table.storeId === storeId && table.active)
					.map((table) => ({
						id: table.id,
						label: table.label,
						area: table.area,
						sortOrder: table.sortOrder,
						qrVersion: table.qrVersion,
						token: token(table),
						link:
							world.missing === null
								? `https://zalo.me/s/synthetic-app/?store=sa-1&src=table&t=${token(table)}`
								: null,
					})),
			};
		},
		async rotateTableQr(tableId) {
			record(`rotateTableQr:${tableId}`, "rotateTableQr");
			world.tables = world.tables.map((table) =>
				table.id === tableId
					? { ...table, qrVersion: table.qrVersion + 1 }
					: table,
			);
			const table = world.tables.find((candidate) => candidate.id === tableId);
			if (table === undefined) throw new SettingsWriteError("forbidden");
			return {
				id: table.id,
				qrVersion: table.qrVersion,
				token: token(table),
				link: null,
			};
		},
	};
}
