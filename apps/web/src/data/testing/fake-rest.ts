import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// A real supabase-js client whose fetch answers from tables in memory: the requests are the ones the app's code builds
// (method, URL with its query string, body), so a test can check what a URL holds as well as what the code does with
// the answers. It reads the PostgREST filters the web's readers use: eq, in, is, not.is, gt, the keyset or of
// afterCompositeKey, order, limit and offset; select keeps the listed columns. A function is answered by a handler.

export type FakeRow = Record<string, unknown>;

export interface FakeRequest {
	readonly method: string;
	/** the full URL as sent, query string included */
	readonly url: string;
	/** the table, or rpc/<function> */
	readonly path: string;
	readonly params: URLSearchParams;
	readonly body: string | null;
}

export interface FakeError {
	readonly status?: number;
	readonly code?: string;
	readonly message?: string;
}

export type FakeAnswer =
	| { readonly data: unknown }
	| { readonly error: FakeError };

export type RpcHandler = (args: Record<string, unknown>) => FakeAnswer;

export interface FakeRest {
	readonly client: SupabaseClient;
	readonly requests: FakeRequest[];
	readonly tables: Record<string, FakeRow[]>;
	readonly rpc: Record<string, RpcHandler>;
	/** makes every request that matches fail with a server error, until undone with the returned function */
	failWhen(matches: (request: FakeRequest) => boolean): () => void;
}

const BASE = "http://fake-rest.test";

function unquoted(value: string): string {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		return value.slice(1, -1).replace(/\\(.)/g, "$1");
	}
	return value;
}

/** a,"b,c",d → [a, b,c, d] */
function listValues(text: string): string[] {
	const values: string[] = [];
	let current = "";
	let quoted = false;
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index] as string;
		if (character === "\\" && quoted) {
			current += character + (text[index + 1] ?? "");
			index += 1;
		} else if (character === '"') {
			quoted = !quoted;
			current += character;
		} else if (character === "," && !quoted) {
			values.push(unquoted(current));
			current = "";
		} else {
			current += character;
		}
	}
	if (current !== "" || text.endsWith(",")) values.push(unquoted(current));
	return values;
}

function compare(left: unknown, right: unknown): number {
	if (left === right) return 0;
	if (left === null || left === undefined) return 1;
	if (right === null || right === undefined) return -1;
	return String(left) < String(right) ? -1 : 1;
}

/** a column, or an embedded resource's column (invoices.business_date) */
function valueAt(row: FakeRow, column: string): unknown {
	let value: unknown = row;
	for (const part of column.split(".")) {
		value =
			typeof value === "object" && value !== null
				? (value as FakeRow)[part]
				: undefined;
	}
	return value;
}

function matchesFilter(row: FakeRow, column: string, filter: string): boolean {
	const value = valueAt(row, column);
	if (filter === "is.null") return value === null || value === undefined;
	if (filter === "not.is.null") return value !== null && value !== undefined;
	if (filter.startsWith("eq."))
		return String(value) === unquoted(filter.slice(3));
	if (filter.startsWith("gt.")) {
		return value !== null && compare(value, unquoted(filter.slice(3))) > 0;
	}
	if (filter.startsWith("in.(") && filter.endsWith(")")) {
		return listValues(filter.slice(4, -1)).includes(String(value));
	}
	throw new Error(`fake-rest: filter ${column}=${filter} is not understood`);
}

// afterCompositeKey: (a.gt.X,and(a.eq.X,b.gt.Y))
const KEYSET =
	/^\((\w+)\.gt\.("(?:[^"\\]|\\.)*"|[^,]*),and\(\1\.eq\.("(?:[^"\\]|\\.)*"|[^,]*),(\w+)\.gt\.("(?:[^"\\]|\\.)*"|[^)]*)\)\)$/;

function matchesOr(row: FakeRow, text: string): boolean {
	const keyset = KEYSET.exec(text);
	if (keyset === null)
		throw new Error(`fake-rest: or=${text} is not understood`);
	const [, first, after, , second, afterSecond] = keyset as unknown as [
		string,
		string,
		string,
		string,
		string,
		string,
	];
	const firstOrder = compare(row[first], unquoted(after));
	return (
		firstOrder > 0 ||
		(firstOrder === 0 && compare(row[second], unquoted(afterSecond)) > 0)
	);
}

function selected(row: FakeRow, select: string | null): FakeRow {
	if (select === null || select === "*" || /[()!]/.test(select)) return row;
	return Object.fromEntries(
		select.split(",").map((column) => [column, row[column] ?? null]),
	);
}

function queried(rows: readonly FakeRow[], params: URLSearchParams): FakeRow[] {
	let result = rows.filter((row) => {
		for (const [key, value] of params) {
			if (["select", "order", "limit", "offset"].includes(key)) continue;
			if (key === "or") {
				if (!matchesOr(row, value)) return false;
				continue;
			}
			if (!matchesFilter(row, key, value)) return false;
		}
		return true;
	});
	const order = params.get("order");
	if (order !== null) {
		const keys = order.split(",").map((part) => {
			const [column = "", direction = "asc"] = part.split(".");
			return { column, sign: direction === "desc" ? -1 : 1 };
		});
		result = [...result].sort((left, right) => {
			for (const { column, sign } of keys) {
				const order = compare(left[column], right[column]);
				if (order !== 0) return order * sign;
			}
			return 0;
		});
	}
	const offset = Number(params.get("offset") ?? "0");
	const limit = params.get("limit");
	result = result.slice(
		offset,
		limit === null ? undefined : offset + Number(limit),
	);
	const select = params.get("select");
	return result.map((row) => selected(row, select));
}

function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

export function createFakeRest(
	tables: Record<string, FakeRow[]> = {},
	rpc: Record<string, RpcHandler> = {},
): FakeRest {
	const requests: FakeRequest[] = [];
	const failures = new Set<(request: FakeRequest) => boolean>();
	const fakeFetch = async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const url = new URL(
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url,
		);
		const method = (init?.method ?? "GET").toUpperCase();
		const body = typeof init?.body === "string" ? init.body : null;
		const path = url.pathname.replace(/^\/rest\/v1\//, "");
		const request: FakeRequest = {
			method,
			url: url.href,
			path,
			params: url.searchParams,
			body,
		};
		requests.push(request);
		for (const fails of failures) {
			if (fails(request)) {
				return json(500, { code: "XX000", message: "fake-rest: failed" });
			}
		}
		if (path.startsWith("rpc/")) {
			const handler = rpc[path.slice(4)];
			if (handler === undefined) {
				return json(404, {
					code: "PGRST202",
					message: `Could not find the function public.${path.slice(4)} in the schema cache`,
				});
			}
			const answer = handler(body === null ? {} : JSON.parse(body));
			if ("error" in answer) {
				return json(answer.error.status ?? 400, {
					code: answer.error.code ?? "P0001",
					message: answer.error.message ?? "fake-rest: refused",
				});
			}
			return json(200, answer.data);
		}
		const rows = tables[path];
		if (rows === undefined) {
			return json(404, {
				code: "42P01",
				message: `fake-rest: no table ${path}`,
			});
		}
		return json(200, queried(rows, url.searchParams));
	};
	const client = createClient(BASE, "fake-publishable-key", {
		auth: {
			persistSession: false,
			autoRefreshToken: false,
			detectSessionInUrl: false,
		},
		global: { fetch: fakeFetch },
	});
	return {
		client,
		requests,
		tables,
		rpc,
		failWhen(matches) {
			failures.add(matches);
			return () => {
				failures.delete(matches);
			};
		},
	};
}
