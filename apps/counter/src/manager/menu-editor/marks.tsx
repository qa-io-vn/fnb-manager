import { useI18n } from "@fnb/zalo-mini/i18n";
import { StatusPill } from "@fnb/zalo-mini/ui-kit";
import type { ItemMark } from "../../menu/menu-editor-api";
import { knownMarks } from "./model";
import { markName, markSymbol } from "./words";

/**
 * The marks after an item's name in the list (screen 16): ★ and ✦ as symbols with their names for assistive
 * technology, MỚI as a badge. The names are the catalogue's keys (menu.mark.*), which a brand's copy pack may word.
 */
export function MarkBadges({ labels }: { readonly labels: readonly string[] }) {
	const { t } = useI18n();
	return (
		<>
			{knownMarks(labels).map((mark) => {
				const symbol = markSymbol(mark);
				const name = markName(mark, t);
				return symbol === null ? (
					<span key={mark} className="ml-1.5 inline-flex align-middle">
						<StatusPill tone="negative">
							<span className="uppercase">{name}</span>
						</StatusPill>
					</span>
				) : (
					<span key={mark} data-mark={mark}>
						<span className="ml-1 font-bold text-warning" aria-hidden="true">
							{symbol}
						</span>
						<span className="sr-only"> · {name}</span>
					</span>
				);
			})}
		</>
	);
}

/** A mark's chip in the item editor (screen 20): pressed or not, its symbol and its name. */
export function markLabel(mark: ItemMark, name: string): string {
	const symbol = markSymbol(mark);
	return symbol === null ? name : `${symbol} ${name}`;
}
