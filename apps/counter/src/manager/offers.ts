import { formatVnd } from "@fnb/zalo-mini/format";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RpcError, rpc } from "../lib/rpc";

// Quản lý → Ưu đãi (S13, `/quan-ly/uu-dai`; ADR-075, docs/api.md 3.33): a brand's native offers (ADR-074) for owners
// and managers with every store. manager_offers lists them with their state, terms, usage and codes (never a code's
// text); manager_create_offer saves a draft (checked here field by field as the server checks it, the server checking
// again); manager_switch_offer turns an approved offer on or off; manager_approve_offer is the owner's;
// manager_create_promo_code answers a new code once. The answers are read strictly: a malformed one is a failure.

export const OFFERS_PATH = "/quan-ly/uu-dai";

export const OFFER_KINDS = [
	"free_item",
	"free_upgrade",
	"percent_off",
	"amount_off",
] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

/** running (customers see it), draft (waiting for the owner), off (approved, switched off), expired. */
export const OFFER_STATES = ["running", "draft", "off", "expired"] as const;
export type OfferState = (typeof OFFER_STATES)[number];

export const CODE_STATES = [
	"live",
	"scheduled",
	"used_up",
	"ended",
	"off",
] as const;
export type CodeState = (typeof CODE_STATES)[number];

/** The limits the server keeps (migration manager_offers); the form says them and checks them first. */
export const LIMITS = {
	name: 120,
	description: 500,
	amount: 100_000_000,
	percent: 100,
	items: 50,
	excluded: 100,
	validDays: 365,
	perCustomer: 100,
	label: 80,
	codeMin: 4,
	codeMax: 32,
	totalLimit: 1_000_000,
	perLogin: 100,
} as const;

export interface NamedRef {
	readonly id: string;
	readonly name: string;
}

export interface OfferWindow {
	/** ISO weekdays, 1 Monday … 7 Sunday */
	readonly days: readonly number[];
	/** "HH:MM", inclusive */
	readonly from: string;
	/** "HH:MM" or "24:00", exclusive */
	readonly to: string;
}

export interface OfferUsage {
	readonly issued: number;
	readonly available: number;
	readonly held: number;
	readonly used: number;
	/** used since Monday 00:00 of the tenant's week */
	readonly used_week: number;
	/** customers holding a live or held voucher */
	readonly holders: number;
}

export interface PromoCode {
	readonly id: string;
	readonly label: string;
	readonly starts_at: string | null;
	readonly ends_at: string | null;
	readonly total_limit: number | null;
	readonly per_login_limit: number;
	readonly claimed: number;
	readonly active: boolean;
	readonly state: CodeState;
	readonly created_at: string;
}

export interface Offer {
	readonly id: string;
	readonly name: string;
	readonly description: string | null;
	readonly kind: OfferKind;
	readonly percent: number | null;
	readonly amount: number | null;
	readonly max_amount: number | null;
	readonly min_bill: number;
	readonly items: readonly NamedRef[];
	readonly excluded: readonly NamedRef[];
	readonly window: OfferWindow | null;
	readonly valid_from: string | null;
	readonly valid_until: string | null;
	readonly valid_days: number;
	readonly per_customer: number | null;
	/** null for every store of the brand */
	readonly stores: readonly NamedRef[] | null;
	readonly state: OfferState;
	readonly started: boolean;
	readonly created_at: string;
	readonly created_by_name: string | null;
	readonly approved_at: string | null;
	readonly approved_by_name: string | null;
	readonly usage: OfferUsage;
	readonly codes: readonly PromoCode[];
	readonly codes_total: number;
}

export interface MenuChoice extends NamedRef {
	readonly category: string;
}

export interface OffersPage {
	readonly today: string;
	readonly brand: NamedRef;
	/** an owner with every store: approves drafts */
	readonly may_approve: boolean;
	/** the legal cap today, in percent (50) */
	readonly cap_percent: number;
	/** promotional Zalo messages a customer gets at most in 7 days */
	readonly weekly_cap: number;
	readonly counts: Readonly<Record<OfferState, number>>;
	readonly stores: readonly NamedRef[];
	readonly menu: readonly MenuChoice[];
	readonly offers: readonly Offer[];
}

type Row = Readonly<Record<string, unknown>>;

function isRow(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(row: Row, key: string, what: string): string {
	const value = row[key];
	if (typeof value !== "string" || value === "")
		throw new Error(`${what} has no ${key}`);
	return value;
}

function optionalText(row: Row, key: string, what: string): string | null {
	const value = row[key];
	if (value === null || value === undefined) return null;
	if (typeof value !== "string")
		throw new Error(`${what}'s ${key} is not text`);
	return value;
}

function count(row: Row, key: string, what: string): number {
	const value = row[key];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
		throw new Error(`${what}'s ${key} is not a count`);
	return value;
}

function optionalNumber(row: Row, key: string, what: string): number | null {
	const value = row[key];
	if (value === null || value === undefined) return null;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
		throw new Error(`${what}'s ${key} is not a number`);
	return value;
}

function oneOf<T extends string>(
	row: Row,
	key: string,
	values: readonly T[],
	what: string,
): T {
	const value = row[key];
	if (
		typeof value !== "string" ||
		!(values as readonly string[]).includes(value)
	)
		throw new Error(`${what} has no known ${key}`);
	return value as T;
}

function refs(value: unknown, what: string): NamedRef[] {
	if (!Array.isArray(value)) throw new Error(`${what} is not a list`);
	return value.map((entry) => {
		if (!isRow(entry)) throw new Error(`${what} holds a malformed entry`);
		return { id: text(entry, "id", what), name: text(entry, "name", what) };
	});
}

function readWindow(value: unknown): OfferWindow | null {
	if (value === null || value === undefined) return null;
	if (!isRow(value) || !Array.isArray(value.days))
		throw new Error("an offer's window is malformed");
	const days = value.days.map((day) => {
		if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 7)
			throw new Error("an offer's window has a day that is not 1 to 7");
		return day;
	});
	return {
		days,
		from: text(value, "from", "an offer's window"),
		to: text(value, "to", "an offer's window"),
	};
}

export function readPromoCode(value: unknown): PromoCode {
	if (!isRow(value)) throw new Error("a promo code is not an object");
	const active = value.active;
	if (typeof active !== "boolean")
		throw new Error("a promo code has no switch state");
	if ("code" in value || "code_hash" in value)
		throw new Error("a listed promo code must never carry its code");
	const total = optionalNumber(value, "total_limit", "a promo code");
	return {
		id: text(value, "id", "a promo code"),
		label: text(value, "label", "a promo code"),
		starts_at: optionalText(value, "starts_at", "a promo code"),
		ends_at: optionalText(value, "ends_at", "a promo code"),
		total_limit: total,
		per_login_limit: count(value, "per_login_limit", "a promo code"),
		claimed: count(value, "claimed", "a promo code"),
		active,
		state: oneOf(value, "state", CODE_STATES, "a promo code"),
		created_at: text(value, "created_at", "a promo code"),
	};
}

export function readOffer(value: unknown): Offer {
	if (!isRow(value)) throw new Error("an offer is not an object");
	const usage = value.usage;
	if (!isRow(usage)) throw new Error("an offer has no usage");
	if (!Array.isArray(value.codes)) throw new Error("an offer has no codes");
	const started = value.started;
	if (typeof started !== "boolean")
		throw new Error("an offer does not say whether it started");
	const validDays = value.valid_days;
	if (typeof validDays !== "number" || !Number.isInteger(validDays))
		throw new Error("an offer has no voucher days");
	return {
		id: text(value, "id", "an offer"),
		name: text(value, "name", "an offer"),
		description: optionalText(value, "description", "an offer"),
		kind: oneOf(value, "kind", OFFER_KINDS, "an offer"),
		percent: optionalNumber(value, "percent", "an offer"),
		amount: optionalNumber(value, "amount", "an offer"),
		max_amount: optionalNumber(value, "max_amount", "an offer"),
		min_bill: count(value, "min_bill", "an offer"),
		items: refs(value.items, "an offer's items"),
		excluded: refs(value.excluded, "an offer's excluded items"),
		window: readWindow(value.window),
		valid_from: optionalText(value, "valid_from", "an offer"),
		valid_until: optionalText(value, "valid_until", "an offer"),
		valid_days: validDays,
		per_customer: optionalNumber(value, "per_customer", "an offer"),
		stores:
			value.stores === null || value.stores === undefined
				? null
				: refs(value.stores, "an offer's stores"),
		state: oneOf(value, "state", OFFER_STATES, "an offer"),
		started,
		created_at: text(value, "created_at", "an offer"),
		created_by_name: optionalText(value, "created_by_name", "an offer"),
		approved_at: optionalText(value, "approved_at", "an offer"),
		approved_by_name: optionalText(value, "approved_by_name", "an offer"),
		usage: {
			issued: count(usage, "issued", "an offer's usage"),
			available: count(usage, "available", "an offer's usage"),
			held: count(usage, "held", "an offer's usage"),
			used: count(usage, "used", "an offer's usage"),
			used_week: count(usage, "used_week", "an offer's usage"),
			holders: count(usage, "holders", "an offer's usage"),
		},
		codes: value.codes.map(readPromoCode),
		codes_total: count(value, "codes_total", "an offer"),
	};
}

export function readOffersPage(value: unknown): OffersPage {
	if (!isRow(value)) throw new Error("the offers are not an object");
	const brand = value.brand;
	const counts = value.counts;
	if (!isRow(brand) || !isRow(counts))
		throw new Error("the offers have no brand or counts");
	if (typeof value.may_approve !== "boolean")
		throw new Error("the offers do not say who approves");
	if (!Array.isArray(value.menu) || !Array.isArray(value.offers))
		throw new Error("the offers have no menu or list");
	return {
		today: text(value, "today", "the offers"),
		brand: {
			id: text(brand, "id", "the brand"),
			name: text(brand, "name", "the brand"),
		},
		may_approve: value.may_approve,
		cap_percent: count(value, "cap_percent", "the offers"),
		weekly_cap: count(value, "weekly_cap", "the offers"),
		counts: {
			running: count(counts, "running", "the counts"),
			draft: count(counts, "draft", "the counts"),
			off: count(counts, "off", "the counts"),
			expired: count(counts, "expired", "the counts"),
		},
		stores: refs(value.stores, "the brand's stores"),
		menu: value.menu.map((entry) => {
			if (!isRow(entry)) throw new Error("a menu item is malformed");
			return {
				id: text(entry, "id", "a menu item"),
				name: text(entry, "name", "a menu item"),
				category: text(entry, "category", "a menu item"),
			};
		}),
		offers: value.offers.map(readOffer),
	};
}

// ---------------------------------------------------------------------------------------------------------------
// The calls

export interface WriteAnswer {
	readonly state: "created" | OfferState | "refused";
	readonly refusal: string | null;
	readonly field: string | null;
	readonly replayed: boolean;
	readonly retry_at: string | null;
	readonly offer: Offer | null;
}

export interface CodeAnswer {
	readonly state: "created" | "refused";
	readonly refusal: string | null;
	readonly field: string | null;
	readonly retry_at: string | null;
	/** the new code: in this answer only, never again */
	readonly code: string | null;
	readonly promo: PromoCode | null;
}

function readWriteAnswer(value: unknown): WriteAnswer {
	if (!isRow(value) || typeof value.state !== "string")
		throw new Error("the answer is malformed");
	const states = ["created", "refused", ...OFFER_STATES] as const;
	return {
		state: oneOf(value, "state", states, "the answer"),
		refusal: optionalText(value, "refusal", "the answer"),
		field: optionalText(value, "field", "the answer"),
		replayed: value.replayed === true,
		retry_at: optionalText(value, "retry_at", "the answer"),
		offer:
			value.offer === null || value.offer === undefined
				? null
				: readOffer(value.offer),
	};
}

function readCodeAnswer(value: unknown): CodeAnswer {
	if (!isRow(value)) throw new Error("the answer is malformed");
	const state = oneOf(value, "state", ["created", "refused"], "the answer");
	const code = optionalText(value, "code", "the answer");
	if (state === "created" && code === null)
		throw new Error("a created code was not answered");
	return {
		state,
		refusal: optionalText(value, "refusal", "the answer"),
		field: optionalText(value, "field", "the answer"),
		retry_at: optionalText(value, "retry_at", "the answer"),
		code,
		promo:
			value.promo === null || value.promo === undefined
				? null
				: readPromoCode(value.promo),
	};
}

export async function managerOffers(
	client: SupabaseClient,
	store: string,
): Promise<OffersPage> {
	return readOffersPage(
		await rpc<unknown>(client, "manager_offers", { p_store: store }),
	);
}

export async function createOffer(
	client: SupabaseClient,
	store: string,
	request: OfferRequest,
): Promise<WriteAnswer> {
	return readWriteAnswer(
		await rpc<unknown>(client, "manager_create_offer", {
			p_store: store,
			p_offer: request,
		}),
	);
}

export async function switchOffer(
	client: SupabaseClient,
	offer: string,
	on: boolean,
): Promise<WriteAnswer> {
	return readWriteAnswer(
		await rpc<unknown>(client, "manager_switch_offer", {
			p_offer: offer,
			p_on: on,
		}),
	);
}

export async function approveOffer(
	client: SupabaseClient,
	offer: string,
): Promise<WriteAnswer> {
	return readWriteAnswer(
		await rpc<unknown>(client, "manager_approve_offer", { p_offer: offer }),
	);
}

export async function createPromoCode(
	client: SupabaseClient,
	offer: string,
	request: CodeRequest,
): Promise<CodeAnswer> {
	return readCodeAnswer(
		await rpc<unknown>(client, "manager_create_promo_code", {
			p_offer: offer,
			p_code: request,
		}),
	);
}

// ---------------------------------------------------------------------------------------------------------------
// The draft form: checked as the server checks it (app.manager_create_offer), field by field in the same order

export type OfferField =
	| "kind"
	| "name"
	| "description"
	| "percent"
	| "max_amount"
	| "amount"
	| "min_bill"
	| "items"
	| "excluded"
	| "valid_from"
	| "valid_until"
	| "valid_days"
	| "per_customer"
	| "window"
	| "stores";

/** The server's refusals, and the words of each on its field. */
export type OfferProblem =
	| "invalid"
	| "cap"
	| "min_bill_required"
	| "items_required"
	| "not_in_menu"
	| "overlap"
	| "dates"
	| "not_in_brand";

export interface OfferDraftInput {
	readonly kind: OfferKind | null;
	readonly name: string;
	readonly description: string;
	readonly percent: string;
	readonly maxAmount: string;
	readonly amount: string;
	readonly minBill: string;
	readonly items: readonly string[];
	readonly excluded: readonly string[];
	readonly validFrom: string;
	readonly validUntil: string;
	readonly validDays: string;
	readonly perCustomer: string;
	readonly windowOn: boolean;
	readonly windowDays: readonly number[];
	readonly windowFrom: string;
	readonly windowTo: string;
	readonly allStores: boolean;
	readonly stores: readonly string[];
}

export const EMPTY_DRAFT: OfferDraftInput = {
	kind: null,
	name: "",
	description: "",
	percent: "",
	maxAmount: "",
	amount: "",
	minBill: "",
	items: [],
	excluded: [],
	validFrom: "",
	validUntil: "",
	validDays: "30",
	perCustomer: "1",
	windowOn: false,
	windowDays: [1, 2, 3, 4, 5],
	windowFrom: "07:00",
	windowTo: "10:00",
	allStores: true,
	stores: [],
};

export interface OfferRequest {
	readonly request_id: string;
	readonly kind: OfferKind;
	readonly name: string;
	readonly description: string | null;
	readonly percent?: number;
	readonly max_amount?: number | null;
	readonly amount?: number;
	readonly min_bill: number;
	readonly items: readonly string[] | null;
	readonly excluded?: readonly string[];
	readonly valid_from: string | null;
	readonly valid_until: string | null;
	readonly valid_days: number;
	readonly per_customer: number | null;
	readonly window: OfferWindow | null;
	readonly stores: readonly string[] | null;
}

export interface DraftContext {
	/** the tenant's day, YYYY-MM-DD */
	readonly today: string;
	readonly capPercent: number;
	readonly menu: ReadonlySet<string>;
	readonly brandStores: ReadonlySet<string>;
}

// the characters PostgreSQL's [[:cntrl:]] matches on the server: C0, DEL and C1
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: a description may hold line breaks, nothing else
const CONTROL_BUT_LINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_FROM = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOCK_TO = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Spaces off both ends, as PostgreSQL's btrim(text) takes them (only U+0020: a tab or a line break stays and is refused). */
export function spaceTrim(value: string): string {
	return value.replace(/^ +| +$/g, "");
}

/** Characters as PostgreSQL's char_length counts them (code points). */
export function lengthOf(value: string): number {
	return [...value].length;
}

/**
 * A whole number typed in a field: grouping dots and spaces and a trailing "đ" are allowed ("15.000đ"); null for an
 * empty field, NaN for anything else (a fraction, a sign, letters).
 */
export function wholeOf(input: string): number | null {
	const plain = input.trim().replace(/[\s.]/g, "").replace(/đ$/i, "");
	if (plain === "") return null;
	if (!/^\d{1,12}$/.test(plain)) return Number.NaN;
	return Number(plain);
}

function inRange(value: number | null, min: number, max: number): boolean {
	return (
		value !== null && Number.isInteger(value) && value >= min && value <= max
	);
}

function calendarDay(value: string): boolean {
	if (!DAY.test(value)) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return (
		!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
	);
}

export interface DraftCheck {
	readonly request: Omit<OfferRequest, "request_id"> | null;
	readonly problems: Readonly<Partial<Record<OfferField, OfferProblem>>>;
}

/**
 * The draft as the server takes it, or every problem under its field (the server answers the first one only). Only
 * the fields of the chosen kind are sent: a percent for percent_off (1 to the legal cap, its own cap optional), an
 * amount for amount_off (at most the cap's share of a minimum bill above 0), the items a gift or an upgrade gives
 * (required), the items a discount covers (none for the whole order) and those it excludes.
 */
export function checkOfferDraft(
	input: OfferDraftInput,
	context: DraftContext,
): DraftCheck {
	const problems: Partial<Record<OfferField, OfferProblem>> = {};
	const kind = input.kind;
	if (kind === null) problems.kind = "invalid";

	const name = spaceTrim(input.name);
	if (name === "" || lengthOf(name) > LIMITS.name || CONTROL.test(name))
		problems.name = "invalid";
	const description = spaceTrim(input.description);
	if (
		lengthOf(description) > LIMITS.description ||
		CONTROL_BUT_LINE.test(description)
	)
		problems.description = "invalid";

	const minBillTyped = wholeOf(input.minBill);
	const minBill = minBillTyped ?? 0;
	if (minBillTyped !== null && !inRange(minBillTyped, 0, LIMITS.amount))
		problems.min_bill = "invalid";

	let percent: number | undefined;
	let maxAmount: number | null = null;
	let amount: number | undefined;
	if (kind === "percent_off") {
		const typed = wholeOf(input.percent);
		if (!inRange(typed, 1, LIMITS.percent)) problems.percent = "invalid";
		else if ((typed ?? 0) > context.capPercent) problems.percent = "cap";
		else percent = typed ?? undefined;
		const cap = wholeOf(input.maxAmount);
		if (cap !== null && !inRange(cap, 1, LIMITS.amount))
			problems.max_amount = "invalid";
		else maxAmount = cap;
	} else if (kind === "amount_off") {
		const typed = wholeOf(input.amount);
		if (!inRange(typed, 1, LIMITS.amount)) problems.amount = "invalid";
		else if (problems.min_bill === undefined && minBill <= 0)
			problems.min_bill = "min_bill_required";
		else if (
			problems.min_bill === undefined &&
			(typed ?? 0) * 100 > context.capPercent * minBill
		)
			problems.amount = "cap";
		else amount = typed ?? undefined;
	}

	const gift = kind === "free_item" || kind === "free_upgrade";
	const items = [...new Set(input.items)];
	if (items.length > LIMITS.items) problems.items = "invalid";
	else if (gift && items.length === 0) problems.items = "items_required";
	else if (items.some((id) => !context.menu.has(id)))
		problems.items = "not_in_menu";
	const discount = kind === "percent_off" || kind === "amount_off";
	const excluded = discount ? [...new Set(input.excluded)] : [];
	if (excluded.length > LIMITS.excluded) problems.excluded = "invalid";
	else if (excluded.some((id) => !context.menu.has(id)))
		problems.excluded = "not_in_menu";
	else if (excluded.some((id) => items.includes(id)))
		problems.excluded = "overlap";

	const from = input.validFrom.trim();
	const until = input.validUntil.trim();
	if (from !== "" && !calendarDay(from)) problems.valid_from = "invalid";
	if (until !== "" && !calendarDay(until)) problems.valid_until = "invalid";
	else if (
		until !== "" &&
		(until < context.today ||
			(from !== "" && problems.valid_from === undefined && until < from))
	)
		problems.valid_until = "dates";
	const validDays = wholeOf(input.validDays);
	if (!inRange(validDays, 1, LIMITS.validDays)) problems.valid_days = "invalid";
	const perCustomer = wholeOf(input.perCustomer);
	if (perCustomer !== null && !inRange(perCustomer, 1, LIMITS.perCustomer))
		problems.per_customer = "invalid";

	let window: OfferWindow | null = null;
	if (input.windowOn) {
		const days = [...new Set(input.windowDays)].sort((a, b) => a - b);
		if (
			days.length === 0 ||
			days.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
			!CLOCK_FROM.test(input.windowFrom) ||
			!CLOCK_TO.test(input.windowTo) ||
			input.windowFrom >= input.windowTo
		)
			problems.window = "invalid";
		else window = { days, from: input.windowFrom, to: input.windowTo };
	}

	let stores: string[] | null = null;
	if (!input.allStores) {
		stores = [...new Set(input.stores)];
		if (stores.length === 0) problems.stores = "invalid";
		else if (stores.some((id) => !context.brandStores.has(id)))
			problems.stores = "not_in_brand";
	}

	if (Object.keys(problems).length > 0 || kind === null)
		return { request: null, problems };
	return {
		request: {
			kind,
			name,
			description: description === "" ? null : description,
			...(percent === undefined ? {} : { percent, max_amount: maxAmount }),
			...(amount === undefined ? {} : { amount }),
			min_bill: minBill,
			items: items.length === 0 ? null : items,
			...(discount ? { excluded } : {}),
			valid_from: from === "" ? null : from,
			valid_until: until === "" ? null : until,
			valid_days: validDays ?? 30,
			per_customer: perCustomer,
			window,
			stores,
		},
		problems,
	};
}

/** The order of the form's fields: the focus goes to the first one with a problem. */
export const OFFER_FIELDS: readonly OfferField[] = [
	"kind",
	"name",
	"description",
	"percent",
	"max_amount",
	"amount",
	"min_bill",
	"items",
	"excluded",
	"valid_from",
	"valid_until",
	"valid_days",
	"per_customer",
	"window",
	"stores",
];

export function firstProblem(
	problems: Readonly<Partial<Record<string, unknown>>>,
	order: readonly string[],
): string | null {
	return order.find((field) => problems[field] !== undefined) ?? null;
}

/** The words of a field's problem: the refusal's own words where it has them, else the field's rule. */
export function offerProblemKey(field: string, problem: string): string {
	if (problem === "invalid") return `promos.problem.${field}`;
	if (problem === "cap")
		return field === "amount"
			? "promos.problem.cap.amount"
			: "promos.problem.cap.percent";
	return `promos.problem.${problem}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The promo code form: checked as app.manager_create_promo_code checks it

export type CodeField =
	| "code"
	| "label"
	| "starts_at"
	| "ends_at"
	| "total_limit"
	| "per_login_limit";

export const CODE_FIELDS: readonly CodeField[] = [
	"code",
	"label",
	"starts_at",
	"ends_at",
	"total_limit",
	"per_login_limit",
];

export interface CodeDraftInput {
	readonly code: string;
	readonly label: string;
	/** "YYYY-MM-DDTHH:MM" of a datetime-local field, Vietnam time; "" for none */
	readonly startsAt: string;
	readonly endsAt: string;
	readonly totalLimit: string;
	readonly perLoginLimit: string;
}

export const EMPTY_CODE: CodeDraftInput = {
	code: "",
	label: "",
	startsAt: "",
	endsAt: "",
	totalLimit: "",
	perLoginLimit: "1",
};

export interface CodeRequest {
	readonly code?: string;
	readonly label: string;
	readonly starts_at: string | null;
	readonly ends_at: string | null;
	readonly total_limit: number | null;
	readonly per_login_limit: number;
}

/** A code as customers type it and the server keeps it: no spaces or hyphens, upper case, 4 to 32 A–Z and 0–9. */
export function normalizeCode(input: string): string | null {
	if (input.length > 64 || !/^[A-Za-z0-9 \t-]*$/.test(input)) return null;
	const code = input.replace(/[ \t-]+/g, "").toUpperCase();
	return /^[A-Z0-9]{4,32}$/.test(code) ? code : null;
}

const LOCAL_MINUTE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

/** A datetime-local value read as Vietnam time ("2026-12-01T09:00" is 09:00 +07:00); null when malformed. */
export function vietnamInstant(local: string): string | null {
	if (!LOCAL_MINUTE.test(local) || !calendarDay(local.slice(0, 10)))
		return null;
	return `${local}:00+07:00`;
}

export function checkCodeDraft(
	input: CodeDraftInput,
	now: number,
): {
	readonly request: CodeRequest | null;
	readonly problems: Readonly<Partial<Record<CodeField, "invalid" | "dates">>>;
} {
	const problems: Partial<Record<CodeField, "invalid" | "dates">> = {};
	const typed = input.code.trim();
	const code = typed === "" ? null : normalizeCode(typed);
	if (typed !== "" && code === null) problems.code = "invalid";
	const label = spaceTrim(input.label);
	if (label === "" || lengthOf(label) > LIMITS.label || CONTROL.test(label))
		problems.label = "invalid";
	const startsAt =
		input.startsAt.trim() === "" ? null : vietnamInstant(input.startsAt.trim());
	if (input.startsAt.trim() !== "" && startsAt === null)
		problems.starts_at = "invalid";
	const endsAt =
		input.endsAt.trim() === "" ? null : vietnamInstant(input.endsAt.trim());
	if (input.endsAt.trim() !== "" && endsAt === null)
		problems.ends_at = "invalid";
	else if (
		endsAt !== null &&
		(Date.parse(endsAt) <= now ||
			(startsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)))
	)
		problems.ends_at = "dates";
	const total = wholeOf(input.totalLimit);
	if (total !== null && !inRange(total, 1, LIMITS.totalLimit))
		problems.total_limit = "invalid";
	const perLogin = wholeOf(input.perLoginLimit);
	if (!inRange(perLogin, 1, LIMITS.perLogin))
		problems.per_login_limit = "invalid";
	if (Object.keys(problems).length > 0) return { request: null, problems };
	return {
		request: {
			...(code === null ? {} : { code }),
			label,
			starts_at: startsAt,
			ends_at: endsAt,
			total_limit: total,
			per_login_limit: perLogin ?? 1,
		},
		problems,
	};
}

export function codeProblemKey(field: string, problem: string): string {
	return problem === "invalid"
		? `promos.codeProblem.${field}`
		: `promos.codeProblem.${problem}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Words

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** "thứ Hai – thứ Sáu", "thứ Bảy, Chủ nhật", "mỗi ngày" (ISO days). */
export function daysWords(days: readonly number[], t: Translate): string {
	const sorted = [...new Set(days)].sort((a, b) => a - b);
	if (sorted.length === 7) return t("promos.days.every");
	const consecutive = sorted.every(
		(day, index) => index === 0 || day === (sorted[index - 1] ?? 0) + 1,
	);
	if (consecutive && sorted.length >= 3)
		return t("promos.days.range", {
			first: t(`promos.day.${sorted[0]}`),
			last: t(`promos.day.${sorted[sorted.length - 1]}`),
		});
	return sorted.map((day) => t(`promos.day.${day}`)).join(", ");
}

/** "07:00–10:00, thứ Hai – thứ Sáu" */
export function windowWords(window: OfferWindow, t: Translate): string {
	return t("promos.window", {
		from: window.from,
		to: window.to,
		days: daysWords(window.days, t),
	});
}

/** What an offer gives, on what and from which bill: "Giảm 20%, tối đa 15.000đ · cho Cà phê · đơn từ 30.000đ". */
export function ruleWords(
	offer: Pick<
		Offer,
		| "kind"
		| "percent"
		| "amount"
		| "max_amount"
		| "min_bill"
		| "items"
		| "excluded"
	>,
	t: Translate,
): string {
	const names = (refs: readonly NamedRef[]) =>
		refs.map((ref) => ref.name).join(", ");
	const parts: string[] = [];
	const covered =
		offer.items.length === 0
			? t("promos.rule.wholeOrder")
			: t("promos.rule.items", { items: names(offer.items) });
	switch (offer.kind) {
		case "free_item":
			parts.push(t("promos.rule.free_item", { items: names(offer.items) }));
			break;
		case "free_upgrade":
			parts.push(t("promos.rule.free_upgrade", { items: names(offer.items) }));
			break;
		case "percent_off":
			parts.push(
				offer.max_amount === null
					? t("promos.rule.percent", { percent: offer.percent ?? 0 })
					: t("promos.rule.percentCap", {
							percent: offer.percent ?? 0,
							price: formatVnd(offer.max_amount),
						}),
				covered,
			);
			break;
		default:
			parts.push(
				t("promos.rule.amount", { price: formatVnd(offer.amount ?? 0) }),
				covered,
			);
	}
	if (offer.excluded.length > 0)
		parts.push(t("promos.rule.excluded", { items: names(offer.excluded) }));
	if (offer.min_bill > 0)
		parts.push(t("promos.rule.minBill", { price: formatVnd(offer.min_bill) }));
	return parts.join(" · ");
}

/** "01/12/2026": an ISO day in the counter's way. */
export function dayWords(isoDay: string): string {
	return `${isoDay.slice(8, 10)}/${isoDay.slice(5, 7)}/${isoDay.slice(0, 4)}`;
}

export function datesWords(
	offer: Pick<Offer, "valid_from" | "valid_until">,
	t: Translate,
): string {
	if (offer.valid_from !== null && offer.valid_until !== null)
		return t("promos.dates.between", {
			from: dayWords(offer.valid_from),
			until: dayWords(offer.valid_until),
		});
	if (offer.valid_until !== null)
		return t("promos.dates.until", { until: dayWords(offer.valid_until) });
	if (offer.valid_from !== null)
		return t("promos.dates.from", { from: dayWords(offer.valid_from) });
	return t("promos.dates.none");
}

/** The usage line of a card (positive), or "Đang tắt" (muted) for an offer customers cannot use now. */
export function usageWords(
	offer: Pick<Offer, "state" | "usage">,
	t: Translate,
): { readonly text: string; readonly tone: "positive" | "muted" } {
	if (offer.state === "draft")
		return { text: t("promos.usage.draft"), tone: "muted" };
	if (offer.state === "off")
		return { text: t("promos.usage.off"), tone: "muted" };
	const parts = [
		t("promos.usage.holders", { count: offer.usage.holders }),
		offer.state === "expired"
			? t("promos.usage.used", { count: offer.usage.used })
			: t("promos.usage.usedWeek", { count: offer.usage.used_week }),
	];
	return {
		text: parts.join(" · "),
		tone: offer.state === "running" ? "positive" : "muted",
	};
}

/** The tile's tone: each kind its own, a draft, an offer off and an expired one on the sunken ground (design 4.1). */
export function tileTone(offer: Pick<Offer, "state" | "kind">): string {
	if (offer.state !== "running") return "bg-surface-sunken text-ink-muted";
	switch (offer.kind) {
		case "free_item":
			return "bg-tone-1 text-tone-1-ink";
		case "free_upgrade":
			return "bg-tone-2 text-tone-2-ink";
		case "percent_off":
			return "bg-tone-3 text-tone-3-ink";
		default:
			return "bg-tone-4 text-tone-4-ink";
	}
}

/** Whether a manager may flip the switch: an approved offer, on or off. */
export function switchable(offer: Pick<Offer, "state">): boolean {
	return offer.state === "running" || offer.state === "off";
}

/** Whether this person approves this offer: an owner with every store, a draft. */
export function approvable(
	offer: Pick<Offer, "state">,
	mayApprove: boolean,
): boolean {
	return mayApprove && offer.state === "draft";
}

/** Whether a new code may be made: any offer that has not expired (a draft's code works once it runs). */
export function codable(offer: Pick<Offer, "state">): boolean {
	return offer.state !== "expired";
}

export function offersOf(
	page: Pick<OffersPage, "offers">,
	filter: OfferState,
): readonly Offer[] {
	return page.offers.filter((offer) => offer.state === filter);
}

/** A refusal of a call in words: not allowed (42501, an unknown id too), malformed (22023), the network. */
export function failureKey(error: unknown): string {
	if (error instanceof RpcError) {
		if (error.forbidden) return "promos.refusal.forbidden";
		if (error.code === "22023") return "promos.refusal.invalid";
		if (error.network) return "common.network";
	}
	return "common.failed";
}

/** The words of a refused write that is about the whole offer (not one field). */
export function refusalKey(refusal: string | null): string {
	switch (refusal) {
		case "rate_limited":
		case "needs_approval":
		case "expired":
			return `promos.refusal.${refusal}`;
		default:
			return "common.failed";
	}
}

/** Whole minutes until a rate limit ends, at least 1. */
export function minutesUntil(retryAt: string | null, now: number): number {
	if (retryAt === null) return 1;
	const at = Date.parse(retryAt);
	if (!Number.isFinite(at)) return 1;
	return Math.max(1, Math.ceil((at - now) / 60_000));
}

/** A new request id for one opening of the form (a second tap answers the first draft). */
export function newRequestId(): string {
	return crypto.randomUUID();
}
