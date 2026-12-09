import { isFramed, showFramedNotice } from "./framing-guard";
import "./lib/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { configuredSystems } from "./lib/env";
import { forgetTokensInAddress } from "./lib/system-link";
import {
	PREFERENCES_KEY,
	PREFERENCES_V1_KEY,
	savedByTheSingleSystem,
} from "./state/preferences";
import "./styles.css";

// Before anything reads the address (the router, the session provider, the notice inside a frame): a session's
// tokens in the fragment, which no client of this page takes, do not stay in the address bar (ADR-088).
forgetTokensInAddress();
window.addEventListener("hashchange", () => forgetTokensInAddress());

function hasV1PreferencesOnly(): boolean {
	try {
		const storage = window.localStorage;
		return (
			storage.getItem(PREFERENCES_KEY) === null &&
			storage.getItem(PREFERENCES_V1_KEY) !== null
		);
	} catch {
		return false;
	}
}

async function start(container: HTMLElement) {
	if (hasV1PreferencesOnly()) {
		const migration = await import("./state/preferences-migration");
		migration.migratePreferences(configuredSystems);
	} else if (savedByTheSingleSystem(configuredSystems)) {
		const migration = await import("./state/preferences-migration");
		migration.carrySingleSystemScope(configuredSystems);
	}
	createRoot(container).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
}

const container = document.getElementById("root");
if (container && isFramed()) showFramedNotice(container);
else if (container) void start(container);
