import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type KeyboardEvent,
	type PointerEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { moved } from "../../menu/menu-editor-api";
import { CheckIcon, DownIcon, GripIcon, UpIcon } from "../../ui/icons";
import { button } from "../../ui/kit";

/**
 * Drag and drop of the menu's order (ADR-080, screen 16), with the paths that need no dragging: on the handle, Space
 * (or Enter) lifts the row, the arrows move it, Space drops it and Escape puts it back, each step announced; a tap on
 * the handle lifts it too and shows Lên / Xuống / Xong / Hủy beside it (WCAG 2.2: 2.1.1 and 2.5.7). A drop with a new
 * order calls `commit` with the order seen and the new one; the new order stays on the screen while it saves.
 */

const DRAG_START_PX = 6;
const EDGE_PX = 64;
const SCROLL_STEP = 14;

type Mode = "pointer" | "keys";

interface Lift {
	readonly id: string;
	readonly order: readonly string[];
	readonly mode: Mode;
}

interface Press {
	readonly id: string;
	readonly pointer: number;
	readonly x: number;
	readonly y: number;
	readonly handle: HTMLElement;
}

export interface ReorderOptions {
	/** the order as read */
	readonly ids: readonly string[];
	readonly nameOf: (id: string) => string;
	/** saves a new order; resolves when the screen may show what was read again */
	readonly commit: (
		order: readonly string[],
		seen: readonly string[],
	) => Promise<void>;
	readonly disabled?: boolean;
	/** says a step aloud (the screen's one live line) */
	readonly say: (text: string) => void;
}

export interface Reorder {
	/** the order to draw: the lifted one, the one saving, else as read */
	readonly order: readonly string[];
	readonly lifted: string | null;
	/** the row was lifted without dragging (keys or a tap): its Lên / Xuống / Xong / Hủy are shown */
	readonly stepping: boolean;
	readonly saving: boolean;
	handle(id: string): {
		readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
		readonly onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
		readonly onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
		readonly onPointerCancel: () => void;
		readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
	};
	row(id: string): (element: HTMLElement | null) => void;
	step(delta: number): void;
	drop(): void;
	cancel(): void;
}

export function useReorder({
	ids,
	nameOf,
	commit,
	disabled = false,
	say,
}: ReorderOptions): Reorder {
	const { t } = useI18n();
	const [lift, drawLift] = useState<Lift | null>(null);
	// The handlers read the lift as last set, not as last drawn: a browser can send a drag's moves and its drop before
	// React draws the lift, and a handler reading the drawn one then took the drop for a tap and lost the move
	const liftNow = useRef<Lift | null>(null);
	const setLift = (next: Lift | null) => {
		liftNow.current = next;
		drawLift(next);
	};
	const [pending, setPending] = useState<readonly string[] | null>(null);
	const rows = useRef(new Map<string, HTMLElement>());
	const press = useRef<Press | null>(null);
	const focusAfter = useRef<string | null>(null);
	const order = lift?.order ?? pending ?? ids;
	const idsKey = ids.join(",");

	// what was read changed (the save's own reload, or another device): the saving order gives way to it
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the ids' text
	useEffect(() => {
		setPending(null);
	}, [idsKey]);

	// keeps the focus on the moved row's control (the list is drawn again in the new order)
	useLayoutEffect(() => {
		const control = focusAfter.current;
		if (control === null || lift === null) return;
		focusAfter.current = null;
		const find = (name: string) =>
			document.querySelector<HTMLButtonElement>(
				`[data-reorder-id="${lift.id}"][data-reorder-control="${name}"]`,
			);
		// Lên at the top (Xuống at the bottom) is disabled: the handle takes the focus
		const target = find(control);
		(target === null || target.disabled ? find("handle") : target)?.focus();
	});

	const position = (list: readonly string[], id: string) => ({
		name: nameOf(id),
		position: list.indexOf(id) + 1,
		count: list.length,
	});

	const start = (id: string, mode: Mode) => {
		if (disabled) return;
		const current = pending ?? ids;
		setLift({ id, order: current, mode });
		say(
			t(
				mode === "pointer"
					? "menuEdit.reorder.liftedPointer"
					: "menuEdit.reorder.lifted",
				position(current, id),
			),
		);
	};

	const step = (delta: number, control = "handle") => {
		const lift = liftNow.current;
		if (lift === null) return;
		const index = lift.order.indexOf(lift.id);
		const next = moved(lift.order, index, delta);
		if (next === lift.order) return;
		focusAfter.current = control;
		setLift({ ...lift, order: next });
		say(t("menuEdit.reorder.moved", position(next, lift.id)));
	};

	const drop = () => {
		const lift = liftNow.current;
		if (lift === null) return;
		const next = lift.order;
		const id = lift.id;
		setLift(null);
		if (next.join(",") === ids.join(",")) {
			say(t("menuEdit.reorder.unchanged", position(next, id)));
			return;
		}
		say(t("menuEdit.reorder.dropped", position(next, id)));
		setPending(next);
		void commit(next, ids).finally(() => setPending(null));
	};

	const cancel = () => {
		const lift = liftNow.current;
		if (lift === null) return;
		const id = lift.id;
		setLift(null);
		say(t("menuEdit.reorder.cancelled", position(ids, id)));
	};

	/** The pointer's place among the other rows: the new order with the lifted row there. */
	const dragTo = (y: number) => {
		const lift = liftNow.current;
		if (lift === null) return;
		const others = lift.order.filter((id) => id !== lift.id);
		let index = 0;
		for (const id of others) {
			const rect = rows.current.get(id)?.getBoundingClientRect();
			if (rect !== undefined && y > rect.top + rect.height / 2) index += 1;
		}
		const next = [...others];
		next.splice(index, 0, lift.id);
		if (next.join(",") !== lift.order.join(",")) {
			setLift({ ...lift, order: next });
			say(t("menuEdit.reorder.moved", position(next, lift.id)));
		}
	};

	const scrollNear = (handle: HTMLElement, y: number) => {
		const scroller = handle.closest("main") ?? document.scrollingElement;
		// jsdom has no document.scrollingElement (undefined, not null) and no element scrollBy
		if (!scroller) return;
		const box =
			scroller === document.scrollingElement
				? { top: 0, bottom: window.innerHeight }
				: scroller.getBoundingClientRect();
		if (y < box.top + EDGE_PX) scroller.scrollBy?.(0, -SCROLL_STEP);
		else if (y > box.bottom - EDGE_PX) scroller.scrollBy?.(0, SCROLL_STEP);
	};

	return {
		order,
		lifted: lift?.id ?? null,
		stepping: lift !== null && lift.mode === "keys",
		saving: pending !== null,
		handle: (id) => ({
			onPointerDown: (event) => {
				const lift = liftNow.current;
				if (disabled || event.button !== 0) return;
				if (lift !== null && lift.id !== id) return;
				press.current = {
					id,
					pointer: event.pointerId,
					x: event.clientX,
					y: event.clientY,
					handle: event.currentTarget,
				};
				event.currentTarget.setPointerCapture?.(event.pointerId);
			},
			onPointerMove: (event) => {
				const pressed = press.current;
				if (pressed === null || pressed.pointer !== event.pointerId) return;
				const lift = liftNow.current;
				if (lift === null) {
					const far =
						Math.abs(event.clientX - pressed.x) +
							Math.abs(event.clientY - pressed.y) >
						DRAG_START_PX;
					if (far) start(pressed.id, "pointer");
					return;
				}
				if (lift.mode !== "pointer") return;
				event.preventDefault();
				dragTo(event.clientY);
				scrollNear(pressed.handle, event.clientY);
			},
			onPointerUp: (event) => {
				const pressed = press.current;
				press.current = null;
				if (pressed === null || pressed.pointer !== event.pointerId) return;
				const lift = liftNow.current;
				if (lift !== null && lift.mode === "pointer") {
					drop();
					return;
				}
				// a tap: lift for Lên / Xuống, or drop what the tap lifted
				if (lift === null) start(pressed.id, "keys");
				else if (lift.id === pressed.id) drop();
			},
			onPointerCancel: () => {
				press.current = null;
				if (liftNow.current?.mode === "pointer") cancel();
			},
			onKeyDown: (event) => {
				if (disabled) return;
				const lift = liftNow.current;
				const key = event.key;
				if (key === " " || key === "Enter") {
					event.preventDefault();
					if (lift === null) start(id, "keys");
					else if (lift.id === id) drop();
					return;
				}
				if (lift === null || lift.id !== id) return;
				if (key === "ArrowUp" || key === "ArrowLeft") {
					event.preventDefault();
					step(-1);
				} else if (key === "ArrowDown" || key === "ArrowRight") {
					event.preventDefault();
					step(1);
				} else if (key === "Home") {
					event.preventDefault();
					step(-lift.order.length);
				} else if (key === "End") {
					event.preventDefault();
					step(lift.order.length);
				} else if (key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					cancel();
				}
			},
		}),
		row: (id) => (element) => {
			if (element === null) rows.current.delete(id);
			else rows.current.set(id, element);
		},
		step: (delta) => step(delta, delta < 0 ? "up" : "down"),
		drop,
		cancel,
	};
}

const LIFTED =
	"relative z-10 -mx-2 rounded-card-xl bg-surface-raised px-2 shadow-[0_10px_24px_-6px_rgb(0_0_0/0.28)]";

/** The classes of a row while it is lifted (the shadow of the design's drag). */
export const liftedRow = (lifted: boolean): string => (lifted ? LIFTED : "");

/** The handle (⠿) of a row: a 44 px button that drags, or lifts with Space or a tap. */
export function GripHandle({
	reorder,
	id,
	label,
	testId,
}: {
	readonly reorder: Reorder;
	readonly id: string;
	readonly label: string;
	readonly testId?: string;
}) {
	const { t } = useI18n();
	const lifted = reorder.lifted === id;
	return (
		<button
			type="button"
			aria-label={t("menuEdit.reorder.handle", { name: label })}
			aria-pressed={lifted}
			aria-describedby="menu-reorder-help"
			data-reorder-id={id}
			data-reorder-control="handle"
			data-testid={testId}
			className={`flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${lifted ? "bg-surface-sunken text-ink" : ""}`}
			{...reorder.handle(id)}
		>
			<GripIcon />
		</button>
	);
}

/** Lên / Xuống / Xong / Hủy beside a row lifted without dragging. */
export function StepBar({
	reorder,
	id,
}: {
	readonly reorder: Reorder;
	readonly id: string;
}) {
	const { t } = useI18n();
	if (!reorder.stepping || reorder.lifted !== id) return null;
	const index = reorder.order.indexOf(id);
	const small = `${button.secondary} min-h-11! px-3!`;
	// Escape puts the row back from any of these buttons, as from the handle
	const putBack = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		reorder.cancel();
	};
	return (
		<div
			className="flex flex-wrap items-center gap-2 pb-2 pl-12"
			data-testid="reorder-steps"
		>
			<button
				type="button"
				className={small}
				disabled={index <= 0}
				onClick={() => reorder.step(-1)}
				onKeyDown={putBack}
				data-reorder-id={id}
				data-reorder-control="up"
			>
				<UpIcon size={20} />
				{t("menuEdit.reorder.up")}
			</button>
			<button
				type="button"
				className={small}
				disabled={index >= reorder.order.length - 1}
				onClick={() => reorder.step(1)}
				onKeyDown={putBack}
				data-reorder-id={id}
				data-reorder-control="down"
			>
				<DownIcon size={20} />
				{t("menuEdit.reorder.down")}
			</button>
			<button
				type="button"
				className={`${button.primary} min-h-11! px-3!`}
				onClick={reorder.drop}
				onKeyDown={putBack}
				data-testid="reorder-done"
			>
				<CheckIcon size={20} />
				{t("menuEdit.reorder.done")}
			</button>
			<button
				type="button"
				className={button.quiet}
				onClick={reorder.cancel}
				onKeyDown={putBack}
			>
				{t("common.cancel")}
			</button>
		</div>
	);
}

/** The screen's one live line: the same words twice are said twice (a no-break space tells them apart). */
export function useVoice(): readonly [string, (text: string) => void] {
	const [text, setText] = useState("");
	return [
		text,
		(next: string) =>
			setText((previous) => (previous === next ? `${next} ` : next)),
	];
}

/** The help the handles point to, and the live line that says each step. Once per screen. */
export function ReorderVoice({ text }: { readonly text: string }) {
	const { t } = useI18n();
	return (
		<>
			<p id="menu-reorder-help" className="sr-only">
				{t("menuEdit.reorder.help")}
			</p>
			<p className="sr-only" aria-live="assertive" data-testid="reorder-voice">
				{text}
			</p>
		</>
	);
}

/** A line of help with the handle drawn where the catalogue's text says {handle} ("Kéo ⠿ để đổi chỗ …"). */
export function HandleText({
	text,
}: {
	readonly text: (handle: string) => string;
}) {
	const parts = text("\u0000").split("\u0000");
	return (
		<>
			{parts.map((part, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed sentence
				<span key={index}>
					{index === 0 ? null : (
						<span className="inline-block align-text-bottom">
							<GripIcon size={16} />
						</span>
					)}
					{part}
				</span>
			))}
		</>
	);
}
