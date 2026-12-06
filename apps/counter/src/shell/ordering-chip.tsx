import { useI18n } from "@fnb/zalo-mini/i18n";
import { useState } from "react";
import { RpcError, rpc } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { clockOf } from "../lib/time";
import { useBoard } from "../orders/board-context";
import { useNow } from "../orders/order-bits";
import { AlertIcon } from "../ui/icons";
import { useToast } from "../ui/toast";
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

/** How long one tap holds web orders (design proposal 2.5, "Order flooding"); staff may hold them for an hour at most. */
export const WEB_PAUSE_MINUTES = 30;

/**
 * "Tạm dừng web": one tap holds orders from the web (table QR and website) for 30 minutes while the Mini App and the
 * counter keep ordering; while held the chip says until when and one tap opens them again. The board's next answer
 * confirms it.
 */
export function WebPauseChip() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { state } = useBoard();
	const { show } = useToast();
	const now = useNow(15_000);
	// what the last tap answered, until the board's next answer says the same
	const [answered, setAnswered] = useState<{
		until: string | null;
		board: string | null;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	if (state.ordering === null) return null;
	const until =
		answered !== null && answered.board === state.webPausedUntil
			? answered.until
			: state.webPausedUntil;
	const paused = until !== null && Date.parse(until) > now;
	const toggle = async () => {
		setBusy(true);
		try {
			const answer = await rpc<{ web_paused_until: string | null }>(
				client,
				"counter_set_web_pause",
				{ p_store: store.id, p_minutes: paused ? 0 : WEB_PAUSE_MINUTES },
			);
			setAnswered({
				until: answer.web_paused_until,
				board: state.webPausedUntil,
			});
			show(
				answer.web_paused_until === null
					? t("webPause.resumed")
					: t("webPause.paused", { time: clockOf(answer.web_paused_until) }),
			);
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<button
			type="button"
			className={`inline-flex min-h-12 items-center gap-2 rounded-control border-outline px-3 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
				paused
					? "border-transparent bg-warning-soft text-ink"
					: "border-line bg-surface-raised text-ink"
			}`}
			disabled={busy}
			onClick={() => void toggle()}
			aria-pressed={paused}
			data-testid="web-pause"
			data-paused={paused ? "true" : "false"}
		>
			{paused && until !== null
				? t("webPause.until", { time: clockOf(until) })
				: t("webPause.action")}
		</button>
	);
}
