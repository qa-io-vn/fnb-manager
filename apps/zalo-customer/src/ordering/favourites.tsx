import {
	FAVOURITES_MAX,
	type Favourites,
	type SetFavouriteAnswer,
} from "@fnb/zalo-mini/ordering";
import { useI18n } from "@fnb/zalo-mini/react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { useOrdering } from "./ordering-data";
import { StarIcon } from "./parts";

// The customer's favourites (C19 and the star on C03; ADR-076). The star answers at once: the item is shown starred
// or not as soon as it is pressed, the server is asked, and the star goes back when the server refuses or cannot be
// reached, with the reason in words (the limit of 50, an item the brand no longer shows, too many presses).

export interface StarNote {
	readonly key: string;
	readonly params?: Readonly<Record<string, string | number>>;
	/** an alert tells a refusal; a status tells what was done */
	readonly tone: "status" | "alert";
}

export interface StarOutcome {
	/** whether the item is starred after the answer */
	readonly on: boolean;
	readonly note: StarNote;
	/** the count the server answered, when it did */
	readonly count: number | null;
}

/**
 * Where a press of the star ends (state transitions): `before` is the state before the press, `answer` the server's
 * answer, or null when it could not be reached. A refusal or a failure puts the star back.
 */
export function starOutcome(
	before: boolean,
	answer: SetFavouriteAnswer | null,
): StarOutcome {
	if (answer === null)
		return {
			on: before,
			note: { key: "favourites.failed", tone: "alert" },
			count: null,
		};
	if (answer.state === "ok")
		return {
			on: answer.on,
			note: {
				key: answer.on ? "favourites.on" : "favourites.off",
				tone: "status",
			},
			count: answer.count,
		};
	const key =
		answer.refusal === "too_many"
			? "favourites.full"
			: answer.refusal === "unknown_item"
				? "favourites.unknown"
				: answer.refusal === "rate_limited"
					? "favourites.rateLimited"
					: "favourites.failed";
	return {
		on: before,
		note: {
			key,
			tone: "alert",
			...(key === "favourites.full"
				? { params: { max: answer.max || FAVOURITES_MAX } }
				: {}),
		},
		count: answer.count,
	};
}

export type FavouritesLoad =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly data: Favourites }
	| { readonly status: "failed" };

export interface FavouritesValue {
	readonly load: FavouritesLoad;
	/** the starred items as the screen shows them now (a press shows at once) */
	readonly starred: ReadonlySet<string>;
	readonly busy: ReadonlySet<string>;
	readonly note: StarNote | null;
	toggle(itemId: string): void;
	reload(): void;
}

export function useFavourites(): FavouritesValue {
	const { client } = useOrdering();
	const [load, setLoad] = useState<FavouritesLoad>({ status: "loading" });
	const [starred, setStarred] = useState<ReadonlySet<string>>(() => new Set());
	const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
	const [note, setNote] = useState<StarNote | null>(null);
	const live = useRef(true);
	const starredRef = useRef(starred);
	starredRef.current = starred;
	const busyRef = useRef(busy);
	busyRef.current = busy;
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	const reload = useCallback(() => {
		if (client === null) return;
		client.favourites().then(
			(data) => {
				if (!live.current) return;
				setLoad({ status: "ready", data });
				setStarred(new Set(data.items.map((item) => item.itemId)));
			},
			() => {
				if (live.current)
					setLoad((previous) =>
						previous.status === "ready" ? previous : { status: "failed" },
					);
			},
		);
	}, [client]);
	useEffect(() => {
		reload();
	}, [reload]);
	const set = useCallback(
		(itemId: string, on: boolean) =>
			setStarred((previous) => {
				const next = new Set(previous);
				if (on) next.add(itemId);
				else next.delete(itemId);
				return next;
			}),
		[],
	);
	const toggle = useCallback(
		(itemId: string) => {
			if (client === null || busyRef.current.has(itemId)) return;
			const before = starredRef.current.has(itemId);
			setNote(null);
			set(itemId, !before);
			setBusy((previous) => new Set(previous).add(itemId));
			const settle = (answer: SetFavouriteAnswer | null) => {
				if (!live.current) return;
				const outcome = starOutcome(before, answer);
				set(itemId, outcome.on);
				setNote(outcome.note);
				setBusy((previous) => {
					const next = new Set(previous);
					next.delete(itemId);
					return next;
				});
			};
			client.setFavourite(itemId, !before).then(settle, () => settle(null));
		},
		[client, set],
	);
	return { load, starred, busy, note, toggle, reload };
}

/** The star of an item: a pressed button of 44 px named with the item, filled when starred. */
export function StarToggle({
	name,
	on,
	onToggle,
	testId = "favourite-toggle",
}: {
	readonly name: string;
	readonly on: boolean;
	readonly onToggle: () => void;
	readonly testId?: string;
}) {
	const { t } = useI18n();
	return (
		<button
			type="button"
			aria-pressed={on}
			aria-label={t("favourites.star", { name })}
			onClick={onToggle}
			className={`inline-flex size-11 shrink-0 items-center justify-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${on ? "text-highlight [&_svg]:fill-current" : "text-ink-muted"}`}
			data-testid={testId}
			data-on={on}
		>
			<StarIcon />
		</button>
	);
}

/** What the last press of a star did, said to assistive technology too. */
export function StarNoteLine({ note }: { readonly note: StarNote | null }) {
	const { t } = useI18n();
	if (note === null) return null;
	return (
		<p
			role={note.tone === "alert" ? "alert" : "status"}
			className={`text-[13px] ${note.tone === "alert" ? "text-negative" : "text-ink-muted"}`}
			data-testid="favourite-note"
			data-note={note.key}
		>
			{t(note.key, note.params)}
		</p>
	);
}

/** The item screen's star and its note (@fnb/ordering's favourites slot): the member's favourites, read once. */
export function useItemFavourite(
	itemId: string,
	name: string,
): { readonly star: ReactNode; readonly note: ReactNode } {
	const favourites = useFavourites();
	return {
		star: (
			<StarToggle
				name={name}
				on={favourites.starred.has(itemId)}
				onToggle={() => favourites.toggle(itemId)}
			/>
		),
		note: <StarNoteLine note={favourites.note} />,
	};
}
