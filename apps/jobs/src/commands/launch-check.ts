import type { Sql } from "postgres";
import { findTenant } from "../admin/tenants.js";
import {
	type CommandContext,
	type OptionValues,
	stringOption,
	UsageError,
} from "../context.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";
import { BRAND_KEY_PATTERN } from "./zalo-config.js";

/** The items of app.loyalty_launch_check, in its order, with the words the check prints for each (#282). */
export const LAUNCH_ITEMS = {
	programme_notification:
		"the loyalty programme's notification decision (an open programme, none pending)",
	cross_border: "the cross-border decision (gate G3)",
	data_protection_officer: "the data-protection-officer decision",
	privacy_notice: "a published privacy notice",
	programme_terms: "published Mini App terms with the programme",
	active_stores: "at least one active store",
	store_rails: "a loyalty rail for every active store",
	store_einvoices: "a configured e-invoice status for every active store",
	hosting_plan: "the Supabase Pro plan, or gate G4 recorded by the owner",
} as const;

export type LaunchItem = keyof typeof LAUNCH_ITEMS;

export interface LaunchCheckRow {
	readonly item: LaunchItem;
	readonly ready: boolean;
	readonly missing: number;
}

/** The check's rows as the database answers them; a row this command does not know, or a shape it does not expect, is refused. */
export function launchCheckRows(rows: readonly unknown[]): LaunchCheckRow[] {
	const known = Object.keys(LAUNCH_ITEMS);
	const parsed = rows.map((row) => {
		const value = row as Record<string, unknown>;
		const item = value.item;
		const missing = Number(value.missing);
		if (
			typeof item !== "string" ||
			!known.includes(item) ||
			typeof value.ready !== "boolean" ||
			!Number.isInteger(missing) ||
			missing < 0 ||
			value.ready !== (missing === 0)
		) {
			throw new Error(
				"the launch check answered a row this command does not know",
			);
		}
		return { item: item as LaunchItem, ready: value.ready, missing };
	});
	const items = parsed.map((row) => row.item);
	if (items.length !== known.length || new Set(items).size !== known.length) {
		throw new Error("the launch check did not answer every item once");
	}
	return parsed;
}

export function launchCheckLines(
	rows: readonly LaunchCheckRow[],
	label: string,
): string[] {
	const red = rows.filter((row) => !row.ready);
	return [
		...rows.map((row) =>
			row.ready
				? `${label}: ready: ${LAUNCH_ITEMS[row.item]}`
				: `${label}: missing: ${LAUNCH_ITEMS[row.item]}${row.missing > 1 ? ` (${row.missing})` : ""}`,
		),
		red.length === 0
			? `${label}: launch check green: the customer Mini App may be published`
			: `${label}: launch check red: ${red.length} of ${rows.length} items missing; the customer Mini App is not to be published`,
	];
}

async function tenantOfBrand(
	sql: Sql,
	brand: string,
): Promise<{ id: string; slug: string } | null | "many"> {
	const rows = await sql<{ id: string; slug: string }[]>`
		select t.id::text as id, t.slug
		from public.brands b
		join public.tenants t on t.id = b.tenant_id
		where b.brand_key = ${brand}
		order by t.slug
		limit 2
	`;
	if (rows.length > 1) return "many";
	return rows[0] ?? null;
}

async function launchCheck(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const slug = stringOption(values, "tenant")?.trim();
	const brand = stringOption(values, "brand")?.trim();
	if ((slug === undefined) === (brand === undefined)) {
		throw new UsageError(
			"fnb loyalty launch-check needs --tenant <slug> or --brand <key>, not both",
		);
	}
	if (brand !== undefined && !BRAND_KEY_PATTERN.test(brand)) {
		throw new UsageError("--brand takes a neutral key such as brand-1");
	}
	const { sql } = context.services.db() as { sql: Sql };
	let tenant: { id: string; slug: string } | null;
	if (slug !== undefined) {
		tenant = await findTenant(sql, slug);
		if (tenant === null) {
			throw new UsageError(
				context.output.ci
					? "no tenant with that slug"
					: `no tenant with slug "${slug}"`,
			);
		}
	} else {
		const found = await tenantOfBrand(sql, brand as string);
		if (found === "many") {
			throw new UsageError(
				"that brand key belongs to more than one tenant; name the tenant with --tenant",
			);
		}
		if (found === null) {
			throw new UsageError("no tenant has a brand with that key");
		}
		tenant = found;
	}
	const rows = launchCheckRows(
		await sql`select item, ready, missing from app.loyalty_launch_check(${tenant.id}::uuid)`,
	);
	// With CI set the output numbers the tenant instead of naming it.
	const label = context.output.ci ? "tenant 1" : tenant.slug;
	const lines = launchCheckLines(rows, label);
	for (const line of lines) context.output.line(line);
	context.output.summary(
		[
			"### Loyalty launch check",
			"",
			...lines.map((line) => `- ${line}`),
			"",
		].join("\n"),
	);
	return rows.every((row) => row.ready) ? 0 : 1;
}

export const launchCheckCommand: CommandSpec = {
	path: ["loyalty", "launch-check"],
	summary:
		"Check the publication gate of the customer Mini App: the legal decisions, the published texts and every active store's rail and e-invoices",
	usage: "fnb loyalty launch-check (--tenant <slug> | --brand <key>)",
	options: {
		...HELP_OPTION,
		tenant: { type: "string" },
		brand: { type: "string" },
	},
	details: [
		"Reads app.loyalty_launch_check (#282) in the database only. Green when the programme's notification decision is stored and not pending, the cross-border and data-protection-officer decisions are stored, the privacy notice and the Mini App terms are published, every active store has an active rail and a configured e-invoice status, and the Supabase plan is Pro or the owner recorded gate G4.",
		"Names the missing items by kind and counts them, never by identifier; the exit code is 1 while anything is missing. The Mini App deploy job runs it before a Testing build of the customer app and refuses to deploy while it is red.",
	],
	run: launchCheck,
};
