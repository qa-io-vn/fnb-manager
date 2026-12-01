import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { useMember } from "../../lib/session";
import { dayAndClock } from "../../lib/time";
import { Dialog } from "../../ui/dialog";
import { AlertIcon } from "../../ui/icons";
import { button } from "../../ui/kit";

export interface PriceRow {
	readonly key: string;
	readonly label: string;
	/** null for a size or a topping the save adds */
	readonly old: number | null;
	readonly next: number;
}

/**
 * "Đổi giá …?" (screen 22): before a save that changes a price, each changed price old → new, the ones kept, that
 * customers see the new price at once and placed orders keep theirs, the reminder to change the price on iPOS too
 * (the owner's rule: the bill's total must match the order), and who the price log will name.
 */
export function PriceConfirmDialog({
	name,
	changed,
	kept,
	busy,
	onBack,
	onConfirm,
}: {
	readonly name: string;
	readonly changed: readonly PriceRow[];
	readonly kept: readonly PriceRow[];
	readonly busy: boolean;
	readonly onBack: () => void;
	readonly onConfirm: () => void;
}) {
	const { t } = useI18n();
	const { member } = useMember();
	return (
		<Dialog
			title={t("menuEdit.price.title", { name })}
			size="sm"
			onClose={onBack}
			closeLabel={t("common.close")}
			busy={busy}
			testId="menu-price-confirm"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onBack}
						disabled={busy}
					>
						{t("common.back")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={onConfirm}
						disabled={busy}
						data-autofocus
						data-testid="menu-price-confirm-save"
					>
						{t("menuEdit.price.confirm")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<ul className="flex flex-col divide-y divide-line rounded-card-xl border-card border-line">
					{changed.map((row) => (
						<li
							key={row.key}
							className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
							data-testid="menu-price-row"
						>
							<span className="min-w-0 flex-1 font-bold">{row.label}</span>
							{row.old === null ? (
								<span className="text-ink-muted">
									{t("menuEdit.price.added")}
								</span>
							) : (
								<>
									<span className="sr-only">{t("menuEdit.price.from")}</span>
									<span className="tabular-nums text-ink-muted line-through">
										{formatVnd(Math.round(row.old))}
									</span>
									<span aria-hidden="true">→</span>
									<span className="sr-only">{t("menuEdit.price.to")}</span>
								</>
							)}
							<span className="text-lg font-extrabold tabular-nums">
								{formatVnd(Math.round(row.next))}
							</span>
						</li>
					))}
					{kept.map((row) => (
						<li key={row.key} className="flex items-center gap-3 px-4 py-3">
							<span className="min-w-0 flex-1 font-bold">{row.label}</span>
							<span className="text-ink-muted">
								{t("menuEdit.price.kept", {
									amount: formatVnd(Math.round(row.next)),
								})}
							</span>
						</li>
					))}
				</ul>
				<p className="text-body">{t("menuEdit.price.lead")}</p>
				<p
					className="flex gap-2 rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold"
					data-testid="menu-price-ipos"
				>
					<AlertIcon />
					<span>{t("menuEdit.price.ipos")}</span>
				</p>
				<p className="text-sm text-ink-muted">
					{t("menuEdit.price.log", {
						name: member.display_name,
						time: dayAndClock(Date.now()),
					})}
				</p>
			</div>
		</Dialog>
	);
}
