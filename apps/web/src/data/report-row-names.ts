import type { RpcClient, RpcError } from "@fnb/reports";
import type { Language } from "../i18n";
import {
	type ItemWhere,
	type LoginAt,
	type NameBook,
	type NameNeeds,
	NamesUnavailableError,
	type ReportNames,
	shownCashier,
} from "./names";
import { namesLanguageNow } from "./names-language";

// The names in the rows the report functions answer, put right before the reports read them (the owner's decision of
// 2026-12-01, beyond ADR-081's server side):
// - an item row that carries its id (item_external_id, item_a_/item_b_external_id) takes the current name and base
//   name of the catalogue of its own account (the row's pos_account_id, else its store's account, else each account of
//   the call's stores), so a name from old bills follows the renamed menu; a row without an id (modifier_summary, which
//   only has modifier_name) keeps the name it has;
// - a shift row's cashier_name (an iPOS login, an e-mail today) becomes "Thu ngân n" of the tenant, never the login;
//   the book is told the rows' logins, so a login the cached numbers lack (a new cashier's first shift synced since
//   they were read) is numbered by the server before the rows are named, never given a number of the browser's own;
// - store_profiles' name (the data pack's store table) becomes the store's shown name.
// When the names cannot be read the call answers an error (NAMES_UNAVAILABLE_CODE) instead of rows: the card or the
// data pack shows its load error and is retried, and no row with an old name, an iPOS store name or a login is ever
// handed on, nor cached as a success. Every other value is left as the function answered it.

type Row = Record<string, unknown>;

/** The error code of a report call whose names could not be read. */
export const NAMES_UNAVAILABLE_CODE = "names_unavailable";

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

function whereOf(row: Row): ItemWhere {
	if (typeof row.pos_account_id === "string") {
		return { posAccountId: row.pos_account_id };
	}
	if (typeof row.store_id === "string") return { storeId: row.store_id };
	return {};
}

/**
 * The row with the names the app shows. Throws NamesUnavailableError for a store_profiles row whose store the book
 * does not name, so its iPOS name is never handed on.
 */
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
	const where = whereOf(row);
	for (const [idKey, nameKey, baseKey] of ITEM_KEYS) {
		const id = row[idKey];
		if (typeof id !== "string" || !(nameKey in row)) continue;
		const current = book.item(id, where);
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
	if (STORE_NAME_FUNCTIONS.has(fn) && "name" in row) {
		const shown =
			typeof row.store_id === "string" ? book.storeName(row.store_id) : null;
		if (shown === null) throw new NamesUnavailableError();
		set("name", shown);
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

/** the logins of the rows at their stores, so the book holds their numbers before it answers */
export function loginsOf(rows: readonly unknown[]): LoginAt[] {
	const logins: LoginAt[] = [];
	for (const row of rows) {
		if (
			isRow(row) &&
			typeof row.store_id === "string" &&
			typeof row.cashier_name === "string"
		) {
			logins.push({ storeId: row.store_id, login: row.cashier_name });
		}
	}
	return logins;
}

function storeIdsOf(args: Record<string, unknown>): string[] {
	const ids = args.store_ids;
	return Array.isArray(ids)
		? ids.filter((id): id is string => typeof id === "string")
		: [];
}

function namesUnavailable(fn: string): { data: null; error: RpcError } {
	return {
		data: null,
		error: {
			code: NAMES_UNAVAILABLE_CODE,
			message: `${fn}: the names of its rows could not be read`,
		},
	};
}

/**
 * An RpcClient whose answers carry the names above. A function's error, an answer that is not a list of rows and rows
 * that need no name pass through untouched; names that cannot be read turn the answer into an error.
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
			try {
				const book = await names.book(
					storeIdsOf(args),
					needs.cashiers ? { ...needs, logins: loginsOf(rows) } : needs,
				);
				return {
					data: renameReportRows(fn, rows, book, language()),
					error: null,
				};
			} catch {
				return namesUnavailable(fn);
			}
		},
	};
}
