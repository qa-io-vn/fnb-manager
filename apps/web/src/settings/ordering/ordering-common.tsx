import "./messages";
import type { ReactNode } from "react";
import { cn } from "../../components/ui/cn";
import type { StoreRow } from "../../data/row-source";
import { type MessageKey, uiLocaleOf, useLanguage, useT } from "../../i18n";
import { useReadyTenantScope } from "../../state/tenant-scope";
import type { SettingsAccess } from "../access";
import { staffPageAccess } from "../access";
import { controlClass } from "../forms/field";
import { useMembership } from "../queries";
import { ReadOnlyNotice } from "../read-only-notice";
import type { Membership } from "../source";
import { useOrderingSource } from "./queries";
import type { OrderingBrand } from "./source";

export const PANEL_CLASS =
	"min-w-0 space-y-3 rounded-xl border border-line bg-surface-raised p-4";

/** The membership of the signed-in member, undefined while it loads, null for a login without membership. */
export function useOrderingMember(): {
	readonly member: Membership | null | undefined;
	readonly page: SettingsAccess;
} {
	const membership = useMembership();
	const member = membership.status === "success" ? membership.data : undefined;
	const page =
		membership.status === "error"
			? { canWrite: false, reason: "unavailable" as const }
			: staffPageAccess(member);
	return { member, page };
}

/** The stores of a member's scope, in name order. */
export function storesInScope(
	stores: readonly StoreRow[],
	member: Membership | null | undefined,
): StoreRow[] {
	const scope = member?.storeIds ?? null;
	return [...stores]
		.filter((store) => scope === null || scope.includes(store.id))
		.sort((left, right) => left.name.localeCompare(right.name, "vi"));
}

/**
 * The frame of both ordering pages: a note in the demo (which has no online menu or tables), the read-only notice
 * for a member who may not manage them, and the page for owners and managers.
 */
export function OrderingPageFrame({
	testId,
	introKey,
	children,
}: {
	readonly testId: string;
	readonly introKey: MessageKey;
	readonly children: (member: Membership) => ReactNode;
}) {
	const t = useT();
	const ordering = useOrderingSource();
	const { member, page } = useOrderingMember();
	if (ordering.status === "unavailable") {
		return (
			<div className="space-y-4" data-testid={testId}>
				<p
					role="note"
					className="rounded-lg border border-line bg-surface-sunken px-3 py-2 text-sm"
					data-testid="ordering-demo"
				>
					{t("settings.ordering.demo")}
				</p>
			</div>
		);
	}
	return (
		<div className="space-y-4" data-testid={testId}>
			<p
				className="text-sm text-ink-muted print:hidden"
				data-testid="ordering-intro"
			>
				{t(introKey)}
			</p>
			<ReadOnlyNotice
				access={page}
				messages={{ role: "settings.ordering.readOnly.role" }}
			/>
			{page.canWrite && member ? children(member) : null}
			{ordering.status === "failed" ? (
				<p role="alert" className="text-sm text-negative">
					{t("settings.ordering.error.network")}
				</p>
			) : null}
		</div>
	);
}

export function ChoiceSelect<Value extends string>({
	id,
	label,
	value,
	options,
	onChange,
	testId,
}: {
	readonly id: string;
	readonly label: string;
	readonly value: Value | "";
	readonly options: readonly {
		readonly value: Value;
		readonly label: string;
	}[];
	readonly onChange: (value: Value) => void;
	readonly testId: string;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<label htmlFor={id} className="text-sm font-medium">
				{label}
			</label>
			<select
				id={id}
				value={value}
				className={controlClass}
				data-testid={testId}
				onChange={(event) => {
					const next = options.find(
						(option) => option.value === event.target.value,
					);
					if (next !== undefined) onChange(next.value);
				}}
			>
				{value === "" ? <option value="" disabled /> : null}
				{options.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</select>
		</div>
	);
}

export function BrandPicker({
	brands,
	brandId,
	onChange,
}: {
	readonly brands: readonly OrderingBrand[];
	readonly brandId: string | null;
	readonly onChange: (brandId: string) => void;
}) {
	const t = useT();
	return (
		<ChoiceSelect
			id="ordering-brand"
			label={t("settings.ordering.brand")}
			value={brandId ?? ""}
			options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
			onChange={onChange}
			testId="ordering-brand-picker"
		/>
	);
}

export function StorePicker({
	stores,
	storeId,
	onChange,
	testId = "ordering-store-picker",
}: {
	readonly stores: readonly StoreRow[];
	readonly storeId: string | null;
	readonly onChange: (storeId: string) => void;
	readonly testId?: string;
}) {
	const t = useT();
	return (
		<ChoiceSelect
			id={`${testId}-select`}
			label={t("settings.ordering.store")}
			value={storeId ?? ""}
			options={stores.map((store) => ({ value: store.id, label: store.name }))}
			onChange={onChange}
			testId={testId}
		/>
	);
}

/** The outcome line of one action: the refusal in words, or what was done. */
export function OutcomeLine({
	errorKey,
	doneText,
	testId,
}: {
	readonly errorKey: MessageKey | null;
	readonly doneText: string | null;
	readonly testId: string;
}) {
	const t = useT();
	if (errorKey !== null) {
		return (
			<p role="alert" className="text-sm text-negative" data-testid={testId}>
				{t(errorKey)}
			</p>
		);
	}
	if (doneText === null) return null;
	return (
		<p role="status" className="text-sm text-positive" data-testid={testId}>
			{doneText}
		</p>
	);
}

export function CheckboxRow({
	id,
	label,
	checked,
	disabled,
	onChange,
	testId,
	className,
}: {
	readonly id: string;
	readonly label: string;
	readonly checked: boolean;
	readonly disabled?: boolean;
	readonly onChange: (checked: boolean) => void;
	readonly testId: string;
	readonly className?: string;
}) {
	return (
		<label
			htmlFor={id}
			className={cn("flex min-h-11 items-center gap-2 text-sm", className)}
		>
			<input
				id={id}
				type="checkbox"
				className="size-5 shrink-0"
				checked={checked}
				disabled={disabled}
				onChange={(event) => onChange(event.target.checked)}
				data-testid={testId}
			/>
			<span>{label}</span>
		</label>
	);
}

export function useMoneyText(): (amount: number | null) => string {
	const { language } = useLanguage();
	const format = new Intl.NumberFormat(uiLocaleOf[language], {
		maximumFractionDigits: 2,
	});
	return (amount) => (amount === null ? "—" : `${format.format(amount)} ₫`);
}

export function useDateTimeText(): (iso: string) => string {
	const { language } = useLanguage();
	const { tenant } = useReadyTenantScope();
	const format = new Intl.DateTimeFormat(uiLocaleOf[language], {
		dateStyle: "short",
		timeStyle: "short",
		timeZone: tenant.timeZone,
	});
	return (iso) => format.format(new Date(iso));
}
