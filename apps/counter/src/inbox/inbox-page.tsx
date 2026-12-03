import { useI18n } from "@fnb/zalo-mini/i18n";
import { ChipGroup, StatusPill } from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { dayAndClock } from "../lib/time";
import { useInbox } from "../manager/requests-page";
import { useBoard } from "../orders/board-context";
import { laneOrders } from "../orders/board-model";
import { placeOf, timeOn, useNow } from "../orders/order-bits";
import { card, Loading, PageTitle, PlainNote } from "../ui/kit";
import {
	type Announcement,
	announcementFeed,
	filterOf,
	INBOX_FILTERS,
	type InboxItem,
	inboxItems,
	itemsIn,
	markAnnouncementRead,
	targetOf,
	unreadIn,
	withRead,
} from "./inbox";

export const INBOX_PATH = "/hop-thu";

/** The announcements of the device's store for the signed-in member, shared by the page and the tab's number. */
export function useAnnouncements() {
	const { client } = useSession();
	const { store } = useStore();
	return useQuery({
		queryKey: ["announcements", store.id],
		queryFn: () => announcementFeed(client, store.id),
		refetchInterval: 60_000,
	});
}

/** Every item of the inbox for the member: staff never read the requests (the database refuses them). */
export function useInboxItems(manager: boolean): {
	readonly items: InboxItem[];
	readonly loaded: boolean;
	readonly announcementsFailed: boolean;
} {
	const { state } = useBoard();
	const now = Math.max(useNow(), state.lastOkAt ?? 0);
	const requests = useInbox(manager);
	const announcements = useAnnouncements();
	return {
		items: inboxItems({
			orders: laneOrders(state, "new", now),
			calls: state.calls,
			requests: manager ? requests.data?.requests : undefined,
			announcements: announcements.data,
		}),
		loaded: state.loaded && announcements.status !== "pending",
		announcementsFailed: announcements.status === "error",
	};
}

function UnreadDot({ label }: { readonly label: string }) {
	return (
		<span
			className="size-2.5 shrink-0 rounded-full bg-accent"
			data-testid="inbox-unread"
		>
			<span className="sr-only">{label}</span>
		</span>
	);
}

function AnnouncementRow({
	item,
	announcement,
}: {
	readonly item: InboxItem;
	readonly announcement: Announcement;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const queries = useQueryClient();
	const [open, setOpen] = useState(false);
	const [failed, setFailed] = useState(false);
	const toggle = async () => {
		const opening = !open;
		setOpen(opening);
		if (!opening || !item.unread) return;
		try {
			await markAnnouncementRead(client, announcement.announcement_id);
			setFailed(false);
			queries.setQueryData<Announcement[]>(
				["announcements", store.id],
				(rows) =>
					withRead(
						rows,
						announcement.announcement_id,
						new Date().toISOString(),
					),
			);
		} catch {
			setFailed(true);
		}
	};
	const bodyId = `announcement-${announcement.announcement_id}`;
	return (
		<div className={`${card} flex flex-col`}>
			<button
				type="button"
				onClick={() => void toggle()}
				aria-expanded={open}
				aria-controls={bodyId}
				className="flex w-full flex-wrap items-center gap-2 p-4 text-left focus-visible:outline-2 focus-visible:outline-focus"
				data-testid="inbox-row"
				data-kind="announcement"
				data-unread={item.unread}
			>
				{item.unread ? <UnreadDot label={t("inbox.unread")} /> : null}
				<StatusPill tone="neutral">{t("inbox.kind.announcement")}</StatusPill>
				{announcement.pinned ? (
					<StatusPill tone="warning">{t("inbox.pinned")}</StatusPill>
				) : null}
				<span className="font-extrabold">{announcement.title}</span>
				<span className="ml-auto text-sm text-ink-muted">
					{dayAndClock(announcement.published_at)}
				</span>
			</button>
			{open ? (
				<div id={bodyId} className="border-t border-line px-4 py-3">
					<p className="whitespace-pre-line" data-testid="announcement-body">
						{announcement.body}
					</p>
					{failed ? (
						<PlainNote tone="negative" testId="announcement-read-failed">
							{t("inbox.readFailed")}
						</PlainNote>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function LinkRow({
	item,
	now,
}: {
	readonly item: InboxItem;
	readonly now: number;
}) {
	const { t } = useI18n();
	const target = targetOf(item) ?? "/";
	let kind: string;
	let title: string;
	let detail: string | null = null;
	switch (item.kind) {
		case "order":
			kind = t("inbox.kind.order");
			title = `${placeOf(item.order, t)} ${item.order.display_no ?? ""}`.trim();
			detail = item.at === "" ? null : timeOn(item.at, now);
			break;
		case "call":
			kind = t("inbox.kind.call");
			title = t("inbox.call", { table: item.call.label });
			detail = item.at === "" ? null : timeOn(item.at, now);
			break;
		case "request":
			kind = t(`requests.kind.${item.request.kind}`);
			title = item.request.contact_name;
			detail =
				item.request.requested_for === null
					? null
					: dayAndClock(item.request.requested_for);
			break;
		default:
			return null;
	}
	return (
		<Link
			to={target}
			className={`${card} flex w-full flex-wrap items-center gap-2 p-4 focus-visible:outline-2 focus-visible:outline-focus`}
			data-testid="inbox-row"
			data-kind={item.kind}
			data-unread={item.unread}
		>
			{item.unread ? <UnreadDot label={t("inbox.unread")} /> : null}
			<StatusPill tone="neutral">{kind}</StatusPill>
			<span className="font-extrabold">{title}</span>
			{detail === null ? null : (
				<span className="ml-auto text-sm text-ink-muted">{detail}</span>
			)}
		</Link>
	);
}

/** Hộp thư: what waits for the counter in one list, with the filters Tất cả, Đơn hàng, Kho and Nhân sự. */
export function InboxPage({ manager }: { readonly manager: boolean }) {
	const { t } = useI18n();
	const now = useNow(30_000);
	const [params, setParams] = useSearchParams();
	const filter = filterOf(params.get("loai"));
	const { items, loaded, announcementsFailed } = useInboxItems(manager);
	const shown = itemsIn(items, filter);
	return (
		<div
			className="mx-auto flex max-w-4xl flex-col gap-4"
			data-testid="inbox-page"
		>
			<PageTitle>{t("inbox.title")}</PageTitle>
			<div className="-mx-4">
				<ChipGroup
					label={t("inbox.filters")}
					chips={INBOX_FILTERS.map((key) => {
						const unread = unreadIn(items, key);
						return {
							key,
							label:
								unread > 0
									? `${t(`inbox.filter.${key}`)} · ${unread}`
									: t(`inbox.filter.${key}`),
						};
					})}
					selected={filter}
					onSelect={(key) =>
						setParams(key === "all" ? {} : { loai: key }, { replace: true })
					}
					testId="inbox-filters"
				/>
			</div>
			{announcementsFailed ? (
				<PlainNote tone="negative" testId="inbox-announcements-failed">
					{t("inbox.announcementsFailed")}
				</PlainNote>
			) : null}
			{filter === "stock" || filter === "people" ? (
				<p className="text-sm text-ink-muted" data-testid="inbox-later">
					{t(`inbox.later.${filter}`)}
				</p>
			) : null}
			{!loaded ? (
				<Loading label={t("app.loading")} />
			) : shown.length === 0 ? (
				<PlainNote testId="inbox-empty">{t("inbox.empty")}</PlainNote>
			) : (
				<ul className="flex flex-col gap-2">
					{shown.map((item) => (
						<li key={item.id}>
							{item.kind === "announcement" ? (
								<AnnouncementRow item={item} announcement={item.announcement} />
							) : (
								<LinkRow item={item} now={now} />
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
