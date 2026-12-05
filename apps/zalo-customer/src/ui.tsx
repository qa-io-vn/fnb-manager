import { Failed as FailedView, type Failure } from "@fnb/ordering";

// The shared pieces live in @fnb/ordering (ui.tsx), which the ordering screens and the web ordering app use too.
export {
	BackButton,
	Badge,
	Card,
	CheckControl,
	dangerButton,
	fieldClass,
	HomeSkeleton,
	IconBadge,
	Loading,
	loadFailureKey as failureKey,
	NoStores,
	primaryButton,
	quietButton,
	rowButton,
	Screen,
	SectionTitle,
	Spinner,
	secondaryButton,
} from "@fnb/ordering";

/** "The data could not be loaded", with the technical detail under it in a Development build only. */
export function Failed({
	failure,
	onRetry,
	detail,
}: {
	readonly failure: Failure;
	readonly onRetry: () => void;
	readonly detail?: string | undefined;
}) {
	const shown =
		import.meta.env.VITE_MINI_APP_STAGE === "development" ? detail : undefined;
	return <FailedView failure={failure} onRetry={onRetry} detail={shown} />;
}
