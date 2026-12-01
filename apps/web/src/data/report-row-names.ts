import type { RpcClient } from "@fnb/reports";
import type { Language } from "../i18n";
import {
	bookOrNothing,
	type NameBook,
	type NameNeeds,
	type ReportNames,
	shownCashier,
} from "./names";
import { namesLanguageNow } from "./names-language";

// The names in the rows the report functions answer, put right before the reports read them (the owner's decision of
// 2026-12-01, beyond ADR-081's server side):
// - an item row that carries its id (item_external_id, item_a_/item_b_external_id) takes the catalogue's current name
//   and base name, so a name from old bills follows the renamed menu; a row without an id (modifier_summary, which
//   only has modifier_name) keeps the name it has;
// - a shift row's cashier_name (an iPOS login, an e-mail today) becomes "Thu ngân n" of its store, never the login;
// - store_profiles' name (the data pack's store table) becomes the store's shown name.
// Every other value is left as the function answered it.

type Row = Record<string, unknown>;

const ITEM_KEYS = [
	["item_external_id", "item_name", "base_name"],
	["item_a_external_id", "item_a_name", null],
	["item_b_external_id", "item_b_name", null],
] as const;

const STORE_NAME_FUNCTIONS: ReadonlySet<string> = new Set(["store_profiles"]);

function isRow(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function namesNeededBy(fn: string, rows: readonly unknown[]): NameNeeds {
	let items = false;
	let cashiers = false;
	for (const row of rows) {
		if (!isRow(row)) continue;
		if (!items) {
			items = ITEM_KEYS.some(
				([id, name]) => typeof row[id] === "string" && name in row,
			);
		}
		if (!cashiers) cashiers = typeof row.cashier_name === "string";
		if (items && cashiers) break;
	}
	return { items, cashiers, stores: STORE_NAME_FUNCTIONS.has(fn) };
}

export function renameReportRow(
	fn: string,
	row: Row,
	book: NameBook,
	language: Language,
): Row {
	let next: Row | null = null;
	const set = (key: string, value: unknown) => {
		if (row[key] === value) return;
		next ??= { ...row };
		next[key] = value;
	};
	const account =
		typeof row.pos_account_id === "string" ? row.pos_account_id : null;
	for (const [idKey, nameKey, baseKey] of ITEM_KEYS) {
		const id = row[idKey];
		if (typeof id !== "string" || !(nameKey in row)) continue;
		const current = book.item(id, account);
		if (current === null) continue;
		set(nameKey, current.name);
		if (baseKey !== null && baseKey in row && current.baseName !== null) {
			set(baseKey, current.baseName);
		}
	}
	if ("cashier_name" in row) {
		const login = row.cashier_name;
		const storeId = typeof row.store_id === "string" ? row.store_id : null;
		set(
			"cashier_name",
			typeof login === "string" && storeId !== null
				? shownCashier(book, storeId, login, language)
				: null,
		);
	}
	if (STORE_NAME_FUNCTIONS.has(fn) && typeof row.store_id === "string") {
		const shown = book.storeName(row.store_id);
		if (shown !== null) set("name", shown);
	}
	return next ?? row;
}

export function renameReportRows(
	fn: string,
	rows: readonly unknown[],
	book: NameBook,
	language: Language,
): unknown[] {
	return rows.map((row) =>
		isRow(row) ? renameReportRow(fn, row, book, language) : row,
	);
}

function storeIdsOf(args: Record<string, unknown>): string[] {
	const ids = args.store_ids;
	return Array.isArray(ids)
		? ids.filter((id): id is string => typeof id === "string")
		: [];
}

/**
 * An RpcClient whose answers carry the names above. A function's error, an answer that is not a list of rows and a
 * call without stores pass through untouched; a book that cannot be read leaves the names, but never a cashier login.
 */
export function namingRpcClient(
	inner: RpcClient,
	names: ReportNames,
	language: () => Language = namesLanguageNow,
): RpcClient {
	return {
		async rpc(fn, args) {
			const answer = await inner.rpc(fn, args);
			if (answer.error !== null || !Array.isArray(answer.data)) return answer;
			const rows: unknown[] = answer.data;
			const needs = namesNeededBy(fn, rows);
			if (!needs.items && !needs.cashiers && needs.stores !== true) {
				return answer;
			}
			const book = await bookOrNothing(names, storeIdsOf(args), needs);
			return {
				data: renameReportRows(fn, rows, book, language()),
				error: null,
			};
		},
	};
}
