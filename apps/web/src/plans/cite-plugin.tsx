import { type DataPack, type PackUnit, resolveCell } from "@fnb/datapack";
import type { ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { type TextRewrite, UNCHANGED_TEXT } from "../data/shown-names";
import { useT } from "../i18n";
import type { Formatters } from "../lib/format";
import { formatKpiChange, formatKpiValue, isFraction } from "./display";

export const PLAN_ELEMENTS = [
	"h2",
	"h3",
	"h4",
	"p",
	"ul",
	"ol",
	"li",
	"strong",
	"em",
	"table",
	"thead",
	"tbody",
	"tr",
	"th",
	"td",
	"blockquote",
	"code",
	"pre",
	"hr",
	"br",
	"cite",
] as const;

const CITATION = /\[\[([^[\]\n]{1,200})\]\]/g;
export const CITE_REF_ATTRIBUTE = "data-plan-ref";

interface MdNode {
	type: string;
	value?: string;
	children?: MdNode[];
	data?: Record<string, unknown>;
}

function citeNode(ref: string): MdNode {
	return {
		type: "planCite",
		data: {
			hName: "cite",
			hProperties: { [CITE_REF_ATTRIBUTE]: ref },
		},
		children: [{ type: "text", value: ref }],
	};
}

export function splitCitations(value: string): MdNode[] {
	const parts: MdNode[] = [];
	let last = 0;
	for (const match of value.matchAll(CITATION)) {
		const index = match.index ?? 0;
		if (index > last)
			parts.push({ type: "text", value: value.slice(last, index) });
		parts.push(citeNode((match[1] ?? "").trim()));
		last = index + match[0].length;
	}
	if (last < value.length)
		parts.push({ type: "text", value: value.slice(last) });
	return parts;
}

function walk(node: MdNode): void {
	if (node.children === undefined) return;
	const next: MdNode[] = [];
	for (const child of node.children) {
		if (child.type === "text" && child.value !== undefined) {
			next.push(...splitCitations(child.value));
		} else {
			walk(child);
			next.push(child);
		}
	}
	node.children = next;
}

export function remarkPlanCitations() {
	return (tree: unknown) => {
		walk(tree as MdNode);
	};
}

/** the Markdown nodes whose value is shown as it is: text, and code in a line or a block */
const SHOWN_TEXT_NODES: ReadonlySet<string> = new Set([
	"text",
	"inlineCode",
	"code",
]);

function rewriteShownText(node: MdNode, rewrite: TextRewrite): void {
	if (node.type === "planCite") return;
	if (SHOWN_TEXT_NODES.has(node.type) && node.value !== undefined) {
		node.value = rewrite(node.value);
	}
	for (const child of node.children ?? []) rewriteShownText(child, rewrite);
}

/**
 * The page's store-name rewrite (ADR-081) on the text the plan shows, after it is parsed: a name is swapped inside the
 * text it stands in, so a shown name holding Markdown ('|', '*', '_', '[') never splits a table row, starts emphasis or
 * a link. Citations are left to their chips, which rewrite their own text cells.
 */
export function remarkRewriteStoreNames(rewrite: TextRewrite) {
	return () => (tree: unknown) => {
		rewriteShownText(tree as MdNode, rewrite);
	};
}

export function planBody(content: string): string {
	const lines = content.split("\n");
	if (lines[0] !== "---") return content;
	const end = lines.indexOf("---", 1);
	return end === -1 ? content : lines.slice(end + 1).join("\n");
}

export interface CitationView {
	readonly ref: string;
	readonly table: string;
	readonly row: string;
	readonly column: string;
	readonly text: string | null;
	readonly title: string | null;
}

function metricOfRow(row: string): string {
	const slash = row.lastIndexOf("/");
	return slash === -1 ? row : row.slice(slash + 1);
}

export function formatCell(
	formatters: Formatters,
	unit: PackUnit,
	row: string,
	cell: unknown,
): string | null {
	if (cell === null || cell === undefined) return null;
	if (typeof cell !== "number") return String(cell);
	switch (unit) {
		case "money":
			return formatters.moneyExact(cell);
		case "money_thousands":
			return formatters.moneyExact(cell * 1000);
		case "count":
			return formatters.count(cell);
		case "fraction":
			return formatters.percentExact(cell);
		case "rel_change":
			return formatters.signedPercent(cell);
		case "pp_change":
			return formatters.points(cell);
		case "metric":
			return formatKpiValue(formatters, metricOfRow(row), cell);
		case "metric_change":
			return isFraction(metricOfRow(row))
				? formatters.points(cell)
				: formatters.signedPercent(cell);
		default:
			return formatters.decimal(cell);
	}
}

export function citationView(
	pack: DataPack,
	formatters: Formatters,
	ref: string,
): CitationView {
	const [table = "", row = "", column = ""] = ref
		.split(":")
		.map((part) => part.trim());
	const resolved = resolveCell(pack, table, row, column);
	if (resolved === null) {
		return { ref, table, row, column, text: null, title: null };
	}
	return {
		ref,
		table,
		row: resolved.row,
		column,
		text: formatCell(formatters, resolved.unit, resolved.row, resolved.cell),
		title: pack.tables[table]?.title ?? table,
	};
}

export { formatKpiChange };

/**
 * A cited cell as the plan shows it. A text cell goes through the page's rewrite: a pack built before a store was
 * renamed holds the store's iPOS name in its stores table (store_profiles), which the chip shows as the store's name
 * now (ADR-081); a number is never rewritten.
 */
export function shownCitationText(
	pack: DataPack,
	formatters: Formatters,
	reference: string,
	rewrite: TextRewrite,
): CitationView {
	const view = citationView(pack, formatters, reference);
	if (view.text === null) return view;
	const [table = "", row = "", column = ""] = reference
		.split(":")
		.map((part) => part.trim());
	const cell = resolveCell(pack, table, row, column)?.cell;
	return typeof cell === "number"
		? view
		: { ...view, text: rewrite(view.text) };
}

function CiteChip({
	pack,
	formatters,
	reference,
	rewrite,
}: {
	pack: DataPack;
	formatters: Formatters;
	reference: string;
	rewrite: TextRewrite;
}) {
	const t = useT();
	const view = shownCitationText(pack, formatters, reference, rewrite);
	const unresolved = view.title === null;
	const label = unresolved
		? t("plans.detail.citeMissing", { ref: reference })
		: t("plans.detail.citeTitle", {
				table: view.title ?? view.table,
				row: view.row,
				column: view.column,
			});
	return (
		<cite
			className={
				unresolved
					? "rounded border-2 border-negative px-1 not-italic"
					: "rounded bg-surface-sunken px-1 not-italic"
			}
			title={label}
			aria-label={`${view.text ?? reference}, ${label}`}
			data-testid="plan-cite"
			data-ref={reference}
			data-resolved={unresolved ? "false" : "true"}
		>
			{view.text ?? reference}
		</cite>
	);
}

export function PlanMarkdown({
	content,
	pack,
	formatters,
	rewrite = UNCHANGED_TEXT,
}: {
	content: string;
	pack: DataPack;
	formatters: Formatters;
	/**
	 * The page's store-name rewrite (ADR-081), applied to the text the plan shows once it is parsed (never to the
	 * Markdown source, which a name holding '|' or '*' would break) and to the cited text cells. The content is passed
	 * as it was written.
	 */
	rewrite?: TextRewrite;
}): ReactNode {
	const components: Components = {
		cite: (props) => {
			const reference = (props as Record<string, unknown>)[CITE_REF_ATTRIBUTE];
			if (typeof reference !== "string") return <>{props.children}</>;
			return (
				<CiteChip
					pack={pack}
					formatters={formatters}
					reference={reference}
					rewrite={rewrite}
				/>
			);
		},
	};
	return (
		<div className="plan-body space-y-3 break-words" data-testid="plan-body">
			<Markdown
				remarkPlugins={
					rewrite === UNCHANGED_TEXT
						? [remarkGfm, remarkPlanCitations]
						: [remarkGfm, remarkPlanCitations, remarkRewriteStoreNames(rewrite)]
				}
				skipHtml
				allowedElements={[...PLAN_ELEMENTS]}
				unwrapDisallowed
				components={components}
			>
				{planBody(content)}
			</Markdown>
		</div>
	);
}
