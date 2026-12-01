import type { MessageFile } from "../../i18n/catalog";
import { registerLazyMessages } from "../../i18n/lazy-messages";
import brandsEn from "../../i18n/messages/settings-brands.en.json" with {
	type: "json",
};
import brandsVi from "../../i18n/messages/settings-brands.vi.json" with {
	type: "json",
};

// The words of Cài đặt → Thương hiệu load with its page, as Cảnh báo's and Bản tin's do, so they cost the initial
// bundle nothing; the page's title, which the settings navigation shows on every settings page, stays in the shared
// settings file (settings.page.brands).

export const brandMessageFiles: readonly MessageFile[] = [
	{
		name: "settings-brands",
		prefix: "settings.brands.",
		excludedPrefixes: [],
		vi: brandsVi,
		en: brandsEn,
	},
];

registerLazyMessages(brandMessageFiles);
