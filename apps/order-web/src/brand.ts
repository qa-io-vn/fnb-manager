import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import type { WebContact } from "./contact";

/** What an ordering site build knows of its brand (vite/order-web-config.ts writes it into "virtual:order-web-config"). */
export interface OrderWebConfig {
	readonly brand: string;
	/** the shop's name in each language; empty in the neutral build (the store's menu names it then) */
	readonly title: { readonly vi: string; readonly en: string };
	/** the brand's own words over the messages (ADR-077); null keeps the messages */
	readonly copy: BrandCopy | null;
	readonly webOrdering: {
		readonly modes: readonly ("delivery" | "table" | "takeaway")[];
		readonly entry: "delivery" | "table" | "takeaway";
		/** the brand's stores the site orders from (public, build time) */
		readonly stores: readonly {
			readonly code: string;
			readonly name: string;
		}[];
		/** when the brand's evening (its dark palette) starts, "HH:MM"; null follows the phone */
		readonly darkFrom: string | null;
		/** the shop's own contact under a delivery refusal (its Zalo chat, its phone, its website), checked at build time */
		readonly contact: WebContact;
	};
	/** the brand kit's art (mark, header lockup, dish drawings); empty without a kit */
	readonly art: {
		readonly mark: { readonly light: string; readonly dark: string } | null;
		readonly lockup: { readonly light: string; readonly dark: string } | null;
		readonly dishes: readonly { readonly key: string; readonly url: string }[];
	};
	readonly sharedMessages: {
		readonly vi: Readonly<Record<string, string>>;
		readonly en: Readonly<Record<string, string>>;
	};
}
