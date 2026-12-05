import config from "virtual:order-web-config";
import {
	type DeliveryDetails,
	dangerButton,
	secondaryButton,
	useOrdering,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { readBasket, saveBasket } from "./basket";
import { useGuest } from "./session/guest-provider";
import { readStoredSession, SESSION_KEY } from "./session/guest-session";
import { browserStorages, prefixedStorage } from "./storage";
import { useTabStorage } from "./tab-storage";

// The site's frame (design proposal 2.3): a plain header (the shop's name and the language), the footer with
// "Xoá dữ liệu trên máy này", and the keepers that live under the ordering data: delivery as the only way in this build,
// and the basket and the delivery being filled kept in the tab.

export const DRAFT_KEY = "draft";

function localStorageOfBrand(brand: string) {
	return prefixedStorage(brand, browserStorages().local);
}

export function Header({
	language,
	onLanguage,
}: {
	readonly language: Language;
	readonly onLanguage: (language: Language) => void;
}) {
	const { t } = useI18n();
	const { menu } = useOrdering();
	const title =
		config.title[language] ||
		(menu.status === "ready" ? menu.data.store.name : "") ||
		t("web.shop");
	const other: Language = language === "vi" ? "en" : "vi";
	return (
		<header
			className="sticky top-0 z-10 flex min-h-14 items-center justify-between gap-3 border-b border-line/60 bg-surface px-4"
			data-testid="site-header"
		>
			<Link
				to="/giao-hang"
				className="min-w-0 truncate text-[17px] font-semibold text-ink"
				data-testid="site-title"
			>
				{title}
			</Link>
			<button
				type="button"
				className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-control px-2 text-body text-ink underline underline-offset-4"
				aria-label={`${t("web.language")}: ${t(`web.language.${other}`)}`}
				lang={other}
				onClick={() => onLanguage(other)}
				data-testid="site-language"
			>
				{other.toUpperCase()}
			</button>
		</header>
	);
}

export function Footer() {
	const { t } = useI18n();
	const guest = useGuest();
	const navigate = useNavigate();
	const [asking, setAsking] = useState(false);
	const [working, setWorking] = useState(false);
	const titleId = useId();
	const confirmRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (asking) confirmRef.current?.focus();
	}, [asking]);
	const forget = () => {
		setWorking(true);
		void guest.forget().finally(() => {
			setWorking(false);
			setAsking(false);
			navigate(
				guest.store === null ? "/giao-hang" : `/giao-hang/${guest.store}`,
				{ replace: true },
			);
		});
	};
	return (
		<footer
			className="mt-8 border-t border-line/60 px-4 py-5"
			data-testid="site-footer"
		>
			<button
				type="button"
				className="text-[13px] text-ink-muted underline underline-offset-4"
				onClick={() => setAsking(true)}
				data-testid="forget-open"
			>
				{t("web.footer.forget")}
			</button>
			{asking ? (
				<div className="fixed inset-0 z-20 flex items-end justify-center bg-black/40 p-4 sm:items-center">
					<div
						role="alertdialog"
						aria-modal="true"
						aria-labelledby={titleId}
						className="flex w-full max-w-md flex-col gap-4 rounded-card-2xl bg-surface-raised p-5"
						data-testid="forget-dialog"
					>
						<h2 id={titleId} className="text-[17px] font-semibold text-ink">
							{t("web.forget.title")}
						</h2>
						<p className="text-body text-ink">{t("web.forget.body")}</p>
						<button
							ref={confirmRef}
							type="button"
							className={dangerButton}
							disabled={working}
							onClick={forget}
							data-testid="forget-confirm"
						>
							{t(working ? "web.forget.working" : "web.forget.confirm")}
						</button>
						<button
							type="button"
							className={secondaryButton}
							disabled={working}
							onClick={() => setAsking(false)}
							data-testid="forget-keep"
						>
							{t("web.forget.keep")}
						</button>
					</div>
				</div>
			) : null}
		</footer>
	);
}

/**
 * Opens the guest's session on any screen the page is loaded at (a reload on the basket or confirm): the store of the
 * kept session, else the build's only store. The landing connects by itself, from its address.
 */
export function Reconnect() {
	const guest = useGuest();
	const { pathname } = useLocation();
	const { connect, store, state } = guest;
	useEffect(() => {
		if (
			store !== null ||
			state.status !== "idle" ||
			pathname.startsWith("/giao-hang")
		)
			return;
		const kept = readStoredSession(
			localStorageOfBrand(config.brand).getItem(SESSION_KEY),
		);
		const code =
			kept?.store ??
			(config.webOrdering.stores.length === 1
				? (config.webOrdering.stores[0]?.code ?? null)
				: null);
		if (code !== null) connect(code);
	}, [store, state.status, pathname, connect]);
	return null;
}

/** Delivery is the only way this build orders: the ordering data is set to it whenever the store offers it. */
export function DeliveryOnly() {
	const { fulfilment, delivery, setFulfilment } = useOrdering();
	useEffect(() => {
		if (delivery && fulfilment !== "delivery") setFulfilment("delivery");
	}, [delivery, fulfilment, setFulfilment]);
	return null;
}

function readDraft(raw: string | null): DeliveryDetails | null {
	if (raw === null || raw === "") return null;
	try {
		const row = JSON.parse(raw) as Record<string, unknown>;
		const text = (value: unknown, max: number) =>
			typeof value === "string" && [...value].length <= max ? value : null;
		const zone =
			typeof row.zone === "string" && /^[0-9a-f-]{36}$/i.test(row.zone)
				? row.zone
				: null;
		const address = text(row.address, 200);
		const receiverName = text(row.receiverName, 60);
		const receiverPhone = text(row.receiverPhone, 20);
		const note = text(row.note, 100);
		if (
			address === null ||
			receiverName === null ||
			receiverPhone === null ||
			note === null
		)
			return null;
		return { zone, address, receiverName, receiverPhone, note };
	} catch {
		return null;
	}
}

/**
 * Keeps the basket and the delivery being filled in the tab (design proposal 2.3, "Offline: the cart is kept in
 * sessionStorage"): read back once for the store, then written on each change.
 */
export function TabKeeper() {
	const tab = useTabStorage();
	const { store, cart, add, deliveryDraft, setDeliveryDraft } = useOrdering();
	const restoredFor = useRef<string | null>(null);
	useEffect(() => {
		if (store === null || restoredFor.current === store) return;
		restoredFor.current = store;
		if (cart.lines.length === 0) {
			const saved = readBasket(tab, store);
			if (saved !== null) for (const line of saved.lines) add(line);
		}
		const draft = readDraft(tab.getItem(DRAFT_KEY));
		if (draft !== null) setDeliveryDraft(draft);
	}, [store, cart.lines.length, add, tab, setDeliveryDraft]);
	useEffect(() => {
		if (store !== null && restoredFor.current === store) saveBasket(tab, cart);
	}, [cart, store, tab]);
	useEffect(() => {
		if (store === null || restoredFor.current !== store) return;
		// nothing typed yet keeps nothing
		if (
			Object.values(deliveryDraft).every(
				(value) => value === null || value === "",
			)
		)
			tab.removeItem(DRAFT_KEY);
		else tab.setItem(DRAFT_KEY, JSON.stringify(deliveryDraft));
	}, [deliveryDraft, store, tab]);
	return null;
}
