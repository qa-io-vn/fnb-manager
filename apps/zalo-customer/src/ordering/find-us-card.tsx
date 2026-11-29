import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { kitButton, NameTag, PinBadge, useI18n } from "@fnb/zalo-mini/react";
import type { OpenState } from "./me";

// C08's "find us" card (design v2): a small drawn map with the store's pin and the brand's answer in a tag pointing at
// it, then the name and address, whether the store is open with today's hours, and "Chỉ đường", which opens the
// address sheet (never a map: an outbound link). The map is a drawing of no real place: two roads, a park and a pond
// in the theme's colours, the same for every store. It is a picture, hidden from assistive technology.

function DrawnMap() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 328 124"
			preserveAspectRatio="xMidYMid slice"
			className="absolute inset-0 size-full"
		>
			<rect width="328" height="124" fill="var(--surface-sunken)" />
			<path
				d="M236 -10c46-12 96 14 92 52-4 30-48 34-74 12-20-16-36-52-18-64z"
				fill="var(--positive-soft)"
			/>
			<path
				d="M-10 104c30-18 80-14 96 20v20h-96z"
				fill="var(--positive-soft)"
			/>
			<g
				fill="none"
				stroke="var(--surface-raised)"
				strokeLinecap="round"
				strokeWidth="16"
			>
				<path d="M-10 78c80-10 190 12 348-8" />
				<path d="M118 -10c6 50 22 96 8 144" strokeWidth="12" />
			</g>
			<path
				d="M250 128c4-24-6-40 0-52-30 0-60-2-96-6"
				fill="none"
				stroke="var(--color-primary)"
				strokeWidth="3"
				strokeDasharray="1 8"
				strokeLinecap="round"
			/>
		</svg>
	);
}

export function FindUsCard({
	store,
	open,
	onDirections,
}: {
	readonly store: CustomerStore;
	readonly open: OpenState;
	readonly onDirections: (() => void) | null;
}) {
	const { t } = useI18n();
	return (
		<section
			className="overflow-hidden rounded-card border-card border-line/60 bg-surface-raised shadow-card"
			data-testid="find-us"
			aria-label={t("me.find.title")}
		>
			<div className="relative h-[124px]" data-art="map">
				<DrawnMap />
				<div className="absolute top-[18px] left-[118px] flex items-start gap-1">
					<PinBadge tone="primary" size={44} />
					<NameTag className="mt-1 text-[20px] leading-tight">
						{t("me.find.answer")}
					</NameTag>
				</div>
			</div>
			<div className="flex items-center gap-3 px-4 py-3">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<p className="font-hand text-[17px] leading-tight text-highlight">
						{t("me.find.kicker")}
					</p>
					<p
						className="text-[15px] font-bold text-ink break-words"
						data-testid="find-us-place"
					>
						{store.address === null
							? store.name
							: t("me.find.place", {
									name: store.name,
									address: store.address,
								})}
					</p>
					{open.kind === "unknown" ? null : (
						<p
							className="text-[13px] text-ink-muted"
							data-testid="find-us-open"
							data-state={open.kind}
						>
							<span
								className={`font-bold ${open.kind === "open" ? "text-positive" : "text-ink"}`}
							>
								{t(
									open.kind === "open"
										? "me.find.open"
										: open.kind === "closed"
											? "me.find.closed"
											: "me.find.closedToday",
								)}
							</span>
							{open.kind === "closed_today" ? null : ` · ${open.hours}`}
						</p>
					)}
				</div>
				{onDirections === null ? null : (
					<button
						type="button"
						className={`${kitButton.primary} shrink-0`}
						onClick={onDirections}
						data-testid="find-us-directions"
					>
						{t("me.find.directions")}
					</button>
				)}
			</div>
		</section>
	);
}
