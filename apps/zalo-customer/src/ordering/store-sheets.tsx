import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { kitButton, Popup, useI18n } from "@fnb/zalo-mini/react";
import { useState } from "react";
import { type OpenState, shownPhone } from "./me";

// C08's three sheets (design spec C08, ADR-076): the address, the phone and the Wi-Fi of the store, each with a copy
// action. Nothing here leaves the app: opening a map or a call is an outbound action the Mini App rules hold back, so
// the customer copies and pastes. Everything a store typed is drawn as text.

type Copied = "idle" | "done" | "failed";

/** A button that copies a text and says so; the result is announced. */
export function CopyAction({
	text,
	label,
}: {
	readonly text: string;
	readonly label: string;
}) {
	const { t } = useI18n();
	const [copied, setCopied] = useState<Copied>("idle");
	const copy = () => {
		const clipboard =
			typeof navigator === "undefined" ? undefined : navigator.clipboard;
		if (clipboard === undefined) {
			setCopied("failed");
			return;
		}
		clipboard.writeText(text).then(
			() => setCopied("done"),
			() => setCopied("failed"),
		);
	};
	return (
		<>
			<button
				type="button"
				className={`${kitButton.secondary} w-full`}
				onClick={copy}
				data-testid="copy-action"
			>
				{label}
			</button>
			<p
				role="status"
				className="min-h-5 text-[13px] text-ink"
				data-testid="copy-result"
				data-state={copied}
			>
				{copied === "done"
					? t("sheet.copied")
					: copied === "failed"
						? t("sheet.copyFailed")
						: ""}
			</p>
		</>
	);
}

export function AddressSheet({
	store,
	open,
	onClose,
}: {
	readonly store: CustomerStore;
	readonly open: OpenState;
	readonly onClose: () => void;
}) {
	const { t } = useI18n();
	const address = store.address ?? "";
	return (
		<Popup
			title={t("sheet.address.title")}
			onClose={onClose}
			testId="sheet-address"
		>
			<div className="flex flex-col gap-3">
				<p className="text-[15px] font-bold text-ink">{store.name}</p>
				<p
					className="text-[15px] text-ink break-words"
					data-testid="sheet-address-text"
				>
					{address}
				</p>
				{open.kind === "open" || open.kind === "closed" ? (
					<p className="text-[13px] text-ink-muted">
						{t("sheet.hoursToday", { hours: open.hours })}
					</p>
				) : null}
				<CopyAction text={address} label={t("sheet.address.copy")} />
				<p className="text-[13px] text-ink-muted">{t("sheet.address.note")}</p>
			</div>
		</Popup>
	);
}

export function PhoneSheet({
	phone,
	onClose,
}: {
	readonly phone: string;
	readonly onClose: () => void;
}) {
	const { t } = useI18n();
	const shown = shownPhone(phone);
	return (
		<Popup
			title={t("sheet.phone.title")}
			onClose={onClose}
			testId="sheet-phone"
		>
			<div className="flex flex-col gap-3">
				<p
					className="text-[22px] font-bold tabular-nums text-ink"
					data-testid="sheet-phone-number"
				>
					{shown}
				</p>
				<CopyAction
					text={shown.replaceAll(" ", "")}
					label={t("sheet.phone.copy")}
				/>
				<p className="text-[13px] text-ink-muted">{t("sheet.phone.note")}</p>
			</div>
		</Popup>
	);
}

export function WifiSheet({
	name,
	password,
	onClose,
}: {
	readonly name: string;
	readonly password: string | null;
	readonly onClose: () => void;
}) {
	const { t } = useI18n();
	return (
		<Popup title={t("sheet.wifi.title")} onClose={onClose} testId="sheet-wifi">
			<dl className="flex flex-col gap-3">
				<div className="flex flex-col">
					<dt className="text-[13px] text-ink-muted">{t("sheet.wifi.name")}</dt>
					<dd
						className="text-[15px] font-bold text-ink break-all"
						data-testid="sheet-wifi-name"
					>
						{name}
					</dd>
				</div>
				<div className="flex flex-col">
					<dt className="text-[13px] text-ink-muted">
						{t("sheet.wifi.password")}
					</dt>
					{password === null ? (
						<dd className="text-[15px] text-ink" data-testid="sheet-wifi-open">
							{t("sheet.wifi.open")}
						</dd>
					) : (
						<dd
							className="font-mono text-[17px] text-ink break-all whitespace-pre-wrap"
							data-testid="sheet-wifi-password"
						>
							{password}
						</dd>
					)}
				</div>
			</dl>
			{password === null ? null : (
				<div className="flex flex-col gap-2 pt-3">
					<CopyAction text={password} label={t("sheet.wifi.copy")} />
				</div>
			)}
		</Popup>
	);
}
