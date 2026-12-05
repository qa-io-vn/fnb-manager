import { useSyncExternalStore } from "react";

// Whether the page is on show (design proposal "multi-system and web ordering" 2.5, "polls pause when hidden"): the
// order's status poll and the menu's version poll run only while it is, so a phone in a pocket or a tab in the
// background asks nothing of the shop's server. A platform without the Page Visibility API counts as always shown.

/** The page is on show now: not hidden (a document without visibilityState counts as shown). */
export function pageVisible(): boolean {
	return (
		typeof document === "undefined" || document.visibilityState !== "hidden"
	);
}

function subscribe(listener: () => void): () => void {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
}

/** Whether the page is on show, updated when it is hidden or shown again. */
export function usePageVisible(): boolean {
	return useSyncExternalStore(subscribe, pageVisible, () => true);
}
