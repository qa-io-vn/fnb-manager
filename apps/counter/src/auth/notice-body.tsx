import { createElement, Fragment, type ReactNode, useMemo } from "react";
import {
	headingLevels,
	type MarkdownBlock,
	type MarkdownInline,
	markdownBlocks,
} from "../lib/markdown";

/**
 * The body of the staff notice, which the owner writes as Markdown on the management site (Cài đặt → Pháp lý): the
 * subset of lib/markdown.ts drawn as elements, in the small scrolling box the notice has on the sign-in screen. The
 * text only ever becomes text nodes and the elements below, so a tag, a script or an image typed into a notice is
 * shown as the characters it is; a link is drawn only for an `https` address and opens in a new tab without the opener.
 * A link shows the host it opens beside its words, unless the words are that address (lib/markdown.ts, hostToShow): this
 * box sits on the step where staff type an email and a PIN, so words that read as one address never open another
 * unseen. The reader drops the characters that turn text around, so the words are shown in the order they are stored.
 */

/** the notice's title is the section's h2: the body's top heading is drawn one level below it */
const HEADING_BASE = 3;

function Inlines({
	inlines,
}: {
	readonly inlines: readonly MarkdownInline[];
}): ReactNode {
	return inlines.map((inline) => {
		switch (inline.kind) {
			case "break":
				return <br key={inline.at} />;
			case "strong":
				return (
					<strong key={inline.at} className="font-bold text-ink">
						<Inlines inlines={inline.children} />
					</strong>
				);
			case "emphasis":
				return (
					<em key={inline.at}>
						<Inlines inlines={inline.children} />
					</em>
				);
			case "code":
				return (
					<code
						key={inline.at}
						className="rounded bg-surface-sunken px-1 font-mono"
					>
						{inline.text}
					</code>
				);
			case "link":
				return (
					<a
						key={inline.at}
						href={inline.href}
						target="_blank"
						rel="noopener noreferrer"
						className="underline underline-offset-2"
					>
						{inline.host === null ? (
							inline.text
						) : (
							// where the link goes, read from its address, never from its words
							<>
								{`${inline.text} `}
								<span data-link-host={inline.host}>({inline.host})</span>
							</>
						)}
					</a>
				);
			default:
				return <Fragment key={inline.at}>{inline.text}</Fragment>;
		}
	});
}

function Block({
	block,
	headingLevel,
}: {
	readonly block: MarkdownBlock;
	readonly headingLevel: number;
}): ReactNode {
	if (block.kind === "heading") {
		return createElement(
			`h${headingLevel}`,
			{ className: "font-bold text-ink" },
			<Inlines inlines={block.inlines} />,
		);
	}
	if (block.kind === "paragraph") {
		return (
			<p>
				<Inlines inlines={block.inlines} />
			</p>
		);
	}
	const items = block.items.map((item) => (
		<li key={item.line}>
			<Inlines inlines={item.inlines} />
		</li>
	));
	return block.ordered ? (
		<ol start={block.start} className="list-decimal space-y-1 ps-5">
			{items}
		</ol>
	) : (
		<ul className="list-disc space-y-1 ps-5">{items}</ul>
	);
}

export function NoticeBody({ markdown }: { readonly markdown: string }) {
	const blocks = useMemo(() => markdownBlocks(markdown), [markdown]);
	const levels = useMemo(() => headingLevels(blocks, HEADING_BASE), [blocks]);
	return (
		<div
			className="flex max-h-48 min-w-0 flex-col gap-2 overflow-y-auto text-sm break-words text-ink-muted"
			data-testid="notice-body"
		>
			{blocks.map((block) => (
				<Block
					key={block.line}
					block={block}
					headingLevel={
						block.kind === "heading"
							? (levels.get(block.level) ?? HEADING_BASE)
							: HEADING_BASE
					}
				/>
			))}
		</div>
	);
}
