import { useId, useState } from "react";
import { Button } from "../../components/ui/button";
import type { StoreRow } from "../../data/row-source";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { settingsAccess } from "../access";
import { controlClass, Field } from "../forms/field";
import type { Membership } from "../source";
import { QrImage } from "../staff/qr-image";
import { textIssueText } from "./online-menu";
import {
	CheckboxRow,
	OutcomeLine,
	PANEL_CLASS,
	StorePicker,
} from "./ordering-common";
import { useOrderingAction, useStoreTables, useTableQrLinks } from "./queries";
import {
	readTableDraft,
	TABLE_AREA_MAX,
	TABLE_LABEL_MAX,
	type TableDraft,
	type TableReading,
	tableDraftOf,
} from "./rules";
import type {
	QrLinkMissing,
	RotatedQr,
	StoreTable,
	TableChange,
	TableQrLinks,
} from "./source";

const MISSING_KEYS: Readonly<Record<QrLinkMissing, MessageKey>> = {
	customer_mini_app: "settings.ordering.tables.missingMiniApp",
	store_code: "settings.ordering.tables.missingStoreCode",
};

function labelIssueText(
	t: Translate,
	issue: TableReading["labelIssue"],
): string | null {
	if (issue === "duplicate") return t("settings.ordering.tables.duplicate");
	return textIssueText(t, issue, TABLE_LABEL_MAX);
}

function tableErrorKey(code: string): MessageKey | null {
	if (code === "duplicate") return "settings.ordering.tables.duplicate";
	if (code === "invalid") return "settings.ordering.tables.refused";
	return null;
}

function TableForm({
	table,
	others,
	busy,
	onSubmit,
	onCancel,
}: {
	readonly table: StoreTable | null;
	readonly others: readonly StoreTable[];
	readonly busy: boolean;
	readonly onSubmit: (change: TableChange) => void;
	readonly onCancel: () => void;
}) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<TableDraft>(() => tableDraftOf(table));
	const [submitted, setSubmitted] = useState(false);
	const reading = readTableDraft(draft, others);
	return (
		<form
			noValidate
			className="grid min-w-0 gap-3 rounded-lg border border-line bg-surface p-3 sm:grid-cols-3"
			data-testid="table-form"
			onSubmit={(event) => {
				event.preventDefault();
				setSubmitted(true);
				if (reading.change === null || busy) return;
				onSubmit(reading.change);
			}}
		>
			<Field
				id={`${id}-label`}
				label={t("settings.ordering.tables.label")}
				hint={t("settings.ordering.tables.labelHint", { max: TABLE_LABEL_MAX })}
				error={submitted ? labelIssueText(t, reading.labelIssue) : null}
			>
				{(control) => (
					<input
						{...control}
						value={draft.label}
						onChange={(event) =>
							setDraft({ ...draft, label: event.target.value })
						}
						className={controlClass}
						data-testid="table-label"
					/>
				)}
			</Field>
			<Field
				id={`${id}-area`}
				label={t("settings.ordering.tables.area")}
				hint={t("settings.ordering.tables.areaHint", { max: TABLE_AREA_MAX })}
				error={
					submitted ? textIssueText(t, reading.areaIssue, TABLE_AREA_MAX) : null
				}
			>
				{(control) => (
					<input
						{...control}
						value={draft.area}
						onChange={(event) =>
							setDraft({ ...draft, area: event.target.value })
						}
						className={controlClass}
						data-testid="table-area"
					/>
				)}
			</Field>
			<Field
				id={`${id}-sort`}
				label={t("settings.ordering.sortOrder")}
				error={
					submitted && reading.sortIssue
						? t("settings.ordering.issue.sort")
						: null
				}
			>
				{(control) => (
					<input
						{...control}
						inputMode="numeric"
						value={draft.sortOrder}
						onChange={(event) =>
							setDraft({ ...draft, sortOrder: event.target.value })
						}
						className={controlClass}
						data-testid="table-sort"
					/>
				)}
			</Field>
			{table === null ? null : (
				<CheckboxRow
					id={`${id}-active`}
					label={t("settings.ordering.tables.active")}
					checked={draft.active}
					onChange={(active) => setDraft({ ...draft, active })}
					testId="table-active"
					className="sm:col-span-3"
				/>
			)}
			<div className="flex flex-wrap gap-2 sm:col-span-3">
				<Button type="submit" disabled={busy} data-testid="table-save">
					{t("settings.ordering.save")}
				</Button>
				<Button tone="secondary" onClick={onCancel} disabled={busy}>
					{t("settings.ordering.cancel")}
				</Button>
			</div>
		</form>
	);
}

function RotateControl({ table }: { readonly table: StoreTable }) {
	const t = useT();
	const [confirming, setConfirming] = useState(false);
	const [rotated, setRotated] = useState<RotatedQr | null>(null);
	const rotate = useOrderingAction(
		(source, _tenantId, tableId: string) => source.rotateTableQr(tableId),
		["tables", "qrLinks"],
	);
	return (
		<div className="space-y-1">
			{confirming ? (
				<fieldset
					className="space-y-2 rounded-lg border border-warning bg-warning-soft p-2"
					data-testid="table-rotate-confirm"
				>
					<legend className="sr-only">
						{t("settings.ordering.tables.rotate")}
					</legend>
					<p className="text-sm">
						{t("settings.ordering.tables.rotateWarning")}
					</p>
					<div className="flex flex-wrap gap-2">
						<Button
							tone="warning"
							size="compact"
							disabled={rotate.busy}
							onClick={async () => {
								const outcome = await rotate.run(table.id);
								setConfirming(false);
								if (outcome.ok) setRotated(outcome.value);
							}}
							data-testid="table-rotate-yes"
						>
							{t("settings.ordering.tables.rotateYes")}
						</Button>
						<Button
							tone="secondary"
							size="compact"
							onClick={() => setConfirming(false)}
							data-testid="table-rotate-no"
						>
							{t("settings.ordering.cancel")}
						</Button>
					</div>
				</fieldset>
			) : (
				<Button
					tone="secondary"
					size="compact"
					onClick={() => {
						setRotated(null);
						setConfirming(true);
					}}
					data-testid="table-rotate"
				>
					{t("settings.ordering.tables.rotate")}
				</Button>
			)}
			<OutcomeLine
				errorKey={rotate.errorKey}
				doneText={
					rotated === null
						? null
						: t("settings.ordering.tables.rotated", {
								version: rotated.qrVersion,
							})
				}
				testId="table-rotate-status"
			/>
		</div>
	);
}

/** The printable cards: one per active table, the QR of its link, its label and a neutral instruction. */
export function TableCards({ links }: { readonly links: TableQrLinks }) {
	const t = useT();
	if (links.missing !== null) {
		return (
			<p
				role="note"
				className="rounded-lg border border-line bg-surface-sunken px-3 py-2 text-sm"
				data-testid="table-cards-missing"
			>
				{t(MISSING_KEYS[links.missing])}
			</p>
		);
	}
	const printable = links.tables.filter((table) => table.link !== null);
	if (printable.length === 0) {
		return (
			<p className="text-sm text-ink-muted" data-testid="table-cards-empty">
				{t("settings.ordering.tables.cardsEmpty")}
			</p>
		);
	}
	return (
		<ul
			className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-2"
			data-testid="table-cards"
		>
			{printable.map((table) => (
				<li
					key={table.id}
					className="flex break-inside-avoid flex-col items-center gap-2 rounded-xl border border-line bg-surface-raised p-4 text-center"
					data-testid="table-card"
					data-version={table.qrVersion}
				>
					<QrImage
						text={table.link ?? ""}
						label={t("settings.ordering.tables.qrLabel", {
							label: table.label,
						})}
						testId="table-card-qr"
					/>
					<p className="text-lg font-semibold" data-testid="table-card-label">
						{table.label}
					</p>
					{table.area !== null ? (
						<p className="text-sm text-ink-muted">{table.area}</p>
					) : null}
					<p className="text-sm">{t("settings.ordering.tables.instruction")}</p>
				</li>
			))}
		</ul>
	);
}

function CardsPanel({ storeId }: { readonly storeId: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const links = useTableQrLinks(storeId, open);
	return (
		<section
			aria-labelledby="table-cards-title"
			className={PANEL_CLASS}
			data-testid="table-cards-panel"
		>
			<h3 id="table-cards-title" className="font-semibold print:hidden">
				{t("settings.ordering.tables.cardsTitle")}
			</h3>
			<div className="flex flex-wrap gap-2 print:hidden">
				<Button
					tone="secondary"
					onClick={() => setOpen(!open)}
					aria-expanded={open}
					data-testid="table-cards-toggle"
				>
					{open
						? t("settings.ordering.tables.hideCards")
						: t("settings.ordering.tables.showCards")}
				</Button>
				{open && links.data !== undefined && links.data.missing === null ? (
					<Button
						onClick={() => window.print()}
						data-testid="table-cards-print"
					>
						{t("settings.ordering.tables.print")}
					</Button>
				) : null}
			</div>
			{open ? (
				links.isError ? (
					<p
						role="alert"
						className="text-sm text-negative"
						data-testid="table-cards-failed"
					>
						{t("settings.ordering.loadFailed")}
					</p>
				) : links.data === undefined ? (
					<p role="status">{t("settings.ordering.loading")}</p>
				) : (
					<TableCards links={links.data} />
				)
			) : null}
		</section>
	);
}

function TablesList({
	storeId,
	canWrite,
}: {
	readonly storeId: string;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const tables = useStoreTables(storeId);
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const save = useOrderingAction(
		async (
			source,
			tenantId,
			args: { readonly tableId: string | null; readonly change: TableChange },
		) => {
			if (args.tableId === null)
				await source.addTable(tenantId, storeId, args.change);
			else await source.updateTable(args.tableId, args.change);
		},
		["tables", "qrLinks"],
		tableErrorKey,
	);
	const rows = tables.data ?? [];
	return (
		<section
			aria-labelledby="tables-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="tables-list"
		>
			<h3 id="tables-title" className="font-semibold">
				{t("settings.ordering.tables.title")}
			</h3>
			{tables.isError ? (
				<p role="alert" className="text-sm text-negative">
					{t("settings.ordering.loadFailed")}
				</p>
			) : tables.data === undefined ? (
				<p role="status">{t("settings.ordering.loading")}</p>
			) : rows.length === 0 ? (
				<p className="text-sm text-ink-muted" data-testid="tables-empty">
					{t("settings.ordering.tables.empty")}
				</p>
			) : (
				<ul className="space-y-2">
					{rows.map((table) => (
						<li
							key={table.id}
							className="space-y-2 rounded-lg border border-line p-3"
							data-testid="table-row"
							data-label={table.label}
							data-active={table.active ? "true" : "false"}
						>
							{editing === table.id ? (
								<TableForm
									table={table}
									others={rows.filter((other) => other.id !== table.id)}
									busy={save.busy}
									onCancel={() => setEditing(null)}
									onSubmit={async (change) => {
										if ((await save.run({ tableId: table.id, change })).ok)
											setEditing(null);
									}}
								/>
							) : (
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div className="min-w-0">
										<p className="font-medium" data-testid="table-row-label">
											{table.label}
										</p>
										<p className="text-sm text-ink-muted">
											{[
												table.area,
												table.active
													? t("settings.ordering.tables.qrVersion", {
															version: table.qrVersion,
														})
													: t("settings.ordering.tables.inactive"),
											]
												.filter((part) => part !== null)
												.join(" · ")}
										</p>
									</div>
									{canWrite ? (
										<div className="flex flex-wrap items-start gap-2">
											<Button
												tone="secondary"
												size="compact"
												onClick={() => setEditing(table.id)}
												data-testid="table-edit"
											>
												{t("settings.ordering.edit")}
											</Button>
											{table.active ? <RotateControl table={table} /> : null}
										</div>
									) : null}
								</div>
							)}
						</li>
					))}
				</ul>
			)}
			{canWrite ? (
				editing === "new" ? (
					<TableForm
						table={null}
						others={rows}
						busy={save.busy}
						onCancel={() => setEditing(null)}
						onSubmit={async (change) => {
							if ((await save.run({ tableId: null, change })).ok)
								setEditing(null);
						}}
					/>
				) : (
					<Button
						tone="secondary"
						onClick={() => setEditing("new")}
						data-testid="table-add"
					>
						{t("settings.ordering.tables.add")}
					</Button>
				)
			) : null}
			<OutcomeLine
				errorKey={save.errorKey}
				doneText={null}
				testId="tables-status"
			/>
		</section>
	);
}

/** The page body: one store at a time, its tables and their printable cards. */
export function StoreTables({
	stores,
	member,
}: {
	readonly stores: readonly StoreRow[];
	readonly member: Membership;
}) {
	const t = useT();
	const [chosen, setChosen] = useState<string | null>(null);
	const storeId =
		chosen !== null && stores.some((store) => store.id === chosen)
			? chosen
			: (stores[0]?.id ?? null);
	const access = settingsAccess("storeTables", member, storeId);
	if (storeId === null) {
		return (
			<p className="text-sm text-ink-muted" data-testid="tables-no-store">
				{t("settings.ordering.store.none")}
			</p>
		);
	}
	return (
		<div className="space-y-4" data-testid="store-tables">
			<div className="print:hidden">
				<StorePicker
					stores={stores}
					storeId={storeId}
					onChange={setChosen}
					testId="tables-store-picker"
				/>
			</div>
			<TablesList
				key={`list-${storeId}`}
				storeId={storeId}
				canWrite={access.canWrite}
			/>
			<CardsPanel key={`cards-${storeId}`} storeId={storeId} />
		</div>
	);
}
