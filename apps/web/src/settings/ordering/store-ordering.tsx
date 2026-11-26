import { useId, useState } from "react";
import { Button } from "../../components/ui/button";
import type { StoreRow } from "../../data/row-source";
import { type MessageKey, useT } from "../../i18n";
import { catalogueRefreshAccess, settingsAccess } from "../access";
import { controlClass, Field } from "../forms/field";
import type { Membership } from "../source";
import { ORDER_TYPE_KEYS, textIssueText } from "./online-menu";
import {
	CheckboxRow,
	OutcomeLine,
	PANEL_CLASS,
	StorePicker,
	useDateTimeText,
} from "./ordering-common";
import {
	useClosures,
	useOnlineMenu,
	useOrderingAction,
	useStoreItems,
	useStoreSettings,
} from "./queries";
import {
	CLOSURE_MAX_DAYS,
	CLOSURE_REASON_MAX,
	type ClosureIssue,
	closureIssue,
	readSettingsDraft,
	SETTINGS_RANGES,
	type SettingsDraft,
	type SettingsNumberField,
	settingsDraftOf,
	shownNameOf,
} from "./rules";
import {
	type ClosureChange,
	OFFERED_ORDER_TYPES,
	type OrderingBrand,
	type RefreshResult,
	type StoreItemAvailability,
	type StoreSettings,
	type StoreSettingsChange,
} from "./source";

const NUMBER_FIELD_KEYS: Readonly<Record<SettingsNumberField, MessageKey>> = {
	acceptTimeoutMinutes: "settings.ordering.store.acceptTimeout",
	prepMinutes: "settings.ordering.store.prepMinutes",
	lastOrderMinutes: "settings.ordering.store.lastOrderMinutes",
	maxOrderAmount: "settings.ordering.store.maxOrderAmount",
	maxWaitingOrders: "settings.ordering.store.maxWaitingOrders",
};

const PAUSE_CHOICES = [15, 30, 60, 120, 240, 1440] as const;

function SettingsForm({
	storeId,
	settings,
	canWrite,
}: {
	readonly storeId: string;
	readonly settings: StoreSettings;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<SettingsDraft>(() =>
		settingsDraftOf(settings),
	);
	const [submitted, setSubmitted] = useState(false);
	const reading = readSettingsDraft(draft);
	const save = useOrderingAction(
		(source, tenantId, change: StoreSettingsChange) =>
			source.saveStoreSettings(tenantId, storeId, change, settings.exists),
		["settings"],
		(code) => (code === "invalid" ? "settings.ordering.store.refused" : null),
	);
	return (
		<form
			noValidate
			className="grid min-w-0 gap-3 sm:grid-cols-2"
			data-testid="ordering-settings-form"
			onSubmit={async (event) => {
				event.preventDefault();
				setSubmitted(true);
				if (reading.change === null || save.busy || !canWrite) return;
				await save.run(reading.change);
			}}
		>
			<CheckboxRow
				id={`${id}-enabled`}
				label={t("settings.ordering.store.enabled")}
				checked={draft.enabled}
				disabled={!canWrite}
				onChange={(enabled) => setDraft({ ...draft, enabled })}
				testId="ordering-settings-enabled"
				className="sm:col-span-2"
			/>
			<fieldset className="min-w-0 space-y-1 sm:col-span-2">
				<legend className="text-sm font-medium">
					{t("settings.ordering.store.orderTypes")}
				</legend>
				{OFFERED_ORDER_TYPES.map((type) => (
					<CheckboxRow
						key={type}
						id={`${id}-type-${type}`}
						label={t(ORDER_TYPE_KEYS[type])}
						checked={draft.orderTypes.includes(type)}
						disabled={!canWrite}
						onChange={(checked) =>
							setDraft({
								...draft,
								orderTypes: checked
									? [...draft.orderTypes, type]
									: draft.orderTypes.filter((candidate) => candidate !== type),
							})
						}
						testId={`ordering-settings-type-${type}`}
					/>
				))}
				{submitted && reading.orderTypesIssue !== null ? (
					<p
						className="text-sm text-negative"
						data-testid="settings-field-error"
					>
						{t("settings.ordering.issue.orderTypes")}
					</p>
				) : null}
			</fieldset>
			{(Object.keys(SETTINGS_RANGES) as SettingsNumberField[]).map((field) => (
				<Field
					key={field}
					id={`${id}-${field}`}
					label={t(NUMBER_FIELD_KEYS[field])}
					hint={t("settings.ordering.store.range", {
						min: SETTINGS_RANGES[field].min,
						max: SETTINGS_RANGES[field].max,
					})}
					error={
						submitted && reading.invalid.includes(field)
							? t("settings.ordering.issue.range", {
									min: SETTINGS_RANGES[field].min,
									max: SETTINGS_RANGES[field].max,
								})
							: null
					}
					readOnly={!canWrite}
				>
					{(control) => (
						<input
							{...control}
							inputMode="numeric"
							value={draft[field]}
							onChange={(event) =>
								setDraft({ ...draft, [field]: event.target.value })
							}
							className={controlClass}
							data-testid={`ordering-settings-${field}`}
						/>
					)}
				</Field>
			))}
			<CheckboxRow
				id={`${id}-presence`}
				label={t("settings.ordering.store.staffPresence")}
				checked={draft.staffPresenceRequired}
				disabled={!canWrite}
				onChange={(staffPresenceRequired) =>
					setDraft({ ...draft, staffPresenceRequired })
				}
				testId="ordering-settings-presence"
				className="sm:col-span-2"
			/>
			{canWrite ? (
				<div className="sm:col-span-2">
					<Button
						type="submit"
						disabled={save.busy}
						data-testid="ordering-settings-save"
					>
						{t("settings.ordering.save")}
					</Button>
				</div>
			) : null}
			<div className="sm:col-span-2">
				<OutcomeLine
					errorKey={save.errorKey}
					doneText={save.done ? t("settings.ordering.saved") : null}
					testId="ordering-settings-status"
				/>
			</div>
		</form>
	);
}

function PausePanel({
	storeId,
	settings,
	canWrite,
}: {
	readonly storeId: string;
	readonly settings: StoreSettings;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const id = useId();
	const when = useDateTimeText();
	const [minutes, setMinutes] = useState<number>(30);
	const [reason, setReason] = useState("");
	const pause = useOrderingAction(
		(source, _tenantId, args: { minutes: number; reason: string | null }) =>
			source.setPause(storeId, args.minutes, args.reason),
		["settings"],
		(code) => (code === "invalid" ? "settings.ordering.pause.refused" : null),
	);
	const paused =
		settings.pausedUntil !== null &&
		Date.parse(settings.pausedUntil) > Date.now();
	return (
		<div className="space-y-2" data-testid="ordering-pause">
			<h4 className="text-sm font-semibold">
				{t("settings.ordering.pause.title")}
			</h4>
			<p className="text-sm" data-testid="ordering-pause-state">
				{paused && settings.pausedUntil !== null
					? t("settings.ordering.pause.until", {
							time: when(settings.pausedUntil),
						})
					: t("settings.ordering.pause.none")}
			</p>
			{canWrite ? (
				<div className="flex flex-wrap items-end gap-2">
					<div className="flex min-w-0 flex-col gap-1">
						<label htmlFor={`${id}-minutes`} className="text-sm font-medium">
							{t("settings.ordering.pause.minutes")}
						</label>
						<select
							id={`${id}-minutes`}
							value={minutes}
							onChange={(event) => setMinutes(Number(event.target.value))}
							className={controlClass}
							data-testid="ordering-pause-minutes"
						>
							{PAUSE_CHOICES.map((choice) => (
								<option key={choice} value={choice}>
									{t("settings.ordering.pause.choice", { minutes: choice })}
								</option>
							))}
						</select>
					</div>
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<label htmlFor={`${id}-reason`} className="text-sm font-medium">
							{t("settings.ordering.pause.reason")}
						</label>
						<input
							id={`${id}-reason`}
							value={reason}
							maxLength={80}
							onChange={(event) => setReason(event.target.value)}
							className={controlClass}
							data-testid="ordering-pause-reason"
						/>
					</div>
					<Button
						tone="secondary"
						disabled={pause.busy}
						onClick={() =>
							void pause.run({
								minutes,
								reason: reason.trim() === "" ? null : reason.trim(),
							})
						}
						data-testid="ordering-pause-button"
					>
						{t("settings.ordering.pause.button")}
					</Button>
					{paused ? (
						<Button
							tone="secondary"
							disabled={pause.busy}
							onClick={() => void pause.run({ minutes: 0, reason: null })}
							data-testid="ordering-resume-button"
						>
							{t("settings.ordering.pause.resume")}
						</Button>
					) : null}
				</div>
			) : null}
			<OutcomeLine
				errorKey={pause.errorKey}
				doneText={null}
				testId="ordering-pause-status"
			/>
		</div>
	);
}

function closureIssueText(
	t: ReturnType<typeof useT>,
	issue: ClosureIssue,
): string {
	if (issue === "date") return t("settings.ordering.closures.date");
	if (issue === "order") return t("settings.ordering.closures.order");
	if (issue === "tooLong")
		return t("settings.ordering.closures.tooLong", { max: CLOSURE_MAX_DAYS });
	return textIssueText(t, issue.reason, CLOSURE_REASON_MAX) ?? "";
}

function ClosuresPanel({
	storeId,
	canWrite,
}: {
	readonly storeId: string;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const id = useId();
	const closures = useClosures(storeId);
	const [draft, setDraft] = useState<ClosureChange>({
		startsOn: "",
		endsOn: "",
		reason: "",
	});
	const [submitted, setSubmitted] = useState(false);
	const issue = closureIssue({ ...draft, reason: draft.reason.trim() });
	const add = useOrderingAction(
		(source, tenantId, change: ClosureChange) =>
			source.addClosure(tenantId, storeId, change),
		["closures"],
		(code) =>
			code === "invalid" ? "settings.ordering.closures.refused" : null,
	);
	const remove = useOrderingAction(
		(source, _tenantId, closureId: string) => source.deleteClosure(closureId),
		["closures"],
	);
	return (
		<div className="space-y-2" data-testid="ordering-closures">
			<h4 className="text-sm font-semibold">
				{t("settings.ordering.closures.title")}
			</h4>
			{closures.data === undefined ? null : closures.data.length === 0 ? (
				<p
					className="text-sm text-ink-muted"
					data-testid="ordering-closures-empty"
				>
					{t("settings.ordering.closures.empty")}
				</p>
			) : (
				<ul className="space-y-1">
					{closures.data.map((closure) => (
						<li
							key={closure.id}
							className="flex flex-wrap items-center justify-between gap-2 text-sm"
							data-testid="ordering-closure"
						>
							<span>
								{t("settings.ordering.closures.line", {
									from: closure.startsOn,
									to: closure.endsOn,
									reason: closure.reason,
								})}
							</span>
							{canWrite ? (
								<Button
									tone="secondary"
									size="compact"
									disabled={remove.busy}
									onClick={() => void remove.run(closure.id)}
									data-testid="ordering-closure-delete"
								>
									{t("settings.ordering.delete")}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			)}
			{canWrite ? (
				<form
					noValidate
					className="grid min-w-0 gap-2 sm:grid-cols-3"
					data-testid="ordering-closure-form"
					onSubmit={async (event) => {
						event.preventDefault();
						setSubmitted(true);
						if (issue !== null || add.busy) return;
						const outcome = await add.run({
							...draft,
							reason: draft.reason.trim(),
						});
						if (outcome.ok) {
							setDraft({ startsOn: "", endsOn: "", reason: "" });
							setSubmitted(false);
						}
					}}
				>
					<Field id={`${id}-from`} label={t("settings.ordering.closures.from")}>
						{(control) => (
							<input
								{...control}
								type="date"
								value={draft.startsOn}
								onChange={(event) =>
									setDraft({ ...draft, startsOn: event.target.value })
								}
								className={controlClass}
								data-testid="ordering-closure-from"
							/>
						)}
					</Field>
					<Field id={`${id}-to`} label={t("settings.ordering.closures.to")}>
						{(control) => (
							<input
								{...control}
								type="date"
								value={draft.endsOn}
								onChange={(event) =>
									setDraft({ ...draft, endsOn: event.target.value })
								}
								className={controlClass}
								data-testid="ordering-closure-to"
							/>
						)}
					</Field>
					<Field
						id={`${id}-reason`}
						label={t("settings.ordering.closures.reason")}
						hint={t("settings.ordering.closures.reasonHint", {
							max: CLOSURE_REASON_MAX,
						})}
					>
						{(control) => (
							<input
								{...control}
								value={draft.reason}
								onChange={(event) =>
									setDraft({ ...draft, reason: event.target.value })
								}
								className={controlClass}
								data-testid="ordering-closure-reason"
							/>
						)}
					</Field>
					{submitted && issue !== null ? (
						<p
							className="text-sm text-negative sm:col-span-3"
							data-testid="settings-field-error"
						>
							{closureIssueText(t, issue)}
						</p>
					) : null}
					<div className="sm:col-span-3">
						<Button
							type="submit"
							tone="secondary"
							disabled={add.busy}
							data-testid="ordering-closure-add"
						>
							{t("settings.ordering.closures.add")}
						</Button>
					</div>
				</form>
			) : null}
			<OutcomeLine
				errorKey={add.errorKey ?? remove.errorKey}
				doneText={null}
				testId="ordering-closures-status"
			/>
		</div>
	);
}

function AvailabilityPanel({
	brand,
	store,
	canWrite,
}: {
	readonly brand: OrderingBrand;
	readonly store: StoreRow;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const when = useDateTimeText();
	const menu = useOnlineMenu(brand.id);
	const storeItems = useStoreItems(store.id);
	const byItem = new Map<string, StoreItemAvailability>(
		(storeItems.data ?? []).map((row) => [
			`${row.posAccountId}|${row.itemExternalId}`,
			row,
		]),
	);
	const setOffered = useOrderingAction(
		(
			source,
			tenantId,
			args: {
				posAccountId: string;
				itemExternalId: string;
				offered: boolean;
				existingId: string | null;
			},
		) => source.setOffered(tenantId, { storeId: store.id, ...args }),
		["storeItems"],
	);
	const items = (menu.data?.items ?? []).filter(
		(item) => item.posAccountId === store.posAccountId && item.visible,
	);
	return (
		<div className="space-y-2" data-testid="ordering-availability">
			<h4 className="text-sm font-semibold">
				{t("settings.ordering.availability.title")}
			</h4>
			<p className="text-sm text-ink-muted">
				{t("settings.ordering.availability.body")}
			</p>
			{items.length === 0 ? (
				<p
					className="text-sm text-ink-muted"
					data-testid="ordering-availability-empty"
				>
					{t("settings.ordering.availability.empty")}
				</p>
			) : (
				<ul className="divide-y divide-line">
					{items.map((item) => {
						const row = byItem.get(
							`${item.posAccountId}|${item.itemExternalId}`,
						);
						const soldOut =
							row?.soldOutUntil != null &&
							Date.parse(row.soldOutUntil) > Date.now();
						return (
							<li
								key={item.id}
								className="flex flex-wrap items-center justify-between gap-2 py-1"
								data-testid="ordering-availability-item"
								data-item={item.itemExternalId}
							>
								<div className="min-w-0">
									<p className="text-sm">{shownNameOf(item)}</p>
									{soldOut && row?.soldOutUntil ? (
										<p
											className="text-xs text-warning"
											data-testid="ordering-sold-out-badge"
										>
											{t("settings.ordering.availability.soldOut", {
												time: when(row.soldOutUntil),
											})}
										</p>
									) : null}
									{row?.priceCheckSince ? (
										<p
											className="text-xs text-negative"
											data-testid="ordering-price-check-badge"
										>
											{t("settings.ordering.availability.priceCheck")}
										</p>
									) : null}
								</div>
								<CheckboxRow
									id={`offered-${store.id}-${item.id}`}
									label={t("settings.ordering.availability.offered")}
									checked={row?.offered ?? true}
									disabled={!canWrite || setOffered.busy}
									onChange={(offered) =>
										void setOffered.run({
											posAccountId: item.posAccountId,
											itemExternalId: item.itemExternalId,
											offered,
											existingId: row?.id ?? null,
										})
									}
									testId="ordering-offered-toggle"
								/>
							</li>
						);
					})}
				</ul>
			)}
			<OutcomeLine
				errorKey={setOffered.errorKey}
				doneText={null}
				testId="ordering-availability-status"
			/>
		</div>
	);
}

const REFRESH_REFUSAL_KEYS: Readonly<
	Record<NonNullable<RefreshResult["refusal"]>, MessageKey>
> = {
	daily_limit: "settings.ordering.refresh.dailyLimit",
	not_scheduled: "settings.ordering.refresh.notScheduled",
	other: "settings.ordering.refresh.refused",
};

export function RefreshPanel({
	brand,
	stores,
	member,
}: {
	readonly brand: OrderingBrand;
	readonly stores: readonly StoreRow[];
	readonly member: Membership;
}) {
	const t = useT();
	const [results, setResults] = useState<
		Readonly<Record<string, RefreshResult>>
	>({});
	const refresh = useOrderingAction(
		(source, _tenantId, posAccountId: string) =>
			source.requestCatalogueRefresh(posAccountId),
		["menu", "storeItems"],
	);
	const brandStores = stores.filter((store) =>
		brand.storeIds.includes(store.id),
	);
	const accounts = [...new Set(brandStores.map((store) => store.posAccountId))];
	return (
		<section
			aria-labelledby="online-menu-refresh-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="online-menu-refresh"
		>
			<h3 id="online-menu-refresh-title" className="font-semibold">
				{t("settings.ordering.refresh.title")}
			</h3>
			<p className="text-sm text-ink-muted">
				{t("settings.ordering.refresh.body")}
			</p>
			<ul className="space-y-2">
				{accounts.map((account) => {
					const accountStores = stores.filter(
						(store) => store.posAccountId === account,
					);
					const access = catalogueRefreshAccess(
						member,
						accountStores.map((store) => store.id),
					);
					const result = results[account];
					return (
						<li
							key={account}
							className="space-y-1"
							data-testid="online-menu-refresh-account"
						>
							<p className="text-sm">
								{t("settings.ordering.refresh.account", {
									stores: accountStores.map((store) => store.name).join(", "),
								})}
							</p>
							{access.canWrite ? (
								<Button
									tone="secondary"
									disabled={refresh.busy}
									onClick={async () => {
										const outcome = await refresh.run(account);
										if (outcome.ok)
											setResults({ ...results, [account]: outcome.value });
									}}
									data-testid="online-menu-refresh-button"
								>
									{t("settings.ordering.refresh.button")}
								</Button>
							) : (
								<p className="text-sm text-ink-muted">
									{t("settings.ordering.refresh.notAllowed")}
								</p>
							)}
							{result === undefined ? null : result.state === "requested" ? (
								<p
									role="status"
									className="text-sm text-positive"
									data-testid="online-menu-refresh-status"
								>
									{t("settings.ordering.refresh.requested", {
										count: result.requestsToday ?? 1,
									})}
								</p>
							) : (
								<p
									role="alert"
									className="text-sm text-negative"
									data-testid="online-menu-refresh-status"
								>
									{t(REFRESH_REFUSAL_KEYS[result.refusal ?? "other"])}
								</p>
							)}
						</li>
					);
				})}
			</ul>
			<OutcomeLine
				errorKey={refresh.errorKey}
				doneText={null}
				testId="online-menu-refresh-error"
			/>
		</section>
	);
}

/** The per-store part of the page: settings, pause, closures and availability of one store of the brand. */
export function StoreOrdering({
	brand,
	stores,
	member,
}: {
	readonly brand: OrderingBrand;
	readonly stores: readonly StoreRow[];
	readonly member: Membership;
}) {
	const t = useT();
	const brandStores = stores.filter((store) =>
		brand.storeIds.includes(store.id),
	);
	const [chosen, setChosen] = useState<string | null>(null);
	const storeId =
		chosen !== null && brandStores.some((store) => store.id === chosen)
			? chosen
			: (brandStores[0]?.id ?? null);
	const store =
		brandStores.find((candidate) => candidate.id === storeId) ?? null;
	const settings = useStoreSettings(storeId);
	const access = settingsAccess("orderingStore", member, storeId);
	return (
		<section
			aria-labelledby="ordering-store-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="ordering-store"
		>
			<h3 id="ordering-store-title" className="font-semibold">
				{t("settings.ordering.store.title")}
			</h3>
			{brandStores.length === 0 || store === null ? (
				<p className="text-sm text-ink-muted" data-testid="ordering-store-none">
					{t("settings.ordering.store.none")}
				</p>
			) : (
				<>
					<StorePicker
						stores={brandStores}
						storeId={storeId}
						onChange={setChosen}
					/>
					{settings.isError ? (
						<p role="alert" className="text-sm text-negative">
							{t("settings.ordering.loadFailed")}
						</p>
					) : settings.data === undefined ? (
						<p role="status">{t("settings.ordering.loading")}</p>
					) : (
						<div className="space-y-4" key={store.id}>
							<SettingsForm
								storeId={store.id}
								settings={settings.data}
								canWrite={access.canWrite}
							/>
							<PausePanel
								storeId={store.id}
								settings={settings.data}
								canWrite={access.canWrite}
							/>
							<ClosuresPanel storeId={store.id} canWrite={access.canWrite} />
							<AvailabilityPanel
								brand={brand}
								store={store}
								canWrite={access.canWrite}
							/>
						</div>
					)}
				</>
			)}
		</section>
	);
}
