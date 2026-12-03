import type { StaffSessionFailure } from "@fnb/zalo-mini";
import {
	FailureDetail,
	sessionFailureKeys,
	useI18n,
} from "@fnb/zalo-mini/react";
import { type ReactNode, useEffect, useRef } from "react";
import { primaryButton, Spinner } from "../ui";

// The entry screens every launch may show (connecting, a failed sign-in) and the parts all entry screens share. The
// onboarding, notice, pairing and refusal screens (screens.tsx) are seen once or rarely, so they load on demand (G-107);
// a failed sign-in stays here, as it may be shown with no network to fetch anything.

export function Screen({
	name,
	title,
	children,
}: {
	readonly name: string;
	readonly title: string;
	readonly children: ReactNode;
}) {
	const headingRef = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		headingRef.current?.focus({ preventScroll: true });
	}, []);
	return (
		<section
			data-testid="entry-screen"
			data-screen={name}
			className="flex flex-col gap-4 px-4 pt-6 pb-8"
		>
			<h1
				ref={headingRef}
				tabIndex={-1}
				className="text-xl font-semibold text-ink outline-none"
			>
				{title}
			</h1>
			{children}
		</section>
	);
}

export function PrimaryButton({
	children,
	busy = false,
	disabled = false,
	onClick,
	type = "button",
}: {
	readonly children: ReactNode;
	readonly busy?: boolean;
	readonly disabled?: boolean;
	readonly onClick?: () => void;
	readonly type?: "button" | "submit";
}) {
	return (
		<button
			type={type}
			className={primaryButton}
			data-action="primary"
			disabled={disabled || busy}
			aria-busy={busy}
			onClick={onClick}
		>
			{busy ? <Spinner /> : null}
			{children}
		</button>
	);
}

export function ConnectingScreen() {
	const { t } = useI18n();
	return (
		<section
			data-testid="entry-screen"
			data-screen="connecting"
			className="flex flex-col gap-4 px-4 py-6"
		>
			<div
				role="status"
				aria-live="polite"
				className="flex items-center gap-3 text-body text-ink"
			>
				<span
					aria-hidden="true"
					className="size-5 animate-spin rounded-full border-2 border-line border-t-accent"
				/>
				{t("entry.connecting")}
			</div>
		</section>
	);
}

/**
 * A sign-in that failed, worded by its reason (S2): no network, Zalo, a refusal, a 403 or an outage. A Development build
 * also prints the client's short code ("session 503 zalo_unavailable"), so a tester's screenshot says what failed.
 */
export function FailedScreen({
	reason,
	detail,
	onRetry,
}: {
	readonly reason: StaffSessionFailure;
	readonly detail: string | undefined;
	readonly onRetry: () => void;
}) {
	const { t } = useI18n();
	const keys = sessionFailureKeys(reason);
	return (
		<Screen name="failed" title={t(keys.title)}>
			<p className="text-body text-ink" data-reason={reason}>
				{t(keys.body)}
			</p>
			<FailureDetail detail={detail} />
			<PrimaryButton onClick={onRetry}>{t("entry.retry")}</PrimaryButton>
		</Screen>
	);
}
