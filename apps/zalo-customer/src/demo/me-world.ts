import { RestError } from "@fnb/zalo-mini";
import { REFUSAL_INVALID } from "@fnb/zalo-mini/loyalty";
import {
	cleanFeedback,
	FAVOURITES_MAX,
	FEEDBACK_DAILY_MAX,
	FEEDBACK_RATING_MAX,
	FEEDBACK_RATING_MIN,
	FEEDBACK_TEXT_MAX,
	feedbackTextProblem,
	ME_FUNCTIONS,
} from "@fnb/zalo-mini/ordering";

// C08's favourites and feedback in the demo world (docs/api.md 3.34, ADR-076), answered at the wire level so the app's
// readers and REST client run as in production: at most 50 favourites a login, of the items the brand shows; a
// feedback of 1 to 500 characters once per request id, at most 3 in 24 hours, read and answered by the store (the
// till stands in for the managers). Another customer's feedback exists in the world and is never answered to this one.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

export interface DemoMeItem {
	readonly id: string;
	readonly name: string;
	readonly name_en?: string | null;
}

interface DemoFavourite {
	readonly itemId: string;
	readonly name: string;
	readonly nameEn: string | null;
	readonly addedAt: string;
	shown: boolean;
}

interface DemoFeedback {
	readonly id: string;
	readonly owner: "me" | "someone";
	readonly requestId: string;
	readonly signature: string;
	readonly store: string;
	readonly text: string;
	readonly rating: number | null;
	readonly orderNo: string | null;
	readonly createdAt: string;
	status: "new" | "read" | "answered";
	readAt: string | null;
	answer: string | null;
	answeredAt: string | null;
}

export interface DemoMeTill {
	/** stars synthetic items until the customer has this many favourites (for the limit of 50) */
	fillFavourites(count: number): number;
	/** the brand hides an item: a favourite of it stays, marked not shown */
	hideFavourite(itemId: string): void;
	/** the ids of the customer's favourites, the most recent first */
	favourites(): readonly string[];
	/** a manager opens a feedback (the latest when no id is given) */
	readFeedback(id?: string): string | null;
	/** a manager answers a feedback (the latest when no id is given); answers its status */
	answerFeedback(answer: string, id?: string): string | null;
	/** the customer's feedback texts as the store received them, newest first */
	feedback(): readonly string[];
	/** how many times a feedback was really sent (a replay is not one) */
	feedbackSent(): number;
}

export interface DemoMe {
	answer(fn: string, args: Readonly<Record<string, unknown>>): unknown;
	readonly changingFunctions: readonly string[];
	readonly till: DemoMeTill;
	exportSections(): {
		readonly favourites: readonly unknown[];
		readonly feedback: readonly unknown[];
	};
	clear(): void;
}

function invalid(): never {
	throw new RestError(400, REFUSAL_INVALID);
}

function syntheticId(index: number): string {
	return `cccccccc-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

export function createMeWorld(
	now: () => number,
	options: {
		/** the items the brand shows now (the store's menu) */
		readonly items: () => readonly DemoMeItem[];
		/** an item archived or hidden from the app since (ADR-080): its favourite stays, not shown */
		readonly gone?: (itemId: string) => boolean;
		readonly store: string;
		/** the number of one of the customer's own orders at the store, or null (another's or unknown alike) */
		readonly orderNo: (orderId: string) => string | null;
	},
): DemoMe {
	const favourites: DemoFavourite[] = [];
	const feedback: DemoFeedback[] = [
		{
			id: "bbbbbbbb-0000-4000-8000-0000000000ff",
			owner: "someone",
			requestId: "bbbbbbbb-0000-4000-8000-0000000000fe",
			signature: "",
			store: options.store,
			text: "Góp ý của một khách khác",
			rating: null,
			orderNo: null,
			createdAt: new Date(now() - DAY_MS).toISOString(),
			status: "answered",
			readAt: new Date(now() - DAY_MS).toISOString(),
			answer: "Trả lời cho khách khác",
			answeredAt: new Date(now() - DAY_MS).toISOString(),
		},
	];
	let sent = 0;
	const iso = () => new Date(now()).toISOString();
	const mine = () => feedback.filter((entry) => entry.owner === "me");
	const latest = (id?: string) =>
		id === undefined ? mine().at(-1) : mine().find((entry) => entry.id === id);

	const favouritesJson = () => ({
		items: [...favourites].reverse().map((entry) => ({
			item_id: entry.itemId,
			name: entry.name,
			name_en: entry.nameEn,
			photo_path: null,
			shown: entry.shown && options.gone?.(entry.itemId) !== true,
			added_at: entry.addedAt,
		})),
		count: favourites.length,
		max: FAVOURITES_MAX,
	});

	const setFavourite = (item: unknown, on: unknown) => {
		if (typeof item !== "string" || !UUID.test(item) || typeof on !== "boolean")
			return invalid();
		// as the server answers: it counts only for the limit's refusal
		const refused = (refusal: string) => ({
			state: "refused",
			refusal,
			retry_at: null,
			on: false,
			changed: false,
			count: refusal === "too_many" ? favourites.length : null,
			max: FAVOURITES_MAX,
		});
		const at = favourites.findIndex((entry) => entry.itemId === item);
		if (!on) {
			if (at >= 0) favourites.splice(at, 1);
			return {
				state: "ok",
				refusal: null,
				retry_at: null,
				on: false,
				changed: at >= 0,
				count: favourites.length,
				max: FAVOURITES_MAX,
			};
		}
		const shown = options.items().find((entry) => entry.id === item);
		if (shown === undefined) return refused("unknown_item");
		if (at < 0) {
			if (favourites.length >= FAVOURITES_MAX) return refused("too_many");
			favourites.push({
				itemId: item,
				name: shown.name,
				nameEn: shown.name_en ?? null,
				addedAt: iso(),
				shown: true,
			});
		}
		return {
			state: "ok",
			refusal: null,
			retry_at: null,
			on: true,
			changed: at < 0,
			count: favourites.length,
			max: FAVOURITES_MAX,
		};
	};

	const feedbackJson = (entry: DemoFeedback) => ({
		id: entry.id,
		store: entry.store,
		status: entry.status,
		text: entry.text,
		rating: entry.rating,
		order_no: entry.orderNo,
		created_at: entry.createdAt,
		read_at: entry.readAt,
		answer: entry.answer,
		answered_at: entry.answeredAt,
	});

	const lastDay = () =>
		mine().filter((entry) => Date.parse(entry.createdAt) > now() - DAY_MS);

	const nextAt = () => {
		const recent = lastDay();
		const oldest = recent[0];
		return recent.length >= FEEDBACK_DAILY_MAX && oldest !== undefined
			? new Date(Date.parse(oldest.createdAt) + DAY_MS).toISOString()
			: null;
	};

	const sendFeedback = (body: unknown) => {
		if (typeof body !== "object" || body === null || Array.isArray(body))
			return invalid();
		const row = body as Readonly<Record<string, unknown>>;
		const allowed = ["request_id", "store", "text", "rating", "order"];
		if (
			Object.keys(row).some((key) => !allowed.includes(key)) ||
			typeof row.request_id !== "string" ||
			!UUID.test(row.request_id) ||
			typeof row.store !== "string" ||
			typeof row.text !== "string" ||
			[...row.text].length > 2000 ||
			!(
				row.rating === null ||
				row.rating === undefined ||
				typeof row.rating === "number"
			) ||
			!(
				row.order === null ||
				row.order === undefined ||
				(typeof row.order === "string" && UUID.test(row.order))
			)
		)
			return invalid();
		const refused = (refusal: string, retryAt: string | null = null) => ({
			state: "refused",
			refusal,
			retry_at: retryAt,
			replayed: false,
			feedback: null,
		});
		const signature = JSON.stringify([
			row.store,
			row.text,
			row.rating ?? null,
			row.order ?? null,
		]);
		const known = mine().find((entry) => entry.requestId === row.request_id);
		if (known !== undefined)
			return known.signature === signature
				? {
						state: "sent",
						refusal: null,
						retry_at: null,
						replayed: true,
						feedback: feedbackJson(known),
					}
				: refused("request_conflict");
		if (row.store !== options.store) return refused("store_unknown");
		const wait = nextAt();
		if (wait !== null) return refused("daily_limit", wait);
		if (feedbackTextProblem(row.text) !== null) return refused("text_invalid");
		const rating = row.rating ?? null;
		if (
			rating !== null &&
			(!Number.isInteger(rating) ||
				(rating as number) < FEEDBACK_RATING_MIN ||
				(rating as number) > FEEDBACK_RATING_MAX)
		)
			return refused("rating_invalid");
		let orderNo: string | null = null;
		if (typeof row.order === "string") {
			orderNo = options.orderNo(row.order);
			if (orderNo === null) return refused("unknown_order");
		}
		sent += 1;
		const entry: DemoFeedback = {
			id: `bbbbbbbb-0000-4000-8000-${String(sent).padStart(12, "0")}`,
			owner: "me",
			requestId: row.request_id,
			signature,
			store: options.store,
			text: cleanFeedback(row.text),
			rating: rating as number | null,
			orderNo,
			createdAt: iso(),
			status: "new",
			readAt: null,
			answer: null,
			answeredAt: null,
		};
		feedback.push(entry);
		return {
			state: "sent",
			refusal: null,
			retry_at: null,
			replayed: false,
			feedback: feedbackJson(entry),
		};
	};

	const answer = (fn: string, args: Readonly<Record<string, unknown>>) => {
		switch (fn) {
			case ME_FUNCTIONS.favourites:
				return favouritesJson();
			case ME_FUNCTIONS.setFavourite:
				return setFavourite(args.p_item, args.p_on);
			case ME_FUNCTIONS.sendFeedback:
				return sendFeedback(args.p_feedback);
			case ME_FUNCTIONS.myFeedback:
				return {
					feedback: mine().reverse().slice(0, 20).map(feedbackJson),
					left_today: Math.max(0, FEEDBACK_DAILY_MAX - lastDay().length),
					next_at: nextAt(),
					max_length: FEEDBACK_TEXT_MAX,
				};
			default:
				return undefined;
		}
	};

	return {
		answer,
		changingFunctions: [ME_FUNCTIONS.setFavourite, ME_FUNCTIONS.sendFeedback],
		till: {
			fillFavourites(count) {
				let index = 0;
				while (favourites.length < Math.min(count, FAVOURITES_MAX)) {
					index += 1;
					favourites.unshift({
						itemId: syntheticId(index),
						name: `Món mẫu ${index}`,
						nameEn: null,
						addedAt: new Date(now() - index * 60_000).toISOString(),
						shown: true,
					});
				}
				return favourites.length;
			},
			hideFavourite(itemId) {
				const entry = favourites.find((item) => item.itemId === itemId);
				if (entry !== undefined) entry.shown = false;
			},
			favourites: () => [...favourites].reverse().map((entry) => entry.itemId),
			readFeedback(id) {
				const entry = latest(id);
				if (entry === undefined) return null;
				if (entry.status === "new") {
					entry.status = "read";
					entry.readAt = iso();
				}
				return entry.status;
			},
			answerFeedback(text, id) {
				const entry = latest(id);
				if (entry === undefined) return null;
				if (entry.status !== "answered") {
					entry.readAt ??= iso();
					entry.status = "answered";
					entry.answer = cleanFeedback(text);
					entry.answeredAt = iso();
				}
				return entry.status;
			},
			feedback: () =>
				mine()
					.reverse()
					.map((entry) => entry.text),
			feedbackSent: () => sent,
		},
		exportSections: () => ({
			favourites: favourites.map((entry) => ({
				name: entry.name,
				added_at: entry.addedAt,
			})),
			feedback: mine().map((entry) => ({
				store_name: entry.store,
				text: entry.text,
				rating: entry.rating,
				order_no: entry.orderNo,
				status: entry.status,
				read_at: entry.readAt,
				answer: entry.answer,
			})),
		}),
		clear() {
			favourites.length = 0;
			for (let at = feedback.length - 1; at >= 0; at -= 1) {
				if (feedback[at]?.owner === "me") feedback.splice(at, 1);
			}
		},
	};
}
