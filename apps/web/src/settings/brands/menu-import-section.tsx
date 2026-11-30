import "./messages";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useT } from "../../i18n";
import { UNAVAILABLE_CLASS } from "../forms/save-bar";
import { SelectField } from "../forms/select-field";
import { useMenuImportPreview } from "../queries";
import type { BrandEntry, MenuImportCounts } from "../source";
import {
	IMPORT_COUNT_KEYS,
	IMPORT_FAILURE_KEYS,
	IMPORT_REFUSAL_KEYS,
	type ImportFlowState,
} from "./menu-import";
import type { MenuImportFlow } from "./use-menu-import";

// The owner's one-time import of a brand's menu on Cài đặt → Thương hiệu (ADR-060), for a brand whose menu is empty
// and was never imported: choose one of the brand's stores, see what its POS catalogue would bring (nothing to bring
// blocks the import, which would otherwise be used up), confirm in a panel that says it is done once and from that
// store's catalogue, then one call; its counts, its refusal or its failure in plain words.

export type StoreNameOf = (storeId: string) => string;

function ImportResult({
	counts,
	store,
}: {
	readonly counts: MenuImportCounts;
	readonly store: string;
}) {
	const t = useT();
	return (
		<div
			role="status"
			className="min-w-0 space-y-3 rounded-lg border border-line bg-surface-sunken p-3"
			data-testid="brand-import-result"
		>
			<p className="font-semibold">
				{t("settings.brands.import.doneTitle", { store })}
			</p>
			{counts.items === 0 ? (
				<p className="text-sm" data-testid="brand-import-done-empty">
					{t("settings.brands.import.doneEmpty", { store })}
				</p>
			) : (
				<dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
					{IMPORT_COUNT_KEYS.map(([field, label]) => (
						<div
							key={field}
							className="flex min-w-0 flex-col rounded-lg bg-surface-raised px-3 py-2"
						>
							<dt className="text-sm text-ink-muted">{t(label)}</dt>
							<dd
								className="text-lg font-semibold"
								data-testid={`brand-import-count-${field}`}
							>
								{counts[field]}
							</dd>
						</div>
					))}
				</dl>
			)}
		</div>
	);
}

function ConfirmPanel({
	flow,
	state,
	store,
}: {
	readonly flow: MenuImportFlow;
	readonly state: Extract<
		ImportFlowState,
		{ step: "confirming" | "running" | "failed" }
	>;
	readonly store: string;
}) {
	const t = useT();
	const cancelRef = useRef<HTMLButtonElement | null>(null);
	const running = state.step === "running";
	useEffect(() => {
		cancelRef.current?.focus();
	}, []);
	return (
		<fieldset
			className="min-w-0 space-y-2 rounded-lg border border-warning bg-warning-soft p-3"
			data-testid="brand-import-confirm"
			data-step={state.step}
			onKeyDown={(event) => {
				if (event.key === "Escape") flow.cancel();
			}}
		>
			<legend className="float-left w-full font-semibold">
				{t("settings.brands.import.confirmTitle", { store })}
			</legend>
			<p className="clear-left text-sm" data-testid="brand-import-confirm-body">
				{t("settings.brands.import.confirmBody", { store })}
			</p>
			<p className="text-sm" data-testid="brand-import-confirm-once">
				{t("settings.brands.import.confirmOnce")}
			</p>
			{state.step === "failed" ? (
				<p
					role="alert"
					className="text-sm text-negative"
					data-testid="brand-import-error"
					data-failure={state.failure}
				>
					{t(IMPORT_FAILURE_KEYS[state.failure])}
				</p>
			) : null}
			<div className="flex flex-wrap gap-2 pt-1">
				<Button
					size="compact"
					aria-disabled={running || undefined}
					aria-busy={running || undefined}
					onClick={running ? undefined : () => void flow.confirm()}
					className={UNAVAILABLE_CLASS}
					data-testid="brand-import-confirm-yes"
				>
					{running
						? t("settings.brands.import.importing")
						: state.step === "failed"
							? t("settings.brands.import.retry")
							: t("settings.brands.import.confirm")}
				</Button>
				<Button
					ref={cancelRef}
					tone="secondary"
					size="compact"
					aria-disabled={running || undefined}
					onClick={running ? undefined : flow.cancel}
					className={UNAVAILABLE_CLASS}
					data-testid="brand-import-cancel"
				>
					{t("settings.brands.import.cancel")}
				</Button>
			</div>
		</fieldset>
	);
}

function PreviewLine({
	storeId,
	store,
	onBlocked,
}: {
	readonly storeId: string;
	readonly store: string;
	readonly onBlocked: (blocked: boolean) => void;
}) {
	const t = useT();
	const preview = useMenuImportPreview(storeId, true);
	const blocked = preview.data === undefined || preview.data.sizes === 0;
	useEffect(() => {
		onBlocked(blocked);
	}, [blocked, onBlocked]);
	if (preview.data === undefined) {
		return preview.status === "error" ? (
			<div
				role="alert"
				className="space-y-2 text-sm"
				data-testid="brand-import-preview-failed"
			>
				<p>{t("settings.brands.import.preview.failed")}</p>
				<Button
					tone="secondary"
					size="compact"
					onClick={() => void preview.refetch()}
				>
					{t("app.retry")}
				</Button>
			</div>
		) : (
			<p
				role="status"
				className="text-sm text-ink-muted"
				data-testid="brand-import-preview-loading"
			>
				{t("settings.brands.import.preview.loading")}
			</p>
		);
	}
	if (preview.data.sizes === 0) {
		return (
			<p
				role="note"
				className="rounded-lg border border-warning bg-warning-soft px-3 py-2 text-sm"
				data-testid="brand-import-preview-none"
			>
				{t("settings.brands.import.preview.none", { store })}
			</p>
		);
	}
	return (
		<p className="text-sm" data-testid="brand-import-preview">
			{t("settings.brands.import.preview.count", {
				store,
				items: preview.data.items,
				sizes: preview.data.sizes,
				categories: preview.data.categories,
			})}
		</p>
	);
}

export function MenuImportSection({
	brand,
	flow,
	storeNameOf,
}: {
	readonly brand: BrandEntry;
	readonly flow: MenuImportFlow;
	readonly storeNameOf: StoreNameOf;
}) {
	const t = useT();
	const ids = useId();
	const [storeId, setStoreId] = useState(
		brand.storeIds.length === 1 ? (brand.storeIds[0] ?? "") : "",
	);
	const [blocked, setBlocked] = useState(true);
	const actionRef = useRef<HTMLButtonElement | null>(null);
	const { state } = flow;
	const wasOpen = useRef(false);
	useEffect(() => {
		const open = state.step !== "idle";
		if (wasOpen.current && !open) actionRef.current?.focus();
		wasOpen.current = open;
	}, [state.step]);
	const canAsk = storeId !== "" && !blocked;
	return (
		<section
			aria-labelledby={`${ids}-title`}
			className="min-w-0 space-y-3"
			data-testid="brand-import"
			data-step={state.step}
		>
			<h5 id={`${ids}-title`} className="text-sm font-semibold">
				{t("settings.brands.import.title")}
			</h5>
			{state.step === "done" ? (
				<ImportResult
					counts={state.counts}
					store={storeNameOf(state.storeId)}
				/>
			) : state.step === "refused" ? (
				<p
					role="alert"
					className="rounded-lg border border-negative px-3 py-2 text-sm text-negative"
					data-testid="brand-import-refusal"
					data-refusal={state.refusal}
				>
					{t(IMPORT_REFUSAL_KEYS[state.refusal])}
				</p>
			) : state.step === "idle" ? (
				<>
					<p className="text-sm text-ink-muted">
						{t("settings.brands.import.lead")}
					</p>
					<SelectField
						id={`${ids}-store`}
						label={t("settings.brands.import.store.label")}
						value={storeId}
						placeholder={t("settings.brands.import.store.placeholder")}
						options={brand.storeIds.map((id) => ({
							value: id,
							label: storeNameOf(id),
						}))}
						onChange={(next) => {
							setBlocked(true);
							setStoreId(next);
						}}
						testId="brand-import-store"
					/>
					{storeId === "" ? null : (
						<PreviewLine
							key={storeId}
							storeId={storeId}
							store={storeNameOf(storeId)}
							onBlocked={setBlocked}
						/>
					)}
					<Button
						ref={actionRef}
						size="compact"
						aria-disabled={!canAsk || undefined}
						onClick={canAsk ? () => flow.ask(storeId) : undefined}
						className={UNAVAILABLE_CLASS}
						data-testid="brand-import-action"
					>
						{t("settings.brands.import.action")}
					</Button>
				</>
			) : (
				<ConfirmPanel
					flow={flow}
					state={state}
					store={storeNameOf(state.storeId)}
				/>
			)}
		</section>
	);
}
