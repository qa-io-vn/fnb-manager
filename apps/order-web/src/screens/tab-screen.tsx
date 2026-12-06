import { clock, Loading, primaryButton, Screen } from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { pickText } from "@fnb/zalo-mini/ordering";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useNavigate } from "react-router-dom";
import { tableRefusalOutcome } from "../refusals";
import { CallStaffButton } from "../table/call-sheet";
import { calledText, roundState, tabDishes, tabTotals } from "../table/table";
import { useTableLabel } from "../table/use-table-label";
import { useTableTab } from "../table/use-table-tab";

// #/ban: "Bàn 5 đã gọi", the table's tab (2.3 table screen 7). Every dish the table ordered from every phone and at the
// counter, added up, then each round with its state, and the running total with what is still to pay; never a name,
// a phone or a note (customer_table_orders answers none). It ends double orders between friends and answers "bàn mình
// hết bao nhiêu". "Gọi thêm món" starts a new basket at the same table; "Gọi tính tiền" calls staff for the bill.

export function TabScreen() {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const { state } = useTableTab();
	const fallbackLabel = useTableLabel();
	if (state.status === "loading") return <Loading />;
	if (state.status === "refused" || state.status === "failed")
		return (
			<Screen testId="tab">
				<p
					role="alert"
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
					data-testid="tab-problem"
					data-refusal={state.status === "refused" ? state.refusal : "network"}
				>
					{t(
						tableRefusalOutcome(
							state.status === "refused" ? state.refusal : "network",
						).key,
					)}
				</p>
				<CallStaffButton />
			</Screen>
		);
	const { tab } = state;
	const label = tab.label || fallbackLabel || "";
	const dishes = tabDishes(tab);
	const totals = tabTotals(tab);
	return (
		<Screen testId="tab">
			<div className="flex flex-col gap-1">
				<h1
					className="font-display text-[24px] font-extrabold text-ink"
					data-testid="tab-title"
				>
					{t("table.tab.title", { table: label })}
				</h1>
				<p className="text-body text-ink-muted">{t("table.tab.lead")}</p>
			</div>
			{tab.call === null ? null : (
				<p
					role="status"
					className="rounded-card-xl bg-positive-soft px-4 py-3 text-body font-semibold text-ink"
					data-testid="tab-call"
					data-reasons={tab.call.reasons.join(",")}
				>
					{calledText(tab.call.reasons, t)}
				</p>
			)}
			{dishes.length === 0 ? (
				<p className="text-body text-ink" data-testid="tab-empty">
					{t("table.tab.empty")}
				</p>
			) : (
				<>
					<section className="flex flex-col gap-2">
						<h2 className="text-[13px] font-semibold text-ink-muted">
							{t("table.tab.dishes")}
						</h2>
						<ul
							className="flex flex-col divide-y divide-line/60 rounded-card-xl border-card border-line/60 bg-surface-raised px-4"
							data-testid="tab-dishes"
						>
							{dishes.map((dish) => (
								<li
									key={dish.key}
									className="flex items-baseline justify-between gap-3 py-3 text-body text-ink"
									data-testid="tab-dish"
									data-quantity={dish.quantity}
								>
									<span className="min-w-0 break-words">
										<span className="font-semibold">{dish.quantity} ×</span>{" "}
										{[
											pickText(
												dish.line.itemName,
												dish.line.itemNameEn,
												language,
											),
											dish.line.sizeLabel === null
												? null
												: pickText(
														dish.line.sizeLabel,
														dish.line.sizeLabelEn,
														language,
													),
										]
											.filter((part) => part !== null)
											.join(" · ")}
										{dish.line.options.length === 0 ? null : (
											<span className="block text-[13px] text-ink-muted">
												{dish.line.options
													.map((option) =>
														pickText(option.name, option.nameEn, language),
													)
													.join(" · ")}
											</span>
										)}
									</span>
								</li>
							))}
						</ul>
					</section>
					<section className="flex flex-col gap-2">
						<h2 className="text-[13px] font-semibold text-ink-muted">
							{t("table.tab.rounds")}
						</h2>
						<ul className="flex flex-col gap-2" data-testid="tab-rounds">
							{tab.rounds.map((round) => {
								const state = roundState(round.status);
								const step =
									state.kind === "step"
										? t(`table.round.step.${state.step}`)
										: t("table.round.cancelled");
								return (
									<li
										key={`${round.placedAt}-${round.orderNo ?? "x"}`}
										className="flex items-center justify-between gap-3 rounded-card-xl border-card border-line/60 bg-surface-raised px-4 py-3 text-body"
										data-testid="tab-round"
										data-mine={round.mine ? "yes" : "no"}
										data-paid={round.paid ? "yes" : "no"}
									>
										<span className="flex min-w-0 flex-col">
											<span className="font-semibold text-ink">
												{round.orderNo === null
													? t("table.tab.roundPending")
													: t("table.tab.round", {
															number: `#${String(round.orderNo).padStart(3, "0")}`,
														})}
												{round.mine ? (
													<span className="ml-2 rounded-full bg-surface-sunken px-2 py-0.5 text-[12px] font-medium text-ink">
														{t("table.tab.mine")}
													</span>
												) : null}
											</span>
											<span className="text-[13px] text-ink-muted">
												{clock(round.placedAt)} · {step}
												{round.paid ? ` · ${t("table.tab.paid")}` : ""}
											</span>
										</span>
										<PriceText amount={round.total} tone="inherit" />
									</li>
								);
							})}
						</ul>
					</section>
				</>
			)}
			<dl
				className="flex flex-col gap-1 rounded-card-xl bg-surface-sunken px-4 py-3 text-body"
				data-testid="tab-totals"
				data-total={totals.total}
				data-unpaid={totals.unpaid}
			>
				<div className="flex justify-between font-bold text-ink">
					<dt>{t("table.tab.total")}</dt>
					<dd>
						<PriceText amount={tab.total} tone="inherit" testId="tab-total" />
					</dd>
				</div>
				{tab.unpaid === tab.total ? null : (
					<div className="flex justify-between text-ink">
						<dt>{t("table.tab.unpaid")}</dt>
						<dd>
							<PriceText amount={tab.unpaid} tone="inherit" />
						</dd>
					</div>
				)}
			</dl>
			<p className="text-[13px] text-ink-muted">{t("ordering.payment.line")}</p>
			<button
				type="button"
				className={primaryButton}
				onClick={() => navigate("/thuc-don")}
				data-testid="tab-more"
			>
				+ {t("table.tab.more")}
			</button>
			<CallStaffButton
				reason="bill"
				label={t("table.tab.bill")}
				testId="tab-bill"
			/>
			<CallStaffButton />
		</Screen>
	);
}
