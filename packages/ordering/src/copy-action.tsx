import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";

// The copy action of C08's sheets and of the offline state's Wi-Fi card (C16), in a module of its own so the offline
// state, which the ordering shell loads up front, does not bring the sheets with it.

type Copied = "idle" | "done" | "failed";

/** A button that copies a text and says so; the result is announced. */
export function CopyAction({
	text,
	label,
}: {
	readonly text: string;
	readonly label: string;
}) {
	const { t } = useI18n();
	const [copied, setCopied] = useState<Copied>("idle");
	const copy = () => {
		const clipboard =
			typeof navigator === "undefined" ? undefined : navigator.clipboard;
		if (clipboard === undefined) {
			setCopied("failed");
			return;
		}
		clipboard.writeText(text).then(
			() => setCopied("done"),
			() => setCopied("failed"),
		);
	};
	return (
		<>
			<button
				type="button"
				className={`${kitButton.secondary} w-full`}
				onClick={copy}
				data-testid="copy-action"
			>
				{label}
			</button>
			<p
				role="status"
				className="min-h-5 text-[13px] text-ink"
				data-testid="copy-result"
				data-state={copied}
			>
				{copied === "done"
					? t("sheet.copied")
					: copied === "failed"
						? t("sheet.copyFailed")
						: ""}
			</p>
		</>
	);
}
