import { useI18n } from "@fnb/zalo-mini/i18n";
import { PrinterIcon } from "../ui/icons";
import { usePrinter } from "./printer";

/**
 * "Tự in phiếu khi nhận đơn" in the account menu: this device's switch, with its state in words beside it (never by
 * colour alone). A tap flips it and leaves the menu open, so the new state is read where the finger is.
 */
export function AutoPrintItem() {
	const { t } = useI18n();
	const { auto, setAuto } = usePrinter();
	return (
		<button
			type="button"
			role="menuitemcheckbox"
			aria-checked={auto}
			onClick={() => setAuto(!auto)}
			data-testid="auto-print"
			className="flex min-h-12 w-full items-center gap-2 rounded-card-xl px-3 py-2 text-left font-bold hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-focus"
		>
			<PrinterIcon />
			<span className="min-w-0 flex-1">{t("print.auto")}</span>
			<span
				className={`shrink-0 rounded-full px-2 py-0.5 text-sm ${auto ? "bg-positive-soft" : "bg-surface-sunken text-ink-muted"}`}
				data-testid="auto-print-state"
			>
				{t(auto ? "print.autoOn" : "print.autoOff")}
			</span>
		</button>
	);
}
