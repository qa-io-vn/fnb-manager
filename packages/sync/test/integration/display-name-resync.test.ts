import { randomUUID } from "node:crypto";
import type { CanonicalStore } from "@fnb/core";
import { describe, expect, it } from "vitest";
import { SyncEngine } from "../../src/index.js";
import {
	createPostgresClient,
	PostgresSyncRepository,
} from "../../src/postgres/index.js";
import { createFakeConnector } from "../support/fake-connector.js";

// ADR-081: the nightly sync owns a store's iPOS name (stores.name) and never the owner's display name
// (stores.display_name). ISTQB technique: state transition of a store across real master-data runs of the engine on
// the Postgres repository (named by the owner -> renamed on iPOS -> run again -> dropped by iPOS -> listed again ->
// cleared by the owner -> renamed on iPOS), with a decision table of owner's name x iPOS name for the name every app
// shows (app.store_name), and the display name log left alone by every run. pgTAP 345 replays the same statements in
// SQL; this test runs the sync's own code, so a column added to STORE_COLUMNS or STORE_UPDATE_COLUMNS that touched the
// owner's name would fail here. Gated on a database URL like its neighbours; it creates one it-names- tenant and
// removes it at the end (the log's rows go with it). Synthetic names, no POS and no Zalo.
const DATABASE_URL = process.env.DATABASE_URL;

function till(externalId: string, name: string): CanonicalStore {
	return {
		externalId,
		name,
		timezone: "Asia/Ho_Chi_Minh",
		dayStartMinutes: 0,
		currency: "VND",
		receiptNumbersReset: "daily",
	};
}

interface Shown {
	name: string;
	display_name: string | null;
	shown: string;
	active: boolean;
}

async function scenario(): Promise<void> {
	const sql = createPostgresClient(DATABASE_URL ?? "", { maxConnections: 2 });
	const slug = `it-names-${randomUUID().slice(0, 8)}`;
	try {
		const [tenant] = await sql<{ id: string }[]>`
			insert into public.tenants (slug, name) values (${slug}, 'Display names test') returning id
		`;
		if (!tenant) throw new Error("tenant insert failed");
		const repository = new PostgresSyncRepository(sql);
		const account = await repository.upsertAccount({
			tenant_id: tenant.id,
			connector: "fake",
			account_key: "names-test",
			display_name: "Display names test",
		});
		const connector = createFakeConnector({
			stores: [
				till("NAMES-1", "Synthetic till 1"),
				till("NAMES-2", "Synthetic till 2"),
			],
		});
		const engine = new SyncEngine({
			repository,
			connector,
			calls: { sleep: async () => undefined },
		});
		await engine.syncMasterData(account);
		const [first] = await repository.listStores(account.id);
		if (!first) throw new Error("no store");

		const shown = async (externalId: string): Promise<Shown> => {
			const [row] = await sql<Shown[]>`
				select s.name, s.display_name, app.store_name(s) as shown, s.active
				from public.stores s
				where s.pos_account_id = ${account.id} and s.external_id = ${externalId}
			`;
			if (!row) throw new Error(`no store ${externalId}`);
			return row;
		};
		const logRows = async (): Promise<number> => {
			const [row] = await sql<{ n: number }[]>`
				select count(*)::int as n from public.display_name_changes where tenant_id = ${tenant.id}
			`;
			return row?.n ?? -1;
		};
		// the owner's name, as owner_set_store_name writes it (the function's own rules are pgTAP 343's)
		const ownerNames = async (name: string | null): Promise<void> => {
			await sql`update public.stores set display_name = ${name} where id = ${first.id}`;
		};

		await ownerNames("Quán của chủ");
		expect(await logRows()).toBe(1);

		// iPOS renames both stores; the run rewrites the iPOS names only
		connector.data.stores = [
			till("NAMES-1", "Synthetic till 1 renamed"),
			till("NAMES-2", "Synthetic till 2 renamed"),
		];
		await engine.syncMasterData(account);
		expect(await shown("NAMES-1")).toEqual({
			name: "Synthetic till 1 renamed",
			display_name: "Quán của chủ",
			shown: "Quán của chủ",
			active: true,
		});
		expect(await shown("NAMES-2")).toEqual({
			name: "Synthetic till 2 renamed",
			display_name: null,
			shown: "Synthetic till 2 renamed",
			active: true,
		});

		// the same run again changes nothing of the owner's
		await engine.syncMasterData(account);
		expect((await shown("NAMES-1")).display_name).toBe("Quán của chủ");

		// iPOS drops the named store, then lists it again
		connector.data.stores = [till("NAMES-2", "Synthetic till 2 renamed")];
		await engine.syncMasterData(account);
		expect(await shown("NAMES-1")).toMatchObject({
			display_name: "Quán của chủ",
			active: false,
		});
		connector.data.stores = [
			till("NAMES-1", "Synthetic till 1 back"),
			till("NAMES-2", "Synthetic till 2 renamed"),
		];
		await engine.syncMasterData(account);
		expect(await shown("NAMES-1")).toEqual({
			name: "Synthetic till 1 back",
			display_name: "Quán của chủ",
			shown: "Quán của chủ",
			active: true,
		});
		expect(await logRows()).toBe(1);

		// the owner clears the name: the apps follow the iPOS name, and the next iPOS rename at once
		await ownerNames(null);
		expect((await shown("NAMES-1")).shown).toBe("Synthetic till 1 back");
		connector.data.stores = [
			till("NAMES-1", "Synthetic till 1 again"),
			till("NAMES-2", "Synthetic till 2 renamed"),
		];
		await engine.syncMasterData(account);
		expect(await shown("NAMES-1")).toEqual({
			name: "Synthetic till 1 again",
			display_name: null,
			shown: "Synthetic till 1 again",
			active: true,
		});
		expect(await logRows()).toBe(2);
	} finally {
		await sql`delete from public.tenants where slug = ${slug}`;
		await sql.end({ timeout: 5 });
	}
}

describe.skipIf(!DATABASE_URL)("the owner's display names and the sync", () => {
	it("keeps the owner's store name through every run while the iPOS name follows iPOS", async () => {
		await scenario();
	}, 60_000);
});
