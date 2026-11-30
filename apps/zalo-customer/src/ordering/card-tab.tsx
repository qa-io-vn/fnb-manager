import { useI18n } from "@fnb/zalo-mini/react";
import { useNavigate } from "react-router-dom";
import { ZALO_CARD_PATH } from "../loyalty-paths";
import { WalletScreen } from "../wallet/wallet-screen";
import { ChevronRight } from "./parts";
import { useStampCard } from "./stamp-card";
import { OrderingOfflineState } from "./states";

// Tích điểm of the ordering build (B6): the phone programme's card, the brand's one stamp card (the owner's decision of
// 2026-11-30), with its member code, receipt and counter claims, rewards and vouchers, exactly as the loyalty build's
// card tab (a visitor is asked to join). The stamp card of the Zalo account (C07) is a row under it only while the
// brand has that card on (stamp_card_settings.enabled); switched off, nothing of it shows.

function ZaloCardLink() {
	const { t } = useI18n();
	const navigate = useNavigate();
	return (
		<div className="px-4 pb-5">
			<button
				type="button"
				className="flex min-h-14 w-full items-center gap-3 rounded-card-2xl border-card border-line/60 bg-surface-raised px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
				onClick={() => navigate(ZALO_CARD_PATH)}
				data-testid="zalo-card-link"
			>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-[15px] font-bold text-ink">
						{t("stamps.zaloCard")}
					</span>
					<span className="text-[13px] text-ink-muted">
						{t("stamps.zaloCardSub")}
					</span>
				</span>
				<ChevronRight />
			</button>
		</div>
	);
}

export function OrderingCardScreen() {
	const { load } = useStampCard();
	return (
		<>
			<WalletScreen
				offline={(retry) => <OrderingOfflineState onRetry={retry} />}
			/>
			{load.status === "ready" && load.card.enabled ? <ZaloCardLink /> : null}
		</>
	);
}
