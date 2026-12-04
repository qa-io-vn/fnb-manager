import { type SwitcherProps, SwitcherRows } from "./switcher-rows";

/** The switcher's desktop menu (a lazy chunk, inside the top bar's popover). */
export function SwitcherMenu(props: SwitcherProps) {
	return (
		<div className="max-h-[70vh] overflow-y-auto" data-testid="switcher-menu">
			<SwitcherRows {...props} />
		</div>
	);
}
