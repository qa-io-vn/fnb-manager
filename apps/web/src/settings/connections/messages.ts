import type { MessageFile } from "../../i18n/catalog";
import { registerLazyMessages } from "../../i18n/lazy-messages";
import connectionsEn from "../../i18n/messages/settings-connections.en.json" with {
	type: "json",
};
import connectionsVi from "../../i18n/messages/settings-connections.vi.json" with {
	type: "json",
};

export const connectionMessageFiles: readonly MessageFile[] = [
	{
		name: "settings-connections",
		prefix: "settings.connections.",
		excludedPrefixes: [],
		vi: connectionsVi,
		en: connectionsEn,
	},
];

registerLazyMessages(connectionMessageFiles);
