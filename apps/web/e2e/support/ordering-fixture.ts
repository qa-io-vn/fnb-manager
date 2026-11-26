import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import type postgres from "postgres";

type Sql = postgres.Sql;

/** The ordering migrations a spec needs; a spec skips the parts whose migration is not applied yet. */
export const ORDERING_MIGRATIONS = {
	menu: "20261126100000",
	availability: "20261126110000",
	options: "20261126120000",
	tables: "20261126130000",
} as const;

export async function appliedOrderingMigrations(
	sql: Sql,
): Promise<Set<string>> {
	const rows = await sql<{ version: string }[]>`
		select version from supabase_migrations.schema_migrations where version like '20261126%'
	`;
	return new Set(rows.map((row) => row.version));
}

/** A brand covering both fixture stores; its tenant's deletion removes it. */
export async function addBrand(
	sql: Sql,
	tenantId: string,
	storeIds: readonly string[],
): Promise<string> {
	const id = randomUUID();
	await sql`
		insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
		values (${id}, ${tenantId}, 'brand-1', 'Thương hiệu thử', ${[...storeIds]}::uuid[])
	`;
	return id;
}

/** The brand's Zalo App and customer Mini App, with synthetic ids, so table links can be made. */
export async function addCustomerMiniApp(
	sql: Sql,
	tenantId: string,
	brandId: string,
	hex: string,
): Promise<string> {
	const miniAppId = `e2e-customer-${hex}`;
	await sql`
		insert into public.zalo_apps (tenant_id, brand_id, external_id, secret_name)
		values (${tenantId}, ${brandId}, ${`e2e-app-${hex}`}, 'ZALO_APP_SECRET_BRAND_1')
	`;
	await sql`
		insert into public.mini_apps (
			tenant_id, brand_id, kind, external_id, browsable, title, header_title_vi, header_title_en,
			header_color_light, header_color_dark, text_color_light, text_color_dark
		)
		values (
			${tenantId}, ${brandId}, 'customer', ${miniAppId}, true, 'Thực đơn thử', 'Thực đơn', 'Menu',
			'#FFFFFF', '#000000', 'black', 'white'
		)
	`;
	return miniAppId;
}

/**
 * A full Vietnamese phone in a response body: national 0 + 9 digits or 84 + 9 digits, not inside a longer run of
 * digits or an identifier (the rule of the Mini Apps' network scan).
 */
const FULL_PHONE = /(?<![\w-])(?:0\d{9}|\+?84\d{9})(?![\w-])/g;

export interface DataResponses {
	/** `METHOD path: …123` for each full phone in a data response, once every pending body is read */
	phoneLeaks(): Promise<string[]>;
	count(): Promise<number>;
}

/** Reads the body of every data response (rest, storage, auth, functions) the page receives. */
export function watchDataResponses(page: Page): DataResponses {
	const data = /\/(?:rest|functions|auth|storage)\/v1\//;
	const reads: Promise<{ line: string; body: string }>[] = [];
	page.on("response", (response) => {
		const url = new URL(response.url());
		if (!data.test(url.pathname)) return;
		const line = `${response.request().method()} ${url.pathname}`;
		reads.push(
			response.text().then(
				(body) => ({ line, body }),
				() => ({ line, body: "" }),
			),
		);
	});
	return {
		async phoneLeaks() {
			return (await Promise.all(reads)).flatMap((read) =>
				(read.body.match(FULL_PHONE) ?? []).map(
					(found) => `${read.line}: …${found.slice(-3)}`,
				),
			);
		},
		async count() {
			return (await Promise.all(reads)).length;
		},
	};
}

/** A small PNG made by the browser itself, for the photo upload (no file on disk, no real photo). */
export async function syntheticPng(page: Page): Promise<Buffer> {
	const base64 = await page.evaluate(() => {
		const canvas = document.createElement("canvas");
		canvas.width = 900;
		canvas.height = 600;
		const context = canvas.getContext("2d");
		if (context === null) throw new Error("no canvas");
		for (let x = 0; x < 900; x += 30) {
			context.fillStyle = `hsl(${x % 360} 60% 50%)`;
			context.fillRect(x, 0, 30, 600);
		}
		return canvas.toDataURL("image/png").split(",")[1] ?? "";
	});
	return Buffer.from(base64, "base64");
}
