import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { TextLink } from "../../components/ui/text-link";
import { type MessageKey, useT } from "../../i18n";
import { type IsoDate, todayIn } from "../../lib/business-dates";
import {
	connectionHealth,
	resyncBounds,
	resyncDateAllowed,
	type StoreConnection,
	SYNC_KINDS,
	withConnection,
} from "../../settings/connections/connections";
import "../../settings/connections/messages";
import {
	settingsQueryKey,
	useMembership,
	useStoreConnections,
} from "../../settings/queries";
import { SectionLoadState, useSectionLoad } from "../../settings/section-load";
import { useSettingsSourceState } from "../../settings/settings-source-context";
import type { SettingsSource } from "../../settings/source";
import { useSettingsMutation } from "../../settings/use-settings-mutation";
import { useFormatters } from "../../state/formatters";
import { useReadyTenantScope } from "../../state/tenant-scope";

export type ConnectionsAccess = "owner" | "demo" | "refused" | "unknown";

export function connectionsAccessOf(
	sourceKind: SettingsSource["kind"] | null,
	role: string | undefined,
): ConnectionsAccess {
	if (sourceKind === "demo") return "demo";
	if (role === undefined) return "unknown";
	return role === "owner" ? "owner" : "refused";
}

const HEALTH_KEYS: Readonly<
	Record<ReturnType<typeof connectionHealth>, MessageKey>
> = {
	ok: "settings.connections.status.ok",
	paused: "settings.connections.status.paused",
	inactive: "settings.connections.status.inactive",
	attention: "settings.connections.status.attention",
};

interface SyncWrite {
	readonly storeId: string;
	readonly enabled: boolean;
}

interface ResyncWrite {
	readonly storeId: string;
	readonly businessDate: IsoDate;
}

function useConnectionWrite<Args>(
	call: (
		source: SettingsSource,
		tenantId: string,
		args: Args,
	) => Promise<StoreConnection>,
) {
	const queryClient = useQueryClient();
	const write = useCallback(
		async (source: SettingsSource, tenantId: string, args: Args) => {
			const saved = await call(source, tenantId, args);
			queryClient.setQueryData<StoreConnection[]>(
				settingsQueryKey(source.kind, tenantId, "storeConnections"),
				(previous) => withConnection(previous, saved),
			);
		},
		[call, queryClient],
	);
	return useSettingsMutation(write);
}

const setSync = (source: SettingsSource, tenantId: string, args: SyncWrite) =>
	source.setStoreIncrementalSync(tenantId, args.storeId, args.enabled);

const askResync = (
	source: SettingsSource,
	tenantId: string,
	args: ResyncWrite,
) => source.requestStoreResync(tenantId, args.storeId, args.businessDate);

function ConnectionCard({
	connection,
	canWrite,
}: {
	readonly connection: StoreConnection;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const { tenant } = useReadyTenantScope();
	const formatters = useFormatters(tenant);
	const today = todayIn(tenant.timeZone, new Date());
	const bounds = resyncBounds(today);
	const dateId = useId();
	const [date, setDate] = useState("");
	const [dateRefused, setDateRefused] = useState(false);
	const sync = useConnectionWrite(setSync);
	const resync = useConnectionWrite(askResync);
	const health = connectionHealth(connection);
	const headingId = `connection-${connection.storeId}`;
	const errorKey = sync.errorKey ?? resync.errorKey;
	return (
		<section
			aria-labelledby={headingId}
			className="space-y-3 rounded-xl border border-line bg-surface-raised p-4"
			data-testid="connection-card"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 id={headingId} className="text-base font-semibold">
					{connection.name}
				</h3>
				<span
					className="rounded-full bg-surface-sunken px-2.5 py-1 text-xs font-medium"
					data-testid="connection-health"
				>
					{t(HEALTH_KEYS[health])}
				</span>
			</div>
			<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
				<dt className="text-ink-muted">
					{t("settings.connections.connector")}
				</dt>
				<dd>
					{connection.connector} ·{" "}
					{t("settings.connections.account", {
						position: String(connection.accountPosition),
					})}
				</dd>
				{SYNC_KINDS.filter(
					(kind) =>
						kind === "incremental" ||
						kind === "nightly" ||
						connection.lastSuccess[kind] !== undefined,
				).map((kind) => {
					const at = connection.lastSuccess[kind];
					return (
						<div key={kind} className="contents">
							<dt className="text-ink-muted">
								{t(`settings.connections.kind.${kind}` as MessageKey)}
							</dt>
							<dd data-testid={`last-success-${kind}`}>
								{at === undefined
									? t("settings.connections.never")
									: `${formatters.time(new Date(at))} ${formatters.date(todayIn(tenant.timeZone, new Date(at)))}`}
							</dd>
						</div>
					);
				})}
				<dt className="text-ink-muted">{t("settings.connections.hours")}</dt>
				<dd>
					{connection.openingHoursSet
						? t("settings.connections.hoursSet")
						: t("settings.connections.hoursMissing")}{" "}
					·{" "}
					<TextLink to="/cai-dat/cua-hang">
						{t("settings.connections.hoursLink")}
					</TextLink>
				</dd>
			</dl>
			<p className="text-sm" data-testid="verified-days">
				{t("settings.connections.verified", {
					count: String(connection.verifiedDays),
				})}
			</p>
			{connection.resyncDates.length > 0 ? (
				<p className="text-sm" data-testid="resync-pending">
					{t("settings.connections.resyncPending", {
						dates: connection.resyncDates
							.map((day) => formatters.date(day))
							.join(", "),
					})}
				</p>
			) : null}
			{canWrite ? (
				<div className="space-y-3 border-t border-line pt-3">
					<Button
						tone="secondary"
						size="compact"
						disabled={sync.saving || !connection.active}
						onClick={() =>
							void sync.save({
								storeId: connection.storeId,
								enabled: !connection.incrementalSync,
							})
						}
					>
						{connection.incrementalSync
							? t("settings.connections.pause")
							: t("settings.connections.resume")}
					</Button>
					<form
						className="flex flex-wrap items-end gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							if (!resyncDateAllowed(date, today)) {
								setDateRefused(true);
								return;
							}
							setDateRefused(false);
							void resync.save({
								storeId: connection.storeId,
								businessDate: date as IsoDate,
							});
						}}
					>
						<label htmlFor={dateId} className="flex flex-col gap-1 text-sm">
							{t("settings.connections.resyncLabel")}
							<input
								id={dateId}
								type="date"
								min={bounds.min}
								max={bounds.max}
								value={date}
								onChange={(event) => setDate(event.target.value)}
								className="min-h-11 rounded-lg border border-line bg-surface px-3"
							/>
						</label>
						<Button
							type="submit"
							tone="secondary"
							size="compact"
							disabled={resync.saving}
						>
							{t("settings.connections.resync")}
						</Button>
					</form>
					<p className="text-xs text-ink-muted">
						{t("settings.connections.resyncHint")}
					</p>
					{dateRefused ? (
						<p role="alert" className="text-sm text-negative">
							{t("settings.connections.resyncInvalid")}
						</p>
					) : null}
					{errorKey !== null ? (
						<p role="alert" className="text-sm text-negative">
							{t(errorKey)}
						</p>
					) : null}
					{(sync.saved || resync.saved) && errorKey === null ? (
						<p role="status" className="text-sm">
							{t("settings.connections.saved")}
						</p>
					) : null}
				</div>
			) : null}
		</section>
	);
}

export default function KetNoiPage() {
	const t = useT();
	const sourceState = useSettingsSourceState();
	const membership = useMembership();
	const access = connectionsAccessOf(
		sourceState.status === "ready" ? sourceState.source.kind : null,
		membership.status === "success" ? membership.data?.role : undefined,
	);
	const connections = useStoreConnections(
		access === "owner" || access === "demo",
	);
	const load = useSectionLoad([membership, connections]);
	return (
		<div className="space-y-4" data-testid="settings-connections">
			<p className="text-sm text-ink-muted">
				{t("settings.connections.intro")}
			</p>
			{access === "refused" ? (
				<p data-testid="connections-owner-only">
					{t("settings.connections.ownerOnly")}
				</p>
			) : null}
			{access === "demo" ? (
				<p data-testid="connections-demo">{t("settings.connections.demo")}</p>
			) : null}
			{access === "refused" ? null : connections.status === "success" ? (
				connections.data.length === 0 ? (
					<p>{t("settings.connections.empty")}</p>
				) : (
					connections.data.map((connection) => (
						<ConnectionCard
							key={connection.storeId}
							connection={connection}
							canWrite={access === "owner"}
						/>
					))
				)
			) : (
				<SectionLoadState load={load} failedTestId="connections-failed" />
			)}
		</div>
	);
}
