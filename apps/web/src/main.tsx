import { isFramed, showFramedNotice } from "./framing-guard";
import "./lib/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { configuredSystems } from "./lib/env";
import { PREFERENCES_KEY, PREFERENCES_V1_KEY } from "./state/preferences";
import "./styles.css";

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
