import { useI18n } from "@fnb/zalo-mini/i18n";
import { useBoard } from "../orders/board-context";
import { AlertIcon } from "../ui/icons";
import { StatusChip } from "./top-bar";

/**
 * Whether the store takes orders from the customers' app, as the last answer of the board says (the queue's banner says
 * why when it does not): nothing before the first answer. Its words are the catalogue's, so a brand's copy pack gives
 * them its voice; a pause or a closed store keeps the plain words.
 */
export function OrderingChip() {
	const { t } = useI18n();
	const { state } = useBoard();
	if (state.ordering === null) return null;
	return state.ordering.accepting ? (
		<StatusChip tone="positive" wordsFrom="xl" testId="ordering-chip">
			{t("status.accepting")}
		</StatusChip>
	) : (
		<StatusChip
			tone="warning"
			icon={<AlertIcon size={18} />}
			wordsFrom="xl"
			testId="ordering-chip"
		>
			{t("status.notAccepting")}
		</StatusChip>
	);
}
