import type { CSSProperties, ReactNode } from "react";

// The three shapes a brand answers with (design system 2.4): one tile whose outer corner comes to a point. Upright and
// filled it is the answer tile (a line the brand says back to the customer); turned so the point is at the bottom it is
// the pin badge (where something is: a table, the shop on a map); small and outlined it is the name tag (what a thing
// is called). The corners follow the theme's shape (`--radius-panel` for the tile, `--radius-tile` for the tag), the
// colours its roles, so another brand restyles all three from its configuration. Each one is marked `data-art`: the
// screen checks keep art away from prices and from errors.
//
// The contrast rule lives here, not in the screens: light text stands on the brand's primary colour (`primary`, which
// may be as low as 3:1 against the light ink) only when every text on the shape is bold and at least 24 px; any smaller
// or lighter text moves the shape onto the darker variant (`hero`, 4.5:1). A caller cannot ask for the primary ground.

/** From this size on, bold text counts as large text (WCAG 2.2 SC 1.4.3: 18.66 px bold; the handbooks say 24). */
export const LARGE_BOLD_PX = 24;

export type AnswerGround = "primary" | "deep";

export interface DrawnText {
	readonly px: number;
	readonly bold: boolean;
}

/** The ground light text may stand on: the primary colour only when every text is bold and 24 px or larger. */
export function answerGround(texts: readonly DrawnText[]): AnswerGround {
	return texts.every((text) => text.bold && text.px >= LARGE_BOLD_PX)
		? "primary"
		: "deep";
}

const GROUND: Readonly<Record<AnswerGround, string>> = {
	primary: "var(--brand-primary, var(--brand-hero, var(--accent)))",
	deep: "var(--brand-hero, var(--accent))",
};
const LIGHT_INK = "var(--brand-hero-ink, var(--accent-ink))";
/** The pointed corner: nearly square, and never rounder than the shape's own corners. */
const POINT_PX = 3;

export const POINT_CORNERS = ["bl", "br", "tl", "tr"] as const;
export type PointCorner = (typeof POINT_CORNERS)[number];

// the four corners one by one: three take the shape's radius and one comes to the point
function pointed(radius: string, corner: PointCorner): CSSProperties {
	const tip = `min(${POINT_PX}px, ${radius})`;
	return {
		borderTopLeftRadius: corner === "tl" ? tip : radius,
		borderTopRightRadius: corner === "tr" ? tip : radius,
		borderBottomRightRadius: corner === "br" ? tip : radius,
		borderBottomLeftRadius: corner === "bl" ? tip : radius,
	};
}

export interface AnswerTileProps {
	/** The answer: one short bold line in the display font. */
	readonly answer: string;
	/** A short line above the answer, in the hand font, under 24 px: it moves the tile onto the darker ground. */
	readonly lead?: string;
	/** The size of the answer in px (40 by default); under 24 the tile takes the darker ground. */
	readonly size?: number;
	/** The corner that comes to a point: towards the person or the thing answered (bottom left by default). */
	readonly point?: PointCorner;
	readonly className?: string;
	readonly testId?: string;
}

const LEAD_PX = 20;

/** A filled tile with one pointed corner that says the brand's answer; the words are plain text. */
export function AnswerTile({
	answer,
	lead,
	size = 40,
	point = "bl",
	className = "",
	testId,
}: AnswerTileProps) {
	const ground = answerGround([
		{ px: size, bold: true },
		...(lead === undefined ? [] : [{ px: LEAD_PX, bold: false }]),
	]);
	return (
		<div
			data-art="answer"
			data-ground={ground}
			data-point={point}
			data-testid={testId}
			className={`flex min-w-0 flex-col items-center justify-center px-5 py-4 text-center ${className}`}
			style={{
				...pointed("var(--radius-panel, 1rem)", point),
				background: GROUND[ground],
				color: LIGHT_INK,
			}}
		>
			{lead === undefined ? null : (
				<span
					className="font-hand leading-tight"
					style={{ fontSize: `${LEAD_PX}px` }}
				>
					{lead}
				</span>
			)}
			<span
				className="font-display font-extrabold break-words"
				style={{ fontSize: `${size}px`, lineHeight: 1.05 }}
			>
				{answer}
			</span>
		</div>
	);
}

export type PinBadgeTone = "light" | "primary";

export interface PinBadgeProps {
	/** A short text in the pin (a table's number, three characters at most); left out, the pin holds a dot. */
	readonly text?: string;
	/** The width of the pin's head in px (56 by default, 48 at least with a text so that it stays 24 px bold). */
	readonly size?: number;
	/**
	 * `light`: the light ink as the fill with the darker brand colour as the text, for a pin on the brand's own ground;
	 * `primary`: the brand's primary colour with light content, for a pin on a page or a map.
	 */
	readonly tone?: PinBadgeTone;
	readonly className?: string;
	readonly testId?: string;
}

/** The longest text a pin shows; a longer one is left out (the caller says the whole thing in words beside it). */
export const PIN_TEXT_MAX = 3;
const PIN_MIN_WITH_TEXT = 48;

/**
 * A map pin: a round head whose lower corner comes to a point. It is a picture (`aria-hidden`): what it marks is always
 * said in words next to it. Its text is bold and never under 24 px, so both tones hold the large-text contrast the
 * theme checks (`hero` on `hero_ink`, `hero_ink` on `primary`).
 */
export function PinBadge({
	text,
	size = 56,
	tone = "light",
	className = "",
	testId,
}: PinBadgeProps) {
	const shown =
		text !== undefined && [...text].length <= PIN_TEXT_MAX && text !== ""
			? text
			: null;
	const head = shown === null ? size : Math.max(size, PIN_MIN_WITH_TEXT);
	const fill = tone === "light" ? LIGHT_INK : GROUND.primary;
	const ink = tone === "light" ? GROUND.deep : LIGHT_INK;
	const fontPx = Math.max(LARGE_BOLD_PX, Math.round(head * 0.46));
	return (
		<span
			aria-hidden="true"
			data-art="pin"
			data-tone={tone}
			data-testid={testId}
			className={`relative inline-block shrink-0 ${className}`}
			// a square turned 45 degrees reaches 0.707 of its side below its centre: the head plus the point
			style={{ width: `${head}px`, height: `${Math.ceil(head * 1.21)}px` }}
		>
			<span
				className="absolute top-0 left-0"
				style={{
					width: `${head}px`,
					height: `${head}px`,
					borderTopLeftRadius: "50%",
					borderTopRightRadius: "50%",
					borderBottomLeftRadius: "50%",
					borderBottomRightRadius: `${POINT_PX}px`,
					transform: "rotate(45deg)",
					background: fill,
				}}
			/>
			<span
				className="absolute top-0 left-0 flex items-center justify-center font-display font-extrabold"
				style={{
					width: `${head}px`,
					height: `${head}px`,
					color: ink,
					fontSize: `${fontPx}px`,
					lineHeight: 1,
				}}
			>
				{shown ?? (
					<span
						className="block rounded-full"
						style={{
							width: `${Math.round(head * 0.3)}px`,
							height: `${Math.round(head * 0.3)}px`,
							background: ink,
						}}
					/>
				)}
			</span>
		</span>
	);
}

export interface NameTagProps {
	/** What the tag says: a name, a short answer. Plain text or inline elements. */
	readonly children: ReactNode;
	/** The corner that points at the thing named (bottom left by default). */
	readonly point?: PointCorner;
	readonly className?: string;
	readonly testId?: string;
}

/**
 * A small outlined tag with one pointed corner, aimed at what it names. Its text is the ink on a raised surface, a pair
 * every theme holds at 4.5:1, so it may be any size.
 */
export function NameTag({
	children,
	point = "bl",
	className = "",
	testId,
}: NameTagProps) {
	return (
		<span
			data-art="tag"
			data-point={point}
			data-testid={testId}
			className={`inline-flex min-w-0 items-center border-solid border-ink bg-surface-raised px-3 py-1.5 font-display font-extrabold text-ink ${className}`}
			style={{
				...pointed("var(--radius-tile, 0.75rem)", point),
				borderWidth: "max(1.5px, var(--outline-width, 1.5px))",
			}}
		>
			{children}
		</span>
	);
}
