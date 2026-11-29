import type { Sql } from "postgres";
import {
	dropImportBrand,
	makeImportBrandTheApp,
	restoreAppBrand,
	type SeededImportBrand,
	type SeededTenant,
	seedImportBrand,
} from "../../test/support/seed";

/**
 * A brand with an empty menu and a POS catalogue to import (ADR-060) as the tenant's staff app brand, with the seeded
 * manager's store scope moved to its one store: what a test of the owner's import signs in to. `stopImportBrand` puts
 * the tenant back as seeded (the app's brand, the manager's stores), so the other specs find it unchanged.
 */
export async function startImportBrand(
	db: Sql,
	seeded: SeededTenant,
): Promise<SeededImportBrand> {
	const brand = await seedImportBrand(db, seeded);
	await makeImportBrandTheApp(db, seeded, brand);
	await db`update public.tenant_members set store_ids = array[${brand.storeId}::uuid]
		where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
	return brand;
}

export async function stopImportBrand(
	db: Sql,
	seeded: SeededTenant,
	brand: SeededImportBrand,
): Promise<void> {
	await db`update public.tenant_members set store_ids = array[${seeded.storeA}::uuid]
		where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
	await restoreAppBrand(db, seeded, brand);
	await dropImportBrand(db, brand);
}
