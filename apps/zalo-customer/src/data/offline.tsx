import { useI18n } from "@fnb/zalo-mini/react";
import { useEffect, useState, useSyncExternalStore } from "react";

function onlineNow(): boolean {
	return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

export function useOnline(): boolean {
	const [online, setOnline] = useState(onlineNow);
	useEffect(() => {
		const update = () => setOnline(onlineNow());
		window.addEventListener("online", update);
		window.addEventListener("offline", update);
		return () => {
			window.removeEventListener("online", update);
			window.removeEventListener("offline", update);
		};
	}, []);
	return online;
}

export function useBackOnline(onBack: () => void): void {
	useEffect(() => {
		window.addEventListener("online", onBack);
		return () => window.removeEventListener("online", onBack);
	}, [onBack]);
}

// How many full offline states (C16, ordering/states.tsx) are on screen: while one is, the banner stays away, so the
// customer reads one message, not two (C16: "with cached content, the banner shows instead").
let offlineScreens = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function changed(): void {
	for (const listener of listeners) listener();
}

/** Marks a full offline state as shown while the calling component is mounted. */
export function useOfflineScreen(): void {
	useEffect(() => {
		offlineScreens += 1;
		changed();
		return () => {
			offlineScreens -= 1;
			changed();
		};
	}, []);
}

function useOfflineScreenShown(): boolean {
	return useSyncExternalStore(
		subscribe,
		() => offlineScreens > 0,
		() => false,
	);
}

export function OfflineNotice() {
	const { t } = useI18n();
	const online = useOnline();
	const screenShown = useOfflineScreenShown();
	if (online || screenShown) return null;
	return (
		<p
			role="status"
			className="mx-4 mt-3 rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
			data-testid="offline"
		>
			{t("customer.offline")}
		</p>
	);
}
