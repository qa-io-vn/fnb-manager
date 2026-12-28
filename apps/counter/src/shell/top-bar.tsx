import config from "virtual:counter-config";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { NameTag } from "@fnb/zalo-mini/ui-kit";
import { type ReactNode, useEffect, useState } from "react";
import { useBrandName } from "../lib/brand-name";
import { brandInitials } from "../lib/counter-brand";
import { clockOf } from "../lib/time";
import type { Member } from "../lib/zalo-login";
import { LogoutIcon } from "../ui/icons";

/**
 * The brand: its mark where its theme has a wordmark, its name, the word for the counter and who is on shift. The name
 * is the build's own title, or, in the neutral build, the display name the database gives after the sign-in; until it
 * is known (or when it cannot be read) nothing is drawn in its place.
 *
 * On a phone (below sm) the mark stands for the name and the name is kept for screen readers only: the theme's
 * wordmark, else the name's own initials in capitals (brandInitials), drawn on phones only. A name with no letter to
 * draw is cut with an ellipsis as before. The mark keeps its size there whatever stands beside it (max-sm:shrink-0):
 * the pills once pushed it under themselves.
 */
function Mark({ onShift }: { readonly onShift: readonly string[] }) {
	const { t } = useI18n();
	const wordmark = config.theme?.wordmark ?? null;
	const title = useBrandName();
	const initials =
		wordmark === null && title !== "" ? brandInitials(title) : null;
	const letters = wordmark ?? initials;
	return (
		<div
			className={`flex min-w-0 items-center gap-2.5 ${letters === null ? "" : "max-sm:shrink-0"}`}
		>
			{letters === null ? null : (
				<span
					aria-hidden="true"
					className={`flex size-9 shrink-0 items-center justify-center rounded-tile text-sm font-black ${wordmark === null ? "sm:hidden" : ""}`}
					style={{
						background: "var(--brand-hero, var(--accent))",
						color: "var(--brand-hero-ink, var(--accent-ink))",
					}}
					data-testid="brand-mark"
				>
					{[...letters].slice(0, 2).join("")}
				</span>
			)}
			<div className="flex min-w-0 flex-col gap-0.5">
				<div className="flex min-w-0 items-baseline gap-2">
					{title === "" ? null : (
						<span
							className={`truncate text-lg font-extrabold ${letters === null ? "" : "max-sm:sr-only"}`}
							data-testid="brand-name"
						>
							{title}
						</span>
					)}
					<span className="kicker hidden text-highlight sm:inline">
						{t("app.kicker")}
					</span>
				</div>
				<OnShift names={onShift} />
			</div>
		</div>
	);
}

// a mark that cannot be in a person's name: the sentence is cut where the names go
const NAMES_AT = "\uE000";

/**
 * Who is on shift, in the brand's sentence with each name on a tag. The counter reads only the signed-in person's own
 * shift (a staff member cannot read the others' clock-ins), so today this is that one person while they are clocked in.
 */
function OnShift({ names }: { readonly names: readonly string[] }) {
	const { t } = useI18n();
	if (names.length === 0) return null;
	const [before = "", after = ""] = t("topbar.onShift", {
		names: NAMES_AT,
	}).split(NAMES_AT);
	return (
		<p
			className="hidden items-center gap-1.5 text-sm text-ink-muted md:flex"
			data-testid="on-shift"
		>
			{before.trim() === "" ? null : <span>{before.trim()}</span>}
			{names.map((name) => (
				<NameTag key={name} className="px-2! py-0! text-sm">
					{name}
				</NameTag>
			))}
			{after.trim() === "" ? null : <span>{after.trim()}</span>}
		</p>
	);
}

function Clock() {
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		const timer = setInterval(() => setNow(new Date()), 15_000);
		return () => clearInterval(timer);
	}, []);
	return (
		<time
			className="hidden text-base font-bold tabular-nums lg:block"
			dateTime={now.toISOString()}
			data-testid="clock"
		>
			{clockOf(now)}
		</time>
	);
}

function AccountMenu({
	member,
	menu,
	onSignOut,
}: {
	readonly member: Member;
	/** this device's own switches, above "Đăng xuất" */
	readonly menu?: ReactNode;
	readonly onSignOut: () => void;
}) {
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const initial = [...member.display_name.trim()][0]?.toUpperCase() ?? "?";
	// below the sm breakpoint only the initial shows, so the button carries its name in words of its own: the person and
	// their role, the same words the wider screens show beside the initial. The name is text inside the button, not an
	// aria-label: a label would have to hold every word the eye sees, the initial included (WCAG 2.5.3, label in name)
	return (
		<div className="relative max-sm:ml-auto">
			<button
				type="button"
				aria-expanded={open}
				aria-haspopup="menu"
				onClick={() => setOpen((value) => !value)}
				data-testid="account"
				className="flex min-h-11 items-center gap-2 rounded-control px-1.5 focus-visible:outline-2 focus-visible:outline-focus"
			>
				<span
					aria-hidden="true"
					className="flex size-9 items-center justify-center rounded-full bg-accent text-sm font-bold text-accent-ink"
				>
					{initial}
				</span>
				<span
					aria-hidden="true"
					className="hidden text-left text-sm leading-tight font-bold sm:block"
				>
					{member.display_name}{" "}
					<span className="block font-semibold text-ink-muted">
						{t(`role.${member.role}`)}
					</span>
				</span>
				<span className="sr-only">
					{t("account.menu", {
						name: member.display_name,
						role: t(`role.${member.role}`),
					})}
				</span>
			</button>
			{open ? (
				<div
					role="menu"
					className="absolute top-full right-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-card-xl border-card border-line bg-surface-raised p-1 shadow-card"
				>
					{menu}
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							onSignOut();
						}}
						data-testid="sign-out"
						className="flex min-h-12 w-full items-center gap-2 rounded-card-xl px-3 text-left font-bold hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-focus"
					>
						<LogoutIcon />
						{t("account.signOut")}
					</button>
				</div>
			) : null}
		</div>
	);
}

/**
 * The top bar: the brand with "Quầy" and who is on shift, the status pills (taking orders, shift, sound, network), the
 * person and the time. `onShift` are the names to show as on shift.
 *
 * On a phone (below sm) the pills have a line of their own under the brand and the person, with their words: five
 * pills of an icon each did not fit beside the mark, and a dot or a globe alone says nothing. The line scrolls
 * sideways when it is longer than the screen; what needs a tap or went wrong stands first, and a pill that only says
 * all is well is left out there (StatusChip's `quiet`).
 */
export function TopBar({
	member,
	pills,
	menu,
	onShift = [],
	onSignOut,
}: {
	readonly member: Member;
	readonly pills: ReactNode;
	readonly menu?: ReactNode;
	readonly onShift?: readonly string[];
	readonly onSignOut: () => void;
}) {
	return (
		<header className="flex min-h-16 shrink-0 items-center gap-x-3 border-b border-line bg-surface-raised px-4 max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2 md:px-5 print:hidden">
			<Mark onShift={onShift} />
			<div
				className="flex items-center gap-2 max-sm:order-last max-sm:basis-full max-sm:overflow-x-auto sm:ml-auto sm:shrink-0"
				data-testid="status-pills"
			>
				{pills}
			</div>
			<AccountMenu member={member} menu={menu} onSignOut={onSignOut} />
			<Clock />
		</header>
	);
}

/**
 * A pill of the top bar: an icon and a short word, never colour alone. The word shows on a phone (the pills' own
 * line) and on a wide screen; a tablet in between shows the icon and reads the word aloud.
 */
export function StatusChip({
	icon,
	children,
	tone = "neutral",
	onClick,
	label,
	testId,
	wordsFrom = "lg",
	pressed,
	quiet = false,
}: {
	readonly icon?: ReactNode;
	readonly children: ReactNode;
	readonly tone?: "neutral" | "positive" | "negative" | "warning";
	readonly onClick?: () => void;
	readonly label?: string;
	readonly testId?: string;
	/** from which screen width the words show beside the icon (a long one waits for the wide tablet); smaller screens read it aloud */
	readonly wordsFrom?: "lg" | "xl";
	/** a chip that switches something on and off says whether it is on */
	readonly pressed?: boolean;
	/** all is well and a tap does nothing: a phone, short of room, leaves the pill out */
	readonly quiet?: boolean;
}) {
	const tones = {
		neutral: "border-line bg-surface-raised text-ink",
		positive: "border-line bg-surface-raised text-ink",
		negative: "border-transparent bg-negative-soft text-ink",
		warning: "border-transparent bg-warning-soft text-ink",
	} as const;
	const dot = {
		neutral: null,
		positive: "bg-positive",
		negative: "bg-negative",
		warning: "bg-warning",
	} as const;
	const body = (
		<>
			{dot[tone] === null ? null : (
				<span
					aria-hidden="true"
					className={`size-2.5 rounded-full ${dot[tone]}`}
				/>
			)}
			{icon}
			<span
				className={`hidden whitespace-nowrap max-sm:inline ${wordsFrom === "xl" ? "xl:inline" : "lg:inline"}`}
				data-testid="chip-words"
			>
				{children}
			</span>
			<span
				className={`sr-only max-sm:hidden ${wordsFrom === "xl" ? "xl:hidden" : "lg:hidden"}`}
			>
				{children}
			</span>
		</>
	);
	// on the phone's line: what needs a tap or went wrong first, a quiet pill not at all
	const onPhone = quiet
		? "max-sm:hidden"
		: tone === "warning" || tone === "negative"
			? "max-sm:order-first"
			: "";
	const classes =
		`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-3 text-sm font-bold ${tones[tone]} ${onPhone}`.trimEnd();
	return onClick === undefined ? (
		<span className={classes} data-testid={testId}>
			{body}
		</span>
	) : (
		<button
			type="button"
			onClick={onClick}
			aria-label={label}
			aria-pressed={pressed}
			className={`${classes} focus-visible:outline-2 focus-visible:outline-focus`}
			data-testid={testId}
		>
			{body}
		</button>
	);
}
