import type { MessageFile } from "../../i18n/catalog";
import { registerLazyMessages } from "../../i18n/lazy-messages";
import orderingEn from "../../i18n/messages/settings-ordering.en.json";
import orderingVi from "../../i18n/messages/settings-ordering.vi.json";

export const orderingMessageFiles: readonly MessageFile[] = [
	{
		name: "settings-ordering",
		prefix: "settings.ordering.",
		excludedPrefixes: [],
		vi: orderingVi,
		en: orderingEn,
	},
];

registerLazyMessages(orderingMessageFiles);
