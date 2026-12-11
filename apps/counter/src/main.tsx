import config from "virtual:counter-config";
import { brandThemeCss } from "@fnb/zalo-mini/app-config";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { counterEnvironment } from "./env";
import { forgetTokensInAddress } from "./lib/address-tokens";
import { keepScreenOn } from "./lib/wake-lock";
import "./styles.css";

if (config.theme !== null) {
	const style = document.createElement("style");
	style.id = "fnb-brand-theme";
	style.textContent = brandThemeCss(config.theme);
	document.head.append(style);
}

/**
 * Asks for the counter's service worker (production builds): it sits in the app's own folder and controls only that
 * folder, so it never touches the manager app that shares the host. It is asked for only once the keys of before are
 * settled (lib/counter-keys.ts): the app shell it keeps is the device's record of the counters that ran here, and a
 * counter that is new to the device must read that record before its own worker writes to it.
 */
function keepAppShell(): void {
	if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
	const register = () => {
		const base = import.meta.env.BASE_URL;
		navigator.serviceWorker
			.register(`${base}sw.js`, { scope: base })
			.catch(() => undefined);
	};
	if (document.readyState === "complete") register();
	else window.addEventListener("load", register, { once: true });
}

const environment = counterEnvironment(import.meta.env, config.brand);
// Before the app reads the address: a session's tokens in it, which the counter's client never takes, do not stay
// in the address bar of a shared tablet, and their session is ended at the counter's Auth, because the browser's
// history list keeps the address (ADR-088).
forgetTokensInAddress(environment);
window.addEventListener("hashchange", () => forgetTokensInAddress(environment));
const root = document.getElementById("root");
if (root !== null) {
	createRoot(root).render(
		<StrictMode>
			<App
				environment={environment}
				copy={config.copy}
				onKeysSettled={keepAppShell}
			/>
		</StrictMode>,
	);
}

keepScreenOn();

// a build that is not set up has no keys to settle
if (environment === null) keepAppShell();
