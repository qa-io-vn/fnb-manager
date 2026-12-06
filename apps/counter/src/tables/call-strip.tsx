import { useI18n } from "@fnb/zalo-mini/i18n";
import { useState } from "react";
import { RpcError, rpc } from "../lib/rpc";
import { useSession } from "../lib/session";
import { minutesBetween } from "../lib/time";
import { useBoard } from "../orders/board-context";
import { useNow } from "../orders/order-bits";
import type { BoardCall, CallReason } from "../orders/types";
import { BellIcon } from "../ui/icons";
import { button } from "../ui/kit";
import { useToast } from "../ui/toast";
import { reasonsOf, sortCalls } from "./table-bill";

/**
 * Answering a table's call: "Tới ngay" answers the whole call; a reason's own button ("Đã mang đá") clears that reason
 * only, and the last one cleared answers the call (design proposal 2.4). The board drops the call at its next poll.
 */
export function useCallActions(onDone?: () => void) {
	const { t } = useI18n();
	const { client } = useSession();
	const { removeCall } = useBoard();
	const { show } = useToast();
	const [busy, setBusy] = useState<string | null>(null);
	const run = async (key: string, work: () => Promise<boolean>) => {
		setBusy(key);
		try {
			if (await work()) show(t("tables.acknowledged"));
			onDone?.();
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(null);
		}
	};
	return {
		busy,
		ack: (callId: string) =>
			run(callId, async () => {
				await rpc(client, "counter_ack_call", { p_call: callId });
				removeCall(callId);
				return true;
			}),
		clear: (callId: string, reason: CallReason) =>
			run(`${callId}:${reason}`, async () => {
				const answer = await rpc<{ state: "open" | "acknowledged" }>(
					client,
					"counter_clear_call_reason",
					{ p_call: callId, p_reason: reason },
				);
				if (answer.state === "acknowledged") removeCall(callId);
				return answer.state === "acknowledged";
			}),
	};
}

/** A call's reasons as buttons that clear them: "Tính tiền" first. */
export function CallReasons({
	call,
	actions,
}: {
	readonly call: Pick<BoardCall, "id" | "reasons">;
	readonly actions: ReturnType<typeof useCallActions>;
}) {
	const { t } = useI18n();
	const reasons = reasonsOf(call);
	if (reasons.length === 0) return null;
	return (
		<ul className="flex flex-wrap gap-2" aria-label={t("calls.reasons")}>
			{reasons.map((reason) => (
				<li key={reason}>
					<button
						type="button"
						className={`min-h-12 rounded-control border-outline border-edge px-3 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
							reason === "bill"
								? "bg-negative-soft text-ink"
								: "bg-surface-raised text-ink"
						}`}
						disabled={actions.busy === `${call.id}:${reason}`}
						onClick={() => void actions.clear(call.id, reason)}
						aria-label={t("calls.clear", {
							reason: t(`calls.reason.${reason}`),
						})}
						data-testid="call-reason"
						data-reason={reason}
					>
						{t(`calls.reason.${reason}`)} ✓
					</button>
				</li>
			))}
		</ul>
	);
}

/**
 * The open calls above the queue and the map (design proposal 2.4): "Bàn 5 · Tính tiền" first, then the oldest, each
 * with how long it waits, its reasons to clear one by one and "Tới ngay". Nothing when no table calls.
 */
export function CallStrip({
	onBill,
}: {
	/** "Tính tiền bàn" for a call asking for the bill; left out where the bill cannot open */
	readonly onBill?: (call: BoardCall) => void;
}) {
	const { t } = useI18n();
	const { state } = useBoard();
	const now = useNow(10_000);
	const actions = useCallActions();
	if (state.calls.length === 0) return null;
	return (
		<section
			className="flex flex-col gap-2 rounded-card-xl bg-negative-soft p-3"
			aria-label={t("calls.title")}
			data-testid="call-strip"
		>
			<ul className="flex flex-col gap-2">
				{sortCalls(state.calls).map((call) => {
					const reasons = reasonsOf(call);
					return (
						<li
							key={call.id}
							className="flex flex-wrap items-center gap-3"
							data-testid="call-row"
							data-table={call.label}
						>
							<p className="flex items-center gap-2 font-extrabold">
								<BellIcon />
								{reasons.includes("bill")
									? t("calls.billLine", { table: call.label })
									: call.label}
								<span className="font-normal text-ink-muted">
									{t("calls.waiting", {
										minutes: minutesBetween(call.called_at, now),
									})}
								</span>
							</p>
							<CallReasons call={call} actions={actions} />
							<span className="ml-auto flex gap-2">
								{onBill !== undefined && reasons.includes("bill") ? (
									<button
										type="button"
										className={button.primary}
										onClick={() => onBill(call)}
										data-testid="call-open-bill"
									>
										{t("tableBill.open")}
									</button>
								) : null}
								<button
									type="button"
									className={button.destructive}
									disabled={actions.busy === call.id}
									onClick={() => void actions.ack(call.id)}
									data-testid="call-ack"
								>
									{t("tables.comeNow")}
								</button>
							</span>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
