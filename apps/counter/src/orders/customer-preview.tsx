import config from "virtual:counter-config";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { AnswerTile } from "@fnb/zalo-mini/ui-kit";
import { card } from "../ui/kit";
import type { Order, OrderStatus } from "./types";

// What the customer is told when the order is ready, and what staff say when they bring it to the table (brand design
// v2). Both are words through the catalogue, so a brand's copy pack (ADR-077 point 8) gives them its voice and a brand
// without one reads the neutral lines. They never carry a price, a refusal or a refund: those keep plain wording.

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** The states in which the preview is still of use: the order is in the flow, not waiting for money, not closed. */
const PREVIEW_STATES: readonly OrderStatus[] = [
	"accepted",
	"preparing",
	"ready",
	"serving",
];

export function previewShown(order: Pick<Order, "status">): boolean {
	return PREVIEW_STATES.includes(order.status);
}

/**
 * The lines of an order in a few words, as the customer's app says them: the first item and how many more. `lower`
 * starts the first item with a small letter, for a sentence staff say in the middle.
 */
export function itemsWords(
	order: Pick<Order, "lines">,
	t: Translate,
	lower = false,
): string {
	const name = order.lines[0]?.item_name ?? "";
	const first = lower ? name.toLocaleLowerCase("vi") : name;
	return order.lines.length > 1
		? t("order.preview.more", { first, count: order.lines.length - 1 })
		: first;
}

/** The sentence under the tile: where the order will be (the table, or the counter with its number). */
export function previewBody(
	order: Pick<Order, "lines" | "table" | "display_no">,
	t: Translate,
): string {
	const items = itemsWords(order, t);
	return order.table === null
		? t("order.preview.bodyCounter", { items, number: order.display_no ?? "" })
		: t("order.preview.bodyTable", { items, table: order.table.label });
}

/**
 * "Khách thấy khi món xong": the answer tile the customer's app draws when the order is ready, with the shop's name and
 * the sentence beneath it. No price and no error sits in this card.
 */
export function CustomerPreview({ order }: { readonly order: Order }) {
	const { t, language } = useI18n();
	const title = language === "en" ? config.title.en : config.title.vi;
	return (
		<section
			className={`${card} flex flex-col gap-3 p-5`}
			aria-labelledby="customer-preview-title"
			data-testid="customer-preview"
		>
			<h2 id="customer-preview-title" className="kicker text-highlight">
				{t("order.preview.title")}
			</h2>
			<div className="flex items-start gap-4">
				<div aria-hidden="true" className="w-44 shrink-0">
					<AnswerTile
						lead={t("order.preview.lead")}
						answer={t("order.preview.answer")}
						size={32}
						testId="customer-preview-tile"
					/>
				</div>
				<div className="flex min-w-0 flex-col gap-1">
					<p className="font-extrabold" data-testid="customer-preview-title">
						{title}
					</p>
					<p className="text-body" data-testid="customer-preview-body">
						{previewBody(order, t)}
					</p>
				</div>
			</div>
		</section>
	);
}

/** "Khi mang món ra bàn, nói": the line staff say at the table; a takeaway is called by its number instead. */
export function TableLine({ order }: { readonly order: Order }) {
	const { t } = useI18n();
	if (order.table === null) return null;
	return (
		<section
			className={`${card} flex flex-col gap-1 p-5`}
			aria-labelledby="table-line-title"
			data-testid="table-line"
		>
			<h2 id="table-line-title" className="kicker text-highlight">
				{t("order.say.title")}
			</h2>
			<p className="text-xl font-bold" data-testid="table-line-text">
				“{t("order.say.line", { items: itemsWords(order, t, true) })}”
			</p>
		</section>
	);
}
