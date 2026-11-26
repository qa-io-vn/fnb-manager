import type { Sql } from "postgres";
import { requireTenant } from "../admin/tenants.js";
import {
	type CommandContext,
	type OptionValues,
	requiredString,
	stringOption,
	UsageError,
} from "../context.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";

export const ONLINE_MENU_CHECK_DEFAULT_DAYS = 30;

/** What the live check counts (ADR-058 phase 3): never a name, an id or an amount. */
export interface OnlineMenuCheckCounts {
	optionGroupsReady: boolean;
	optionGroups: number;
	activeOptionGroups: number;
	options: number;
	targets: number;
	onlineMenuReady: boolean;
	takeawayLines: number;
	takeawayLinesDisagreeing: number;
	takeawayItemsDisagreeing: number;
	onlineTakeawayItemsDisagreeing: number | null;
	dineInLines: number;
	dineInLinesDisagreeing: number;
	dineInItemsDisagreeing: number;
}

// Read only: one transaction that is set read only before any query, so a mistake cannot write.
const PRESENCE_SQL = `
	select to_regclass('public.item_option_groups') is not null
			and to_regclass('public.item_option_group_options') is not null
			and to_regclass('public.item_option_group_targets') is not null as option_groups,
		to_regclass('public.online_menu_items') is not null as online_menu
`;

/**
 * The price a sale line should carry under the online menu's precedence (design 3.1): dine-in takes the store's
 * list price, else the item's; takeaway the store's takeaway price, else the item's, else the store's list price,
 * else the item's. The line's channel comes from the sale type (OTS or dine_in, TA or take_away).
 */
const PRICE_SQL = (onlineMenu: boolean) => `
	with lines as (
		select l.store_id, l.item_external_id, l.list_unit_price,
			case
				when upper(coalesce(i.sale_type, '')) in ('TA', 'TAKE_AWAY', 'TAKEAWAY') then 'takeaway'
				when upper(coalesce(i.sale_type, '')) in ('OTS', 'DINE_IN') then 'dine_in'
			end as channel,
			case
				when upper(coalesce(i.sale_type, '')) in ('TA', 'TAKE_AWAY', 'TAKEAWAY')
					then coalesce(si.takeaway_price, it.takeaway_price, si.list_price, it.list_price)
				else coalesce(si.list_price, it.list_price)
			end as expected,
			${
				onlineMenu
					? `exists (
				select 1 from public.online_menu_items m
				where m.pos_account_id = s.pos_account_id and m.item_external_id = l.item_external_id
			)`
					: "false"
			} as online
		from public.invoice_lines l
		join public.invoices i on i.id = l.invoice_id
		join public.stores s on s.id = l.store_id
		left join public.items it on it.pos_account_id = s.pos_account_id and it.external_id = l.item_external_id
		left join public.store_items si on si.store_id = l.store_id and si.item_external_id = l.item_external_id
		where l.tenant_id = $1::uuid
			and i.status = 'completed'
			and l.line_kind = 'item'
			and l.item_external_id is not null
			and l.list_unit_price is not null
			and i.business_date >= current_date - $2::integer
	)
	select
		count(*) filter (where channel = 'takeaway')::int as takeaway_lines,
		count(*) filter (where channel = 'takeaway' and expected is distinct from list_unit_price)::int
			as takeaway_lines_disagreeing,
		count(distinct (store_id, item_external_id)) filter (
			where channel = 'takeaway' and expected is distinct from list_unit_price
		)::int as takeaway_items_disagreeing,
		count(distinct (store_id, item_external_id)) filter (
			where channel = 'takeaway' and online and expected is distinct from list_unit_price
		)::int as online_takeaway_items_disagreeing,
		count(*) filter (where channel = 'dine_in')::int as dine_in_lines,
		count(*) filter (where channel = 'dine_in' and expected is distinct from list_unit_price)::int
			as dine_in_lines_disagreeing,
		count(distinct (store_id, item_external_id)) filter (
			where channel = 'dine_in' and expected is distinct from list_unit_price
		)::int as dine_in_items_disagreeing
	from lines
`;

const GROUPS_SQL = `
	select
		(select count(*)::int from public.item_option_groups where tenant_id = $1::uuid) as groups,
		(select count(*)::int from public.item_option_groups where tenant_id = $1::uuid and active) as active_groups,
		(select count(*)::int from public.item_option_group_options where tenant_id = $1::uuid) as options,
		(select count(*)::int from public.item_option_group_targets where tenant_id = $1::uuid) as targets
`;

export const ONLINE_MENU_CHECK_STATEMENTS: readonly string[] = [
	PRESENCE_SQL,
	PRICE_SQL(true),
	PRICE_SQL(false),
	GROUPS_SQL,
];

export async function onlineMenuCheckCounts(
	sql: Sql,
	tenantId: string,
	days: number,
): Promise<OnlineMenuCheckCounts> {
	return sql.begin(async (tx) => {
		await tx.unsafe("set transaction read only");
		const [presence] =
			await tx.unsafe<{ option_groups: boolean; online_menu: boolean }[]>(
				PRESENCE_SQL,
			);
		const optionGroupsReady = presence?.option_groups ?? false;
		const onlineMenuReady = presence?.online_menu ?? false;
		const [groups] = optionGroupsReady
			? await tx.unsafe<
					{
						groups: number;
						active_groups: number;
						options: number;
						targets: number;
					}[]
				>(GROUPS_SQL, [tenantId])
			: [];
		const [prices] = await tx.unsafe<
			{
				takeaway_lines: number;
				takeaway_lines_disagreeing: number;
				takeaway_items_disagreeing: number;
				online_takeaway_items_disagreeing: number;
				dine_in_lines: number;
				dine_in_lines_disagreeing: number;
				dine_in_items_disagreeing: number;
			}[]
		>(PRICE_SQL(onlineMenuReady), [tenantId, days]);
		return {
			optionGroupsReady,
			optionGroups: groups?.groups ?? 0,
			activeOptionGroups: groups?.active_groups ?? 0,
			options: groups?.options ?? 0,
			targets: groups?.targets ?? 0,
			onlineMenuReady,
			takeawayLines: prices?.takeaway_lines ?? 0,
			takeawayLinesDisagreeing: prices?.takeaway_lines_disagreeing ?? 0,
			takeawayItemsDisagreeing: prices?.takeaway_items_disagreeing ?? 0,
			onlineTakeawayItemsDisagreeing: onlineMenuReady
				? (prices?.online_takeaway_items_disagreeing ?? 0)
				: null,
			dineInLines: prices?.dine_in_lines ?? 0,
			dineInLinesDisagreeing: prices?.dine_in_lines_disagreeing ?? 0,
			dineInItemsDisagreeing: prices?.dine_in_items_disagreeing ?? 0,
		};
	});
}

export function onlineMenuCheckLines(
	counts: OnlineMenuCheckCounts,
	days: number,
): string[] {
	return [
		counts.optionGroupsReady
			? `option groups: ${counts.optionGroups} (${counts.activeOptionGroups} active), ${counts.options} options, ${counts.targets} targets`
			: "option groups: the database has no option-group tables yet (migration online_menu_options)",
		`takeaway sale lines of the last ${days} days: ${counts.takeawayLines}, of which ${counts.takeawayLinesDisagreeing} disagree with the price precedence, on ${counts.takeawayItemsDisagreeing} store item(s)`,
		counts.onlineTakeawayItemsDisagreeing === null
			? "online menu items: the database has no online menu yet (migration online_menu)"
			: `online menu items whose takeaway sales disagree: ${counts.onlineTakeawayItemsDisagreeing}`,
		`dine-in sale lines of the last ${days} days: ${counts.dineInLines}, of which ${counts.dineInLinesDisagreeing} disagree, on ${counts.dineInItemsDisagreeing} store item(s)`,
		counts.takeawayLinesDisagreeing === 0 && counts.dineInLinesDisagreeing === 0
			? "verdict: the price precedence agrees with every compared sale line"
			: "verdict: some sale lines disagree; check the precedence (design 3.1) before the drift guard hides items",
	];
}

function daysOption(values: OptionValues): number {
	const raw = stringOption(values, "days");
	if (raw === undefined) {
		return ONLINE_MENU_CHECK_DEFAULT_DAYS;
	}
	const days = Number(raw);
	if (!Number.isInteger(days) || days < 1 || days > 366) {
		throw new UsageError("--days is a whole number from 1 to 366");
	}
	return days;
}

async function onlineMenuCheck(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const slug = requiredString(values, "tenant");
	const days = daysOption(values);
	const { sql } = context.services.db();
	const tenant = await requireTenant(sql, slug, context.output.ci);
	const counts = await onlineMenuCheckCounts(sql, tenant.id, days);
	for (const line of onlineMenuCheckLines(counts, days)) {
		context.output.line(line);
		context.output.summary(`- ${line}`);
	}
	return 0;
}

export const onlineMenuCheckCommand: CommandSpec = {
	path: ["online-menu", "check"],
	summary:
		"Count the tenant's option groups and how many synced sale lines disagree with the online price precedence, from the database only",
	usage: "fnb online-menu check --tenant <slug> [--days <1-366>]",
	options: {
		...HELP_OPTION,
		tenant: { type: "string" },
		days: { type: "string" },
	},
	details: [
		"Needs DATABASE_URL. Reads the database in a read-only transaction; never calls iPOS or writes anything.",
		"Prints counts only: option groups (active), options and targets; the completed sale lines of the last --days days (default 30) per channel, and how many disagree with the price precedence of the online menu (takeaway: the store's takeaway price, else the item's, else the store's list price, else the item's; dine-in: the store's list price, else the item's), on how many store items, and how many of those items are on the online menu.",
		"The phase 3 acceptance check of ADR-058: run it once on the real tenant after a master-data run; zero disagreements, or the precedence is corrected first.",
	],
	run: onlineMenuCheck,
};
