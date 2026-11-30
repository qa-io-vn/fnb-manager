import { Component, type ErrorInfo, Fragment, type ReactNode } from "react";
import { BrandHero } from "./brand-theme";
import { useI18n } from "./i18n";

// One error boundary in the shell (deep dive B15): a screen that throws while it draws shows the brand's error screen
// with "Thử lại" instead of leaving the Mini App blank (standards §3.5, a white screen is refused at review). A
// Development build also prints a short code of the error, so a tester's screenshot says what failed.

const CODE_MAX_LENGTH = 120;

const primaryButton =
	"min-h-11 w-full rounded-control-xl bg-accent px-4 text-body font-semibold text-accent-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/** A short code of a thrown value for a Development build's error line: its name and the start of its message. */
export function crashCodeOf(error: unknown): string {
	const text =
		error instanceof Error
			? `${error.name}: ${error.message}`
			: typeof error === "string"
				? error
				: "unknown error";
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > CODE_MAX_LENGTH
		? `${line.slice(0, CODE_MAX_LENGTH - 1)}…`
		: line;
}

export interface CrashScreenProps {
	/** The error's code, shown only in a Development build; null hides it. */
	readonly code: string | null;
	readonly onRetry: () => void;
}

export function CrashScreen({ code, onRetry }: CrashScreenProps) {
	const { t } = useI18n();
	return (
		<main
			className="flex min-h-dvh flex-col gap-4 bg-surface px-4 py-6 text-ink"
			data-testid="crash-screen"
		>
			<BrandHero />
			<h1 className="text-xl font-semibold text-ink">
				{t("shell.crash.title")}
			</h1>
			<p role="alert" className="text-body text-ink">
				{t("shell.crash.body")}
			</p>
			{code === null ? null : (
				<p
					className="rounded-lg bg-surface-sunken px-2 py-1 font-mono text-sm break-words text-ink"
					data-testid="crash-code"
				>
					{code}
				</p>
			)}
			<button type="button" className={primaryButton} onClick={onRetry}>
				{t("shell.crash.retry")}
			</button>
		</main>
	);
}

export interface ErrorBoundaryProps {
	readonly children: ReactNode;
	/** Whether the error screen prints the error's code: a Development build only. */
	readonly showCode: boolean;
}

interface ErrorBoundaryState {
	readonly failed: boolean;
	readonly code: string;
	/** Bumped by "Thử lại" so that the screens below are drawn afresh. */
	readonly attempt: number;
}

export class ErrorBoundary extends Component<
	ErrorBoundaryProps,
	ErrorBoundaryState
> {
	override state: ErrorBoundaryState = { failed: false, code: "", attempt: 0 };

	static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
		return { failed: true, code: crashCodeOf(error) };
	}

	override componentDidCatch(error: unknown, info: ErrorInfo): void {
		console.error("a screen failed to draw", error, info.componentStack);
	}

	private readonly retry = (): void => {
		this.setState((previous) => ({
			failed: false,
			code: "",
			attempt: previous.attempt + 1,
		}));
	};

	override render(): ReactNode {
		if (this.state.failed) {
			return (
				<CrashScreen
					code={this.props.showCode ? this.state.code : null}
					onRetry={this.retry}
				/>
			);
		}
		return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
	}
}
