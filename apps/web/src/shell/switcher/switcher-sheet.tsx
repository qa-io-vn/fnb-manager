import { useEffect, useId, useRef } from "react";
import { useT } from "../../i18n";
import { type SwitcherProps, SwitcherRows } from "./switcher-rows";

/** The switcher on a phone (a lazy chunk): a bottom sheet over the page; Escape or the backdrop closes it. */
export function SwitcherSheet({ selectedTenantId, onDone }: SwitcherProps) {
	const t = useT();
	const titleId = useId();
	const panel = useRef<HTMLDivElement>(null);
	useEffect(() => {
		panel.current?.focus();
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onDone();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onDone]);
	return (
		<div className="fixed inset-0 z-40 flex items-end bg-black/40">
			<button
				type="button"
				aria-label={t("shell.system.close")}
				className="absolute inset-0 cursor-default"
				onClick={onDone}
			/>
			<div
				ref={panel}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				className="relative max-h-[80vh] w-full overflow-y-auto rounded-t-2xl bg-surface-raised p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-lg outline-none"
				data-testid="switcher-sheet"
			>
				<div className="mb-2 flex items-center justify-between">
					<h2 id={titleId} className="text-lg font-semibold">
						{t("shell.shop")}
					</h2>
					<button
						type="button"
						onClick={onDone}
						className="min-h-11 px-2 text-sm underline"
					>
						{t("shell.system.close")}
					</button>
				</div>
				<SwitcherRows selectedTenantId={selectedTenantId} onDone={onDone} />
			</div>
		</div>
	);
}
