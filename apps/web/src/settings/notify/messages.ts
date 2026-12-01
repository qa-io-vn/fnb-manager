import type { MessageFile } from "../../i18n/catalog";
import { registerLazyMessages } from "../../i18n/lazy-messages";
import digestEn from "../../i18n/messages/settings-digest.en.json" with {
	type: "json",
};
import digestVi from "../../i18n/messages/settings-digest.vi.json" with {
	type: "json",
};
import notifyEn from "../../i18n/messages/settings-notify.en.json" with {
	type: "json",
};
import notifyVi from "../../i18n/messages/settings-notify.vi.json" with {
	type: "json",
};

export const notifyMessageFiles: readonly MessageFile[] = [
	{
		name: "settings-notify",
		prefix: "settings.notify.",
		excludedPrefixes: [],
		vi: notifyVi,
		en: notifyEn,
	},
	{
		name: "settings-digest",
		prefix: "settings.digest.",
		excludedPrefixes: [],
		vi: digestVi,
		en: digestEn,
	},
];

registerLazyMessages(notifyMessageFiles);
