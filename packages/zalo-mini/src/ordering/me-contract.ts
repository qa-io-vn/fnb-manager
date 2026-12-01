// The wire contract of the customer's "Tôi" functions (docs/api.md 3.34, ADR-076): the favourites of the Zalo login
// (C19 and the star on C03) and the feedback a customer sends a store with the store's answer (C18). Snake case is the
// wire; the readers return camel case and refuse anything malformed. Texts are plain text: every screen shows them as
// text.

export const ME_FUNCTIONS = {
	favourites: "customer_favourites",
	setFavourite: "customer_set_favourite",
	sendFeedback: "customer_send_feedback",
	myFeedback: "customer_my_feedback",
} as const;

/** The most items a login may star (app.customer_favourites_max). */
export const FAVOURITES_MAX = 50;
/** The longest feedback, in characters as the database counts them after trimming. */
export const FEEDBACK_TEXT_MAX = 500;
export const FEEDBACK_RATING_MIN = 1;
export const FEEDBACK_RATING_MAX = 5;
/** How many feedbacks a login may send in any 24 hours. */
export const FEEDBACK_DAILY_MAX = 3;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export interface FavouriteItem {
	readonly itemId: string;
	readonly name: string;
	/** the item's English name (ADR-080), null when none: the customer reading English sees the Vietnamese one */
	readonly nameEn?: string | null;
	readonly photoPath: string | null;
	/** false once the brand hides or restricts the item: it stays in the list until the customer removes it */
	readonly shown: boolean;
	readonly addedAt: string;
}

export interface Favourites {
	readonly items: readonly FavouriteItem[];
	readonly count: number;
	readonly max: number;
}

export type SetFavouriteAnswer =
	| {
			readonly state: "ok";
			readonly on: boolean;
			readonly changed: boolean;
			readonly count: number;
			readonly max: number;
	  }
	| {
			readonly state: "refused";
			/** unknown_item, too_many, rate_limited, or another the app words generally */
			readonly refusal: string;
			readonly retryAt: string | null;
			/** how many the login has; null when the server did not count (unknown_item, rate_limited) */
			readonly count: number | null;
			readonly max: number;
	  };

export const FEEDBACK_STATUSES = ["new", "read", "answered"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** A feedback as its customer reads it: never who answered. */
export interface Feedback {
	readonly id: string;
	/** the store's link key */
	readonly store: string;
	readonly status: FeedbackStatus;
	readonly text: string;
	readonly rating: number | null;
	readonly orderNo: string | null;
	readonly createdAt: string;
	readonly readAt: string | null;
	readonly answer: string | null;
	readonly answeredAt: string | null;
}

export interface MyFeedback {
	readonly feedback: readonly Feedback[];
	/** how many more may be sent now */
	readonly leftToday: number;
	/** when the next may be sent, once none is left */
	readonly nextAt: string | null;
	readonly maxLength: number;
}

export interface FeedbackInput {
	/** the app's id of this sending: a retry or a double tap with it is one feedback */
	readonly requestId: string;
	readonly store: string;
	readonly text: string;
	readonly rating: number | null;
	readonly order: string | null;
}

export type SendFeedbackAnswer =
	| {
			readonly state: "sent";
			readonly replayed: boolean;
			readonly feedback: Feedback;
	  }
	| {
			readonly state: "refused";
			/** request_conflict, store_unknown, rate_limited, daily_limit, text_invalid, rating_invalid, unknown_order */
			readonly refusal: string;
			readonly retryAt: string | null;
	  };

type Row = Readonly<Record<string, unknown>>;

function invalid(what: string): never {
	throw new Error(`the answer has no valid ${what}`);
}

function record(value: unknown, what: string): Row {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Row)
		: invalid(what);
}

function text(value: unknown, what: string): string {
	return typeof value === "string" && value !== "" ? value : invalid(what);
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" ? value : invalid(what);
}

function instant(value: unknown, what: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: invalid(what);
}

function optionalInstant(value: unknown, what: string): string | null {
	return value === null || value === undefined ? null : instant(value, what);
}

function count(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: invalid(what);
}

function uuid(value: unknown, what: string): string {
	return typeof value === "string" && UUID.test(value) ? value : invalid(what);
}

function code(value: unknown, what: string): string {
	return typeof value === "string" && CODE_PATTERN.test(value)
		? value
		: invalid(what);
}

export function readFavourites(value: unknown): Favourites {
	const row = record(value, "favourites");
	const items = Array.isArray(row.items) ? row.items : invalid("favourites");
	return {
		items: items.map((entry: unknown) => {
			const item = record(entry, "favourite");
			return {
				itemId: uuid(item.item_id, "favourite item"),
				name: text(item.name, "favourite name"),
				nameEn: optionalText(item.name_en, "favourite English name"),
				photoPath: optionalText(item.photo_path, "favourite photo"),
				shown: item.shown === true,
				addedAt: instant(item.added_at, "favourite time"),
			};
		}),
		count: count(row.count, "favourite count"),
		max: count(row.max, "favourite maximum"),
	};
}

export function readSetFavouriteAnswer(value: unknown): SetFavouriteAnswer {
	const row = record(value, "favourite answer");
	const max = count(row.max, "favourite maximum");
	if (row.state === "ok")
		return {
			state: "ok",
			on: row.on === true,
			changed: row.changed === true,
			count: count(row.count, "favourite count"),
			max,
		};
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: code(row.refusal, "favourite refusal"),
			retryAt: optionalInstant(row.retry_at, "favourite retry"),
			count:
				row.count === null || row.count === undefined
					? null
					: count(row.count, "favourite count"),
			max,
		};
	return invalid("favourite state");
}

export function readFeedback(value: unknown): Feedback {
	const row = record(value, "feedback");
	const rating =
		row.rating === null || row.rating === undefined
			? null
			: typeof row.rating === "number" &&
					Number.isInteger(row.rating) &&
					row.rating >= FEEDBACK_RATING_MIN &&
					row.rating <= FEEDBACK_RATING_MAX
				? row.rating
				: invalid("feedback rating");
	return {
		id: uuid(row.id, "feedback id"),
		store: text(row.store, "feedback store"),
		status:
			FEEDBACK_STATUSES.find((status) => status === row.status) ??
			invalid("feedback status"),
		text: text(row.text, "feedback text"),
		rating,
		orderNo: optionalText(row.order_no, "feedback order"),
		createdAt: instant(row.created_at, "feedback time"),
		readAt: optionalInstant(row.read_at, "feedback read"),
		answer: optionalText(row.answer, "feedback answer"),
		answeredAt: optionalInstant(row.answered_at, "feedback answered"),
	};
}

export function readMyFeedback(value: unknown): MyFeedback {
	const row = record(value, "my feedback");
	const list = Array.isArray(row.feedback)
		? row.feedback
		: invalid("feedback list");
	return {
		feedback: list.map(readFeedback),
		leftToday: count(row.left_today, "feedback left"),
		nextAt: optionalInstant(row.next_at, "feedback next"),
		maxLength: count(row.max_length ?? FEEDBACK_TEXT_MAX, "feedback length"),
	};
}

export function readSendFeedbackAnswer(value: unknown): SendFeedbackAnswer {
	const row = record(value, "feedback answer");
	if (row.state === "sent")
		return {
			state: "sent",
			replayed: row.replayed === true,
			feedback: readFeedback(row.feedback),
		};
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: code(row.refusal, "feedback refusal"),
			retryAt: optionalInstant(row.retry_at, "feedback retry"),
		};
	return invalid("feedback state");
}

export function setFavouriteArgs(
	itemId: string,
	on: boolean,
): Readonly<Record<string, unknown>> {
	if (!UUID.test(itemId)) throw new Error("a menu item is named by a UUID");
	return { p_item: itemId, p_on: on };
}

/** A feedback as the database will keep it: line breaks as \n, the space around it dropped, composed (NFC). */
export function cleanFeedback(value: string): string {
	return value.replace(/\r\n?/g, "\n").normalize("NFC").trim();
}

export type FeedbackTextProblem = "empty" | "too_long" | "control";

/** What the server would refuse in a feedback's text (text_invalid), checked as it checks; null when it may be sent. */
export function feedbackTextProblem(value: string): FeedbackTextProblem | null {
	const cleaned = cleanFeedback(value);
	const length = [...cleaned].length;
	if (length === 0) return "empty";
	if (length > FEEDBACK_TEXT_MAX) return "too_long";
	return /\p{Cc}/u.test(cleaned.replaceAll("\n", "")) ? "control" : null;
}

export function sendFeedbackArgs(
	input: FeedbackInput,
): Readonly<Record<string, unknown>> {
	if (!UUID.test(input.requestId))
		throw new Error("a feedback is sent with a UUID of its own");
	if (input.order !== null && !UUID.test(input.order))
		throw new Error("an order is named by a UUID");
	if (
		input.rating !== null &&
		(!Number.isInteger(input.rating) ||
			input.rating < FEEDBACK_RATING_MIN ||
			input.rating > FEEDBACK_RATING_MAX)
	)
		throw new Error("a rating is a whole number from 1 to 5");
	return {
		p_feedback: {
			request_id: input.requestId,
			store: input.store,
			text: input.text,
			rating: input.rating,
			order: input.order,
		},
	};
}
